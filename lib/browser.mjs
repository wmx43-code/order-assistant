// 专用浏览器的状态检测与一键补齐标签。
// status 只读：检测连接和工作页登录证据，不导航、不新建标签。
// open 只补缺少的标签；仅在启动浏览器或需要登录时前置窗口，登录由用户在浏览器里完成。
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { cdpAlive, cdpEval, cdpPages, createBackgroundPage, withCdp } from './cdp.mjs';
import { assertDedicatedBrowser, isAppTab, launchEdge, orderTab } from './dxm.mjs';
import { macBrowserName } from './config.mjs';
import { inspectMacBrowser, openMacBrowser } from './mac-browser.mjs';
import { pageKey } from './page-url.mjs';
import { CANVA_VERIFICATION_EXPRESSION, CANVA_VERIFICATION_HINT, isCanvaVerificationPage } from './canva-verification.mjs';

const DXM_HOST = /(^|\.)dianxiaomi\.com$/;
const CANVA_HOST = 'www.canva.com';
// 出图流程里制作标签的设计标题是「订单号 - 20 × 20 厘米」。
const ORDER_TITLE = /^\d{5,30}\s*[-–]\s*20\s*×\s*20\s*(?:厘米|cm)/i;
const DEFAULT_DXM_URL = 'https://www.dianxiaomi.com/web/order/paid';
export const CANVA_MATERIALS_URL = `https://${CANVA_HOST}/projects`;
export const CANVA_MAKE_URL = `https://${CANVA_HOST}/`;

const START_POLLS = 60;
const START_POLL_MS = 250;
const SETTLE_POLLS = 20;
const SETTLE_POLL_MS = 200;
const SETTLE_STABLE = 4;

function hostOf(raw) { try { return new URL(raw).hostname; } catch { return ''; } }
function urlOf(raw) { try { return new URL(raw); } catch { return null; } }

function canvaUrl(tab) {
  const url = urlOf(tab?.url);
  if (!['https://www.canva.com','https://canva.com'].includes(url?.origin) || url.username || url.password) return null;
  url.hostname = CANVA_HOST;
  url.pathname = url.pathname.replace(/^\/[a-z]{2}(?:[-_][a-z]{2,4})*(?=\/)/i, '');
  return url;
}

export function isCanvaLoginPage(tab) {
  return /^\/(?:login|signup|signin)(?:\/|$)/i.test(canvaUrl(tab)?.pathname || '');
}

// 标签识别沿用出图流程：资料标签停在 /projects（含搜索页）或阅读样例的设计，
// 制作标签是首页 /、/your-projects 或标题带订单号的设计。
export function canvaRole(tab) {
  const url = canvaUrl(tab);
  if (!url) return null;
  if (url.pathname === '/projects' || url.pathname.startsWith('/projects/')) return 'materials';
  if (/^\/(?:your-projects\/?)?$/.test(url.pathname)) return 'make';
  if (!pageKey(url.href)?.startsWith('canva:edit:')) return null;
  return ORDER_TITLE.test(String(tab.title || '')) ? 'make' : 'materials';
}

export function dxmTabOf(pages = []) {
  return orderTab(pages) || pages.find(tab => DXM_HOST.test(hostOf(tab.url))) || null;
}

function inspect(pages = []) {
  const work = [], logins = [], help = [];
  let materials = null, make = null, verification = null;
  for (const tab of pages) {
    const url = canvaUrl(tab);
    if (!url) continue;
    if (isCanvaVerificationPage(tab)) {
      verification ||= tab;
      continue;
    }
    if (/^\/help\/troubleshoot-cloudflare-error\/?$/i.test(url.pathname)) help.push(tab);
    if (isCanvaLoginPage(tab)) logins.push(tab);
    const role = canvaRole(tab);
    if (role) work.push(tab);
    if (role === 'materials' && !materials) materials = tab;
    else if (role === 'make' && !make) make = tab;
  }
  return {
    dxm: dxmTabOf(pages),
    canva: { materials, make, work, logins, help, verification, loggedIn: !verification && logins.length ? false : null },
  };
}

