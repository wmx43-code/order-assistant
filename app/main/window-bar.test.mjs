import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { captionColors, windowChrome } from './window-bar.mjs';

test('Windows 标题栏保留原生控件，Mac 保留左上角窗口按钮，其他平台仍使用默认边框', () => {
  const windows = windowChrome('win32');
  assert.equal(windows.titleBarStyle, 'hidden');
  assert.deepEqual(windows.titleBarOverlay, { ...captionColors(false), height: 32 });
  assert.notEqual(captionColors(true).symbolColor, captionColors(false).symbolColor);
  assert.deepEqual(windowChrome('darwin').trafficLightPosition, { x: 14, y: 9 });
  assert.deepEqual(windowChrome('linux'), {});
});

test('标题栏桥仅在启用内置顶栏的平台提供主题操作', async () => {
  const source = readFileSync(new URL('../preload.cjs', import.meta.url), 'utf8');
  for (const platform of ['win32', 'darwin', 'linux']) {
    let api;
    const calls = [];
    runInNewContext(source, { process: { platform }, require: () => ({
      contextBridge: { exposeInMainWorld: (_, value) => { api = value; } },
      ipcRenderer: { invoke: (...args) => calls.push(args) },
    }) });
    if (platform === 'linux') {
      assert.equal(api.windowBar, undefined);
      continue;
    }
    assert.equal(api.windowBar.platform, platform);
    await api.windowBar.theme(true);
    assert.deepEqual(calls, [['agent:setCaptionTheme', true]]);
  }
});
