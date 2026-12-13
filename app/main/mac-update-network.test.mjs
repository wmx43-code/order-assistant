import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { macUpdateFetch } from './mac-update-network.mjs';

const url = 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.22/update.zip';
const headers = { 'User-Agent': 'Order-Workbench/test', Accept: 'application/octet-stream' };

function mockNet(onEnd) {
  const requests = [];
  return {
    requests,
    request(options) {
      const req = Object.assign(new EventEmitter(), {
        options,
        headers: new Headers(),
        aborted: false,
        setHeader(name, value) { this.headers.set(name, value); },
        end() { queueMicrotask(() => onEnd(req)); },
        abort() { this.aborted = true; },
      });
      requests.push(req);
      return req;
    },
  };
}

test('Mac 系统网络收到响应后立即流式读取安装包，无需等待最后一块', { timeout: 3000 }, async t => {
  const stream = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-length': ['6'] } });
  t.after(() => stream.destroy());
  const net = mockNet(req => {
    req.emit('response', stream);
    stream.write(Buffer.from('abc'));
  });
  const fallback = t.mock.fn();
  const result = await macUpdateFetch(net, fallback)(url, { headers, redirect: 'manual' });
  assert.equal(net.requests.length, 1);
  assert.equal(net.requests[0].headers.get('user-agent'), headers['User-Agent']);
  assert.equal(result.status, 200);
  assert.equal(result.ok, true);
  assert.equal(result.headers.get('content-length'), '6');
  const chunks = result.body[Symbol.asyncIterator]();
  assert.equal(Buffer.from((await chunks.next()).value).toString(), 'abc');
  stream.end(Buffer.from('def'));
  assert.equal(Buffer.from((await chunks.next()).value).toString(), 'def');
  assert.equal((await chunks.next()).done, true);
  assert.equal(fallback.mock.callCount(), 0);
});

test('Mac 网络保留 302 交给更新器校验跳转地址，禁止自动跟随', async t => {
  const target = 'https://untrusted.example/update.zip?token=private';
  const net = mockNet(req => req.emit('redirect', 302, 'GET', target, {}));
  const fallback = t.mock.fn();
  const result = await macUpdateFetch(net, fallback)(url, { redirect: 'manual' });
  assert.equal(net.requests.length, 1);
  assert.equal(net.requests[0].options.redirect, 'manual');
  assert.equal(result.status, 302);
  assert.equal(result.headers.get('location'), target);
  assert.equal(fallback.mock.callCount(), 0);
});

test('Mac 系统网络连接失败后仅使用备用连接重试一次', async t => {
  const net = mockNet(req => req.emit('error', Error('net::ERR_CONNECTION_RESET')));
  const fallback = t.mock.fn(async () => new Response('ok'));
  const result = await macUpdateFetch(net, fallback)(url, { headers, redirect: 'manual' });
  assert.equal(await result.text(), 'ok');
  assert.equal(net.requests.length, 1);
  assert.equal(fallback.mock.callCount(), 1);
  const [address, options] = fallback.mock.calls[0].arguments;
  assert.equal(String(address), url);
  assert.equal(options.redirect, 'manual');
  assert.equal(new Headers(options.headers).get('accept'), headers.Accept);
});

test('取消 Mac 请求同时中止系统连接，不能触发备用连接', async t => {
  const controller = new AbortController();
  const net = mockNet(() => controller.abort());
  const fallback = t.mock.fn();
  const request = macUpdateFetch(net, fallback)(url, { signal: controller.signal });
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(net.requests[0].aborted, true);
  assert.equal(fallback.mock.callCount(), 0);
});

test('Mac 下载已经接收首块数据时取消，流读取也应立即终止', { timeout: 3000 }, async t => {
  const controller = new AbortController();
  const stream = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
  t.after(() => stream.destroy());
  const net = mockNet(req => {
    req.emit('response', stream);
    stream.write(Buffer.from('start'));
  });
  const fallback = t.mock.fn();
  const result = await macUpdateFetch(net, fallback)(url, { signal: controller.signal });
  const body = result.body[Symbol.asyncIterator]();
  assert.equal((await body.next()).done, false);
  controller.abort();
  await assert.rejects(body.next(), { name: 'AbortError' });
  assert.equal(net.requests[0].aborted, true);
  assert.equal(fallback.mock.callCount(), 0);
});

test('Mac 两条连接均失败时中文错误标明主机，隐藏下载地址中的签名参数', async t => {
  const host = 'release-assets.githubusercontent.com';
  const signedUrl = `https://${host}/asset.zip?sig=secret-test-value&x=123`;
  const net = mockNet(req => req.emit('error', Error('net::ERR_FAILED ' + signedUrl)));
  const fallback = t.mock.fn(async () => { throw Error('connection failed ' + signedUrl); });
  await assert.rejects(macUpdateFetch(net, fallback)(signedUrl, { redirect: 'manual' }), err => {
    assert.match(err.message, /[\u4e00-\u9fff]/);
    assert.ok(err.message.includes(host));
    assert.doesNotMatch(err.message, /sig=|secret-test-value|x=123/);
    return true;
  });
  assert.equal(net.requests.length, 1);
  assert.equal(fallback.mock.callCount(), 1);
});
