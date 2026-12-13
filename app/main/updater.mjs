import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, accessSync, constants as fsConstants, existsSync, mkdirSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { lstat, mkdtemp, open, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

export const GITHUB_REPO = 'wmx43-code/order-assistant';
const RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
const LATEST_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const MAX_REDIRECTS = 5;

const MACOS_UPDATE_SCRIPT = `#!/bin/sh
set -e
PID="$1"
ZIP_PATH="$2"
APP_PATH="$3"
WORK_DIR="$4"
NEW_APP="$WORK_DIR/unpacked/Order Workbench.app"
BACKUP_PATH="$WORK_DIR/previous.app"
cleanup() {
  if [ -d "$BACKUP_PATH" ]; then
    [ ! -e "$APP_PATH" ] || return 0
    mv "$BACKUP_PATH" "$APP_PATH" || return 0
    /usr/bin/open "$APP_PATH" || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT
i=0
while kill -0 "$PID" 2>/dev/null && [ "$i" -lt 150 ]; do
  sleep 0.2
  i=$((i + 1))
done
if kill -0 "$PID" 2>/dev/null; then exit 1; fi
mv "$APP_PATH" "$BACKUP_PATH"
mv "$NEW_APP" "$APP_PATH"
if ! /usr/bin/open "$APP_PATH"; then
  mv "$APP_PATH" "$NEW_APP"
  exit 1
fi
rm -rf "$BACKUP_PATH"
rm -f "$ZIP_PATH"
`;

// Also used by the macOS release job on the final ZIP before publishing the manifest.
export async function prepareMacUpdate(zip, workDir, arch, version, run = promisify(execFile)) {
  const unpacked = path.join(workDir, 'unpacked');
  const app = path.join(unpacked, 'Order Workbench.app');
  const contents = path.join(app, 'Contents');
  const options = { timeout: 120000 };
  try {
    if (!['arm64', 'x64'].includes(arch)) throw Error('不支持的 Mac 架构');
    await run('/usr/bin/ditto', ['-xk', zip, unpacked], options);
    if (!(await lstat(app)).isDirectory()) throw Error('应用目录异常');
    const seal = await lstat(path.join(contents, '_CodeSignature', 'CodeResources')).catch(() => null);
    if (!seal?.isFile() || !seal.size) throw Error('缺少应用根签名');
    const plist = path.join(contents, 'Info.plist');
    for (const [key, expected] of [
      ['CFBundleIdentifier', 'com.wmx43code.orderworkbench'],
      ['CFBundleShortVersionString', version],
      ['CFBundleExecutable', 'Order Workbench'],
    ]) {
      const { stdout } = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, plist], options);
      if (stdout.trim() !== expected) throw Error(key + ' 不匹配');
    }
    const { stdout } = await run('/usr/bin/file', ['-b', path.join(contents, 'MacOS', 'Order Workbench')], options);
    if (!/Mach-O/.test(stdout) || !(arch === 'arm64' ? /\barm64\b/ : /\bx86_64\b/).test(stdout)) {
      throw Error('应用架构不匹配');
    }
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], options);
    return app;
  } catch (err) {
    throw Error('macOS 更新包检查失败，已保留当前版本。' + err.message);
  }
}

export function parseSemver(raw) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(raw || '').trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || '',
  };
}

export function isNewerVersion(candidate, current) {
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) return false;
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  if (b.prerelease && !a.prerelease) return true;
  if (!b.prerelease && a.prerelease) return false;
  return a.prerelease > b.prerelease;
}

function normalizeAssets(assets) {
  return Array.isArray(assets)
    ? assets.filter(a => typeof a?.name === 'string' && typeof a?.browser_download_url === 'string')
    : [];
}

