import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import { posix } from 'node:path';
import test from 'node:test';
import { broker, brokerPrefix } from './broker.mjs';

const windows = process.platform === 'win32';
const macTmp = '/var/folders/ab/' + 'x'.repeat(30) + '/T';
const unicodeTmp = '/tmp/' + '店'.repeat(33);
const longTmp = '/tmp/' + 'a'.repeat(300);

test('Mac 原路径 106 字节，短私有目录按 UTF-8 字节数判断是否回退', () => {
  assert.equal(Buffer.byteLength(macTmp + '/order-assistant-' + 'x'.repeat(36) + '.sock'), 106);
  assert.equal(brokerPrefix(macTmp), macTmp + '/ow-');
  assert.equal(brokerPrefix('/tmp/店铺'), '/tmp/店铺/ow-');
  for (const tmp of [unicodeTmp, longTmp, 'relative']) assert.equal(brokerPrefix(tmp), '/tmp/ow-');
  for (const tmp of [macTmp, unicodeTmp, longTmp, '/tmp/店铺']) {
    assert.ok(Buffer.byteLength(brokerPrefix(tmp) + 'XXXXXX/mcp') < 104);
  }
});

// Use the newline-delimited request and EOF-delimited response of scoped-mcp.mjs.
async function request({ ORDER_ASSISTANT_PIPE: pipe, ORDER_ASSISTANT_NONCE: nonce }, id, name = 'compare_order', token = nonce) {
  const socket = net.connect(pipe);
  socket.setTimeout(5000, () => socket.destroy(Error('broker timeout')));
  socket.setEncoding('utf8');
  let reply = '';
  try {
    await once(socket, 'connect');
    socket.write(JSON.stringify({ token, name, args: { orderId: id } }) + '\n');
    for await (const chunk of socket) reply += chunk;
    return reply ? JSON.parse(reply) : null;
  } catch (error) {
    if (!reply && error.code === 'ECONNRESET') return null;
    throw error;
  } finally {
    socket.destroy();
  }
}

async function start(t, label = 'demo') {
  const calls = [];
  const result = await broker(async (id, name, args) => {
    calls.push({ id, name, args });
    return { ok: true, label, orderId: args.orderId };
  }, new AbortController().signal, 4, new Set(['compare_order', 'list_orders']));
  t.after(() => result.close());
  return { ...result, calls, pipe: result.env.ORDER_ASSISTANT_PIPE };
}

test('真实管道仅允许本轮令牌与工具，保持三次核对和总步数限制', async t => {
  const bridge = await start(t);
  if (windows) assert.ok(bridge.pipe.startsWith('\\\\.\\pipe\\order-assistant-'));
  else {
    assert.ok(Buffer.byteLength(bridge.pipe) < 104);
    assert.equal((await stat(posix.dirname(bridge.pipe))).mode & 0o077, 0);
  }
  assert.equal(bridge.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(await request(bridge.env, '0', 'compare_order', 'wrong'), null);
  assert.equal(await request(bridge.env, '0', 'not_allowed'), null);
  assert.equal(bridge.calls.length, 0);
  for (const orderId of ['001', '002', '003']) {
    assert.deepEqual(await request(bridge.env, orderId), { ok: true, label: 'demo', orderId });
  }
  assert.match((await request(bridge.env, '004')).error, /工具上限/);
  assert.equal((await request(bridge.env, '005', 'list_orders')).ok, true);
  assert.match((await request(bridge.env, '006', 'list_orders')).error, /工具上限/);
  assert.equal(new Set(bridge.calls.map(c => c.id)).size, 4);
  assert.deepEqual(bridge.calls.map(c => c.name), ['compare_order', 'compare_order', 'compare_order', 'list_orders']);
  await bridge.close();
  if (!windows) assert.equal(existsSync(posix.dirname(bridge.pipe)), false);
});

test('并发子助理管道相互隔离，关闭一个不影响其他会话', async t => {
  const bridges = await Promise.all(['a', 'b', 'c'].map(label => start(t, label)));
  assert.equal(new Set(bridges.map(b => b.pipe)).size, 3);
  const [a, b] = bridges;
  assert.equal(await request(a.env, '1', 'compare_order', b.env.ORDER_ASSISTANT_NONCE), null);
  const replies = await Promise.all(bridges.map((bridge, i) => request(bridge.env, String(i))));
  assert.deepEqual(replies.map(r => r.label), ['a', 'b', 'c']);
  const idle = net.connect(a.pipe);
  idle.on('error', () => {});
  await once(idle, 'connect');
  try {
    await Promise.all([a.close(), a.close()]);
    assert.equal((await request(b.env, '2')).label, 'b');
  } finally {
    idle.destroy();
  }
});

test('长路径及中文 TMPDIR 都能实际监听并移除私有目录', { skip: windows }, async t => {
  for (const tmp of [longTmp, unicodeTmp]) {
    const mock = t.mock.method(os, 'tmpdir', () => tmp);
    const bridge = await start(t);
    mock.mock.restore();
    assert.match(bridge.pipe, /^\/tmp\/ow-[^/]+\/mcp$/);
    assert.equal((await request(bridge.env, '1')).ok, true);
    await bridge.close();
    assert.equal(existsSync(posix.dirname(bridge.pipe)), false);
  }
});

test('监听同步抛错或异步失败均关闭服务并清理临时目录', async t => {
  for (const sync of [true, false]) {
    let attempted, closed = false;
    const failure = Object.assign(Error('listen EINVAL'), { code: 'EINVAL' });
    const mock = t.mock.method(net.Server.prototype, 'listen', function (pipe) {
      attempted = pipe;
      this.once('close', () => { closed = true; });
      if (sync) throw failure;
      process.nextTick(() => this.emit('error', failure));
      return this;
    });
    await assert.rejects(start(t), { code: 'EINVAL' });
    mock.mock.restore();
    assert.ok(attempted);
    assert.ok(closed);
    if (!windows) assert.equal(existsSync(posix.dirname(attempted)), false);
  }
});