// Runs in a Canva tab. The page may have navigated since /json was read.
// Return only a boolean or null; never collect page content or credentials.
function canvaLoginEvidence() {
  if (!['https://www.canva.com','https://canva.com'].includes(location.origin) || document.readyState === 'loading'
      || document.querySelector('#main-frame-error, .neterror')) return null;
  const path = location.pathname.replace(/^\/[a-z]{2}(?:[-_][a-z]{2,4})*(?=\/)/i, '');
  if (/^\/(?:login|signup|signin)(?:\/|$)/i.test(path)) return false;
  const editor = /^\/design\/[\w-]+\/(?:[\w-]+\/)?edit\/?$/.test(path)
    || (path === '/design/editor/shell' && new URLSearchParams(location.search).get('mode') === 'edit');
  if (!editor && !/^\/(?:(?:your-)?projects(?:\/.*)?)?$/.test(path)) return null;
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility === 'visible';
  const login = document.querySelectorAll('a[href^="/login"], a[href^="https://www.canva.com/login"], [role="dialog"] input[type="password"]');
  if (Array.from(login).some(visible)) return false;
  const buttons = document.querySelectorAll('header button, [role="dialog"] button, button[aria-label]');
  if (Array.from(buttons).some(button => /^(登录|登入|log in|sign in)$/i.test(
    (button.getAttribute('aria-label') || button.textContent || '').trim()
  ) && visible(button))) return false;
  if (editor) {
    return document.querySelector('[data-surface="page-navigator"], input[aria-label="页面标题"], input[aria-label="Page title"], input[aria-label="设计名称"], input[aria-label="Design name"]') ? true : null;
  }
  return document.querySelector('a[href*="/design/"][href*="/edit"]:not([href*="/design/new"]):not([aria-label^="创建新"]):not([aria-label^="Create a new"])') ? true : null;
}

function trustedCanvaTarget(tab, port) {
  const ws = urlOf(tab.ws);
  return !!tab.id && ws?.protocol === 'ws:' && !ws.username && !ws.password && !ws.search && !ws.hash
    && ['127.0.0.1', 'localhost', '[::1]'].includes(ws.hostname) && Number(ws.port) === port
    && ws.pathname === '/devtools/page/' + tab.id;
}

const canvaProbe = CANVA_VERIFICATION_EXPRESSION + ' ? "verification" : (' + canvaLoginEvidence.toString() + ')()';

async function checkCanva(canva, port, io) {
  if (canva.checked || canva.verification) return;
  canva.checked = true;
  // Prefer one tab of each role. A stale login tab must not mask a usable
  // workspace. At most two concurrent probes, even with many open designs.
  const targets = [...new Set([canva.help[0], canva.materials, canva.make, canva.logins[0], ...canva.work])]
    .filter(tab => tab && trustedCanvaTarget(tab, port)).slice(0, 4);
  for (let i = 0; i < targets.length; i += 2) {
    const pair = targets.slice(i, i + 2);
    const results = await Promise.all(pair.map(async tab => {
      try { return await io.cdpEval(tab.ws, canvaProbe, 900); }
      catch { return null; }
    }));
    if (results.includes('verification')) {
      canva.verification = pair[results.indexOf('verification')];
      canva.loggedIn = null;
      return;
    }
    if (results.includes(true)) canva.loggedIn = true;
    if (canva.loggedIn !== true && results.includes(false)) {
      canva.loggedIn = false;
      canva.loginTarget = pair[results.indexOf(false)];
    }
  }
}

