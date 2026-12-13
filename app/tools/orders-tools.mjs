import path from 'node:path';
import { createHash } from 'node:crypto';
import { defaultEdgePath, defaultEdgeProfileDir } from '../../lib/config.mjs';
import { dedicatedPort } from '../../lib/dedicated-port.mjs';
import { readDxmOrderDetail, readDxmShop } from '../../lib/dxm-shop.mjs';
import { dxmStatus, decodeEntities, packageStatus, compareOrders } from '../../lib/dxm.mjs';
import { discoverEnvs } from '../../lib/ads.mjs';
import { etsyListingId, hasArtworkInscription } from '../../lib/order-artwork.mjs';
import { browserStatus as readBrowserStatus, browserOpen as openBrowser } from '../../lib/browser.mjs';
import { orderStates, stateDefinition } from './order-states.mjs';
import { findCachedShop, listCachedShops } from '../shops/cache.mjs';

let shopCacheDir;
export function configureOrderCache(dir) { shopCacheDir = dir; }

export function cachedShop(envId) {
  if (envId !== undefined && (typeof envId !== 'string' || !envId.trim())) throw Error('请选择有效的 AdsPower 环境');
  if (!envId) {
    const { shops } = listCachedShops({dir:shopCacheDir});
    if (shops.length > 1) throw Error('已导入多个店铺，请先选择店铺');
    envId = shops[0]?.envId;
  }
  return envId ? findCachedShop({dir:shopCacheDir, envId}).shop : null;
}

// 使用专用浏览器默认配置，桌面工具无需打开可能包含 ADS API Key 的工作台 config.json。
const cfg = { dxm: { get cdpPort() { return dedicatedPort; }, autoPort: process.platform === 'darwin',
  get edgePath() { return defaultEdgePath(); },
  get profileDir() { return defaultEdgeProfileDir(process.platform, process.env, this.edgePath); },
  startUrl: 'https://www.dianxiaomi.com/web/order/paid' } };
const id = { type: 'string', description: '订单号，或列表返回的本地订单引用' };
const env = { type: 'string', description: '可选，ads_list_envs 返回的环境 ID' };
const define = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } });
export const definitions = [
  define('ads_list_envs', '列出本地已导入的 Etsy 店铺、环境 ID 和快照时间。'),
  define('etsy_list_orders', '读取所选店铺的本地 Etsy 订单快照。请注明 fetchedAt 快照时间。actualCount 是总单数，orders 是本批真实单号，nextOffset 为 null 表示已列完。', {
    envId: env,
    offset: { type: 'integer', minimum: 0, description: '从第几笔开始，第一笔为 0。续读时传上次的 nextOffset。' },
    limit: { type: 'integer', minimum: 1, maximum: 50, description: '本次提供给模型的订单条数，默认 50。' },
  }),
  define('etsy_get_order', '从本地 Etsy 快照读取所选店铺的订单详情并注明快照时间。', { envId: env, orderId: id }, ['orderId']),
  define('dxm_status', '检查专用浏览器和店小秘登录状态。'),
  define('dxm_search_order', '在所选店铺的实时店小秘列表中查询指定订单及包裹明细。', { envId: env, orderId: id }, ['orderId']),
  define('dxm_order_states', `一次查询一批订单的店小秘状态。返回待审核、待处理、仓库三组及店小秘原始状态。${stateDefinition} 省略 orderIds 时，查询所选店铺的实时店小秘列表。`, {
    envId: env,
    orderIds: { type: 'array', items: id, description: '仅在用户指定订单时传订单号或本地订单引用' },
    onlyUnprocessed: { type: 'boolean', description: '用户只问没完成、未处理或没交运时传 true，按待审核和待处理两组返回符合的订单' },
  }),
  define('compare_order', '以本地 Etsy 订单快照为准并注明快照时间，核对其在店小秘中是否存在且内容正确。仅格式不同算一致。省略订单号时核对第一单。', { envId: env, orderId: id }),
];
let tail = Promise.resolve();
export function serial(fn) { const run = tail.then(fn); tail = run.catch(() => {}); return run; }
export const missingEtsyOrder = '本地没有该订单的 Etsy 快照，请打开这家店的 ADS 环境后刷新店铺';

