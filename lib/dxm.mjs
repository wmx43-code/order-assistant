// 从专用浏览器读取店小秘页面状态、快照和订单列表，用 Etsy 页面数据核对订单。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { cdpAlive, cdpPages, cdpPageForUrl, withCdp, evalResult } from './cdp.mjs';
import { defaultEdgePath, macBrowserName } from './config.mjs';

const DXM_HOST = /(^|\.)dianxiaomi\.com$/;

export function assertDedicatedBrowser(version, cfg, platform = process.platform) {
  if (platform !== 'darwin' || !version) return;
  const { cdpPort, edgePath } = cfg.dxm;
  const expected = macBrowserName(edgePath || defaultEdgePath(platform));
  // Edge also advertises Chrome in its user agent.
  const identity = [version.Browser, version['User-Agent']].join(' ');
  const isEdge = /(?:^|\s)(?:Microsoft Edge|Edg|Edge)\/\d/i.test(identity);
  if (expected === 'Microsoft Edge' && isEdge) return;
  if (expected === 'Google Chrome' && !isEdge && /^Chrome\/\d/i.test(version.Browser)) return;
  throw Object.assign(Error(`端口 ${cdpPort} 已被其他程序占用。请退出占用端口的调试实例，再点击「打开」启动${expected || '专用浏览器'}。`), { code: 'DXM_BROWSER_MISMATCH' });
}

function hostOf(u) { try { return new URL(u).hostname; } catch { return ''; } }
export function isAppTab(tab) {
  if (!DXM_HOST.test(hostOf(tab.url))) return false;
  const { protocol, pathname } = new URL(tab.url);
  return protocol === 'https:' && pathname !== '/' && !/\/index\.htm$|login/i.test(pathname);
}

export function orderTab(pages) {
  return pages.find(p => isAppTab(p) && new URL(p.url).pathname.startsWith('/web/order/')) || pages.find(isAppTab);
}

export async function dxmPage(cfg) {
  const port = cfg.dxm.cdpPort;
  if (process.platform === 'darwin') assertDedicatedBrowser(await cdpAlive(port), cfg);
  const pages = await cdpPages(port).catch(() => { throw Object.assign(Error(`无法连接店小秘专用浏览器（端口 ${port}）`), {code:'DXM_NO_EDGE'}); });
  const url = cfg.dxm.startUrl || 'https://www.dianxiaomi.com/web/order/paid';
  return pages.find(t => t.url === url) || orderTab(pages) || pages.find(t => DXM_HOST.test(hostOf(t.url))) || cdpPageForUrl(port,url);
}

export async function dxmOrderPage(cfg) {
  const tab = await dxmPage(cfg);
  if (!isAppTab(tab)) throw Object.assign(Error('请在专用浏览器登录店小秘'), {code:'DXM_NOT_LOGGED_IN'});
  return tab;
}

// 同一个店小秘标签页的 CDP 调用按 tab.ws 串行，避免多个并发子智能体和面板刷新互相挤爆同一个标签导致超时。
const dxmTabQueues = new Map();
function serializeDxmTab(wsUrl, fn) {
  const key = String(wsUrl || '__dxm__');
  const prev = dxmTabQueues.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  dxmTabQueues.set(key, tail);
  tail.finally(() => {
    if (dxmTabQueues.get(key) === tail) dxmTabQueues.delete(key);
  });
  return next;
}

// 睡眠中的浏览器标签会挂起页面脚本和 fetch。恢复执行不会激活标签或窗口，同时解除后台计时器/请求节流并在瞬时超时时自动重试一次。
export async function evaluateDxmPage(tab, expression, timeoutMs = 25000, { retries = 1 } = {}) {
  return serializeDxmTab(tab?.ws, async () => {
    const maxAttempts = Number.isInteger(retries) && retries >= 0 ? retries + 1 : 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      let stage = '连接专用浏览器标签页';
      try {
        return await withCdp(tab.ws, async send => {
          stage = '恢复店小秘后台标签页';
          await send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
          await send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
          stage = '等待店小秘页面响应';
          return evalResult(await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }));
        }, timeoutMs);
      } catch (error) {
        const isTimeout = error.code === 'CDP_TIMEOUT' || /^TimeoutError:/.test(error.message);
        const isTransient = isTimeout || /CDP 连接已关闭|WebSocket/i.test(error.message);
        if (isTransient && attempt + 1 < maxAttempts) {
          await delay(500);
          continue;
        }
        if (error.code === 'CDP_TIMEOUT') throw Error(`${stage}超时（${timeoutMs / 1000} 秒），请检查专用浏览器和店小秘连接后重试`);
        if (/^TimeoutError:/.test(error.message)) throw Error('店小秘接口响应超时，请检查网络后重试');
        throw error;
      }
    }
  });
}

