import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { browserOpen, browserStatus, CANVA_MATERIALS_URL, CANVA_MAKE_URL } from './browser.mjs';
import { dedicatedPort, setDedicatedPort } from './dedicated-port.mjs';
import { launchEdge } from './dxm.mjs';
import { inspectMacBrowser } from './mac-browser.mjs';

const profile = '/Users/Test User/Library/Application Support/dxm-chrome-profile';
const recovery = profile + '-auto';
const executable = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const orders = 'https://www.dianxiaomi.com/web/order/paid';
const urls = [orders, CANVA_MATERIALS_URL, CANVA_MAKE_URL];
const endpoint = '/devtools/browser/806b592a-18e7-4c73-8d62-b80d97355d0d';
const dynamic = 43157;
const activeFile = dir => join(dir, 'DevToolsActivePort');
const contents = dynamic + '\r\n' + endpoint + '\r\n';
const version = (port = dynamic) => ({
  Browser: 'Chrome/145.0.0.0', webSocketDebuggerUrl: 'ws://127.0.0.1:' + port + endpoint,
});

function fixture(t) {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const previous = dedicatedPort;
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    setDedicatedPort(previous);
  });
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  setDedicatedPort(9222);
  const cfg = { dxm: {
    autoPort: true, edgePath: executable, startUrl: orders, profileDir: profile,
    get cdpPort() { return dedicatedPort; },
  } };
  const files = new Map(), versions = new Map();
  const tabs = [], launches = [], checked = [], probes = [], reads = [], created = [], locks = [];
  const io = {
    async readFile(path) {
      if (!files.has(path)) throw Error('ENOENT');
      return files.get(path);
    },
    async lstat(path) { locks.push(path); return null; },
    fileExists: path => path === executable,
    async cdpJson(port, path) {
      checked.push([port, path]);
      throw Object.assign(Error('CDP /json/version -> HTTP 404'), { status: 404 });
    },
    async cdpAlive(port) { probes.push(port); return versions.get(port) || null; },
    async cdpPages(port) { reads.push(port); return [...tabs]; },
    async cdpEval(ws) { return Number(new URL(ws).port) === dynamic; },
    async createBackgroundPage(port, url) {
      created.push([port, url]);
      const id = String(tabs.length);
      tabs.push({ id, url, ws:`ws://127.0.0.1:${port}/devtools/page/${id}` });
    },
    async launchEdge(config, extra) {
      // Exercise the actual argument builder and replace only the process boundary.
      return launchEdge(config, extra, { spawnImpl(file, args) {
        launches.push({ file, args });
        const child = Object.assign(new EventEmitter(), { pid: 123, unref() {} });
        queueMicrotask(() => child.emit('spawn'));
        return child;
      } });
    },
    async sleep() {}, async bringToFront() {},
  };
  return { cfg, io, files, versions, tabs, launches, checked, probes, reads, created, locks };
}

test('Mac 9222 返回 404 时只探测版本，等待新端口通过核验后补齐店小秘和两个 Canva 页', async t => {
  const h = fixture(t);
  const state = await browserStatus(h.cfg, h.io);
  assert.equal(state.edge.running, false);
  assert.match(state.hint, /9222.*404/);
  assert.deepEqual(h.checked, [[9222, '/json/version']]);
  assert.deepEqual(h.launches, []);
  assert.deepEqual(h.reads, []);

  // The file appears before the new browser has finished initializing.
  let waits = 0;
  h.io.sleep = async () => {
    if (++waits === 1) h.files.set(activeFile(profile), contents);
    else if (waits === 2) h.versions.set(dynamic, version());
  };
  const opened = await browserOpen(h.cfg, h.io);
  assert.equal(opened.launched, true);
  assert.equal(opened.edge.port, dynamic);
  assert.equal(opened.dxm.loggedIn, true);
  assert.deepEqual(opened.canva, { materialsTab:true, makeTab:true, loggedIn:true });
  assert.equal(h.launches.length, 1);
  const [{ file, args }] = h.launches;
  assert.equal(file, executable);
  assert.deepEqual(args.filter(a => a.startsWith('--remote-debugging-port=')), ['--remote-debugging-port=0']);
  assert.ok(args.includes('--user-data-dir=' + profile));
  assert.deepEqual(args.filter(a => a.startsWith('https://')), urls);
  assert.deepEqual(h.created, urls.map(url => [dynamic, url]));
  assert.ok(h.reads.length && h.reads.every(port => port === dynamic));
  assert.deepEqual(h.checked, Array(2).fill([9222, '/json/version']));
});