export function pickReleaseAsset(assets = [], platform = process.platform, arch = process.arch) {
  const list = normalizeAssets(assets);
  if (!list.length) return null;
  const archPattern = arch === 'arm64' ? /arm64|aarch64/i : /x64|amd64|x86_64/i;
  if (platform === 'win32') {
    return (
      list.find(a => /\.exe$/i.test(a.name) && /setup/i.test(a.name) && archPattern.test(a.name)) ||
      list.find(a => /\.exe$/i.test(a.name) && /setup/i.test(a.name)) ||
      list.find(a => /\.exe$/i.test(a.name)) ||
      null
    );
  }
  if (platform === 'darwin') {
    if (!['arm64', 'x64'].includes(arch)) return null;
    return (
      list.find(a => /\.dmg$/i.test(a.name) && archPattern.test(a.name)) ||
      list.find(a => /\.zip$/i.test(a.name) && archPattern.test(a.name)) ||
      null
    );
  }
  return list.find(a => /\.(AppImage|deb|tar\.gz)$/i.test(a.name)) || null;
}

export function pickInAppAsset(assets = [], platform = process.platform, arch = process.arch) {
  const list = normalizeAssets(assets);
  if (!list.length) return null;
  const archPattern = arch === 'arm64' ? /arm64|aarch64/i : /x64|amd64|x86_64/i;
  if (platform === 'darwin') {
    if (!['arm64', 'x64'].includes(arch)) return null;
    return (
      list.find(a => /\.zip$/i.test(a.name) && archPattern.test(a.name)) ||
      list.find(a => /\.dmg$/i.test(a.name) && archPattern.test(a.name)) ||
      null
    );
  }
  return pickReleaseAsset(list, platform, arch);
}

export function pickManifestAsset(assets = [], platform = process.platform) {
  const list = normalizeAssets(assets);
  if (platform === 'win32') return list.find(a => a.name.toLowerCase() === 'latest.yml') || null;
  if (platform === 'darwin') return list.find(a => a.name.toLowerCase() === 'latest-mac.yml') || null;
  return list.find(a => a.name.toLowerCase() === 'latest-linux.yml') || null;
}

function unquoteYaml(raw) {
  const trimmed = String(raw || '').trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function parseManifestSha512(yamlText, filename) {
  if (!yamlText || !filename) return null;
  const target = path.basename(String(filename)).toLowerCase();
  const lines = String(yamlText).split(/\r?\n/);
  let currentUrl = null;
  let topPath = null;
  let topSha = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const itemUrl = /^-\s*url:\s*(.+)$/i.exec(line);
    if (itemUrl) {
      currentUrl = path.basename(unquoteYaml(itemUrl[1])).toLowerCase();
      continue;
    }
    const shaMatch = /^sha512:\s*(.+)$/i.exec(line);
    if (shaMatch) {
      const value = unquoteYaml(shaMatch[1]);
      if (currentUrl && currentUrl === target) return value;
      if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) topSha = value;
      continue;
    }
    const pathMatch = /^path:\s*(.+)$/i.exec(line);
    if (pathMatch && !rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
      topPath = path.basename(unquoteYaml(pathMatch[1])).toLowerCase();
    }
  }
  if (topPath === target && topSha) return topSha;
  return null;
}

export function isAllowedUpdateUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'https:') return false;
    return (
      (parsed.hostname === 'github.com' && parsed.pathname.toLowerCase().startsWith(`/${GITHUB_REPO.toLowerCase()}/`)) ||
      parsed.hostname === 'objects.githubusercontent.com' ||
      parsed.hostname === 'release-assets.githubusercontent.com' ||
      parsed.hostname === 'github-releases.githubusercontent.com'
    );
  } catch {
    return false;
  }
}

export function detectMacAppBundle(execPath) {
  const match = /^(.+?\.app)\/Contents\/MacOS\//.exec(String(execPath || ''));
  return match ? match[1] : null;
}

function safeUnlink(filePath) {
  try {
    if (filePath && existsSync(filePath)) unlinkSync(filePath);
  } catch {
    // ignore cleanup failure
  }
}

async function hashFileSha512(filePath) {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('base64');
}

