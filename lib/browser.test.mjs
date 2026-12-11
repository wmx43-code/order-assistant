import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserOpen, browserStatus, canvaRole } from './browser.mjs';

const PORT = 9222;
const cfg = {
  dxm: {
    cdpPort: PORT,
    edgePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    startUrl: 'https://www.dianxiaomi.com/web/order/paid',
  },
};
const DXM = cfg.dxm.startUrl;
const DXM_LOGIN = 'https://www.dianxiaomi.com/index.htm';
const PROJECTS = 'https://www.canva.com/projects';
const HOME = 'https://www.canva.com/';
const CANVA_LOGIN = 'https://www.canva.com/login?redirect=%2Fprojects';

const page = (id, url, title = '') => ({ id, url, title, ws: `ws://127.0.0.1:${PORT}/devtools/page/${id}` });

function harness({ pages = [], running = true, edgeExists = true, launchPages } = {}) {
  const calls = [];
  const state = { pages: pages.map(p => ({ ...p })), running };
  const io = {
    async cdpAlive() { calls.push('alive'); return state.running ? { Browser: 'Edge/1' } : null; },
    async cdpPages() { calls.push('pages'); return state.pages.map(p => ({ ...p })); },
    async createBackgroundPage(port, url) {
      calls.push(`create:${url}`);
      assert.equal(port, PORT);
      const tab = page(`made-${calls.length}`, url);
      state.pages.push(tab);
      return { ...tab };
    },
    launchEdge(config) {
      calls.push('launch');
      assert.equal(config, cfg);
      state.running = true;
      state.pages = (launchPages ?? [page('dxm', DXM)]).map(p => ({ ...p }));
    },
    fileExists(file) { calls.push(`exists:${file}`); return edgeExists; },
    async bringToFront(tab) { calls.push(`front:${tab.id}`); },
    async sleep() {},
  };
  return { io, calls, pages: () => state.pages };
}

const stateOf = (h, extra = {}) => h.calls.filter(call => call !== 'alive' && call !== 'pages' && !call.startsWith('exists:') && !Object.hasOwn(extra, call));

test('status 在浏览器未打开时只读返回', async () => {
  const h = harness({ running: false });
  const status = await browserStatus(cfg, h.io);
  assert.deepEqual(status, {
    edge: { running: false, port: PORT },
    dxm: { tab: false, loggedIn: null },
    canva: { materialsTab: false, makeTab: false, loggedIn: null },
    hint: '专用浏览器未打开',
  });
  assert.deepEqual(h.calls, ['alive']);
});

test('status 只读识别店小秘和 Canva 两个标签及登录状态', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const status = await browserStatus(cfg, h.io);
  assert.deepEqual(status, {
    edge: { running: true, port: PORT },
    dxm: { tab: true, loggedIn: true },
    canva: { materialsTab: true, makeTab: true, loggedIn: true },
    hint: '专用浏览器已打开',
  });
  assert.deepEqual(stateOf(h), []);
});

test('status 缺标签时不新建也不导航，只报告缺少项', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', CANVA_LOGIN, '登录')] });
  const status = await browserStatus(cfg, h.io);
  assert.equal(status.dxm.tab, true);
  assert.equal(status.dxm.loggedIn, true);
  assert.equal(status.canva.materialsTab, false);
  assert.equal(status.canva.makeTab, false);
  assert.equal(status.canva.loggedIn, false);
  assert.match(status.hint, /登录 Canva/);
  assert.deepEqual(stateOf(h), []);
});

test('status 未登录店小秘时给出登录提示', async () => {
  const h = harness({ pages: [page('login', DXM_LOGIN, '登录'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const status = await browserStatus(cfg, h.io);
  assert.equal(status.dxm.tab, true);
  assert.equal(status.dxm.loggedIn, false);
  assert.equal(status.canva.loggedIn, true);
  assert.match(status.hint, /登录店小秘/);
  assert.deepEqual(stateOf(h), []);
});

test('Canva 标签按出图流程识别资料和制作', () => {
  assert.equal(canvaRole(page('a', `${PROJECTS}/search?query=cake`, 'Canva')), 'materials');
  assert.equal(canvaRole(page('b', 'https://www.canva.com/design/A1/edit', '模板样例')), 'materials');
  assert.equal(canvaRole(page('c', HOME, 'Canva')), 'make');
  assert.equal(canvaRole(page('d', 'https://www.canva.com/your-projects', 'Canva')), 'make');
  assert.equal(canvaRole(page('e', 'https://www.canva.com/design/B2/edit', '4272261898 - 20 × 20 厘米')), 'make');
  assert.equal(canvaRole(page('f', CANVA_LOGIN, '登录')), null);
});

test('open 在浏览器未打开时启动并补齐缺失标签', async () => {
  const h = harness({ running: false, launchPages: [page('dxm', DXM, '订单')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, true);
  assert.equal(result.edge.running, true);
  assert.equal(result.dxm.tab, true);
  assert.equal(result.dxm.loggedIn, true);
  assert.equal(result.canva.materialsTab, true);
  assert.equal(result.canva.makeTab, true);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${PROJECTS}`, `create:${HOME}`]);
  assert.ok(h.calls.includes('launch'));
  assert.ok(h.calls.includes(`exists:${cfg.dxm.edgePath}`));
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:dxm']);
});

test('open 在浏览器未打开且找不到 Edge 时直接报错', async () => {
  const h = harness({ running: false, edgeExists: false });
  await assert.rejects(browserOpen(cfg, h.io), /未找到专用 Edge 可执行文件/);
  assert.ok(!h.calls.includes('launch'));
  assert.ok(!h.calls.some(call => call.startsWith('create:')));
});

test('open 三个标签都在时不新开、不前置', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.hint, '专用浏览器已打开');
  assert.deepEqual(stateOf(h), []);
});

test('open 浏览器已开但缺一个标签时只补缺的', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', PROJECTS, 'Canva 项目')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.canva.makeTab, true);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${HOME}`]);
  assert.ok(!h.calls.includes('launch'));
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), []);
});

test('open 缺少店小秘标签时只补店小秘，Canva 标签复用', async () => {
  const h = harness({ pages: [page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.dxm.tab, true);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${DXM}`]);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), []);
});

test('open 未登录店小秘时提示并把店小秘标签前置', async () => {
  const h = harness({ pages: [page('login', DXM_LOGIN, '登录'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.dxm.loggedIn, false);
  assert.match(result.hint, /登录店小秘/);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:login']);
  assert.ok(!h.calls.some(call => call.startsWith('create:')));
});

test('open Canva 未登录时补齐资料标签并前置登录页，不触碰账号密码', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('login', CANVA_LOGIN, '登录'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.canva.materialsTab, true);
  assert.equal(result.canva.loggedIn, false);
  assert.match(result.hint, /登录 Canva/);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${PROJECTS}`]);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:login']);
});

test('open 同时未登录时先前置店小秘，提示包含两个平台', async () => {
  const h = harness({ pages: [page('dxm-login', DXM_LOGIN, '登录'), page('canva-login', CANVA_LOGIN, '登录'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.match(result.hint, /店小秘 \/ Canva/);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:dxm-login']);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${PROJECTS}`]);
});