export function hintOf(state) {
  if (!state?.edge?.running) return '专用浏览器未打开';
  if (state.canva?.verificationRequired) return CANVA_VERIFICATION_HINT;
  const login = [];
  if (state.dxm?.loggedIn === false) login.push('店小秘');
  if (state.canva?.loggedIn === false) login.push('Canva');
  if (login.length) {
    const names = login.join(' / ');
    return `请在专用浏览器里登录${names === 'Canva' ? ' ' : ''}${names}，登录一次会自动保存`;
  }
  const missing = [];
  if (!state.dxm?.tab) missing.push('店小秘');
  if (!state.canva?.materialsTab) missing.push('Canva 查资料');
  if (!state.canva?.makeTab) missing.push('Canva 制作');
  if (missing.length) return `缺少${missing.join('、')}标签，点击「补齐」重试`;
  if (state.canva?.loggedIn == null) return '尚未确认 Canva 登录状态，请检查项目页是否加载完成。';
  return '专用浏览器已打开';
}

function buildState(cfg, running, info) {
  const name = macBrowserName(cfg.dxm.edgePath);
  const state = {
    edge: { running, port: cfg.dxm.cdpPort, ...(name && { name }) },
    dxm: { tab: !!info.dxm, loggedIn: info.dxm ? isAppTab(info.dxm) : null },
    canva: { materialsTab: !!info.canva.materials, makeTab: !!info.canva.make, loggedIn: info.canva.loggedIn,
      ...(info.canva.verification && {verificationRequired:true}) },
    hint: '',
  };
  state.hint = hintOf(state);
  return state;
}

async function waitForAlive(cfg, io) {
  for (let i = 0; i < START_POLLS; i++) {
    const version = await io.cdpAlive(cfg.dxm.cdpPort);
    if (version) {
      assertDedicatedBrowser(version, cfg);
      return version;
    }
    await io.sleep(START_POLL_MS);
  }
  return null;
}

function missingTabs(info, cfg) {
  if (info.canva.verification) return [];
  const missing = [];
  if (!info.dxm) missing.push(['店小秘', cfg.dxm.startUrl || DEFAULT_DXM_URL]);
  // 登录会使 /projects 和 / 跳到同一个地址。登录后再按实际缺少的角色补齐。
  if (info.canva.loggedIn !== false) {
    if (!info.canva.materials) missing.push(['Canva 查资料', CANVA_MATERIALS_URL]);
    if (!info.canva.make) missing.push(['Canva 制作', CANVA_MAKE_URL]);
  }
  return missing;
}

// 浏览器首次启动时可能先出现欢迎页或长时间空白的标签。CDP 暂时读不到列表不能视为没有标签。
async function settlePages(port, io, cfg, launching = false) {
  let previous = null, same = 0;
  for (let i = 0; i < SETTLE_POLLS; i++) {
    const pages = await io.cdpPages(port).catch(() => null);
    if (!pages) {
      same = 0;
      await io.sleep(SETTLE_POLL_MS);
      continue;
    }
    const signature = pages.map(page => `${page.id}\t${page.url}`).sort().join('\n');
    same = signature === previous ? same + 1 : 0;
    if (same >= SETTLE_STABLE) {
      const info = inspect(pages);
      if (info.canva.verification) return info;
      const waiting = launching && (!info.dxm || (process.platform === 'darwin' && missingTabs(info, cfg).length));
      if (!waiting && !pages.some(p => !p.url || p.url === 'about:blank')) return info;
    }
    previous = signature;
    await io.sleep(SETTLE_POLL_MS);
  }
  return inspect(await readPages(port, io, 'open'));
}

async function bringToFront(tab, io) {
  try { await io.bringToFront(tab); }
  catch (error) { console.warn('专用浏览器前置失败：' + error.message); }
}

async function readPages(port, io, action) {
  if (action === 'status') return io.cdpPages(port).catch(() => null);
  for (let attempt = 0; ; attempt++) {
    try { return await io.cdpPages(port); }
    catch (error) {
      if (attempt >= 2) throw Error(`无法读取专用浏览器标签页：${error.message}`);
      await io.sleep(SETTLE_POLL_MS);
    }
  }
}

const defaultIo = {
  cdpAlive,
  cdpEval,
  cdpPages,
  createBackgroundPage,
  launchEdge,
  fileExists: file => Boolean(file) && existsSync(file),
  bringToFront: tab => withCdp(tab.ws, send => send('Page.bringToFront')),
  sleep: ms => delay(ms),
};

