import test from 'node:test';
import assert from 'node:assert/strict';
import { createUpdater, isAllowedUpdateUrl, isNewerVersion, pickReleaseAsset } from './updater.mjs';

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
  ];
  assert.equal(pickReleaseAsset(assets, 'win32', 'x64')?.name, 'Order-Workbench-Setup-1.1.0-x64.exe');
  assert.equal(pickReleaseAsset(assets, 'darwin', 'arm64')?.name, 'Order-Workbench-1.1.0-arm64.dmg');
  assert.equal(pickReleaseAsset(assets, 'darwin', 'x64')?.name, 'Order-Workbench-1.1.0-x64.dmg');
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