export async function dxmStatus(cfg) {
  const port = cfg.dxm.cdpPort;
  const ver = await cdpAlive(port);
  try { assertDedicatedBrowser(ver, cfg); }
  catch (err) { return {edgeRunning:false, cdpPort:port, dxmTab:null, loggedIn:null, hint:err.message}; }
  if (!ver) {
    return { edgeRunning: false, cdpPort: port, dxmTab: null, loggedIn: null, hint: `专用浏览器未打开（端口 ${port} 无响应）。请在「环境状态」中点击「打开」。` };
  }
  let pages = [];
  try { pages = await cdpPages(port); } catch (e) { return { edgeRunning: true, cdpPort: port, browser: ver.Browser, error: e.message, dxmTab: null, loggedIn: null }; }
  const dxm = orderTab(pages) || pages.find(p => DXM_HOST.test(hostOf(p.url)));
  const loggedIn = dxm ? isAppTab(dxm) : null;
  return {
    edgeRunning: true,
    cdpPort: port,
    browser: ver.Browser,
    dxmTab: dxm ? { url: dxm.url, title: dxm.title } : null,
    loggedIn,
    tabs: pages.map(p => ({ url: p.url, title: p.title })),
  };
}

export async function launchEdge(cfg, extraUrls = [], { platform = process.platform, spawnImpl = spawn } = {}) {
  const { edgePath, profileDir, cdpPort, startUrl } = cfg.dxm;
  const name = platform === 'darwin' ? macBrowserName(edgePath) : 'Microsoft Edge';
  if (!name) {
    throw Error('请将 Google Chrome 或 Microsoft Edge 安装到「应用程序」后再打开专用浏览器');
  }
  // On macOS, pass all three pages directly to the same browser instance. A slow
  // first-run or login redirect must not prevent Canva from getting an initial tab.
  const urls = [startUrl || 'https://www.dianxiaomi.com/web/order/paid'];
  if (platform === 'darwin') urls.push(...extraUrls);
  const child = spawnImpl(edgePath, [
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`,
    ...(platform === 'darwin' ? [] : ['--remote-allow-origins=*']),
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--no-first-run', '--no-default-browser-check', '--new-window', '--window-size=1440,900', ...urls,
  ], { detached: true, stdio: 'ignore', windowsHide: false });
  try { await once(child, 'spawn'); }
  catch (err) { throw Error(`专用 ${name} 启动失败，请检查安装路径及权限。` + err.message); }
  child.unref();
  return { launched: true, pid: child.pid };
}

// 只读快照：标题 / URL / 可见文本前 N 字，用来确认当前在哪个页面
export async function dxmSnapshot(cfg, maxChars = 3000) {
  const dxm = await dxmPage(cfg);
  const raw = await evaluateDxmPage(dxm, `JSON.stringify({url:location.href,title:document.title,text:document.body.innerText.slice(0,${maxChars|0})})`);
  return JSON.parse(raw);
}

// ---------- 按 Etsy 订单号在店小秘里查单（只读） ----------
// 在已登录的店小秘页面里，用页面自己的登录态调用「订单列表查询」接口 POST /api/package/list.json
// （和在订单页搜索框按「订单号」搜索是同一个接口）。只查询，不改任何数据；不读取/保存 cookie。
const LIST_BODY = 'pageNo=1&pageSize=50&shopId=-1&state=&platform=&isSearch=1&searchType=orderId&authId=-1&startTime=&endTime=&country=&orderField=order_create_time&isVoided=-1&isRemoved=-1&ruleId=-1&sysRule=&applyType=&applyStatus=&printJh=-1&printMd=-1&commitPlatform=&productStatus=&jhComment=-1&storageId=0&isOversea=-1&isFree=-1&isBatch=-1&history=&custom=-1&timeOut=0&refundStatus=0&buyerAccount=&forbiddenStatus=-1&forbiddenReason=0&behindTrack=-1&orderId=';

// 店小秘里订单状态码 -> 中文（常见值；未知的原样显示）
const STATES = new Map(Object.entries({ paid: '待审核', approved: '待处理', processed: '运单号申请', allocated: '待打单',
  allocated_has: '待打单', allocated_out: '待打单', allocated_exception: '待打单', shipped: '已交运', refound: '已退款', refunded: '已退款',
  voided: '已搁置', ignore: '已忽略', risk_control: '风控中', unpaid: '未付款', ordered: '未付款', finished: '已完成', finish: '已完成',
  virtualShipped: '虚拟发货成功', exception: '已异常' }));
export function packageStatus(pkg) {
  const code = String(pkg.isVoided) === '1' ? 'voided' : pkg.orderState;
  const main = STATES.get(code) || code || '未知状态';
  let sub = '';
  if (code === 'processed') {
    if (String(pkg.isOverseaWarehose) === '0') sub = '自营仓库';
    if (String(pkg.isOverseaWarehose) === '1') sub = '海外仓库';
  } else if (code === 'shipped') {
    if (pkg.commitPlatformStatus === 'fail') sub = '发货失败';
    if (pkg.commitPlatformStatus === 'success') sub = '发货成功';
  } else if (code === 'allocated_has') sub = '有货';
  else if (code === 'allocated_out') sub = '缺货';
  else if (code === 'allocated_exception') sub = '有异常';
  return { main, sub, label: sub ? `${main}-${sub}` : main };
}

// 整个函数在所选标签页内运行；只返回精确命中的订单字段。
// 导出仅为单测能在 Node 里用假 fetch 跑同一份投影代码（toString 后注入页面，不依赖模块作用域）。
export async function queryPackageList(origin, listBody, orderNo) {
  if (location.origin !== origin) throw new Error('店小秘标签页已切换');
  const body = new URLSearchParams(listBody);
  body.set('orderId', orderNo);
  const packages = [];
  const signal = AbortSignal.timeout(12000);
  const seenPages = new Set();
  for (let pageNo = 1; ; pageNo++) {
    body.set('pageNo', String(pageNo));
    const r = await fetch('/api/package/list.json', { method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'manual', body, signal });
    if (r.type === 'opaqueredirect' || r.status === 401 || r.status === 403) throw new Error('店小秘登录可能已过期，请在专用浏览器里重新登录');
    if (!r.ok) throw new Error(`店小秘查询返回 HTTP ${r.status}`);
    const j = await r.json().catch(() => { throw new Error('店小秘未返回 JSON，请确认登录状态'); });
    if (j?.code !== 0 && j?.code !== '0') throw new Error(`店小秘查询失败（${j?.msg || j?.code || '无状态码'}），请确认登录状态`);
    const list = j.data?.page?.list;
    if (!Array.isArray(list)) throw new Error('店小秘返回缺少订单列表');
    const matches = list.filter(p => String(p.orderId) === orderNo);
    packages.push(...matches.map(p => ({
      id: p.id, orderId: p.orderId, shopId: p.shopId, platform: p.platform, orderAmount: p.orderAmount, orderUnit: p.orderUnit,
      buyerName: p.buyerName, buyerAccount: p.buyerAccount, buyerCountry: p.buyerCountry, buyerSelectProvider: p.buyerSelectProvider,
      shipAmount: p.shipAmount, orderCreateTime: p.orderCreateTime, orderPayTime: p.orderPayTime, orderState: p.orderState,
      isOverseaWarehose: p.isOverseaWarehose, commitPlatformStatus: p.commitPlatformStatus,
      applyTrackNumStatus: p.applyTrackNumStatus,
      orderStatePlatform: p.orderStatePlatform, packageNumber: p.packageNumber, agentProviderName: p.agentProviderName,
      trackingNumber: p.trackingNumber, errorMsg: p.errorMsg, isVoided: p.isVoided, isRemoved: p.isRemoved,
      addr: p.dxmPackageAddr ? { name: p.dxmPackageAddr.contactPerson, line1: p.dxmPackageAddr.detailAddress, line2: p.dxmPackageAddr.address2,
        city: p.dxmPackageAddr.city, state: p.dxmPackageAddr.province, zip: p.dxmPackageAddr.zip, country: p.dxmPackageAddr.countryEn,
        countryCode: p.dxmPackageAddr.country, email: p.dxmPackageAddr.email, phone: p.dxmPackageAddr.phoneNumber || '', mobile: p.dxmPackageAddr.mobile || '' } : null,
      note: [p.commentStr, p.jhComment, p.ebayOrderMessage,
        ...(Array.isArray(p.messageList) ? p.messageList.map(m => typeof m === 'string' ? m : (m?.content || m?.message || '')) : []),
        ...(Array.isArray(p.commentList) ? p.commentList.map(c => typeof c === 'string' ? c : (c?.content || c?.comment || '')) : []),
        ...(Array.isArray(p.msgCommentList) ? p.msgCommentList.map(c => typeof c === 'string' ? c : (c?.content || c?.comment || '')) : [])
      ].map(s => String(s ?? '').trim()).filter(Boolean).join(' / '),
      products: (p.productList || []).map(x => ({ name: x.productName, sku: x.productDisplaySku || x.productSubSku, quantity: x.quantity,
        img: x.productImg, url: x.productUrl || x.productSnapUrl || '',
        attrs: (x.attrList || []).map(a => ({ label: a.pName, value: a.pValue })) }))
    })));
    if (list.length < Number(body.get('pageSize'))) return packages;
    const pageKey = JSON.stringify(list.map(p => p.id));
    if (seenPages.has(pageKey)) throw new Error('店小秘返回重复的列表页，未能取得完整包裹列表');
    seenPages.add(pageKey);
  }
}

export async function dxmSearch(cfg, orderNo) {
  orderNo = String(orderNo || '').trim();
  if (!/^\d{5,}$/.test(orderNo)) throw Object.assign(new Error('订单号格式不对'), { code: 'BAD_ORDER_NO' });
  const tab = await dxmOrderPage(cfg);
  const origin = new URL(tab.url).origin;
  const expr = `(${queryPackageList.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(LIST_BODY)}, ${JSON.stringify(orderNo)})`;
  let packages;
  try {
    packages = (await evaluateDxmPage(tab, expr, 15000)).map(decodeDeep);
  } catch (error) {
    throw Object.assign(new Error(`店小秘查单失败：${error.message}`), { code: 'DXM_API' });
  }
  return {
    orderNo, found: packages.length > 0, packageCount: packages.length, searchedAt: new Date().toISOString(),
    packages: packages.map(p => {
      const dxmStatus = packageStatus(p);
      return { ...p, dxmStatus, orderStateCn: dxmStatus.label, createdText: fmtTime(p.orderCreateTime) };
    }),
  };
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n <= 0x10ffff ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}
function decodeDeep(v) {
  if (typeof v === 'string') return decodeEntities(v);
  if (Array.isArray(v)) return v.map(decodeDeep);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeDeep(x)]));
  return v;
}

// ---------- 两边逐字段对比 ----------
// 仅核对 ADS 展示的值。match 为 true 表示对应，false 表示缺失或内容不同，null 表示无法判断。
const TZ = 'Asia/Manila'; // ADS 环境（菲律宾 IP、fil 语言）里 Etsy 按 UTC+8 显示日期
function fmtTime(ms, tz = TZ) {
  if (!ms) return '';
  return new Date(ms).toLocaleString('en-US', { timeZone: tz, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) + ' (UTC+8)';
}
function etsyDate(text) {
  const value = tidy(text).replace(/^ordered\s+/i, '');
  if (!/\b\d{4}\b/.test(value)) return '';
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value);
  const date = new Date(iso ? `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}T12:00:00Z` : `${value} 12:00 UTC`);
  return Number.isNaN(+date) ? '' : date.toISOString().slice(0, 10);
}
function dxmDate(value) {
  if (blank(value)) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return value;
  const numeric = /^\d{10}(?:\d{3})?$/.test(String(value));
  const date = new Date(numeric ? Number(value) * (String(value).length === 10 ? 1000 : 1) : value);
  return Number.isNaN(+date) ? '' : date.toLocaleDateString('en-CA', { timeZone: TZ, year:'numeric', month:'2-digit', day:'2-digit' });
}
const blank = value => value == null || String(value).trim() === '';
const tidy = value => String(value ?? '').normalize('NFKC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[‐‑‒–—]/g, '-').replace(/\s+/g, ' ').trim();
const identifier = value => tidy(value).toLowerCase();
// 文字中的分隔标点忽略；邮箱、编号和数字的内部符号可以改变内容。
const norm = value => identifier(value).replace(/'(?=\p{L})/gu, '').replace(/(?<!\d)[.,-]|[.,-](?!\d)|[\s:;，。]+/gu, ' ').replace(/\s+/g, ' ').trim();
const attrValue = (label, value) => /personalization|engraving|\b(?:name|text)\b/i.test(label) ? identifier(value) : norm(value);
const shown = (expected, same) => blank(expected) || same;

const countryNames = ['en', 'zh'].map(locale => new Intl.DisplayNames(locale, { type:'region', fallback:'none' }));
const countryAliases = new Map([['uk','GB'], ['u k','GB'], ['usa','US'], ['u s a','US'], ['u s','US']]);
function countryForms(value) {
  const name = norm(value);
  const code = countryAliases.get(name) || (/^[a-z]{2}$/.test(name) && name.toUpperCase());
  return code ? [name, code.toLowerCase(), ...countryNames.map(names => norm(names.of(code))).filter(Boolean)] : [name];
}
function sameCountry(expected, address) {
  const actual = new Set([address.country, address.countryCode].filter(v => !blank(v)).flatMap(countryForms));
  return countryForms(expected).some(value => actual.has(value));
}
function groupProducts(products) {
  const groups = new Map();
  for (const product of products) {
    const attrs = product.attrs || [];
    const options = attrs.map(a => JSON.stringify([norm(a.label), attrValue(a.label, a.value)])).sort();
    const key = JSON.stringify([norm(product.name), identifier(product.sku), options]);
    const existing = groups.get(key);
    if (!existing) groups.set(key, { ...product, attrs, lines: 1 });
    else {
      existing.lines++;
      existing.quantity = blank(existing.quantity) || blank(product.quantity) ? null : Number(existing.quantity) + Number(product.quantity);
    }
  }
  return [...groups.values()];
}

function pairProducts(etsyItems, packages) {
  const etsy = groupProducts(etsyItems.map(it => ({ name: it.title, sku: it.sku, quantity: it.quantity,
    attrs: (it.props || []).filter(p => !blank(p.value) && !/^(Quantity|SKU)$/i.test(p.label)) })));
  const dxm = groupProducts(packages.flatMap(p => p.products || []));
  const remaining = new Set(dxm);
  const matches = new Map();
  const sameSku = (a, b) => !blank(a.sku) && identifier(a.sku) === identifier(b.sku);
  const sameName = (a, b) => !blank(a.name) && norm(a.name) === norm(b.name);
  // 先配对 ADS 能识别的款式；店小秘额外属性不妨碍同款跨包裹合计。
  const specificity = p => Number(!blank(p.name)) + Number(!blank(p.sku)) + p.attrs.length;
  for (const item of [...etsy].sort((a,b) => specificity(b) - specificity(a))) {
    const matching = [...remaining].filter(d => shown(item.sku, sameSku(item,d)) && shown(item.name, sameName(item,d)) &&
      item.attrs.every(p => d.attrs.some(a => norm(p.label) === norm(a.label) && attrValue(p.label,p.value) === attrValue(p.label,a.value))));
    if (!matching.length) continue;
    const quantity = matching.every(d => !blank(d.quantity)) ? matching.reduce((sum,d) => sum + Number(d.quantity), 0) : null;
    matches.set(item, { ...matching[0], quantity, lines:matching.reduce((sum,d) => sum + d.lines, 0) });
    for (const d of matching) remaining.delete(d);
  }
  // 有实质差异时仍配对同款，便于在对应字段给出原值。
  for (const rule of [(a, b) => sameSku(a, b) && sameName(a, b), sameSku, sameName]) {
    for (const item of etsy) {
      if (matches.has(item)) continue;
      const match = [...remaining].find(d => rule(item, d));
      if (match) { matches.set(item, match); remaining.delete(match); }
    }
  }
  return { etsy, matches, unmatched:[...remaining] };
}

function money(value, fractionDigits) {
  if (typeof value === 'number') return value;
  const parts = tidy(value).match(/[-+]?\d[\d.,\s]*/g);
  if (parts?.length !== 1) return NaN;
  let number = parts[0].replace(/\s/g, '');
  const separator = Math.max(number.lastIndexOf(','), number.lastIndexOf('.'));
  if (separator >= 0) {
    const grouped = /^[-+]?[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/.test(number);
    const hasDecimal = !(grouped && (fractionDigits !== 3 || /[.,].*[.,]/.test(number)));
    number = hasDecimal ? number.slice(0, separator).replace(/[.,]/g, '') + '.' + number.slice(separator + 1) : number.replace(/[.,]/g, '');
  }
  return Number(number);
}
const currencyPrefixes = new Map([['US$', 'USD'], ['CA$', 'CAD'], ['AU$', 'AUD'], ['NZ$', 'NZD'], ['HK$', 'HKD']]);
function sameMoney(expected, amount, unit) {
  const text = tidy(expected).toUpperCase();
  const code = tidy(unit).toUpperCase();
  const explicit = text.match(/[A-Z]{3}/)?.[0] || [...currencyPrefixes].find(([prefix]) => text.includes(prefix))?.[1];
  if (explicit && explicit !== code) return false;
  const currency = /^[A-Z]{3}$/.test(code) ? new Intl.NumberFormat('en', {style:'currency', currency:code, currencyDisplay:'narrowSymbol'}) : null;
  const symbol = text.match(/\p{Sc}/u)?.[0];
  if (symbol && !currency?.formatToParts(0).some(part => part.type === 'currency' && part.value.includes(symbol))) return false;
  const digits = currency?.resolvedOptions().maximumFractionDigits ?? 2;
  const actual = /^[-+]?\d+(?:\.\d+)?$/.test(tidy(amount)) ? Number(amount) : money(amount, digits);
  return money(expected, digits) === actual;
}

export function compareOrders(etsy, dxm) {
  const rows = [];
  const add = (field, e, d, match, note = '') => {
    if (blank(e)) return;
    if (blank(d)) { match = false; note = '店小秘缺少 ADS 显示的值'; }
    rows.push({ field, etsy: e, dxm: d ?? '', match, note });
  };
  const pkg = dxm.packages[0];
  const a = etsy.address || {};
  const da = pkg.addr || {};
  const orderNumber = value => tidy(value).replace(/^#\s*/, '');
  add('订单号 Order #', etsy.orderId, pkg.orderId, orderNumber(etsy.orderId) === orderNumber(pkg.orderId));
  add('金额 Total', etsy.total, [pkg.orderAmount, pkg.orderUnit].filter(x => !blank(x)).join(' '), sameMoney(etsy.total, pkg.orderAmount, pkg.orderUnit));
  const ordered = etsyDate(etsy.orderedText);
  add('下单日期 Ordered', etsy.orderedText, pkg.createdText || pkg.orderCreateTime, ordered ? ordered === dxmDate(pkg.orderCreateTime) : null,
    ordered ? '按 ADS 页面时区 UTC+8 比较下单日期' : '无法解析 ADS 显示的日期');
  const { method, cost } = etsy.shipping || {};
  const joinFields = values => values.filter(v => !blank(v)).join(' ');
  add('运送方式 Shipping', joinFields([method,cost]), joinFields([pkg.buyerSelectProvider, pkg.shipAmount, blank(pkg.shipAmount) ? '' : pkg.orderUnit]),
    shown(method, norm(method) === norm(pkg.buyerSelectProvider)) && shown(cost, sameMoney(cost, pkg.shipAmount, pkg.orderUnit)));
  const emails = dxm.packages.map(p => p.addr?.email).filter(v => !blank(v));
  const email = emails.find(v => identifier(v) === identifier(etsy.buyer?.email)) ?? emails[0];
  add('买家邮箱 Email', etsy.buyer?.email, email, identifier(etsy.buyer?.email) === identifier(email));
  add('收件人 Ship to', a.name, da.name, norm(a.name) === norm(da.name));
  const street = addr => [addr.line1, addr.line2].filter(v => !blank(v)).join(', ');
  const sameStreet = norm(street(a)) === norm(street(da)) || (shown(a.line1, norm(a.line1) === norm(da.line1)) && shown(a.line2, norm(a.line2) === norm(da.line2)));
  add('地址 Address', street(a), street(da), sameStreet);
  const locality = addr => joinFields([addr.city, addr.state, addr.zip]);
  const zip = value => identifier(value).replace(/[\s-]/g, '');
  const sameLocality = shown(a.city, norm(a.city) === norm(da.city)) && shown(a.state, norm(a.state) === norm(da.state)) && shown(a.zip, zip(a.zip) === zip(da.zip));
  add('城市/州/邮编', locality(a), locality(da), sameLocality);
  add('国家 Country', a.country, da.country || da.countryCode, sameCountry(a.country, da));
  // 商品：所有包裹里的商品合并，按 SKU + 定制内容配对
  const { etsy: products, matches } = pairProducts(etsy.items || [], dxm.packages);
  products.forEach((it, idx) => {
    const n = idx + 1;
    const d = matches.get(it);
    add(`商品${n} 标题`, it.name, d?.name, !!d && norm(it.name) === norm(d.name));
    add(`商品${n} SKU`, it.sku, d?.sku, !!d && identifier(it.sku) === identifier(d.sku));
    add(`商品${n} 数量 Quantity`, it.quantity, d?.quantity, !!d && !blank(d.quantity) && Number(it.quantity) === Number(d.quantity),
      it.lines > 1 || d?.lines > 1 ? '同标题、SKU 和定制属性的商品已合计数量' : '');
    const attrs = [...(d?.attrs || [])];
    for (const p of it.attrs) {
      const sameLabel = a => norm(a.label) === norm(p.label);
      const sameValue = a => attrValue(p.label, a.value) === attrValue(p.label, p.value);
      let k = attrs.findIndex(a => sameLabel(a) && sameValue(a));
      if (k < 0) k = attrs.findIndex(sameLabel);
      const v = k < 0 ? null : attrs.splice(k, 1)[0];
      add(`商品${n} ${p.label}`, p.value, v?.value, !!v && sameValue(v));
    }
  });
  return { allMatch: rows.every(r => r.match !== false), mismatchCount: rows.filter(r => r.match === false).length, uncheckedCount: rows.filter(r => r.match === null).length, rows };
}

export function preShipCompare(etsy, dxm) {
  if (!etsy) return { allMatch: false, matched: [], mismatches: [{ field: 'ADS 订单', etsy: '未在已打开的 Etsy 订单页中找到', dxm: dxm?.packages?.[0]?.orderId || '存在' }] };
  if (!dxm?.packages?.length) return { allMatch: false, matched: [], mismatches: [{ field: '店小秘订单', etsy: etsy.orderId, dxm: '未查到' }] };
  const a = etsy.address || {};
  const matched = [], mismatches = [];
  const check = (field, ok, eVal, dVal) => {
    if (ok) matched.push(field);
    else mismatches.push({ field, etsy: blank(eVal) ? '空' : String(eVal), dxm: blank(dVal) ? '空' : String(dVal) });
  };
  const joinFields = values => values.filter(v => !blank(v)).join(', ');
  const street = address => joinFields([address.line1,address.line2]);
  const locality = address => joinFields([street(address),address.city,address.state]);
  const zipNorm = v => identifier(v).replace(/[\s-]/g, '');
  const digits = v => String(v || '').replace(/\D/g, '');
  for (const [i,pkg] of dxm.packages.entries()) {
    const da=pkg.addr||{};
    const prefix=dxm.packages.length>1?`包裹 ${i+1} `:'';
    check(prefix+'收件人姓名', !blank(a.name)&&norm(a.name)===norm(da.name),a.name,da.name);
    check(prefix+'地址', !blank(street(a))&&norm(street(a))===norm(street(da))&&norm(a.city)===norm(da.city)&&norm(a.state)===norm(da.state),locality(a),locality(da));
    check(prefix+'国家/邮编', !blank(a.country)&&sameCountry(a.country,da)&&zipNorm(a.zip)===zipNorm(da.zip),joinFields([a.country,a.zip]),joinFields([da.country||da.countryCode,da.zip]));
    const phones=[da.phone,da.mobile].filter(v=>!blank(v));
    if(blank(a.phone)&&!phones.length)matched.push(prefix+'电话（均无）');
    else check(prefix+'电话',!!digits(a.phone)&&phones.some(p=>digits(p)===digits(a.phone)),a.phone,phones.join(' / '));
  }
  // 5. 商品 SKU/数量 & 6. 个性化文字 / Font / Design
  const { etsy: products, matches, unmatched } = pairProducts(etsy.items || [], dxm.packages);
  let skuQtyOk = products.length > 0 && !unmatched.length;
  const eSkuQty = [], dSkuQty = [];
  let customOk = true;
  const eCustom = [], dCustom = [];
  const customRe = /personalization|font|design|text|engraving/i;
  for (const it of products) {
    const d = matches.get(it);
    eSkuQty.push(`${it.sku || it.name}×${it.quantity ?? '?'}`);
    dSkuQty.push(d ? `${d.sku || d.name}×${d.quantity ?? '?'}` : '缺失');
    if (!d || !shown(it.sku, identifier(it.sku) === identifier(d.sku)) || blank(d.quantity) || Number(it.quantity) !== Number(d.quantity)) skuQtyOk = false;
    const dAttrs = [...(d?.attrs || [])];
    for (const p of (it.attrs || []).filter(x => customRe.test(x.label))) {
      const sameLabel = x => norm(x.label) === norm(p.label);
      const sameValue = x => String(x.value??'').replace(/\r\n/g,'\n').trim() === String(p.value??'').replace(/\r\n/g,'\n').trim();
      let k = dAttrs.findIndex(x => sameLabel(x) && sameValue(x));
      if (k < 0) k = dAttrs.findIndex(sameLabel);
      const v = k < 0 ? null : dAttrs.splice(k, 1)[0];
      eCustom.push(`${p.label}: ${p.value}`);
      dCustom.push(v ? `${v.label}: ${v.value}` : `${p.label}: 空`);
      if (!v || !sameValue(v)) customOk = false;
    }
    for(const extra of dAttrs.filter(x=>customRe.test(x.label))){customOk=false;dCustom.push(`${extra.label}: ${extra.value}`);}
  }
  for(const extra of unmatched){dSkuQty.push(`${extra.sku||extra.name}×${extra.quantity??'?'}`);}
  check('商品 SKU/数量', skuQtyOk, eSkuQty.join('；'), dSkuQty.join('；'));
  if (eCustom.length || dCustom.length) check('个性化文字/Font/Design', customOk, eCustom.join(' / '), dCustom.join(' / '));
  // 7. 备注
  const eNote = tidy(etsy.note || '');
  const dNote = tidy(dxm.packages.map(p => p.note || '').filter(Boolean).join(' / '));
  if (!eNote && !dNote) matched.push('备注（均无）');
  else check('备注', norm(eNote) === norm(dNote), eNote, dNote);
  return { allMatch: mismatches.length === 0, matched, mismatches };
}

export function formatPreShipSummary(orderId, check) {
  const matchedText = check?.matched?.length ? check.matched.join('、') : '无';
  const mismatchText = check?.mismatches?.length
    ? check.mismatches.map(m => `${m.field}（ADS: ${m.etsy} ｜ 店小秘: ${m.dxm}）`).join('；')
    : '无';
  return `#${orderId} 申请前核对（ADS vs 店小秘）：\n- 一致项：${matchedText}\n- 不一致项：${mismatchText}`;
}
