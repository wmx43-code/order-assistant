import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  documentTime,
  registerBidiMarionettePort,
  rememberBidiSession,
  resolveBidiTab,
  savedBidiSessionId,
  withBidi,
  withPortLock,
} from './bidi.mjs';

test('上一个 BiDi 会话的标签 id 不能用，要按网址和文档时间对上当前会话', async () => {
  const session = {
    async tabs() {
      return [
        { id: 'new-a', url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav' },
        { id: 'new-b', url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav' },
        { id: 'new-c', url: 'https://www.etsy.com/listing/1' },
      ];
    },
    async evaluate(id, expression) {
      assert.match(expression, /timeOrigin/);
      return id === 'new-b' ? '170000' : '160000';
    },
  };
  const found = await resolveBidiTab(session, {
    id: 'old-dead',
    url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav',
    time: '170000',
  });
  assert.equal(found.id, 'new-b');
  const same = await resolveBidiTab(session, { id: 'new-c', url: 'https://example.test/' });
  assert.equal(same.id, 'new-c');
  const only = await resolveBidiTab(session, { url: 'https://www.etsy.com/listing/1' });
  assert.equal(only.id, 'new-c');
  assert.equal(await resolveBidiTab(session, { id: 'gone', url: 'https://www.etsy.com/messages/999' }), null);
});

test('相同网址有多张标签时，对不上文档时间就不乱选', async () => {
  const session = {
    async tabs() {
      return [
        { id: 'a', url: 'https://www.etsy.com/messages' },
        { id: 'b', url: 'https://www.etsy.com/messages' },
      ];
    },
    async evaluate() { return '1'; },
  };
  assert.equal(await resolveBidiTab(session, { url: 'https://www.etsy.com/messages' }), null);
  await assert.rejects(
    () => resolveBidiTab(session, { url: 'https://www.etsy.com/messages', time: '1' }),
    error => error.code === 'BIDI_TAB_AMBIGUOUS',
  );
});

test('读不到文档时间就当没有，避免拿错标签', async () => {
  assert.equal(await documentTime({ async evaluate() { throw Error('no such frame'); } }, 'c'), null);
  assert.equal(await documentTime({ async evaluate() { return '42'; } }, 'c'), '42');
  assert.equal(await documentTime({ async evaluate() { return ''; } }, 'c'), null);
});

test('withPortLock 对字符串和数字端口共用同一把串行锁', async () => {
  const order = [];
  const p1 = withPortLock(57513, async () => {
    order.push('a-start');
    await new Promise(r => setTimeout(r, 25));
    order.push('a-end');
  });
  const p2 = withPortLock('57513', async () => {
    order.push('b-start');
  });
  await Promise.all([p1, p2]);
  assert.deepEqual(order, ['a-start', 'a-end', 'b-start']);
});

test('withBidi 遇到残留会话占用时自动用保存的 sessionId 回收并重建成功', async t => {
  const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bidi-sessions-')), 'sessions.json');
  const prev = process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE;
  process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE = tmpFile;
  t.after(() => {
    if (prev === undefined) delete process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE;
    else process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE = prev;
    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
  });

  let activeSessionId = 'leaked-old-session';
  rememberBidiSession(59001, activeSessionId);
  const events = [];

  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.listeners = new Map();
      events.push(`connect:${url}`);
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    send(raw) {
      const m = JSON.parse(raw);
      events.push(`${m.method}@${this.url}`);
      queueMicrotask(() => {
        if (m.method === 'session.new') {
          if (activeSessionId) {
            this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'error', error: 'session not created', message: 'Maximum number of active sessions' }) });
          } else {
            activeSessionId = 'fresh-session-2';
            this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'success', result: { sessionId: activeSessionId } }) });
          }
          return;
        }
        if (m.method === 'session.end') {
          if (this.url.endsWith(`/session/${activeSessionId}`) || activeSessionId === 'fresh-session-2') {
            activeSessionId = null;
            this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'success', result: {} }) });
          } else {
            this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'error', error: 'invalid session id', message: 'not active' }) });
          }
          return;
        }
        if (m.method === 'browsingContext.getTree') {
          this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'success', result: { contexts: [{ context: 'c1', url: 'https://www.etsy.com/messages' }] } }) });
        }
      });
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
      this.listeners.get('close')?.();
    }
  }

  const tabs = await withBidi(59001, s => s.tabs(), { WebSocketImpl: FakeWebSocket, retryDelays: [10] });
  assert.deepEqual(tabs, [{ id: 'c1', url: 'https://www.etsy.com/messages' }]);
  assert.equal(activeSessionId, null);
  assert.equal(savedBidiSessionId(59001), null);
  assert.ok(events.includes('session.end@ws://127.0.0.1:59001/session/leaked-old-session'));
});

