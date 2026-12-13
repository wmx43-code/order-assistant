import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import {
  createUpdater,
  startUpdateChecks,
  detectMacAppBundle,
  isAllowedUpdateUrl,
  isNewerVersion,
  parseManifestSha512,
  pickInAppAsset,
  pickReleaseAsset,
} from './updater.mjs';

test('启动五秒和每半小时检查更新，下载期间跳过，关闭后不再触发',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let checks=0, stage='idle';
  const stop=startUpdateChecks({status:()=>({stage}),check:async()=>{checks++}});
  t.mock.timers.tick(4999);
  assert.equal(checks,0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(checks,1);
  stage='downloading';
  t.mock.timers.tick(1800000);
  assert.equal(checks,1);
  stage='available';
  t.mock.timers.tick(1800000);
  await Promise.resolve();
  assert.equal(checks,2);
  stop();
  t.mock.timers.tick(1800000);
  assert.equal(checks,2);
});

test('右上角一键更新缺少校验值时不退出，清单恢复后重试，连点只安装一次',async t=>{
  const updatesDir=mkdtempSync(path.join(os.tmpdir(),'ow-one-click-'));
  t.after(()=>rmSync(updatesDir,{recursive:true,force:true}));
  const payload=Buffer.from('mock-setup');
  const sha=createHash('sha512').update(payload).digest('base64');
  const name='Order-Workbench-Setup-1.2.15-x64.exe';
  const url='https://github.com/wmx43-code/order-assistant/releases/download/v1.2.15/';
  let valid=false, quit=0, starts=0;
  const up=createUpdater({
    currentVersion:'1.2.14',platform:'win32',arch:'x64',updatesDir,quitDelayMs:0,
    quitApp:()=>{quit++},
    spawnImpl:(_file,args)=>{starts++;assert.deepEqual(args,['/S','--updated','--force-run']);},
    fetchImpl:async target=>{
      if (target.endsWith('/releases/latest')) return Response.json({tag_name:'v1.2.15',
        assets:[name,'latest.yml'].map(name=>({name,browser_download_url:url+name}))});
      if (target.endsWith('latest.yml')) return new Response(valid ? `path: ${name}\nsha512: ${sha}` : '');
      return new Response(payload);
    },
  });
  await up.check();
  await assert.rejects(up.downloadAndRestart(),/SHA-512/);
  assert.equal(starts,0);
  assert.equal(quit,0);
  valid=true;
  const [a,b]=await Promise.all([up.downloadAndRestart(),up.downloadAndRestart()]);
  assert.equal(a.mode,'win-nsis');
  assert.deepEqual(a,b);
  assert.equal(starts,1);
  assert.equal(quit,1);
});

