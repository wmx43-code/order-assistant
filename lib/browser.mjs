// 专用 Edge 的状态检测与一键补齐标签。
// status 只读：只读 CDP 的版本和标签列表，不导航、不新建标签。
// open 只补缺少的标签；仅在启动浏览器或需要登录时前置窗口，登录由用户在浏览器里完成。
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { cdpAlive, cdpPages, createBackgroundPage, withCdp } from './cdp.mjs';
import { isAppTab, launchEdge, orderTab } from './dxm.mjs';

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
  if (missing.length) return `缺少${missing.join('、')}标签，点击「打开」补齐`;
  return '专用浏览器已打开';
}

function buildState(port, running, info) {
  const state = {
    edge: { running, port },
    dxm: { tab: !!info.dxm, loggedIn: info.dxm ? isAppTab(info.dxm) : null },
    canva: { materialsTab: !!info.canva.materials, makeTab: !!info.canva.make, loggedIn: info.canva.loggedIn },
    hint: '',
  };
  state.hint = hintOf(state);
  return state;
}

async function waitForAlive(port, io) {
  for (let i = 0; i < START_POLLS; i++) {
    const version = await io.cdpAlive(port);
    if (version) return version;
    await io.sleep(START_POLL_MS);
  }
  return null;
}

// 启动时先等 startUrl 的标签出现，避免把还在打开的标签当成缺失而重复新开。
async function waitForFirstPage(port, io) {
  for (let i = 0; i < START_POLLS; i++) {
    const pages = await io.cdpPages(port).catch(() => []);
    if (pages.some(page => page.url && page.url !== 'about:blank')) return pages;
    await io.sleep(START_POLL_MS);
  }
  return [];
}

// 等标签列表连续几次不变，给新标签留出跳转到登录页的时间。
async function settlePages(port, io) {
  let previous = null, same = 0, pages = [];
  for (let i = 0; i < SETTLE_POLLS; i++) {
    pages = await io.cdpPages(port).catch(() => []);
    const signature = pages.map(page => `${page.id}\t${page.url}`).sort().join('\n');
    same = signature === previous ? same + 1 : 0;
    if (same >= SETTLE_STABLE) return pages;
    previous = signature;
    await io.sleep(SETTLE_POLL_MS);
  }
  return pages;
}

async function bringToFront(tab, io) {
  try { await io.bringToFront(tab); }
  catch (error) { console.warn('专用浏览器前置失败：' + error.message); }
}

async function readPages(port, io, action) {
  try { return await io.cdpPages(port); }
  catch (error) {
    if (action === 'status') return null;
    throw Error(`无法读取专用 Edge 标签页：${error.message}`);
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
  const port = cfg?.dxm?.cdpPort;
  if (!Number.isInteger(port) || port <= 0) throw Error('缺少专用浏览器调试端口');
  const version = await io.cdpAlive(port);
  if (!version) return buildState(port, false, inspect([]));
  const pages = await readPages(port, io, 'status');
  if (!pages) {
    return { edge: { running: true, port }, dxm: { tab: false, loggedIn: null },
      canva: { materialsTab: false, makeTab: false, loggedIn: null },
      hint: '专用浏览器已打开，但无法读取标签页' };
  }
  return buildState(port, true, inspect(pages));
}

export async function browserOpen(cfg, io = defaultIo) {
  const port = cfg?.dxm?.cdpPort;
  if (!Number.isInteger(port) || port <= 0) throw Error('缺少专用浏览器调试端口');
  let version = await io.cdpAlive(port);
  const launched = !version;
  if (launched) {
    if (!io.fileExists(cfg.dxm.edgePath)) throw Error('未找到专用 Edge 可执行文件');
    io.launchEdge(cfg);
    version = await waitForAlive(port, io);
    if (!version) throw Error('专用 Edge 启动超时，请稍后重试');
    await waitForFirstPage(port, io);
    await settlePages(port, io);
  }
  let pages = await readPages(port, io, 'open');
  let info = inspect(pages);
  let created = false;
  if (!info.dxm) {
    await io.createBackgroundPage(port, cfg.dxm.startUrl || DEFAULT_DXM_URL);
    created = true;
    pages = await io.cdpPages(port); info = inspect(pages);
  }
  if (!info.canva.materials) {
    await io.createBackgroundPage(port, CANVA_MATERIALS_URL);
    created = true;
    pages = await io.cdpPages(port); info = inspect(pages);
  }
  if (!info.canva.make) {
    await io.createBackgroundPage(port, CANVA_MAKE_URL);
    created = true;
    pages = await io.cdpPages(port); info = inspect(pages);
  }
  if (created) {
    await settlePages(port, io);
    pages = await io.cdpPages(port); info = inspect(pages);
  }
  const state = buildState(port, true, info);
  const needsLogin = state.dxm.loggedIn === false || state.canva.loggedIn === false;
  if (launched || needsLogin) {
    let target = null;
    if (state.dxm.loggedIn === false) target = info.dxm;
    else if (state.canva.loggedIn === false) target = info.canva.logins[0] || info.canva.materials || info.canva.make;
    else if (launched) target = info.dxm;
    if (target) await bringToFront(target, io);
  }
  return { ...state, launched };
}
