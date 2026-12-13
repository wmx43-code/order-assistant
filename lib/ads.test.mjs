import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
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

test('Mac FlowerBrowser 忽略颜色配置，按含空格的真实 cache 路径读取 BiDi 和 Marionette', t => {
  const profile = path.join(tempProfile(t), 'Library', 'Application Support', 'adspower_global',
    'cwd_global', 'source', 'cache', 'abc123_h280f90_flower');
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'WebDriverBiDiServer.json'), JSON.stringify({ ws_port: 60762 }));
  writeFileSync(path.join(profile, 'MarionetteActivePort'), '60761\n');
  writeFileSync(path.join(profile, 'DevToolsActivePort'), '60001\n');
  const [row] = parsePsOutput([
    '700 /Applications/FlowerBrowser.app/Contents/MacOS/FlowerBrowser --force-color-profile=srgb',
    '--metrics-recording-only --no-first-run --password-store=basic --use-mock-keychain',
    '--export-tagged-pdf --user-data-dir=' + profile + ' --no-default-browser-check',
    '--window-position=0,0 --user-agent=Mozilla/5.0 (Macintosh) --disable-background-mode',
    '--component-updater -foreground --marionette --lang=en --remote-debugging-port=0',
  ].join(' '));
  const env = parseEnvProcess(row);
  assert.equal(env.envId, 'abc123');
  assert.equal(env.profileDir, profile);
  assert.equal(env.kernel, 'flower');
  assert.equal(env.bidiPort, 60762);
  assert.equal(env.marionettePort, 60761);
  assert.equal(env.cdpPort, null);
});

test('Windows 和 Mac 仅匹配完整配置与端口参数，不把后缀或其他参数中的路径当作环境', t => {
  const profile = path.join(tempProfile(t), 'Application Support', 'chrome profile');
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'DevToolsActivePort'), '60341\n/devtools/browser/demo');
  const noise = '--force-color-profile=srgb --log-file=/cache/wrong_1 --note=--remote-debugging-port=9988 --marionette-port=54321';
  for (const arg of ['--user-data-dir="' + profile + '"', '"--user-data-dir=' + profile + '"', '--user-data-dir ' + profile]) {
    const env = parseEnvProcess({ Name: 'chrome.exe', CommandLine:
      'chrome.exe ' + noise + ' ' + arg + ' --remote-debugging-port=0 "https://start.adspower.net/?host=local&id=actual1"' });
    assert.equal(env.envId, 'actual1');
    assert.equal(env.kernel, 'chromium');
    assert.equal(env.profileDir, profile);
    assert.equal(env.cdpPort, 60341);
  }
  const win = parseEnvProcess({ Name: 'SunBrowser.exe', CommandLine:
    'SunBrowser.exe --force-color-profile=srgb --user-data-dir="C:\\Ads Power\\cache\\abc123_1" --remote-debugging-port="9222"' });
  assert.equal(win.profileDir, 'C:\\Ads Power\\cache\\abc123_1');
  assert.equal(win.envId, 'abc123');
  assert.equal(win.cdpPort, 9222);
});

test('环境来源冲突、嵌套 URL 或无关的 cache 目录均不能绑定到浏览器端口', () => {
  for (const args of [
    '--user-data-dir=/cache/aaa_1 https://start.adspower.net/?id=bbb',
    '--user-data-dir=/cache/aaa_1 --user-data-dir=/cache/bbb_2',
    '--log-file=/cache/aaa_1 --force-color-profile=srgb',
    '--user-data-dir=/tmp/profile https://example.org/?next=https://start.adspower.net/?id=aaa',
    'https://start.adspower.net/?id=aaa&id=bbb',
  ]) {
    assert.equal(parseEnvProcess({ Name:'chrome.exe', CommandLine:'chrome.exe --remote-debugging-port=9222 ' + args }), null);
  }
});

test('Mac 配置路径含空格且后接网址时，Chromium 和 Flower 均读取对应环境的动态端口', t => {
  const profile = path.join(tempProfile(t), 'Application Support');
  mkdirSync(profile);
  writeFileSync(path.join(profile, 'DevToolsActivePort'), '58101\n/devtools/browser/demo');
  writeFileSync(path.join(profile, 'WebDriverBiDiServer.json'), JSON.stringify({ws_port:58102}));
  const rows = parsePsOutput([
    '321 /Applications/SunBrowser.app/Contents/MacOS/SunBrowser --remote-debugging-port=0 --user-data-dir=' + profile + ' https://start.adspower.net/?id=abc',
    '322 /Applications/FlowerBrowser.app/Contents/MacOS/FlowerBrowser --marionette -profile "' + profile + '" https://start.adspower.net/?id=def',
  ].join('\n')).map(parseEnvProcess);
  assert.equal(rows[0].cdpPort, 58101);
  assert.equal(rows[1].bidiPort, 58102);
  assert.deepEqual(rows.map(r => r.profileDir), [profile,profile]);
  const quoted = parseEnvProcess({Name:'SunBrowser.exe', CommandLine: '"--user-data-dir=' + profile + '" --remote-debugging-port=0 https://start.adspower.net/?id=abc'});
  assert.equal(quoted.cdpPort,58101);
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
