import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { defaultEdgePath } from './config.mjs';
import { assertEdgeBrowser, launchEdge } from './dxm.mjs';
import { browserOpen, browserStatus, CANVA_MATERIALS_URL, CANVA_MAKE_URL } from './browser.mjs';

const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const config = { dxm: { edgePath: edge, cdpPort: 9222, profileDir: '/Users/Test User/Library/Application Support/dxm-edge-profile',
  startUrl: 'https://www.dianxiaomi.com/web/order/paid' } };
const canva = [CANVA_MATERIALS_URL, CANVA_MAKE_URL];

test('Mac 仅使用系统或用户安装的 Edge，只有 Chrome 时不选用 Chrome', () => {
  const env = { HOME: '/Users/Test User' };
  const personal = env.HOME + edge;
  assert.equal(defaultEdgePath('darwin', env, () => true), edge);
  assert.equal(defaultEdgePath('darwin', env, p => p === personal), personal);
  assert.equal(defaultEdgePath('darwin', env, p => p.includes('Chrome')), edge);
});

test('Mac 使用一个独立 Edge 进程一次打开三个地址，Windows 仍由原流程补齐', async () => {
  for (const platform of ['darwin', 'win32']) {
    const calls = [];
    const spawnImpl = (file, args, options) => {
      calls.push({file,args,options});
      const child = Object.assign(new EventEmitter(), { pid: 51, unref() {} });
      queueMicrotask(() => child.emit('spawn'));
      return child;
    };
    const result = await launchEdge(config, canva, {platform,spawnImpl});
    assert.deepEqual(result, {launched:true,pid:51});
    assert.equal(calls.length, 1);
    const [{file,args,options}] = calls;
    assert.equal(file, edge);
    assert.equal(options.detached, true);
    assert.ok(args.includes('--user-data-dir=' + config.dxm.profileDir));
    assert.ok(args.includes('--remote-debugging-port=9222'));
    assert.deepEqual(args.filter(v => v.startsWith('https://')),
      platform === 'darwin' ? [config.dxm.startUrl,...canva] : [config.dxm.startUrl]);
  }
});

test('Mac 拒绝启动错误浏览器，且进程启动失败时返回明确错误', async () => {
  const chrome = {dxm:{...config.dxm,edgePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'}};
  const spawnImpl = () => {
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('error', Error('EACCES')));
    return child;
  };
  await assert.rejects(launchEdge(chrome, canva, { platform:'darwin', spawnImpl }), /安装到「应用程序」/);
  await assert.rejects(launchEdge(config, canva, { platform:'darwin', spawnImpl }), /Edge 启动失败.*EACCES/);
});

test('Mac 识别 Edge 的版本与用户代理标识，Chrome 和未知调试服务不冒充 Edge', () => {
  for (const entry of [{ Browser: 'Edg/145.1' }, { Browser: 'Microsoft Edge/128' },
    { Browser:'Chrome/145', 'User-Agent':'Chrome/145.0 Safari/537.36 Edg/145.0' }]) {
    assert.doesNotThrow(() => assertEdgeBrowser(entry, 9222, 'darwin'));
  }
  for (const entry of [{ Browser: 'Chrome/145' }, {}, { Browser: 'Chromium/130' }]) {
    assert.throws(() => assertEdgeBrowser(entry, 9222, 'darwin'), {code:'DXM_NOT_EDGE'});
  }
});

test('Mac 调试端口由 Chrome 占用时，不读取其标签也不在其中打开店小秘或 Canva', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', descriptor));
  Object.defineProperty(process, 'platform', {value:'darwin'});
  const io = { cdpAlive: async () => ({Browser:'Chrome/145'}) };
  await assert.rejects(browserStatus(config, io), {code:'DXM_NOT_EDGE'});
  await assert.rejects(browserOpen(config, io), {code:'DXM_NOT_EDGE'});
  let probes = 0;
  await assert.rejects(browserOpen(config, { fileExists: () => true, launchEdge: async () => {},
    cdpAlive: async () => ++probes === 1 ? null : {Browser:'Chrome/145'} }), {code:'DXM_NOT_EDGE'});
});
