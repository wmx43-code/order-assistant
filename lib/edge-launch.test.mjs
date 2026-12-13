import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { defaultEdgePath, defaultEdgeProfileDir } from './config.mjs';
import { assertDedicatedBrowser, launchEdge } from './dxm.mjs';
import { browserOpen, browserStatus, CANVA_MATERIALS_URL, CANVA_MAKE_URL } from './browser.mjs';

const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const env = { HOME: '/Users/Test User' };
const config = { dxm: { edgePath: edge, cdpPort: 9222, profileDir: '/Users/Test User/Library/Application Support/dxm-edge-profile',
  startUrl: 'https://www.dianxiaomi.com/web/order/paid' } };
const canva = [CANVA_MATERIALS_URL, CANVA_MAKE_URL];
const chromeConfig = { dxm: { ...config.dxm, edgePath: chrome, profileDir: defaultEdgeProfileDir('darwin', env, chrome) } };

test('Mac 兼容系统和个人安装的 Google Chrome，Edge 已安装时优先沿用它', () => {
  assert.equal(defaultEdgePath('darwin', env, () => true), edge);
  assert.equal(defaultEdgePath('darwin', env, () => false), '');
  for (const installed of [edge, env.HOME + edge, chrome, env.HOME + chrome]) {
    assert.equal(defaultEdgePath('darwin', env, p => p === installed), installed);
  }
  assert.equal(defaultEdgePath('darwin', env, p => [chrome, env.HOME + edge].includes(p)), env.HOME + edge);
  assert.equal(defaultEdgeProfileDir('darwin', env, edge), config.dxm.profileDir);
  assert.equal(chromeConfig.dxm.profileDir, env.HOME + '/Library/Application Support/dxm-chrome-profile');
  assert.equal(defaultEdgeProfileDir('darwin', env, env.HOME + chrome), chromeConfig.dxm.profileDir);
});

test('Mac 同一专用浏览器一次打开三个地址，Windows 仍由原流程补齐', async () => {
  for (const [platform, cfg] of [['darwin', config], ['darwin', chromeConfig], ['win32', config]]) {
    const calls = [];
    const spawnImpl = (file, args, options) => {
      calls.push({file,args,options});
      const child = Object.assign(new EventEmitter(), { pid: 51, unref() {} });
      queueMicrotask(() => child.emit('spawn'));
      return child;
    };
    const result = await launchEdge(cfg, canva, {platform,spawnImpl});
    assert.deepEqual(result, {launched:true,pid:51});
    assert.equal(calls.length, 1);
    const [{file,args,options}] = calls;
    assert.equal(file, cfg.dxm.edgePath);
    assert.equal(options.detached, true);
    assert.ok(args.includes('--user-data-dir=' + cfg.dxm.profileDir));
    assert.ok(args.includes('--remote-debugging-port=9222'));
    assert.deepEqual(args.filter(v => v.startsWith('https://')),
      platform === 'darwin' ? [config.dxm.startUrl,...canva] : [config.dxm.startUrl]);
  }
});

test('Mac 拒绝启动错误浏览器，且进程启动失败时返回明确错误', async () => {
  const unsupported = {dxm:{...config.dxm,edgePath:'/Applications/Other.app/Contents/MacOS/Google Chrome'}};
  const spawnImpl = () => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('error', Error('EACCES')));
    return child;
  };
  await assert.rejects(launchEdge(unsupported, canva, { platform:'darwin', spawnImpl }), /安装到「应用程序」/);
  await assert.rejects(launchEdge(chromeConfig, canva, { platform:'darwin', spawnImpl }), /Google Chrome 启动失败.*EACCES/);
  await assert.rejects(launchEdge(config, canva, { platform:'darwin', spawnImpl }), /Edge 启动失败.*EACCES/);
});

const mismatch = {code:'DXM_BROWSER_MISMATCH'};

test('Mac 对照所选浏览器校验版本，区分 Chrome 与含 Chrome 标记的 Edge', () => {
  for (const entry of [{ Browser: 'Edg/145.1' }, { Browser: 'Microsoft Edge/128' },
    { Browser:'Chrome/145', 'User-Agent':'Chrome/145.0 Safari/537.36 Edg/145.0' }]) {
    assert.doesNotThrow(() => assertDedicatedBrowser(entry, config, 'darwin'));
    assert.throws(() => assertDedicatedBrowser(entry, chromeConfig, 'darwin'), mismatch);
  }
  const version = {Browser:'Chrome/145.0.1', 'User-Agent':'Chrome/145.0 Safari/537.36'};
  assert.doesNotThrow(() => assertDedicatedBrowser(version, chromeConfig, 'darwin'));
  assert.throws(() => assertDedicatedBrowser(version, config, 'darwin'), mismatch);
  for (const entry of [{}, { Browser: 'Chromium/130' }]) {
    for (const cfg of [config, chromeConfig]) assert.throws(() => assertDedicatedBrowser(entry, cfg, 'darwin'), mismatch);
  }
});

function onMac(t) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', descriptor));
  Object.defineProperty(process, 'platform', {value:'darwin'});
}

test('Mac 两款浏览器都没安装时不伪报 Edge 已安装，提示两种选择', async t => {
  onMac(t);
  const cfg = {dxm:{...config.dxm, edgePath:''}};
  const io = { cdpAlive: async () => null, fileExists: () => false };
  assert.equal((await browserStatus(cfg, io)).edge.name, undefined);
  await assert.rejects(browserOpen(cfg, io), /Google Chrome 或 Microsoft Edge/);
});

test('Mac 已选择 Edge 时，不接管端口上的 Chrome', async t => {
  onMac(t);
  const io = { cdpAlive: async () => ({Browser:'Chrome/145'}) };
  await assert.rejects(browserStatus(config, io), mismatch);
  await assert.rejects(browserOpen(config, io), mismatch);
  let probes = 0;
  await assert.rejects(browserOpen(config, { fileExists: () => true, launchEdge: async () => {},
    cdpAlive: async () => ++probes === 1 ? null : {Browser:'Chrome/145'} }), mismatch);
});

test('Mac 仅安装 Chrome，冷启动只出现店小秘时补齐两个 Canva 页，重复打开不新建', async t => {
  onMac(t);
  const pages = [{id:'orders', url:chromeConfig.dxm.startUrl}];
  let launches = 0;
  const io = {
    fileExists: path => path === chrome,
    launchEdge: async () => { launches++; },
    cdpAlive: async () => launches ? {Browser:'Chrome/145'} : null,
    cdpPages: async () => pages,
    createBackgroundPage: async (port, url) => {
      const id = String(pages.length);
      pages.push({id, url, ws:`ws://127.0.0.1:${port}/devtools/page/${id}`});
    },
    cdpEval: async () => true,
    sleep: async () => {}, bringToFront: async () => {},
  };
  assert.equal((await browserStatus(chromeConfig, io)).edge.name, 'Google Chrome');
  assert.equal((await browserOpen(chromeConfig, io)).launched, true);
  assert.equal((await browserOpen(chromeConfig, io)).launched, false);
  assert.deepEqual((await browserStatus(chromeConfig, io)).canva, {materialsTab:true, makeTab:true, loggedIn:true});
  assert.equal(launches, 1);
  assert.deepEqual(pages.map(page => page.url), [config.dxm.startUrl, ...canva]);
});