// 缺单时自动补抓：重新读取该店铺的 Etsy 订单并更新本地缓存，再查一次。
// 默认实现走 app/shops 的 importOrRefresh（与界面「刷新店铺」同一路径）；ADS 没开时 importOrRefresh 返回
// ok:false，这里静默退回原错误。测试可用 configureOrderRefresh 注入假实现。
const AUTO_REFRESH_COOLDOWN_MS = 15_000;
const lastAutoRefreshAt = new Map();
let refreshSnapshotImpl = null;

export function configureOrderRefresh(fn) {
  refreshSnapshotImpl = typeof fn === 'function' ? fn : null;
}

async function defaultRefreshSnapshot(envId) {
  const last = lastAutoRefreshAt.get(envId) || 0;
  if (Date.now() - last < AUTO_REFRESH_COOLDOWN_MS) return null;
  lastAutoRefreshAt.set(envId, Date.now());
  try {
    const { importOrRefresh } = await import('../shops/index.mjs');
    // 补抓只需要订单快照；显示名已有缓存，跳过店小秘目录查询，避免额外连接浏览器或开标签。
    const result = await importOrRefresh({
      dir: shopCacheDir, envId, refresh: true,
      deps: { readShopNames: async () => ({ byEtsyName: new Map() }) },
    });
    if (!result?.ok) return null;
  } catch { return null; }
  try { return await etsyOrders(envId); } catch { return null; }
}