test('即使 9222 无监听，主目录有锁也使用独立配置，重启后只重连不重复开页', async t => {
  const h = fixture(t);
  h.io.cdpJson = async (port, path) => {
    h.checked.push([port, path]);
    throw Error('fetch failed', { cause: { code:'ECONNREFUSED' } });
  };
  h.io.lstat = async path => { h.locks.push(path); return {isSymbolicLink: () => true}; };
  h.io.sleep = async () => {
    h.files.set(activeFile(recovery), contents);
    h.versions.set(dynamic, version());
  };
  h.tabs.push({ id:'orders', url:orders });
  await browserOpen(h.cfg, h.io);
  assert.deepEqual(h.locks, [join(profile,'SingletonLock')]);
  assert.ok(h.launches[0].args.includes('--user-data-dir=' + recovery));
  assert.equal(h.cfg.dxm.profileDir, profile);
  assert.deepEqual(h.created, urls.slice(1).map(url => [dynamic, url]));

  setDedicatedPort(9222);
  assert.equal((await browserStatus(h.cfg, h.io)).edge.port, dynamic);
  assert.equal((await browserOpen(h.cfg, h.io)).launched, false);
  assert.equal(h.launches.length, 1);
  assert.equal(h.created.length, 2);
  assert.deepEqual(h.checked, [[9222, '/json/version']]);
  assert.ok(h.reads.every(port => port === dynamic));
});

test('Mac 不连接非法端口或指向页面而非浏览器的配置文件', async t => {
  const h = fixture(t);
  for (const record of ['', '65536\n'+endpoint, '-1\n'+endpoint, '3.14\n'+endpoint,
    '0x2328\n'+endpoint, '1e3\n'+endpoint,
    '0\n'+endpoint, '1234', '1234\n/devtools/page/test', '1234\nws://example.org'+endpoint]) {
    h.files.set(activeFile(profile), record);
    assert.ok((await inspectMacBrowser(h.cfg, h.io)).conflict);
  }
  assert.deepEqual(h.probes, []);
  assert.equal(dedicatedPort, 9222);
});

test('Mac 拒绝失效记录、错浏览器、不同端口、非本机以及被复用的浏览器端点', async t => {
  const h = fixture(t);
  h.files.set(activeFile(profile), contents);
  const ws = version().webSocketDebuggerUrl;
  for (const invalid of [null, {...version(), Browser:'Edg/125'}, version(dynamic+1),
    {...version(), webSocketDebuggerUrl:ws.replace('127.0.0.1','example.org')},
    {...version(), webSocketDebuggerUrl:ws.replace('127.0.0.1','other@127.0.0.1')},
    {...version(), webSocketDebuggerUrl:ws + '?extra=1'},
    {...version(), webSocketDebuggerUrl:ws + '#other'},
    {...version(), webSocketDebuggerUrl:ws.replace('ws:','http:')},
    {...version(), webSocketDebuggerUrl:ws + '-other'}]) {
    h.versions.set(dynamic, invalid);
    assert.equal((await browserStatus(h.cfg, h.io)).edge.running, false);
    assert.equal(dedicatedPort, 9222);
  }
  await assert.rejects(browserOpen(h.cfg,h.io), /未能核实调试端口/);
  assert.deepEqual(h.reads, []);
  assert.deepEqual(h.created, []);
  assert.equal(dedicatedPort, 9222);
});

test('旧版已启动的专用浏览器 9222 正常时沿用现有标签', async t => {
  const h = fixture(t);
  h.io.cdpJson = async () => version(9222);
  h.tabs.push(...urls.map((url,i)=>({ id:String(i), url })));
  const opened = await browserOpen(h.cfg, h.io);
  assert.equal(opened.edge.port, 9222);
  assert.equal(opened.launched, false);
  assert.deepEqual(h.launches, []);
  assert.deepEqual(h.created, []);
});