async function fetchAllowed(url, fetchImpl, { headers = {}, signal } = {}) {
  let currentUrl = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!isAllowedUpdateUrl(currentUrl)) throw Error('已拦截非授权更新地址');
    const res = await fetchImpl(currentUrl, { headers, signal, redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel?.().catch(() => {});
      const loc = res.headers?.get?.('location');
      if (!loc) throw Error(`更新下载重定向缺少目标地址（HTTP ${res.status}）`);
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw Error('更新下载重定向次数过多');
}

async function* iterateBody(res) {
  const body = res.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) yield Buffer.from(value);
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    for await (const chunk of body) {
      if (chunk) yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
    return;
  }
  if (typeof res.arrayBuffer === 'function') {
    yield Buffer.from(await res.arrayBuffer());
    return;
  }
  throw Error('响应体不可读取');
}

// A versioned partial file is never installed. Verify the SHA-512 of the
// entire file (including bytes from a previous run) before renaming it.
async function downloadMacPart({ partPath, expectedSize, request, signal, progress }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    signal.throwIfAborted();
    const partial = await lstat(partPath).catch(() => null);
    if (partial && !partial.isFile()) throw Error('更新缓存文件异常，请检查更新目录');
    let offset = partial?.size || 0;
    if (expectedSize && offset === expectedSize) return offset;
    if (expectedSize && offset > expectedSize) offset = 0;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    const active = AbortSignal.any([signal, controller.signal]);
    let retryable = true;
    try {
      const response = await request(offset, active);
      timeout.refresh();
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers?.get?.('content-range') || '');
      if (response.status === 206) {
        if (!range || Number(range[1]) !== offset || Number(range[2]) !== Number(range[3]) - 1 ||
          (expectedSize && Number(range[3]) !== expectedSize)) {
          await response.body?.cancel?.().catch(() => {});
          retryable = false;
          safeUnlink(partPath);
          throw Error('更新下载的续传范围与安装包不符，请重新下载');
        }
      } else if (response.status === 200) {
        offset = 0; // The server ignored Range. Truncate instead of appending.
      } else {
        await response.body?.cancel?.().catch(() => {});
        if (response.status === 416) safeUnlink(partPath);
        retryable = [408,416,502,503,504].includes(response.status);
        throw Error('下载安装包失败（HTTP ' + response.status + '）');
      }
      const length = Number(response.headers?.get?.('content-length') || 0);
      const total = expectedSize || (response.status === 206 ? Number(range[3]) : length);
      const start = Date.now();
      let bytes = offset, last = 0;
      const file = await open(partPath, offset ? 'a' : 'w');
      try {
        for await (const chunk of iterateBody(response)) {
          active.throwIfAborted();
          timeout.refresh();
          bytes += chunk.length;
          if (total && bytes > total) throw Error('安装包数据超出预期大小');
          await file.writeFile(chunk);
          const now = Date.now();
          if (now - last >= 150 || bytes === total) {
            progress(bytes, total, Math.round((bytes - offset) * 1000 / Math.max(100, now - start)));
            last = now;
          }
        }
      } finally {
        await file.close();
      }
      if (total && bytes !== total) throw Error('安装包下载中断');
      return bytes;
    } catch (error) {
      signal.throwIfAborted();
      if (!retryable || ['ENOSPC','EACCES','EPERM'].includes(error.code) || /非授权|重定向/.test(error.message)) throw error;
      if (attempt === 2) {
        const detail = controller.signal.aborted ? '下载连接超时' : error.message;
        throw Error('Mac 更新下载中断，点击重试可继续下载。' + detail);
      }
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
    await delay(500 * (attempt + 1), undefined, {signal});
  }
}

function writeChunk(stream, chunk) {
  return new Promise((resolve, reject) => {
    const onError = err => {
      stream.off('drain', onDrain);
      reject(err);
    };
    const onDrain = () => {
      stream.off('error', onError);
      resolve();
    };
    if (stream.write(chunk)) {
      resolve();
    } else {
      stream.once('error', onError);
      stream.once('drain', onDrain);
    }
  });
}