test('withBidi 遇到外部未记录的死会话时返回清晰的中文重启提示', async t => {
  const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bidi-sessions-')), 'sessions.json');
  const prev = process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE;
  process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE = tmpFile;
  t.after(() => {
    if (prev === undefined) delete process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE;
    else process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE = prev;
    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
  });

  class StuckWebSocket {
    constructor() {
      this.readyState = 0;
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    addEventListener() {}
    send(raw) {
      const m = JSON.parse(raw);
      queueMicrotask(() => {
        this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'error', error: 'session not created', message: 'Maximum number of active sessions' }) });
      });
    }
    close() { this.readyState = 3; this.onclose?.(); }
  }

  await assert.rejects(
    () => withBidi(59002, s => s.tabs(), { WebSocketImpl: StuckWebSocket, retryDelays: [5] }),
    err => err.code === 'BIDI_MAX_SESSIONS' && /重启该店铺的 AdsPower 浏览器窗口/.test(err.message),
  );
});

test('withBidi 无保存 sessionId 时通过关联 Marionette 端口发送 WebDriver:DeleteSession 自动自愈', async t => {
  const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bidi-marionette-')), 'sessions.json');
  const prev = process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE;
  process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE = tmpFile;
  let leaked = true;
  const server = net.createServer(socket => {
    const handshake = JSON.stringify({ applicationType: 'gecko', marionetteProtocol: 3 });
    socket.write(`${Buffer.byteLength(handshake)}:${handshake}`);
    socket.on('data', chunk => {
      if (chunk.toString('utf8').includes('WebDriver:DeleteSession')) {
        leaked = false;
        const reply = JSON.stringify([1, 1, null, { value: null }]);
        socket.write(`${Buffer.byteLength(reply)}:${reply}`);
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const mPort = server.address().port;
  t.after(() => {
    server.close();
    if (prev === undefined) delete process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE;
    else process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE = prev;
    fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
  });

  registerBidiMarionettePort(59003, mPort);
  class RecoverableWebSocket {
    constructor() {
      this.readyState = 0;
      this.listeners = new Map();
      queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
    }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    send(raw) {
      const m = JSON.parse(raw);
      queueMicrotask(() => {
        if (m.method === 'session.new') {
          if (leaked) {
            this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'error', error: 'session not created', message: 'Maximum number of active sessions' }) });
          } else {
            this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'success', result: { sessionId: 'recovered-1' } }) });
          }
          return;
        }
        if (m.method === 'browsingContext.getTree') {
          this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'success', result: { contexts: [{ context: 'ok-tab', url: 'https://www.etsy.com/messages' }] } }) });
          return;
        }
        this.onmessage?.({ data: JSON.stringify({ id: m.id, type: 'success', result: {} }) });
      });
    }
    close() { this.readyState = 3; this.onclose?.(); this.listeners.get('close')?.(); }
  }

  const tabs = await withBidi(59003, s => s.tabs(), { WebSocketImpl: RecoverableWebSocket, retryDelays: [5] });
  assert.equal(leaked, false);
  assert.deepEqual(tabs, [{ id: 'ok-tab', url: 'https://www.etsy.com/messages' }]);
});
