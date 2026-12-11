import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnvProcess, parsePsOutput } from './ads.mjs';

function tempProfile(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ads-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Chromium 固定调试端口从命令行读取', () => {
  const env = parseEnvProcess({
    ProcessId: 100,
    Name: 'SunBrowser.exe',
    CommandLine: 'C:\\SunBrowser\\SunBrowser.exe --no-first-run --user-data-dir=C:\\profiles\\aaa_1 --remote-debugging-port=9222 https://start.adspower.net/?id=aaa',
  });
  assert.equal(env.envId, 'aaa');
  assert.equal(env.kernel, 'chromium');
  assert.equal(env.cdpPort, 9222);
});

test('remote-debugging-port=0 时从 DevToolsActivePort 读实际端口', (t) => {
  const profile = tempProfile(t);
  writeFileSync(path.join(profile, 'DevToolsActivePort'), '58981\r\n/devtools/browser/c463c96b\r\n');
  const env = parseEnvProcess({
    ProcessId: 101,
    Name: 'SunBrowser.exe',
    CommandLine: `C:\\SunBrowser\\SunBrowser.exe --user-data-dir=${profile} --remote-debugging-port=0 https://start.adspower.net/?id=k1eonnd0&host=127.0.0.1:20725`,
  });
  assert.equal(env.envId, 'k1eonnd0');
  assert.equal(env.kernel, 'chromium');
  assert.equal(env.cdpPort, 58981);
});

test('动态端口文件尚未写出时不报错，视为该环境暂不可用', (t) => {
  const profile = tempProfile(t);
  const env = parseEnvProcess({
    ProcessId: 102,
    Name: 'SunBrowser.exe',
    CommandLine: `C:\\SunBrowser\\SunBrowser.exe --user-data-dir=${profile} --remote-debugging-port=0 https://start.adspower.net/?id=bbb`,
  });
  assert.equal(env.kernel, 'chromium');
  assert.equal(env.cdpPort, null);
});

test('DevToolsActivePort 内容损坏时不采用', (t) => {
  const profile = tempProfile(t);
  writeFileSync(path.join(profile, 'DevToolsActivePort'), 'not-a-port\n');
  const env = parseEnvProcess({
    ProcessId: 103,
    Name: 'SunBrowser.exe',
    CommandLine: `C:\\SunBrowser\\SunBrowser.exe --user-data-dir=${profile} --remote-debugging-port=0 https://start.adspower.net/?id=ccc`,
  });
  assert.equal(env.cdpPort, null);
});

test('FlowerBrowser 仍从 WebDriverBiDiServer.json 读 BiDi 端口', (t) => {
  const profile = tempProfile(t);
  writeFileSync(path.join(profile, 'WebDriverBiDiServer.json'), JSON.stringify({ ws_port: 59313 }));
  const env = parseEnvProcess({
    ProcessId: 104,
    Name: 'FlowerBrowser.exe',
    CommandLine: `C:\\FlowerBrowser\\FlowerBrowser.exe --marionette --user-data-dir=${profile} --remote-debugging-port=0 https://start.adspower.net/?id=ddd`,
  });
  assert.equal(env.envId, 'ddd');
  assert.equal(env.kernel, 'flower');
  assert.equal(env.bidiPort, 59313);
  assert.equal(env.cdpPort, null);
});

test('非 AdsPower 进程不做环境识别', () => {
  assert.equal(parseEnvProcess({ ProcessId: 105, Name: 'chrome.exe', CommandLine: 'chrome.exe --remote-debugging-port=9222' }), null);
});

test('macOS/POSIX ps 输出正确识别 AdsPower 主浏览器进程并忽略渲染子进程', () => {
  const sample = [
    '  421 /Applications/SunBrowser.app/Contents/MacOS/SunBrowser --user-data-dir=/tmp/ads/env1 --remote-debugging-port=9333 https://start.adspower.net/?id=env1',
    '  422 /Applications/SunBrowser.app/Contents/MacOS/SunBrowser --type=renderer --user-data-dir=/tmp/ads/env1 https://start.adspower.net/?id=env1',
    '  500 /Applications/Safari.app/Contents/MacOS/Safari',
  ].join('\n');
  const procs = parsePsOutput(sample);
  assert.equal(procs.length, 1);
  assert.equal(procs[0].ProcessId, 421);
  const env = parseEnvProcess(procs[0]);
  assert.equal(env.envId, 'env1');
  assert.equal(env.cdpPort, 9333);
});