function closeStream(stream) {
  return new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.end(() => resolve());
  });
}

export function startUpdateChecks(updater) {
  let stopped = false;
  let timer;
  const schedule = delay => {
    timer = setTimeout(async () => {
      try {
        if (!['downloading','verifying','installing','checking'].includes(updater.status().stage)) await updater.check();
      } catch (error) {
        console.warn('检查更新失败', error.message);
      } finally {
        if (!stopped) schedule(30 * 60 * 1000);
      }
    }, delay);
    timer.unref?.();
  };
  schedule(5000);
  return () => { stopped = true; clearTimeout(timer); };
}

export function createUpdater({
  currentVersion,
  platform = process.platform,
  arch = process.arch,
  updatesDir = null,
  appExecPath = process.execPath,
  isPackaged = false,
  pid = process.pid,
  quitDelayMs = 200,
  fetchImpl = fetch,
  openExternal,
  openPath,
  onStatus,
  spawnImpl = spawn,
  runMacTool,
  quitApp,
} = {}) {
  let activeDownloadPromise = null;
  let restartPromise = null;
  let activeAbort = null;
  let manifestUrl = null;
  let assetSize = 0;
  let verifiedMacSha512 = null;

  let latestState = {
    currentVersion,
    latestVersion: null,
    hasUpdate: false,
    releaseUrl: RELEASES_URL,
    downloadUrl: null,
    assetName: null,
    notes: '',
    publishedAt: null,
    checkedAt: null,
    error: null,
    stage: 'idle',
    downloadedBytes: 0,
    totalBytes: 0,
    percent: 0,
    speedBps: 0,
    downloadedPath: null,
    verified: false,
    inAppSupported: Boolean(updatesDir),
  };

  function status() {
    return { ...latestState };
  }

  function updateState(patch, notify = true) {
    if (patch.verified === false) verifiedMacSha512 = null;
    latestState = { ...latestState, ...patch };
    if (notify && typeof onStatus === 'function') {
      try {
        onStatus(status());
      } catch {
        // ignore listener errors
      }
    }
    return status();
  }

  async function fetchExpectedSha512(assetName, signal, strict = false) {
    if (!manifestUrl || !isAllowedUpdateUrl(manifestUrl)) return null;
    try {
      const res = await fetchAllowed(manifestUrl, fetchImpl, {
        headers: { 'User-Agent': `Order-Workbench/${currentVersion}` },
        signal,
      });
      if (!res.ok) throw Error('HTTP ' + res.status);
      const yamlText = await res.text();
      return parseManifestSha512(yamlText, assetName);
    } catch (error) {
      if (strict) throw Error('读取 Mac 更新校验清单失败。' + error.message);
      return null;
    }
  }

  function cleanupOldUpdates(keepFileName) {
    if (!updatesDir || !existsSync(updatesDir)) return;
    try {
      for (const name of readdirSync(updatesDir)) {
        if (name === keepFileName || name === `${keepFileName}.part`) continue;
        safeUnlink(path.join(updatesDir, name));
      }
    } catch {
      // ignore cleanup failures
    }
  }

  function cleanupInstalledUpdates() {
    if (!updatesDir || !existsSync(updatesDir)) return 0;
    let removed = 0;
    try {
      for (const name of readdirSync(updatesDir)) {
        const full = path.join(updatesDir, name);
        const partial = platform === 'darwin' && /^Order-Workbench-(\d+\.\d+\.\d+)-(arm64|x64)\.zip\.part$/i.exec(name);
        if (partial && partial[2] === arch && isNewerVersion(partial[1], currentVersion)) continue;
        if (name.endsWith('.part') || name === 'apply-macos-update.sh') {
          safeUnlink(full);
          removed += 1;
          continue;
        }
        const verMatch = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(name);
        if (verMatch && !isNewerVersion(verMatch[1], currentVersion)) {
          safeUnlink(full);
          removed += 1;
        }
      }
    } catch {
      // ignore cleanup failures
    }
    return removed;
  }

  async function check() {
    const checkedAt = new Date().toISOString();
    const busy = ['checking','downloading','verifying','installing'].includes(latestState.stage);
    if (busy) return status();

    cleanupInstalledUpdates();
    updateState({ stage: 'checking', error: null });
    try {
      const res = await fetchImpl(LATEST_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Order-Workbench/${currentVersion}`,
        },
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 404) {
        manifestUrl = null;
        assetSize = 0;
        return updateState({
          latestVersion: currentVersion,
          hasUpdate: false,
          releaseUrl: RELEASES_URL,
          downloadUrl: null,
          assetName: null,
          notes: '',
          publishedAt: null,
          checkedAt,
          error: null,
          stage: 'idle',
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 0,
          speedBps: 0,
          downloadedPath: null,
          verified: false,
        });
      }
      if (!res.ok) throw Error(`GitHub API 返回 HTTP ${res.status}`);
      const release = await res.json();
      const latestVersion = String(release.tag_name || release.name || '').replace(/^v/i, '').trim();
      const newer = isNewerVersion(latestVersion, currentVersion);
      const asset = pickInAppAsset(release.assets, platform, arch);
      const manifestAsset = pickManifestAsset(release.assets, platform);
      const releaseUrl = isAllowedUpdateUrl(release.html_url) ? release.html_url : RELEASES_URL;
      const downloadUrl = asset && isAllowedUpdateUrl(asset.browser_download_url) ? asset.browser_download_url : null;
      manifestUrl = manifestAsset && isAllowedUpdateUrl(manifestAsset.browser_download_url) ? manifestAsset.browser_download_url : null;
      assetSize = Number(asset?.size) > 0 ? Number(asset.size) : 0;
      const hasUpdate = newer && (platform !== 'darwin' || Boolean(downloadUrl && (manifestUrl || !updatesDir)));

      let stage = hasUpdate ? 'available' : 'idle';
      let downloadedPath = null;
      let downloadedBytes = 0;
      let percent = 0;
      let verified = false;

      if (hasUpdate && updatesDir && asset?.name) {
        const safeName = path.basename(asset.name);
        const cachedPath = path.join(updatesDir, safeName);
        if (existsSync(cachedPath)) {
          const expectedSha = await fetchExpectedSha512(safeName, AbortSignal.timeout(8000));
          if (expectedSha) {
            try {
              const actualSha = await hashFileSha512(cachedPath);
              if (actualSha === expectedSha) {
                if (platform === 'darwin') verifiedMacSha512 = expectedSha;
                stage = 'ready';
                downloadedPath = cachedPath;
                downloadedBytes = assetSize;
                percent = 100;
                verified = true;
              } else {
                safeUnlink(cachedPath);
              }
            } catch {
              safeUnlink(cachedPath);
            }
          }
        }
      }

      return updateState({
        currentVersion,
        latestVersion: latestVersion || currentVersion,
        hasUpdate,
        releaseUrl,
        downloadUrl,
        assetName: asset?.name || null,
        notes: String(release.body || '').trim().slice(0, 4000),
        publishedAt: release.published_at || null,
        checkedAt,
        error: null,
        stage,
        downloadedBytes,
        totalBytes: assetSize,
        percent,
        speedBps: 0,
        downloadedPath,
        verified,
        inAppSupported: Boolean(updatesDir && downloadUrl && (platform !== 'darwin' || manifestUrl)),
      });
    } catch (error) {
      return updateState({
        checkedAt,
        stage: latestState.hasUpdate ? 'available' : 'error',
        error: error.message || '检查更新失败',
      });
    }
  }

  async function download() {
    if (activeDownloadPromise) return activeDownloadPromise;
    if (['checking','installing'].includes(latestState.stage)) throw Error('正在检查或安装更新，请稍候');
    if (!updatesDir) throw Error('当前环境未配置应用内更新目录');

    activeDownloadPromise = (async () => {
      if (!latestState.hasUpdate || !latestState.downloadUrl || !latestState.assetName) {
        await check();
      }
      if (!latestState.hasUpdate) return status();
      if (!latestState.downloadUrl || !latestState.assetName) {
        throw Error('未找到适用于当前系统的安装包');
      }
      if (!isAllowedUpdateUrl(latestState.downloadUrl)) {
        throw Error('无效的更新下载地址');
      }

      const safeName = path.basename(latestState.assetName);
      if (!safeName || safeName === '.' || safeName === '..') {
        throw Error('无效的安装包文件名');
      }

      mkdirSync(updatesDir, { recursive: true });
      cleanupOldUpdates(safeName);

      const finalPath = path.join(updatesDir, safeName);
      const partPath = `${finalPath}.part`;

      activeAbort = new AbortController();
      const signal = activeAbort.signal;

      updateState({
        stage: 'downloading',
        downloadedBytes: 0,
        totalBytes: assetSize,
        percent: 0,
        speedBps: 0,
        downloadedPath: null,
        verified: false,
        error: null,
      });

      const mac = platform === 'darwin';
      let fileStream = null;
      try {
        const manifestSignal = mac ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : signal;
        const expectedShaPromise = fetchExpectedSha512(safeName, manifestSignal, mac);
        const macDigest = mac ? await expectedShaPromise : null;
        if (mac && !macDigest) throw Error('未取得此安装包的 SHA-512 校验值，请稍后重试');
        signal.throwIfAborted();

        if (existsSync(finalPath)) {
          const expectedSha = await expectedShaPromise;
          if (expectedSha) {
            try {
              const actualSha = await hashFileSha512(finalPath);
              if (actualSha === expectedSha) {
                if (platform === 'darwin') verifiedMacSha512 = expectedSha;
                return updateState({
                  stage: 'ready',
                  downloadedBytes: assetSize,
                  totalBytes: assetSize,
                  percent: 100,
                  speedBps: 0,
                  downloadedPath: finalPath,
                  verified: true,
                  error: null,
                });
              }
            } catch {
              // re-download below
            }
          }
          safeUnlink(finalPath);
        }

        if (mac) {
          const bytes = await downloadMacPart({
            partPath, expectedSize: assetSize, signal,
            request: (offset, active) => fetchAllowed(latestState.downloadUrl, fetchImpl, {
              headers: { 'User-Agent': `Order-Workbench/${currentVersion}`, ...(offset && { Range: 'bytes=' + offset + '-' }) },
              signal: active,
            }),
            progress: (downloadedBytes, totalBytes, speedBps) => updateState({
              stage: 'downloading', downloadedBytes, totalBytes, speedBps,
              percent: totalBytes ? Math.min(99, Math.round(downloadedBytes / totalBytes * 100)) : 0,
            }),
          });
          updateState({stage:'verifying', downloadedBytes:bytes, totalBytes:bytes, percent:99, speedBps:0});
          const digest = await hashFileSha512(partPath);
          signal.throwIfAborted();
          if (digest !== macDigest) {
            safeUnlink(partPath);
            throw Error('安装包完整性校验失败（SHA-512 不匹配），请重试');
          }
          renameSync(partPath, finalPath);
          verifiedMacSha512 = digest;
          return updateState({stage:'ready', downloadedPath:finalPath, verified:true, percent:100, error:null});
        }
        safeUnlink(partPath);
        const res = await fetchAllowed(latestState.downloadUrl, fetchImpl, {
          headers: { 'User-Agent': `Order-Workbench/${currentVersion}` },
          signal,
        });
        if (!res.ok) throw Error(`下载安装包失败（HTTP ${res.status}）`);

        const headerLen = Number(res.headers?.get?.('content-length') || 0);
        const totalBytes = headerLen > 0 ? headerLen : assetSize;
        const hash = createHash('sha512');
        fileStream = createWriteStream(partPath);

        let downloadedBytes = 0;
        const startedAt = Date.now();
        let lastEmitAt = 0;

        for await (const chunk of iterateBody(res)) {
          if (signal.aborted) throw Object.assign(Error('已取消下载'), { name: 'AbortError' });
          hash.update(chunk);
          await writeChunk(fileStream, chunk);
          downloadedBytes += chunk.length;
          const now = Date.now();
          if (now - lastEmitAt >= 150 || (totalBytes > 0 && downloadedBytes >= totalBytes)) {
            lastEmitAt = now;
            const elapsedSec = Math.max((now - startedAt) / 1000, 0.1);
            const speedBps = Math.round(downloadedBytes / elapsedSec);
            const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
            updateState({
              stage: 'downloading',
              downloadedBytes,
              totalBytes,
              percent,
              speedBps,
            });
          }
        }

        await closeStream(fileStream);
        fileStream = null;

        updateState({
          stage: 'verifying',
          downloadedBytes,
          totalBytes: totalBytes || downloadedBytes,
          percent: 99,
          speedBps: 0,
        });

        const expectedSha = await expectedShaPromise;
        const actualSha = hash.digest('base64');
        if (!expectedSha) throw Error('未取得此安装包的 SHA-512 校验值，请稍后重试');
        if (actualSha !== expectedSha) {
          safeUnlink(partPath);
          throw Error('安装包完整性校验失败（SHA-512 不匹配），请重试');
        }

        safeUnlink(finalPath);
        renameSync(partPath, finalPath);
        return updateState({
          stage: 'ready',
          downloadedBytes,
          totalBytes: totalBytes || downloadedBytes,
          percent: 100,
          speedBps: 0,
          downloadedPath: finalPath,
          verified: Boolean(expectedSha),
          error: null,
        });
      } catch (error) {
        if (fileStream) {
          try {
            fileStream.destroy();
          } catch {
            // ignore
          }
        }
        const aborted = signal.aborted || error?.name === 'AbortError';
        if (!mac || aborted) safeUnlink(partPath);
        if (aborted) {
          return updateState({
            stage: 'available',
            downloadedBytes: 0,
            totalBytes: assetSize,
            percent: 0,
            speedBps: 0,
            downloadedPath: null,
            verified: false,
            error: null,
          });
        }
        updateState({
          stage: 'error',
          speedBps: 0,
          error: error?.message || '更新下载失败',
        });
        throw error;
      } finally {
        activeAbort = null;
      }
    })().finally(() => { activeDownloadPromise = null; });

    return activeDownloadPromise;
  }

  function cancelDownload() {
    if (activeAbort) activeAbort.abort();
    return updateState({
      stage: latestState.hasUpdate ? 'available' : 'idle',
      downloadedBytes: 0,
      percent: 0,
      speedBps: 0,
      error: null,
    });
  }

  function scheduleQuit() {
    if (typeof quitApp !== 'function') return;
    if (quitDelayMs <= 0) {
      quitApp();
      return;
    }
    const timer = setTimeout(() => {
      quitApp();
    }, quitDelayMs);
    timer.unref?.();
  }

  async function installAndRestart() {
    const filePath = latestState.downloadedPath;
    if (latestState.stage !== 'ready' || !latestState.verified || !filePath || (platform !== 'darwin' && !existsSync(filePath))) {
      throw Error('安装包尚未就绪，请先下载更新');
    }

    updateState({ stage: 'installing', error: null });

    // Installation may be requested long after download. Recheck the exact digest
    // that originally passed validation, including when the Mac is now offline.
    if (platform === 'darwin') {
      const actualSha = await hashFileSha512(filePath).catch(() => null);
      if (!actualSha || actualSha !== verifiedMacSha512) {
        const error = 'macOS 安装包已变更或无法读取，SHA-512 复核失败。已保留当前版本，请重新下载。';
        if (actualSha) safeUnlink(filePath);
        updateState({
          stage: 'available', error, downloadedPath: null, verified: false,
          downloadedBytes: 0, percent: 0, speedBps: 0,
        });
        throw Error(error);
      }
    }

    try {
      if (platform === 'win32') {
        const child = spawnImpl(filePath, ['/S', '--updated', '--force-run'], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
        if (child?.once) await new Promise((resolve,reject) => {
          child.once('spawn',resolve);
          child.once('error',reject);
        });
        child?.unref?.();
        scheduleQuit();
        return { ok: true, mode: 'win-nsis', path: filePath };
      }

      if (platform === 'darwin') {
        const appBundle = isPackaged ? detectMacAppBundle(appExecPath) : null;
        let canSwapBundle = false;
        if (appBundle && /\.zip$/i.test(filePath)) {
          try {
            accessSync(path.dirname(appBundle), fsConstants.W_OK);
            canSwapBundle = true;
          } catch {
            canSwapBundle = false;
          }
        }
        if (canSwapBundle && updatesDir) {
          // Keep the staged bundle and rollback copy on the installed app's volume.
          const workDir = await mkdtemp(path.join(path.dirname(appBundle), '.order-workbench-update-'));
          try {
            await prepareMacUpdate(filePath, workDir, arch, latestState.latestVersion, runMacTool);
            const scriptPath = path.join(workDir, 'apply-macos-update.sh');
            writeFileSync(scriptPath, MACOS_UPDATE_SCRIPT, { mode: 0o700 });
            const child = spawnImpl('/bin/sh', [scriptPath, String(pid), filePath, appBundle, workDir], {
              detached: true,
              stdio: 'ignore',
            });
            await new Promise((resolve, reject) => {
              child.once('spawn', resolve);
              child.once('error', reject);
            });
            child.unref();
          } catch (err) {
            await rm(workDir, { recursive: true, force: true }).catch(() => {});
            throw err;
          }
          scheduleQuit();
          return { ok: true, mode: 'macos-zip-swap', path: filePath, appBundle };
        }
        if (isPackaged) {
          throw Error('当前位置不支持自动替换。请先退出应用，将它移到可写的「应用程序」文件夹，再打开并重试。');
        }
        if (openPath) {
          const error = await openPath(filePath);
          if (error) throw Error(error);
          return { ok: true, mode: 'open-file', path: filePath };
        }
        throw Error('无法自动替换当前目录的 macOS 应用，请手动打开下载的安装包');
      }

      if (openPath) {
        await openPath(filePath);
        return { ok: true, mode: 'open-file', path: filePath };
      }
      throw Error('当前系统暂不支持自动重启安装');
    } catch (error) {
      updateState({ stage: 'ready', error: error?.message || '启动安装程序失败' });
      throw error;
    }
  }

  async function openDownload(kind = 'asset') {
    const target = kind === 'release' ? latestState.releaseUrl : (latestState.downloadUrl || latestState.releaseUrl || RELEASES_URL);
    if (!isAllowedUpdateUrl(target)) throw Error('无效的更新下载地址');
    if (openExternal) await openExternal(target);
    return { ok: true, url: target };
  }

  function downloadAndRestart() {
    if (restartPromise) return restartPromise;
    restartPromise = (async () => {
      if (!manifestUrl || latestState.stage === 'error') await check();
      if (!latestState.hasUpdate || !latestState.downloadUrl || !manifestUrl)
        throw Error('当前系统的更新包或校验清单尚未发布，请稍后重试');
      const result = await download();
      if (result.stage !== 'ready') return {ok:false, mode:'cancelled'};
      return installAndRestart();
    })().finally(() => { restartPromise = null; });
    return restartPromise;
  }

  return { check, status, download, cancelDownload, installAndRestart, downloadAndRestart, openDownload, cleanup: cleanupInstalledUpdates };
}
