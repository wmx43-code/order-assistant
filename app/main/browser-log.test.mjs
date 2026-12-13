import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowserLog } from './browser-log.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'ow-browser-log-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'browser-status.log');
  const rows = async () => (await readFile(file, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { record: createBrowserLog(dir), file, rows };
}

test('浏览器日志仅写入白名单数据，端口、标签、动作与异常均不能夹带原文', async t => {
  const { record, rows } = await fixture(t);
  const secret = 'https://secret.invalid/?token=x\n/Users/private/path';
  await record(secret, null);
  await record('status', {
    edge: { running: false, port: 9222, name: secret }, hint: '端口未提供接口（HTTP 404）' + secret,
    dxm: { loggedIn: false, tab: true, url: secret },
    canva: { loggedIn: null, materialsTab: false, makeTab: secret },
  });
  await record('open', null, Object.assign(Error('启动超时 ' + secret), { code: secret }));
  await record('status', { edge: { port: secret }, dxm: { loggedIn: secret } }, Error(secret));
  const entries = await rows();
  assert.equal(entries.length, 3);
  assert.doesNotMatch(JSON.stringify(entries), /secret|private|token|启动超时|未提供/);
  const [{ time, ...first }, second, third] = entries;
  assert.equal(new Date(time).toISOString(), time);
  assert.deepEqual(first, {
    action: 'status', port: 9222, connected: false, dxmLogin: false, canvaLogin: null,
    dxmTab: true, materialsTab: false, makeTab: null, code: 'HTTP_404',
  });
  assert.equal(second.code, 'TIMEOUT');
  assert.equal(third.code, 'ERROR');
  assert.equal(third.port, null);
  assert.equal(third.dxmLogin, null);
});

test('验证页只留下待验证代号，不记录验证详情', async t => {
  const { record, rows } = await fixture(t);
  await record('status', {canva:{verificationRequired:true,loggedIn:null},hint:'private-ray-id'});
  const [entry] = await rows();
  assert.equal(entry.code,'CANVA_VERIFICATION_REQUIRED');
  assert.doesNotMatch(JSON.stringify(entry), /private/);
});

test('并发轮询按顺序写入，仅状态、诊断码变化和显式打开操作留下记录', async t => {
  const { record, rows } = await fixture(t);
  const state = { edge: { running: true, port: 53149 }, dxm: { tab: true, loggedIn: true } };
  await Promise.all([
    record('status', state), record('status', { ...state, hint: 'another hint' }),
    record('status', { ...state, dxm: { tab: true, loggedIn: false } }),
    record('status', null, Error('HTTP 404')), record('status', null, Error('HTTP 404 again')),
    record('status', null, Error('timeout')), record('open', state),
  ]);
  assert.deepEqual((await rows()).map(r => [r.action, r.dxmLogin, r.code]), [
    ['status', true, null], ['status', false, null], ['status', null, 'HTTP_404'],
    ['status', null, 'TIMEOUT'], ['open', true, null],
  ]);
});

test('日志写入失败不影响下一次轮询，达到上限后只保留一个备份', async t => {
  const { record, file, rows } = await fixture(t);
  await mkdir(file);
  await record('status', null);
  await rmdir(file);
  await writeFile(file + '.1', 'old');
  const previous = 'a'.repeat(128 * 1024);
  await writeFile(file, previous);
  await record('status', null);
  assert.equal(await readFile(file + '.1', 'utf8'), previous);
  assert.equal((await rows()).length, 1);
});
