export const GITHUB_REPO = 'wmx43-code/order-assistant';
const RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
const LATEST_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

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

export function pickReleaseAsset(assets = [], platform = process.platform, arch = process.arch) {
  const list = Array.isArray(assets) ? assets.filter(a => typeof a?.name === 'string' && typeof a?.browser_download_url === 'string') : [];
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
    return (
      list.find(a => /\.dmg$/i.test(a.name) && archPattern.test(a.name)) ||
      list.find(a => /\.zip$/i.test(a.name) && archPattern.test(a.name)) ||
      list.find(a => /\.dmg$/i.test(a.name)) ||
      null
    );
  }
  return list.find(a => /\.(AppImage|deb|tar\.gz)$/i.test(a.name)) || null;
}

export function isAllowedUpdateUrl(url) {
  try {
    const parsed = new URL(String(url || ''));
    if (parsed.protocol !== 'https:') return false;
    return (
      (parsed.hostname === 'github.com' && parsed.pathname.toLowerCase().startsWith(`/${GITHUB_REPO.toLowerCase()}/`)) ||
      parsed.hostname === 'objects.githubusercontent.com' ||
      parsed.hostname === 'release-assets.githubusercontent.com'
    );
  } catch {
    return false;
  }
}

export function createUpdater({ currentVersion, platform = process.platform, arch = process.arch, fetchImpl = fetch, openExternal } = {}) {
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
  };

  async function check() {
    const checkedAt = new Date().toISOString();
    try {
      const res = await fetchImpl(LATEST_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Order-Workbench/${currentVersion}`,
        },
        signal: AbortSignal.timeout(10000),
      });
      if (res.status === 404) {
        latestState = { ...latestState, latestVersion: currentVersion, hasUpdate: false, releaseUrl: RELEASES_URL, downloadUrl: null, assetName: null, notes: '', publishedAt: null, checkedAt, error: null };
        return latestState;
      }
      if (!res.ok) throw Error(`GitHub API 返回 HTTP ${res.status}`);
      const release = await res.json();
      const latestVersion = String(release.tag_name || release.name || '').replace(/^v/i, '').trim();
      const hasUpdate = isNewerVersion(latestVersion, currentVersion);
      const asset = pickReleaseAsset(release.assets, platform, arch);
      const releaseUrl = isAllowedUpdateUrl(release.html_url) ? release.html_url : RELEASES_URL;
      const downloadUrl = asset && isAllowedUpdateUrl(asset.browser_download_url) ? asset.browser_download_url : null;
      latestState = {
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
      };
      return latestState;
    } catch (error) {
      latestState = { ...latestState, checkedAt, error: error.message || '检查更新失败' };
      return latestState;
    }
  }

  function status() {
    return { ...latestState };
  }

  async function openDownload(kind = 'asset') {
    const target = kind === 'release' ? latestState.releaseUrl : (latestState.downloadUrl || latestState.releaseUrl || RELEASES_URL);
    if (!isAllowedUpdateUrl(target)) throw Error('无效的更新下载地址');
    if (openExternal) await openExternal(target);
    return { ok: true, url: target };
  }

  return { check, status, openDownload };
}