async function refreshedSnapshot(envId, signal) {
  if (!envId) return null;
  signal?.throwIfAborted();
  try {
    const snapshot = await (refreshSnapshotImpl || defaultRefreshSnapshot)(envId, signal);
    signal?.throwIfAborted();
    return snapshot && Array.isArray(snapshot.orders) ? snapshot : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

function snapshotExpectedCount(snapshot) {
  const reported = typeof snapshot?.reportedCount === 'number' && Number.isSafeInteger(snapshot.reportedCount) && snapshot.reportedCount >= 0
    ? snapshot.reportedCount : null;
  const pages = Array.isArray(snapshot?.pages) ? snapshot.pages : [];
  const counts = pages
    .map(p => (typeof p?.displayedCount === 'number' && Number.isSafeInteger(p.displayedCount) && p.displayedCount >= 0
      ? p.displayedCount
      : typeof p?.newDisplayedCount === 'number' && Number.isSafeInteger(p.newDisplayedCount) && p.newDisplayedCount >= 0
        ? p.newDisplayedCount : null))
    .filter(n => n !== null);
  const displayed = counts.length ? Math.max(...counts) : null;
  if (reported === null) return displayed;
  if (displayed === null) return reported;
  return Math.max(reported, displayed);
}

function isIncompleteSnapshot(entryOrSnapshot) {
  if (!entryOrSnapshot) return false;
  if (entryOrSnapshot.incomplete === true) return true;
  const snap = entryOrSnapshot.snapshot && typeof entryOrSnapshot.snapshot === 'object' ? entryOrSnapshot.snapshot : entryOrSnapshot;
  if (entryOrSnapshot.incomplete !== false && snap.complete === false) return true;
  const pages = Array.isArray(snap.pages) ? snap.pages : [];
  return pages.some(p => {
    const expected = typeof p?.displayedCount === 'number' ? p.displayedCount
      : typeof p?.newDisplayedCount === 'number' ? p.newDisplayedCount : null;
    const actual = typeof p?.orderCount === 'number' ? p.orderCount : null;
    return expected !== null && actual !== null && expected > actual;
  });
}

function incompleteSnapshotNotice(entryOrSnapshot) {
  if (!isIncompleteSnapshot(entryOrSnapshot)) return null;
  const snap = entryOrSnapshot.snapshot && typeof entryOrSnapshot.snapshot === 'object' ? entryOrSnapshot.snapshot : entryOrSnapshot;
  const expected = snapshotExpectedCount(snap);
  const read = typeof snap.readCount === 'number' ? snap.readCount
    : typeof snap.actualCount === 'number' ? snap.actualCount
    : Array.isArray(entryOrSnapshot.orders) ? entryOrSnapshot.orders.length : 0;
  if (expected !== null && read < expected) return `Etsy 订单只读到 ${read}/${expected} 单，请刷新`;
  if (expected !== null) return `Etsy 订单快照不完整（读到 ${read}/${expected} 单），请刷新`;
  return `Etsy 订单快照不完整（只读到 ${read} 单），请刷新`;
}

function orderInSnapshot(snapshot, orderId) {
  return orderId === undefined ? snapshot.orders[0] : snapshot.orders.find(row => row.orderId === orderId);
}

async function orderWithAutoRefresh(snapshot, orderId, signal, discoverAds) {
  const order = orderInSnapshot(snapshot, orderId);
  if (order) return { order, snapshot };
  const envs = discoverAds ? await discoverAds() : null;
  signal?.throwIfAborted();
  const canRefresh = !discoverAds || envs?.some(env => env.envId === snapshot.envId);
  const refreshed = canRefresh ? await refreshedSnapshot(snapshot.envId, signal) : null;
  const freshOrder = refreshed ? orderInSnapshot(refreshed, orderId) : null;
  if (freshOrder) return { order: freshOrder, snapshot: refreshed };
  const notice = incompleteSnapshotNotice(refreshed || snapshot);
  throw Error(notice ? `${notice}（本地没有该订单的 Etsy 快照）` : missingEtsyOrder);
}

function importedShop(envId) {
  const shop = cachedShop(envId);
  if (!shop?.envId || !shop.shopName?.trim()) throw Error('本地未找到店铺身份，请先检测并导入对应的 AdsPower 店铺');
  return shop;
}

export async function etsyOrders(envId, signal) {
  signal?.throwIfAborted();
  const shop = importedShop(envId);
  if (!Array.isArray(shop.orders)) throw Error(missingEtsyOrder);
  const snapshot = shop.snapshot || {};
  const pages = snapshot.pages || [];
  return { ...snapshot, source:'shop-cache', envId:shop.envId, shopName:shop.shopName, fetchedAt:shop.fetchedAt ?? snapshot.fetchedAt,
    pages, pageCount:snapshot.pageCount ?? pages.length, actualCount:shop.orders.length,
    readCount:snapshot.readCount ?? shop.orders.length,
    complete:snapshot.complete === true, incomplete:isIncompleteSnapshot(shop), warnings:snapshot.warnings || [], orders:shop.orders };
}
export async function etsyOrder(envId, orderId, signal, { discoverAds } = {}) {
  const snapshot = await etsyOrders(envId, signal);
  const found = await orderWithAutoRefresh(snapshot, orderId, signal, discoverAds);
  return {order:found.order, source:found.snapshot.source, fetchedAt:found.snapshot.fetchedAt};
}

async function statusDxm() { const s = await dxmStatus(cfg); return { edgeRunning: s.edgeRunning, loggedIn: s.loggedIn, url: s.dxmTab?.url || '', detail: s.error || s.hint || '' }; }
export function macAdsStatus(shops, openEnvs) {
  const open = new Set(openEnvs.map(e => e.envId));
  const imported = shops.filter(s => open.has(s.envId)).length;
  const detail = !open.size ? '没有检测到已打开的店铺环境，请在 AdsPower 中打开店铺'
    : imported ? `检测到 ${open.size} 个环境，其中 ${imported} 个已导入`
    : `检测到 ${open.size} 个环境，请点击「导入店铺」`;
  return { source:'ads-processes', ok:open.size > 0, detail };
}

export async function getStatus() {
  const currentBrowser = cfg.dxm.autoPort ? browserStatus().catch(() => ({
    edge:{running:false}, dxm:{tab:false,loggedIn:null},
  })) : null;
  let ads;
  try {
    const { shops, warnings } = listCachedShops({dir:shopCacheDir});
    const envs = shops.map(({envId, shopName, kernel}) => ({envId, shopName, kernel}));
    ads = {source:'shop-cache', ok:envs.length > 0, envs,
      detail:warnings[0] || (envs.length ? `已缓存 ${envs.length} 家店铺` : '尚未导入店铺，请点击检测环境')};
    if (process.platform === 'darwin') ads = {...ads, ...macAdsStatus(envs, await discoverEnvs())};
  } catch (error) { ads = {source:'shop-cache', ok:false, envs:[], detail:error.message}; }
  const browser = await currentBrowser;
  if (browser) return { ads, dxm:{edgeRunning:browser.edge.running, loggedIn:browser.dxm.loggedIn,
    detail:browser.dxm.tab ? '' : browser.edge.running ? '请补齐店小秘页面' : '请打开专用浏览器'} };
  return { ads, dxm:await statusDxm() };
}
async function findShopPackages(shop, orderId) {
  try { return await readDxmOrderDetail(cfg, shop.shopName, orderId, { envId: shop.envId }); }
  catch (error) {
    if (error.message === '所选店铺中未找到这笔订单，请刷新订单列表') return {packages:[]};
    throw error;
  }
}

const packageFields = ['id','orderId','shopId','platform','orderAmount','orderUnit','buyerName','buyerAccount','buyerCountry','buyerSelectProvider','shipAmount','orderCreateTime','orderPayTime','orderState','isOverseaWarehose','commitPlatformStatus','orderStatePlatform','packageNumber','agentProviderName','trackingNumber','errorMsg','isVoided','isRemoved'];
const decode = value => typeof value === 'string' ? decodeEntities(value) : value;

function packageNote(raw) {
  const messages = [raw?.messageList, raw?.commentList, raw?.msgCommentList]
    .filter(Array.isArray).flat()
    .map(m => typeof m === 'string' ? m : m?.content || m?.message);
  return [raw?.commentStr, raw?.jhComment, raw?.ebayOrderMessage, ...messages]
    .map(s => String(decode(s) ?? '').trim())
    .filter(Boolean)
    .join(' / ');
}

export function orderToolPackage(raw) {
  const fields = Object.fromEntries(packageFields.map(key => [key, decode(raw[key])]));
  const address = raw.dxmPackageAddr;
  const addr = address ? {
    name:decode(address.contactPerson), line1:decode(address.detailAddress), line2:decode(address.address2),
    city:decode(address.city), state:decode(address.province), zip:decode(address.zip), country:decode(address.countryEn),
    countryCode:address.country, email:decode(address.email), phone:address.phoneNumber || '', mobile:address.mobile || '',
  } : null;
  const products = (raw.productList || []).map(p => ({name:decode(p.productName), sku:decode(p.productDisplaySku || p.productSubSku), quantity:p.quantity,
    img:decode(p.productImg), attrs:(p.attrList || []).map(a => ({label:decode(a.pName), value:decode(a.pValue)}))}));
  const note = packageNote(raw);
  const dxmStatus = raw.dxmStatus || packageStatus(raw);
  const createdText = raw.orderCreateTime ? new Date(raw.orderCreateTime).toLocaleString('en-US', {timeZone:'Asia/Manila', year:'numeric', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false}) + ' (UTC+8)' : '';
  return {...fields, addr, products, note, dxmStatus, orderStateCn:dxmStatus.label, createdText};
}

export function dxmOrderFromDetail(detail, packages) {
  const rawPackages = Array.isArray(packages) ? packages
    : Array.isArray(detail?.packages)
      ? detail.packages.filter(p => String(p?.isVoided) !== '1' && String(p?.isRemoved) !== '1')
      : [];
  const orderId = String(detail?.orderId || rawPackages[0]?.orderId || '').trim();
  const note = [...new Set(rawPackages.map(packageNote).filter(Boolean))].join(' / ');
  const items = rawPackages.flatMap(pkg => (pkg?.productList || []).map(p => {
    const props = (p.attrList || []).map(a => ({
      label: String(decode(a?.pName) ?? '').trim(),
      value: String(decode(a?.pValue) ?? '').trim(),
    })).filter(a => a.label || a.value);
    const personalization = props.find(a => /^personalization\s*[:：]?$/i.test(a.label) && a.value)?.value || '';
    const listingId = etsyListingId(p.productUrl, p.productSnapUrl);
    const txId = p.transactionId || p.eBayTransactionId;
    const rawQuantity = p.quantity;
    const qty = typeof rawQuantity === 'string' && /^\d+$/.test(rawQuantity.trim()) ? Number(rawQuantity) : rawQuantity;
    const sku = String(decode(p.productDisplaySku || p.productSubSku) ?? '').trim();
    return {
      ...(txId ? { transactionId: String(txId) } : {}),
      ...(listingId ? { listingId } : {}),
      title: String(decode(p.productName) ?? '').trim(),
      sku,
      quantity: Number.isSafeInteger(qty) && qty > 0 ? qty : null,
      image: String(decode(p.productImg) ?? '').trim(),
      props,
      personalization,
    };
  }));
  return { orderId, note, items };
}

function normalizeEtsyForArtworkCompare(etsy) {
  const items = (etsy?.items || []).map(it => {
    const props = Array.isArray(it.props) ? [...it.props] : [];
    const hasPers = props.some(p => /^personalization$/i.test(String(p?.label || '').trim()) && String(p?.value ?? '').trim() !== '');
    if (!hasPers && it.personalization != null && String(it.personalization).trim() !== '') {
      props.push({ label: 'Personalization', value: it.personalization });
    }
    return { ...it, props };
  });
  return { ...etsy, items };
}

export function compareArtworkOrder(etsy, packages) {
  const pkgs = Array.isArray(packages) ? packages : [];
  if (!etsy || !pkgs.length) return { allMatch: true, mismatches: [], notice: '' };
  const compare = compareOrders(normalizeEtsyForArtworkCompare(etsy), { packages: pkgs.map(orderToolPackage) });
  const mismatches = compare.rows.filter(r => r.match === false && r.field.startsWith('商品'));
  if (!mismatches.length) return { allMatch: true, mismatches: [], notice: '' };
  const detailText = mismatches
    .map(r => `${r.field}（Etsy：${r.etsy || '空'}，店小秘：${r.dxm || '空'}）`)
    .join('；');
  return {
    allMatch: false,
    mismatches,
    notice: `注意：Etsy 与店小秘订单数据不一致，已以 Etsy 为准（${detailText}）。`,
  };
}

function artworkMissingFields(items) {
  if (!items.length) return ['商品明细'];
  return items.flatMap((item, index) => [
    !item.sku && 'SKU',
    !item.listingId && 'Etsy 商品链接',
    item.quantity === null && '数量',
    !hasArtworkInscription(item.props) && '刻字定制文字',
  ].filter(Boolean).map(field => `商品 ${index + 1} ${field}`));
}

export async function resolveArtworkOrder(
  { envId, orderId, detail: existingDetail, packages: existingPackages, selectPackages,
    readEtsy = etsyOrder, readDxm = getOrderDetail, discoverAds = discoverEnvs } = {},
  signal,
) {
  signal?.throwIfAborted();
  let etsyRes = null;
  let etsyErr = null;
  try {
    etsyRes = await readEtsy(envId, orderId, signal, { discoverAds });
  } catch (error) {
    signal?.throwIfAborted();
    etsyErr = error;
  }
  let detail = existingDetail || null;
  if (!detail) {
    try {
      detail = await readDxm({ envId, orderId });
    } catch (dxmErr) {
      signal?.throwIfAborted();
      if (!etsyErr || dxmErr.message === etsyErr.message) throw dxmErr;
      if (/未找到这笔订单/.test(dxmErr.message)) {
        throw Error(`Etsy 快照和店小秘中都未找到订单 #${orderId}（${etsyErr.message}；店小秘：${dxmErr.message}）`);
      }
      throw Error(`Etsy 快照未找到订单 #${orderId}，且读取店小秘订单失败（${dxmErr.message}）；请打开 ADS 刷新店铺或在专用浏览器登录店小秘后重试`);
    }
  }
  const packages = existingPackages ?? (selectPackages ? selectPackages(detail) : detail.packages || []);
  if (etsyRes?.order) {
    const cmp = compareArtworkOrder(etsyRes.order, packages);
    return {
      order: etsyRes.order,
      source: 'etsy',
      fetchedAt: etsyRes.fetchedAt ?? null,
      detail,
      packages,
      notice: cmp.notice,
      mismatches: cmp.mismatches,
    };
  }
  const order = dxmOrderFromDetail(detail, packages);
  const missingFields = artworkMissingFields(order.items);
  const missingNotice = missingFields.length ? `。店小秘未提供可用的${missingFields.join('、')}` : '';
  return {
    order,
    source: 'dxm',
    fetchedAt: detail.fetchedAt ?? null,
    detail,
    packages,
    notice: `订单数据来自店小秘${missingNotice}`,
    missingFields,
    mismatches: [],
  };
}

async function searchPackages(shop, orderId) {
  const detail = await findShopPackages(shop, orderId);
  const packages = detail.packages.map(orderToolPackage);
  return {envId:shop.envId, orderNo:orderId, found:packages.length > 0, packageCount:packages.length, searchedAt:new Date().toISOString(), packages};
}

export function identifyOrderShop(envId) {
  const shop = importedShop(envId);
  return {envId:shop.envId, shopName:shop.shopName, fetchedAt:shop.fetchedAt ?? shop.snapshot?.fetchedAt};
}

export function getOrderStates({ envId } = {}) {
  return serial(async () => (await shopStates(envId)).data);
}

async function shopStates(envId, onlyUnprocessed, signal) {
  const { envId:selected, shopName } = identifyOrderShop(envId);
  const cached = cachedShop(selected);
  const { shop, packages, sidebarCounts, rangeCounts, warnings } = await readDxmShop(cfg, shopName, { envId: selected });
  const snapshotNotice = incompleteSnapshotNotice(cached);
  if (snapshotNotice) warnings.unshift(snapshotNotice);
  const byOrder = new Map();
  for (const pkg of packages) {
    if (!byOrder.has(pkg.orderId)) byOrder.set(pkg.orderId, []);
    byOrder.get(pkg.orderId).push(pkg);
  }
  const sourceOrders = [...byOrder].map(([orderId, packages]) => {
    const buyer = packages.find(p => p.buyerName);
    const priced = packages.find(p => p.orderAmount && p.orderUnit) || packages.find(p => p.orderAmount);
    return { orderId, buyer: { name: buyer?.buyerName || '' },
      total: priced ? [priced.orderAmount, priced.orderUnit].filter(Boolean).join(' ') : '' };
  });
  const { data, summary } = await orderStates(sourceOrders, orderId => ({ packages: byOrder.get(orderId) }), onlyUnprocessed, signal, { sidebarWarehouses: true });
  const groupReports = new Map([['待审核', 0], ['待处理', 0], ['仓库', 0]]);
  for (const row of sidebarCounts) {
    const group = row.label.startsWith('运单号申请-') ? '仓库' : row.label;
    if (groupReports.has(group)) groupReports.set(group, groupReports.get(group) + row.reportedCount);
    row.actualCount = data.statusCounts.find(s => s.label === row.label)?.count || 0;
    if (row.reportedCount !== row.actualCount) warnings.push(`${row.label}店小秘当前状态列表 ${row.reportedCount} 条，面板含历史及合并包裹共 ${row.actualCount} 单`);
  }
  for (const row of data.groupCounts) {
    row.reportedCount = groupReports.get(row.label);
    if (row.count !== row.reportedCount) warnings.push(`${row.label}店小秘当前列表 ${row.reportedCount} 条，面板共 ${row.count} 单`);
  }
  const provenance = {source:'dxm-shop', shop, envId:selected, fetchedAt:new Date().toISOString(), warnings:[...new Set(warnings)]};
  return {data:{...data, ...provenance, sidebarCounts, rangeCounts}, summary:{...summary, ...provenance}};
}

export function getOrderDetail({ orderId, envId } = {}) {
  return serial(async () => {
    if (typeof orderId !== 'string' || !/^\d{5,30}$/.test(orderId)) throw Error('请提供有效的 Etsy 订单号');
    const { envId:selected, shopName } = identifyOrderShop(envId);
    const detail = await readDxmOrderDetail(cfg, shopName, orderId, { envId: selected });
    const { data } = await orderStates([{ orderId }], () => detail);
    return { ...detail, dxmStatus: data.orders[0].dxmStatus, envId: selected, fetchedAt: new Date().toISOString() };
  });
}

let statusProbe;
export const browserStatus = () => statusProbe ||= readBrowserStatus(cfg).finally(() => { statusProbe = null; });
const openBrowserSerial = () => serial(() => openBrowser(cfg));
export const browserOpen = openBrowserSerial;
export function openDxmEdge() {
  return openBrowserSerial().then(({ launched }) => ({ launched }));
}
const ref = value => 'ref-' + createHash('sha256').update(String(value)).digest('hex').slice(0,12);
const pkgInfo = p => p ? Object.fromEntries(['orderStateCn','packageNumber','agentProviderName','trackingNumber','errorMsg'].map(k=>[k,p[k] || ''])) : null;
function withEtsyPages({ data, summary }, { envId, shopName, source, fetchedAt, pageCount, pages, reportedCount, actualCount, complete, warnings }) {
  const counts = { source, shopName, fetchedAt, pageCount, reportedCount, actualCount, complete, warnings };
  return { data: { ...data, envId, ...counts, pages },
    summary: { ...summary, ...counts, pageOrderCounts: pages.map(p => p.orderCount), pageReportedCounts: pages.map(p => p.reportedCount) } };
}

export function toolContext(history = []) {
  const refs = new Map();
  let selectedEnv, listedSnapshot;
  function remember(value) { if (value) refs.set(ref(value), String(value)); }
  for (const m of history) {
    const d = m.toolResult?.data;
    if (!d) continue;
    for (const order of d.orders || []) remember(order.orderId);
    remember(d.orderId || d.orderNo);
    if (d.envId) selectedEnv = d.envId;
  }
  return (name, args = {}, signal) => serial(async () => {
    signal?.throwIfAborted();
    const def = definitions.find(t => t.name === name);
    if (!def || !args || typeof args !== 'object' || Array.isArray(args) || def.inputSchema.required.some(k => !args[k])) throw Error('工具名称或参数无效');
    for (const [key, value] of Object.entries(args)) {
      const rule = def.inputSchema.properties[key];
      const type = rule?.type;
      if (type === 'integer' && Number.isSafeInteger(value) && value >= rule.minimum && value <= (rule.maximum ?? Infinity)) continue;
      const valid = type === 'array' ? Array.isArray(value) && value.every(id => typeof id === 'string') : type && typeof value === type;
      if (!valid) throw Error('工具参数无效');
    }
    function resolveOrderId(value) {
      const resolved = refs.get(value) || value;
      if (!/^\d{5,30}$/.test(resolved)) throw Error('请提供有效订单号或列表中的订单引用');
      return resolved;
    }
    const orderId = args.orderId === undefined ? undefined : resolveOrderId(args.orderId);
    if (name === 'dxm_order_states') {
      const envId = args.envId ?? selectedEnv;
      if (args.orderIds === undefined) {
        const result = await shopStates(envId, args.onlyUnprocessed, signal);
        selectedEnv = result.data.envId;
        for (const order of result.data.orders) remember(order.orderId);
        return result;
      }
      const orders = [...new Set(args.orderIds.map(resolveOrderId))].map(orderId => ({ orderId }));
      for (const order of orders) remember(order.orderId);
      const shop = identifyOrderShop(envId);
      const search = id => findShopPackages(shop, id);
      const result = await orderStates(orders, search, args.onlyUnprocessed, signal, {sidebarWarehouses:true});
      selectedEnv = shop.envId;
      result.data.envId = selectedEnv;
      return result;
    }
    if (name === 'ads_list_envs') {
      const {shops, warnings} = listCachedShops({dir:shopCacheDir});
      const envs = shops.map(({envId, shopName, fetchedAt, orderCount}) => ({envId, shopName, fetchedAt, hasOrders:orderCount > 0}));
      return {data:{source:'shop-cache', envs, warnings}, summary:envs};
    }
    if (name === 'dxm_status') { const data=await statusDxm(); return {data, summary:{edgeRunning:data.edgeRunning,loggedIn:data.loggedIn}}; }
    if (name === 'dxm_search_order') {
      const shop = identifyOrderShop(args.envId ?? selectedEnv);
      const data = await searchPackages(shop, orderId);
      selectedEnv = shop.envId;
      return {data,summary:{orderId:ref(orderId),found:data.found,packageCount:data.packageCount,state:data.packages[0]?.orderStateCn,hasError:!!data.packages[0]?.errorMsg}};
    }
    const envId = args.envId ?? selectedEnv;
    const reuseList = name === 'etsy_list_orders' && args.offset > 0 && listedSnapshot && listedSnapshot.envId === envId;
    let snap = reuseList ? listedSnapshot : await etsyOrders(envId, signal);
    selectedEnv = snap.envId;
    if (name === 'etsy_list_orders') {
      listedSnapshot = snap;
      const { offset = 0, limit = 50 } = args;
      const batch = snap.orders.slice(offset, offset + limit);
      const nextOffset = offset + batch.length < snap.orders.length ? offset + batch.length : null;
      const local = args.offset === undefined && args.limit === undefined ? snap.orders : batch;
      const orders = local.map(({ orderId, buyer, total, group, items }) => ({orderId,buyer:buyer?.name,total,group,items:items.map(({title,sku,quantity,personalization})=>({title,sku,quantity,personalization}))}));
      for (const o of orders) remember(o.orderId);
      const summary = { count: snap.orders.length, offset, nextOffset,
        orders: batch.map(o => ({ orderId: o.orderId, total: o.total, itemCount: o.items.length })) };
      return withEtsyPages({ data: { orders }, summary }, snap);
    }
    const found = await orderWithAutoRefresh(snap, orderId, signal);
    snap = found.snapshot;
    if (listedSnapshot && listedSnapshot.envId === snap.envId) listedSnapshot = snap;
    const order = found.order;
    remember(order.orderId);
    if (name === 'etsy_get_order') return withEtsyPages({data:order,summary:{orderId:ref(order.orderId),total:order.total,status:order.status,itemCount:order.items.length,detailsShownLocally:true}}, snap);
    signal?.throwIfAborted();
    const match = await searchPackages(snap, order.orderId);
    const compare = match.found ? compareOrders(order, match) : null;
    const dxmInfo = pkgInfo(match.packages[0]);
    const data = {orderId:order.orderId,found:match.found,compare,dxmInfo};
    return withEtsyPages({data,summary:{orderId:ref(order.orderId),found:data.found,allMatch:compare?.allMatch,mismatchCount:compare?.mismatchCount,uncheckedCount:compare?.uncheckedCount,mismatchFields:compare?.rows.filter(r=>r.match===false).map(r=>r.field),missingFields:compare?.rows.filter(r=>r.match===false && r.dxm==='').map(r=>r.field),orderStateCn:dxmInfo?.orderStateCn,hasPackageError:!!dxmInfo?.errorMsg}}, snap);
  });
}
