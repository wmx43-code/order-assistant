import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { createUpdater } from './updater.mjs';

const base = 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.23/';
const asset = 'Order-Workbench-1.2.23-arm64.zip';
const payload = Buffer.from('0123456789abcdef');
const sha = createHash('sha512').update(payload).digest('base64');

function response(offset, { dropAfter, data = payload, rangeStart = offset, cancel } = {}) {
  const status = offset ? 206 : 200;
  const headers = new Headers({ 'content-length': String(data.length - offset) });
  if (offset) headers.set('content-range', `bytes ${rangeStart}-${data.length - 1}/${data.length}`);
  return {
    ok: true, status, headers,
    body: (async function* () {
      yield data.subarray(offset, dropAfter ? offset + dropAfter : undefined);
      if (dropAfter) {
        cancel?.();
        throw Object.assign(Error('connection reset'), { code: 'ECONNRESET' });
      }
    })(),
  };
}

function tempUpdates(t) {
  const updatesDir = mkdtempSync(join(tmpdir(), 'ow-mac-resume-'));
  t.after(() => rmSync(updatesDir, { recursive: true, force: true }));
  return updatesDir;
}

async function setup(t, serve, { digest = sha, updatesDir = tempUpdates(t) } = {}) {
  const ranges = [];
  let manifestRead = false;
  const updater = createUpdater({
    currentVersion: '1.2.22', platform: 'darwin', arch: 'arm64', updatesDir,
    fetchImpl: async (url, options) => {
      if (url.endsWith('/releases/latest')) return Response.json({
        tag_name: 'v1.2.23',
        assets: [asset, 'latest-mac.yml'].map(name => ({
          name, browser_download_url: base + name, size: name === asset ? payload.length : 0,
        })),
      });
      if (url === base + 'latest-mac.yml') return {
        ok: true, status: 200,
        async text() {
          await setImmediate();
          manifestRead = true;
          return `version: 1.2.23\nfiles:\n  - url: ${asset}\n    sha512: ${digest}\n`;
        },
      };
      assert.equal(url, base + asset);
      assert.equal(manifestRead, true, '必须在开始下载前读取清单');
      ranges.push(new Headers(options.headers).get('range'));
      return serve(ranges.length);
    },
  });
  await updater.check();
  return { updater, ranges, file: join(updatesDir, asset) };
}

test('Windows 安装包先发布时 Mac 等到对应 ZIP 和清单都齐全再提示更新', async t => {
  const names = ['Order-Workbench-Setup-1.2.23-x64.exe', 'latest.yml'];
  const updater = createUpdater({
    currentVersion: '1.2.22', platform: 'darwin', arch: 'arm64', updatesDir: tempUpdates(t),
    fetchImpl: async () => Response.json({
      tag_name: 'v1.2.23',
      assets: names.map(name => ({ name, browser_download_url: base + name })),
    }),
  });
  assert.equal((await updater.check()).hasUpdate, false);
  names.push(asset);
  const incomplete = await updater.check();
  assert.equal(incomplete.hasUpdate, false);
  assert.equal(incomplete.stage, 'idle');
  names.push('latest-mac.yml');
  const ready = await updater.check();
  assert.equal(ready.hasUpdate, true);
  assert.equal(ready.stage, 'available');
  assert.equal(ready.assetName, asset);
});

test('Mac 两次断流后按实际字节位置续传，校验并保存完整文件', async t => {
  const { updater, ranges, file } = await setup(t, n => {
    if (n === 1) return response(0, { dropAfter: 4 });
    if (n === 2) return response(4, { dropAfter: 5 });
    return response(9);
  });
  const ready = await updater.download();
  assert.deepEqual(ranges, [null, 'bytes=4-', 'bytes=9-']);
  assert.equal(ready.stage, 'ready');
  assert.equal(ready.verified, true);
  assert.equal(ready.downloadedBytes, payload.length);
  assert.deepEqual(readFileSync(file), payload);
  assert.equal(existsSync(file + '.part'), false);
});

test('Mac 续传请求收到完整 200 时从头覆盖并重算摘要', async t => {
  const { updater, ranges, file } = await setup(t, n => n === 1 ? response(0, { dropAfter: 7 }) : response(0));
  const ready = await updater.download();
  assert.deepEqual(ranges, [null, 'bytes=7-']);
  assert.equal(ready.verified, true);
  assert.equal(ready.downloadedBytes, payload.length);
  assert.deepEqual(readFileSync(file), payload);
});

test('Mac 单次下载连续中断时最多尝试三次，不得安装残缺文件', async t => {
  const updatesDir = tempUpdates(t);
  const { updater, ranges, file } = await setup(t, n => response((n - 1) * 3, { dropAfter: 3 }), { updatesDir });
  await assert.rejects(updater.download());
  assert.deepEqual(ranges, [null, 'bytes=3-', 'bytes=6-']);
  assert.equal(existsSync(file), false);
  assert.equal(updater.status().verified, false);
  await assert.rejects(updater.installAndRestart(), /尚未就绪/);

  await t.test('重启后新更新器保留相同版本与架构的 .part 文件，从上次断点继续', async t => {
    assert.deepEqual(readFileSync(file + '.part'), payload.subarray(0, 9));
    const next = await setup(t, () => response(9), { updatesDir });
    const ready = await next.updater.download();
    assert.deepEqual(next.ranges, ['bytes=9-']);
    assert.equal(ready.stage, 'ready');
    assert.equal(ready.verified, true);
    assert.deepEqual(readFileSync(file), payload);
    assert.equal(existsSync(file + '.part'), false);
  });
});

test('Mac 拒绝错误 Content-Range，即使响应内容拼接后摘要恰好正确', async t => {
  const { updater, ranges, file } = await setup(t, n => n === 1
    ? response(0, { dropAfter: 4 }) : response(4, { rangeStart: 2 }));
  await assert.rejects(updater.download());
  assert.equal(ranges[1], 'bytes=4-');
  assert.equal(existsSync(file), false);
  assert.equal(updater.status().verified, false);
  await assert.rejects(updater.installAndRestart(), /尚未就绪/);
});

test('Mac 续传后的完整文件 SHA-512 不匹配时拒绝安装', async t => {
  const changed = Buffer.from(payload);
  changed[0] ^= 1;
  const { updater, ranges, file } = await setup(t, n => n === 1
    ? response(0, { dropAfter: 4, data: changed }) : response(4));
  await assert.rejects(updater.download(), /SHA-512/);
  assert.equal(ranges[1], 'bytes=4-');
  assert.equal(existsSync(file), false);
  assert.equal(updater.status().verified, false);
  await assert.rejects(updater.installAndRestart(), /尚未就绪/);
});

test('Mac 缺失有效清单摘要时不请求安装包', async t => {
  const { updater, ranges } = await setup(t, () => response(0), { digest: '' });
  await assert.rejects(updater.download(), /SHA-512/);
  assert.deepEqual(ranges, []);
});

test('Mac 用户主动取消即使同时断流也不继续重试', async t => {
  const { updater, ranges, file } = await setup(t, () => response(0, {
    dropAfter: 6, cancel: () => updater.cancelDownload(),
  }));
  const status = await updater.download();
  assert.deepEqual(ranges, [null]);
  assert.equal(status.stage, 'available');
  assert.equal(status.verified, false);
  assert.equal(existsSync(file), false);
});