test('版本号比较识别正式版升级与预发布版', () => {
  assert.equal(isNewerVersion('1.0.1', '1.0.0'), true);
  assert.equal(isNewerVersion('v1.2.0', '1.1.9'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);
  assert.equal(isNewerVersion('0.9.9', '1.0.0'), false);
  assert.equal(isNewerVersion('1.0.0', '1.0.0-beta.1'), true);
  assert.equal(isNewerVersion('1.0.0-beta.1', '1.0.0'), false);
});

test('按平台和架构挑选对应安装包资产', () => {
  const assets = [
    { name: 'Order-Workbench-Setup-1.1.0-x64.exe', browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.1.0/Order-Workbench-Setup-1.1.0-x64.exe' },
    { name: 'Order-Workbench-1.1.0-arm64.dmg', browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.1.0/Order-Workbench-1.1.0-arm64.dmg' },
    { name: 'Order-Workbench-1.1.0-x64.dmg', browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.1.0/Order-Workbench-1.1.0-x64.dmg' },
    { name: 'Order-Workbench-1.1.0-arm64.zip', browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.1.0/Order-Workbench-1.1.0-arm64.zip' },
    { name: 'Order-Workbench-1.1.0-x64.zip', browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.1.0/Order-Workbench-1.1.0-x64.zip' },
  ];
  assert.equal(pickReleaseAsset(assets, 'win32', 'x64')?.name, 'Order-Workbench-Setup-1.1.0-x64.exe');
  assert.equal(pickReleaseAsset(assets, 'darwin', 'arm64')?.name, 'Order-Workbench-1.1.0-arm64.dmg');
  assert.equal(pickReleaseAsset(assets, 'darwin', 'x64')?.name, 'Order-Workbench-1.1.0-x64.dmg');
  assert.equal(pickInAppAsset(assets, 'win32', 'x64')?.name, 'Order-Workbench-Setup-1.1.0-x64.exe');
  assert.equal(pickInAppAsset(assets, 'darwin', 'arm64')?.name, 'Order-Workbench-1.1.0-arm64.zip');
  assert.equal(pickInAppAsset(assets, 'darwin', 'x64')?.name, 'Order-Workbench-1.1.0-x64.zip');
  const intelOnly = assets.filter(asset => asset.name.includes('x64'));
  assert.equal(pickInAppAsset(intelOnly, 'darwin', 'arm64'), null);
  assert.equal(pickReleaseAsset(intelOnly, 'darwin', 'arm64'), null);
});

test('解析 latest.yml 与 latest-mac.yml 中的 SHA-512 摘要', () => {
  const macYml = [
    'version: 1.2.0',
    'files:',
    '  - url: Order-Workbench-1.2.0-x64.zip',
    '    sha512: X64ZIPHASH==',
    '    size: 100',
    '  - url: Order-Workbench-1.2.0-arm64.zip',
    '    sha512: ARM64ZIPHASH==',
    '    size: 101',
    'path: Order-Workbench-1.2.0-arm64.zip',
    'sha512: ARM64ZIPHASH==',
  ].join('\n');
  assert.equal(parseManifestSha512(macYml, 'Order-Workbench-1.2.0-x64.zip'), 'X64ZIPHASH==');
  assert.equal(parseManifestSha512(macYml, 'Order-Workbench-1.2.0-arm64.zip'), 'ARM64ZIPHASH==');
  assert.equal(parseManifestSha512(macYml, 'missing.zip'), null);
});

test('更新检查仅放行本仓库 GitHub Releases 链接，并在检测到新版本时返回下载链接', async () => {
  assert.equal(isAllowedUpdateUrl('https://github.com/wmx43-code/order-assistant/releases/tag/v1.1.0'), true);
  assert.equal(isAllowedUpdateUrl('https://evil.example.com/setup.exe'), false);
  const opened = [];
  const updater = createUpdater({
    currentVersion: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    openExternal: async url => { opened.push(url); },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      async json() {
        return {
          tag_name: 'v1.1.0',
          html_url: 'https://github.com/wmx43-code/order-assistant/releases/tag/v1.1.0',
          body: '新增 macOS 支持与自动提醒更新',
          published_at: '2026-12-11T12:00:00Z',
          assets: [
            { name: 'Order-Workbench-1.1.0-arm64.dmg', browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.1.0/Order-Workbench-1.1.0-arm64.dmg' },
          ],
        };
      },
    }),
  });
  const result = await updater.check();
  assert.equal(result.hasUpdate, true);
  assert.equal(result.latestVersion, '1.1.0');
  assert.equal(result.assetName, 'Order-Workbench-1.1.0-arm64.dmg');
  await updater.openDownload();
  assert.equal(opened[0], 'https://github.com/wmx43-code/order-assistant/releases/download/v1.1.0/Order-Workbench-1.1.0-arm64.dmg');
});

test('Windows 应用内下载支持授权重定向、SHA-512 校验与一键重启安装', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ow-updater-win-'));
  try {
    const payload = Buffer.from('MZ-fake-nsis-installer-payload-1234567890');
    const sha512 = createHash('sha512').update(payload).digest('base64');
    const statuses = [];
    const spawns = [];
    let quitCalled = false;

    const updater = createUpdater({
      currentVersion: '1.1.1',
      platform: 'win32',
      arch: 'x64',
      updatesDir: tmpDir,
      quitDelayMs: 0,
      onStatus: s => statuses.push(s.stage),
      spawnImpl: (cmd, args, opts) => {
        spawns.push({ cmd, args, opts });
        return { unref() {} };
      },
      quitApp: () => { quitCalled = true; },
      fetchImpl: async url => {
        if (url.includes('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                tag_name: 'v1.2.0',
                html_url: 'https://github.com/wmx43-code/order-assistant/releases/tag/v1.2.0',
                body: '应用内更新',
                assets: [
                  {
                    name: 'Order-Workbench-Setup-1.2.0-x64.exe',
                    size: payload.length,
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/Order-Workbench-Setup-1.2.0-x64.exe',
                  },
                  {
                    name: 'latest.yml',
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/latest.yml',
                  },
                ],
              };
            },
          };
        }
        if (url.endsWith('/latest.yml')) {
          return {
            ok: true,
            status: 200,
            async text() {
              return `version: 1.2.0\nfiles:\n  - url: Order-Workbench-Setup-1.2.0-x64.exe\n    sha512: ${sha512}\n`;
            },
          };
        }
        if (url.includes('github.com/wmx43-code/order-assistant/releases/download')) {
          return {
            ok: false,
            status: 302,
            headers: new Headers({ location: 'https://release-assets.githubusercontent.com/installer.exe' }),
          };
        }
        if (url === 'https://release-assets.githubusercontent.com/installer.exe') {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-length': String(payload.length) }),
            body: (async function* () {
              yield payload.subarray(0, 10);
              yield payload.subarray(10);
            })(),
          };
        }
        throw Error(`unexpected url: ${url}`);
      },
    });

    const checked = await updater.check();
    assert.equal(checked.hasUpdate, true);
    assert.equal(checked.stage, 'available');

    const downloaded = await updater.download();
    assert.equal(downloaded.stage, 'ready');
    assert.equal(downloaded.verified, true);
    assert.equal(downloaded.percent, 100);
    assert.ok(downloaded.downloadedPath && existsSync(downloaded.downloadedPath));
    assert.deepEqual(readFileSync(downloaded.downloadedPath), payload);
    assert.ok(statuses.includes('downloading'));
    assert.ok(statuses.includes('verifying'));
    assert.ok(statuses.includes('ready'));

    const installRes = await updater.installAndRestart();
    assert.equal(installRes.ok, true);
    assert.equal(installRes.mode, 'win-nsis');
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].cmd, downloaded.downloadedPath);
    assert.equal(spawns[0].opts.detached, true);
    assert.equal(quitCalled, true);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('下载校验发现 SHA-512 不匹配或非法重定向时立即拒绝并清理临时文件', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ow-updater-sec-'));
  try {
    const updater = createUpdater({
      currentVersion: '1.1.1',
      platform: 'win32',
      arch: 'x64',
      updatesDir: tmpDir,
      fetchImpl: async url => {
        if (url.includes('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                tag_name: 'v1.2.0',
                html_url: 'https://github.com/wmx43-code/order-assistant/releases/tag/v1.2.0',
                assets: [
                  {
                    name: 'Order-Workbench-Setup-1.2.0-x64.exe',
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/Order-Workbench-Setup-1.2.0-x64.exe',
                  },
                  {
                    name: 'latest.yml',
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/latest.yml',
                  },
                ],
              };
            },
          };
        }
        if (url.endsWith('/latest.yml')) {
          return {
            ok: true,
            status: 200,
            async text() {
              return 'version: 1.2.0\nfiles:\n  - url: Order-Workbench-Setup-1.2.0-x64.exe\n    sha512: EXPECTEDHASH==\n';
            },
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          body: (async function* () { yield Buffer.from('tampered-bytes'); })(),
        };
      },
    });

    await updater.check();
    await assert.rejects(() => updater.download(), /SHA-512/);
    assert.equal(existsSync(path.join(tmpDir, 'Order-Workbench-Setup-1.2.0-x64.exe')), false);
    assert.equal(existsSync(path.join(tmpDir, 'Order-Workbench-Setup-1.2.0-x64.exe.part')), false);

    const evilUpdater = createUpdater({
      currentVersion: '1.1.1',
      platform: 'win32',
      arch: 'x64',
      updatesDir: tmpDir,
      fetchImpl: async url => {
        if (url.includes('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                tag_name: 'v1.2.0',
                html_url: 'https://github.com/wmx43-code/order-assistant/releases/tag/v1.2.0',
                assets: [
                  {
                    name: 'Order-Workbench-Setup-1.2.0-x64.exe',
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/Order-Workbench-Setup-1.2.0-x64.exe',
                  },
                ],
              };
            },
          };
        }
        return {
          ok: false,
          status: 302,
          headers: new Headers({ location: 'https://evil.example.com/malware.exe' }),
        };
      },
    });
    await evilUpdater.check();
    await assert.rejects(() => evilUpdater.download(), /非授权更新地址/);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('macOS 在解包前复核下载及缓存的 SHA-512，文件变化或丢失时保留当前应用并允许重下', async t => {
  const zip = Buffer.alloc(140000, 42);
  const sha = createHash('sha512').update(zip).digest('base64');
  const name = 'Order-Workbench-1.2.0-arm64.zip';
  const base = 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/';
  for (const source of ['download', 'cached-download', 'cached-check', 'missing']) {
    await t.test(source, async t => {
      const updatesDir = mkdtempSync(path.join(os.tmpdir(), 'ow-mac-sha-'));
      t.after(() => rmSync(updatesDir, { recursive: true, force: true }));
      const file = path.join(updatesDir, name);
      let downloads = 0, requests = 0, unpacked = 0, starts = 0, quits = 0;
      const updater = createUpdater({
        currentVersion: '1.1.0', platform: 'darwin', arch: 'arm64', updatesDir, isPackaged: true,
        appExecPath: updatesDir.replace(/\\/g, '/') + '/Order Workbench.app/Contents/MacOS/Order Workbench',
        quitDelayMs: 0, quitApp: () => { quits++; },
        spawnImpl: () => { starts++; throw Error('unexpected swap'); },
        runMacTool: async () => { unpacked++; throw Error('test preflight'); },
        fetchImpl: async url => {
          requests++;
          if (url.endsWith('/releases/latest')) return Response.json({
            tag_name: 'v1.2.0',
            assets: [name, 'latest-mac.yml'].map(name => ({ name, browser_download_url: base + name })),
          });
          if (url.endsWith('/latest-mac.yml')) return new Response(`path: ${name}\nsha512: ${sha}`);
          downloads++;
          return new Response(zip);
        },
      });
      if (source === 'cached-check') writeFileSync(file, zip);
      await updater.check();
      if (source === 'cached-download') writeFileSync(file, zip);
      if (source !== 'cached-check') await updater.download();
      assert.equal(downloads, source.startsWith('cached') ? 0 : 1);
      assert.equal(updater.status().stage, 'ready');
      const previousRequests = requests;
      await assert.rejects(updater.installAndRestart(), /test preflight/);
      assert.equal(unpacked, 1);
      if (source === 'missing') rmSync(file);
      else {
        const changed = Buffer.from(zip);
        changed[changed.length - 1] ^= 1;
        writeFileSync(file, changed);
      }
      await assert.rejects(updater.installAndRestart(), /SHA-512.*重新下载/);
      assert.equal(requests, previousRequests);
      assert.equal(unpacked, 1);
      assert.equal(starts, 0);
      assert.equal(quits, 0);
      assert.equal(updater.status().stage, 'available');
      assert.equal(updater.status().verified, false);
      assert.equal(updater.status().downloadedPath, null);
      assert.equal(updater.status().percent, 0);
      const previousDownloads = downloads;
      assert.equal((await updater.download()).stage, 'ready');
      assert.equal(downloads, previousDownloads + 1);
      await assert.rejects(updater.installAndRestart(), /test preflight/);
      assert.equal(unpacked, 2);
    });
  }
});

test('macOS 打包应用使用 zip 替换脚本实现应用内无缝重启更新', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ow-updater-mac-'));
  try {
    const fakeAppsDir = path.join(tmpDir, 'Applications');
    mkdirSync(fakeAppsDir, { recursive: true });
    const fakeAppBundle = `${fakeAppsDir.replace(/\\/g, '/')}/Order Workbench.app`;
    const fakeExecPath = `${fakeAppBundle}/Contents/MacOS/Order Workbench`;
    assert.equal(detectMacAppBundle(fakeExecPath), fakeAppBundle);

    const zipBytes = Buffer.from('PK\x03\x04fake-mac-app-zip');
    const sha512 = createHash('sha512').update(zipBytes).digest('base64');
    const spawns = [];
    let fault = '', staging;
    const tools = [];
    let quitCalled = false;

    const updater = createUpdater({
      currentVersion: '1.1.1',
      platform: 'darwin',
      arch: 'arm64',
      updatesDir: tmpDir,
      appExecPath: fakeExecPath,
      isPackaged: true,
      pid: 4242,
      quitDelayMs: 0,
      runMacTool: async (cmd, args) => {
        tools.push(cmd);
        if (cmd === '/usr/bin/ditto') {
          assert.equal(args[0], '-xk');
          staging = path.dirname(args[2]);
          const signature = path.join(args[2], 'Order Workbench.app', 'Contents', '_CodeSignature');
          mkdirSync(signature, { recursive: true });
          if (fault !== 'missing') writeFileSync(path.join(signature, 'CodeResources'), 'test');
        } else if (cmd === '/usr/libexec/PlistBuddy') {
          return { stdout: {
            'Print :CFBundleIdentifier': fault === 'id' ? 'other' : 'com.wmx43code.orderworkbench',
            'Print :CFBundleShortVersionString': fault === 'version' ? '1.0.0' : '1.2.0',
            'Print :CFBundleExecutable': 'Order Workbench',
          }[args[1]] + '\n' };
        } else if (cmd === '/usr/bin/file') {
          return { stdout: 'Mach-O 64-bit executable ' + (fault === 'arch' ? 'x86_64' : 'arm64') };
        } else {
          assert.equal(cmd, '/usr/bin/codesign');
          assert.deepEqual(args.slice(0, 3), ['--verify', '--deep', '--strict']);
          if (fault === 'signature') throw Error('invalid signature');
        }
      },
      spawnImpl: (cmd, args, opts) => {
        const child = new EventEmitter();
        child.unref = () => {};
        queueMicrotask(() => {
          if (fault === 'spawn') return child.emit('error', Error('spawn failed'));
          spawns.push({ cmd, args, opts });
          child.emit('spawn');
        });
        return child;
      },
      quitApp: () => { quitCalled = true; },
      fetchImpl: async url => {
        if (url.includes('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                tag_name: 'v1.2.0',
                html_url: 'https://github.com/wmx43-code/order-assistant/releases/tag/v1.2.0',
                assets: [
                  {
                    name: 'Order-Workbench-1.2.0-arm64.dmg',
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/Order-Workbench-1.2.0-arm64.dmg',
                  },
                  {
                    name: 'Order-Workbench-1.2.0-arm64.zip',
                    size: zipBytes.length,
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/Order-Workbench-1.2.0-arm64.zip',
                  },
                  {
                    name: 'latest-mac.yml',
                    browser_download_url: 'https://github.com/wmx43-code/order-assistant/releases/download/v1.2.0/latest-mac.yml',
                  },
                ],
              };
            },
          };
        }
        if (url.endsWith('/latest-mac.yml')) {
          return {
            ok: true,
            status: 200,
            async text() {
              return `version: 1.2.0\nfiles:\n  - url: Order-Workbench-1.2.0-arm64.zip\n    sha512: ${sha512}\n`;
            },
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': String(zipBytes.length) }),
          body: (async function* () { yield zipBytes; })(),
        };
      },
    });

    const checked = await updater.check();
    assert.equal(checked.assetName, 'Order-Workbench-1.2.0-arm64.zip');

    const downloaded = await updater.download();
    assert.equal(downloaded.stage, 'ready');
    assert.equal(downloaded.verified, true);

    for (const [problem, message] of [
      ['missing', /缺少应用根签名/], ['id', /CFBundleIdentifier/], ['version', /CFBundleShortVersionString/],
      ['arch', /架构不匹配/], ['signature', /invalid signature/], ['spawn', /spawn failed/],
    ]) {
      fault = problem;
      await assert.rejects(updater.installAndRestart(), message);
      assert.equal(quitCalled, false);
      assert.equal(spawns.length, 0);
      assert.equal(updater.status().stage, 'ready');
      assert.equal(existsSync(staging), false);
    }
    fault = '';
    tools.length = 0;
    const installRes = await updater.downloadAndRestart();
    assert.equal(installRes.ok, true);
    assert.equal(installRes.mode, 'macos-zip-swap');
    assert.equal(spawns.length, 1);
    assert.equal(spawns[0].cmd, '/bin/sh');
    assert.equal(spawns[0].args[1], '4242');
    assert.equal(spawns[0].args[2], downloaded.downloadedPath);
    assert.equal(spawns[0].args[3], fakeAppBundle);
    assert.equal(spawns[0].args[4], staging);
    assert.equal(tools.at(-1), '/usr/bin/codesign');
    const script = readFileSync(spawns[0].args[0], 'utf8');
    assert.doesNotMatch(script, /xattr|quarantine/);
    assert.match(script, /if kill -0 .*then exit 1/);
    assert.match(script, /mv "\$BACKUP_PATH" "\$APP_PATH"/);
    assert.ok(script.indexOf('if ! /usr/bin/open') < script.indexOf('rm -rf "$BACKUP_PATH"'));
    assert.equal(quitCalled, true);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('更新安装完成后，新版本启动检查会自动清理当前及更旧版本的安装包，但保留更新版本的缓存包', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'ow-updater-clean-'));
  try {
    const { writeFileSync } = await import('node:fs');
    const oldExe = path.join(tmpDir, 'Order-Workbench-Setup-1.2.0-x64.exe');
    const curExe = path.join(tmpDir, 'Order-Workbench-Setup-1.2.3-x64.exe');
    const partFile = path.join(tmpDir, 'Order-Workbench-Setup-1.2.4-x64.exe.part');
    const futureExe = path.join(tmpDir, 'Order-Workbench-Setup-1.3.0-x64.exe');
    writeFileSync(oldExe, 'old');
    writeFileSync(curExe, 'cur');
    writeFileSync(partFile, 'part');
    writeFileSync(futureExe, 'future');

    const updater = createUpdater({
      currentVersion: '1.2.3',
      platform: 'win32',
      arch: 'x64',
      updatesDir: tmpDir,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { tag_name: 'v1.2.3', html_url: 'https://github.com/wmx43-code/order-assistant/releases/tag/v1.2.3', assets: [] };
        },
      }),
    });

    await updater.check();
    assert.equal(existsSync(oldExe), false);
    assert.equal(existsSync(curExe), false);
    assert.equal(existsSync(partFile), false);
    assert.equal(existsSync(futureExe), true);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
