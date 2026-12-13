// 专用浏览器的状态检测与一键补齐标签。
// status 只读：只读 CDP 的版本和标签列表，不导航、不新建标签。
// open 只补缺少的标签；仅在启动浏览器或需要登录时前置窗口，登录由用户在浏览器里完成。
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { cdpAlive, cdpPages, createBackgroundPage, withCdp } from './cdp.mjs';
import { assertDedicatedBrowser, isAppTab, launchEdge, orderTab } from './dxm.mjs';
import { macBrowserName } from './config.mjs';
import { inspectMacBrowser, openMacBrowser } from './mac-browser.mjs';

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

function isCanvaPage(tab) { return hostOf(tab?.url) === CANVA_HOST; }

export function isCanvaLoginPage(tab) {
  const url = urlOf(tab?.url);
  return !!url && url.hostname === CANVA_HOST && (url.pathname === '/login' || url.pathname.startsWith('/login/'));
}

// 标签识别沿用出图流程：资料标签停在 /projects（含搜索页）或阅读样例的设计，
// 制作标签是首页 /、/your-projects 或标题带订单号的设计。
export function canvaRole(tab) {
  if (!isCanvaPage(tab) || isCanvaLoginPage(tab)) return null;
  const url = urlOf(tab.url);
  if (url.pathname === '/projects' || url.pathname.startsWith('/projects/')) return 'materials';
  if (url.pathname === '/' || url.pathname === '/your-projects') return 'make';
  return ORDER_TITLE.test(String(tab.title || '')) ? 'make' : 'materials';
}

export function dxmTabOf(pages = []) {
  return orderTab(pages) || pages.find(tab => DXM_HOST.test(hostOf(tab.url))) || null;
}

function inspect(pages = []) {
  const tabs = pages.filter(isCanvaPage);
  let materials = null, make = null;
  for (const tab of tabs) {
    const role = canvaRole(tab);
    if (role === 'materials' && !materials) materials = tab;
    else if (role === 'make' && !make) make = tab;
  }
  const logins = tabs.filter(isCanvaLoginPage);
  // 有登录页标签就按未登录处理；登录成功后该标签会跳走。
  return {
    dxm: dxmTabOf(pages),
    canva: { materials, make, logins, loggedIn: tabs.length ? logins.length === 0 : null },
  };
}

export function hintOf(state) {
  if (!state?.edge?.running) return '专用浏览器未打开';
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
  return '专用浏览器已打开';
}

function buildState(cfg, running, info) {
  const name = macBrowserName(cfg.dxm.edgePath);
  const state = {
    edge: { running, port: cfg.dxm.cdpPort, ...(name && { name }) },
    dxm: { tab: !!info.dxm, loggedIn: info.dxm ? isAppTab(info.dxm) : null },
    canva: { materialsTab: !!info.canva.materials, makeTab: !!info.canva.make, loggedIn: info.canva.loggedIn },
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
  const missing = [];
  if (!info.dxm) missing.push(['店小秘', cfg.dxm.startUrl || DEFAULT_DXM_URL]);
  // 登录会使 /projects 和 / 跳到同一个地址。登录后再按实际缺少的角色补齐。
  if (!info.canva.logins.length) {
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
  const state = buildState(cfg, true, inspect(pages || []));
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
    const missing = missingTabs(info, cfg);
    if (!missing.length) break;
    for (const [label, url] of missing) {
      // 前一个标签可能跳转到登录页，或此前超时的创建请求已经生效。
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
  const state = buildState(cfg, true, info);
  const failed = missingTabs(info, cfg).map(([label]) => errors.get(label) ? `${label}（${errors.get(label)}）` : label);
  const needsLogin = state.dxm.loggedIn === false || state.canva.loggedIn === false;
  if (failed.length) {
    state.hint = `未能打开${failed.join('、')}。${needsLogin ? state.hint + '，登录后' : '请'}点击「补齐」重试`;
  }
  if (launched || needsLogin) {
    let target = null;
    if (state.dxm.loggedIn === false) target = info.dxm;
    else if (state.canva.loggedIn === false) target = info.canva.logins[0] || info.canva.materials || info.canva.make;
    else if (launched) target = info.dxm;
    if (target) await bringToFront(target, io);
  }
  return { ...state, launched };
}