export async function browserStatus(cfg, io = defaultIo) {
  const { version, conflict } = await inspectConnection(cfg, io);
  const port = cfg.dxm.cdpPort;
  if (conflict) {
    const state = buildState(cfg, false, inspect([]));
    state.hint = conflict;
    return state;
  }
  if (!version) return buildState(cfg, false, inspect([]));
  assertDedicatedBrowser(version, cfg);
  const pages = await readPages(port, io, 'status');
  const info = inspect(pages || []);
  await checkCanva(info.canva, port, io);
  const state = buildState(cfg, true, info);
  if (!pages) state.hint = '专用浏览器已打开，但无法读取标签页';
  return state;
}

async function inspectConnection(cfg, io) {
  const port = cfg?.dxm?.cdpPort;
  if (!Number.isInteger(port) || port <= 0) throw Error('缺少专用浏览器调试端口');
  if (cfg.dxm.autoPort) return inspectMacBrowser(cfg, io);
  return { version: await io.cdpAlive(port) };
}

export async function browserOpen(cfg, io = defaultIo) {
  const { version } = await inspectConnection(cfg, io);
  const launched = !version;
  if (launched) {
    if (!io.fileExists(cfg.dxm.edgePath)) throw Error(process.platform === 'darwin'
      ? '未找到专用浏览器，请将 Google Chrome 或 Microsoft Edge 安装到「应用程序」后重试'
      : '未找到专用浏览器，请检查 Microsoft Edge 的安装路径');
    const urls = [CANVA_MATERIALS_URL, CANVA_MAKE_URL];
    if (cfg.dxm.autoPort) await openMacBrowser(cfg, io, urls);
    else {
      await io.launchEdge(cfg, urls);
      if (!await waitForAlive(cfg, io)) throw Error('专用浏览器启动超时，请稍后重试');
    }
  } else {
    assertDedicatedBrowser(version, cfg);
  }
  const port = cfg.dxm.cdpPort;
  let info = launched ? await settlePages(port, io, cfg, true) : inspect(await readPages(port, io, 'open'));
  const errors = new Map();
  for (let attempt = 0; attempt < 2; attempt++) {
    // Only probe after settling. Never create more tabs around a verification prompt.
    await checkCanva(info.canva, port, io);
    const missing = missingTabs(info, cfg);
    if (!missing.length) break;
    for (const [label, url] of missing) {
      // 前一个标签可能跳转到登录页，或此前超时的创建请求已经生效。
      await checkCanva(info.canva, port, io);
      if (!missingTabs(info, cfg).some(([, target]) => target === url)) continue;
      try {
        await io.createBackgroundPage(port, url);
        errors.delete(label);
      } catch (error) {
        errors.set(label, error.message);
      }
      const pages = await io.cdpPages(port).catch(() => null);
      if (pages) info = inspect(pages);
    }
    info = await settlePages(port, io, cfg);
  }
  await checkCanva(info.canva, port, io);
  const state = buildState(cfg, true, info);
  if (info.canva.verification) {
    if (trustedCanvaTarget(info.canva.verification, port)) await bringToFront(info.canva.verification, io);
    return { ...state, launched };
  }
  const failed = missingTabs(info, cfg).map(([label]) => errors.get(label) ? `${label}（${errors.get(label)}）` : label);
  const needsLogin = state.dxm.loggedIn === false || state.canva.loggedIn === false;
  if (failed.length) {
    state.hint = `未能打开${failed.join('、')}。${needsLogin ? state.hint + '，登录后' : '请'}点击「补齐」重试`;
  }
  if (launched || needsLogin) {
    let target = null;
    if (state.dxm.loggedIn === false) target = info.dxm;
    else if (state.canva.loggedIn === false) target = info.canva.loginTarget || info.canva.logins[0];
    else if (launched) target = info.dxm;
    if (target) await bringToFront(target, io);
  }
  return { ...state, launched };
}
