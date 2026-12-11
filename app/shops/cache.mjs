// ADS 店铺数据的本地缓存：只保存 Etsy 订单快照，不保存任何登录信息、密码或 cookie。
// 单文件 JSON（默认 %LOCALAPPDATA%\order-workbench\shops\shops-cache.json），
// 写入使用「临时文件 + rename」原子替换；读到损坏或旧版本文件时先备份再按空缓存处理。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const CACHE_VERSION = 1;
export const CACHE_FILENAME = 'shops-cache.json';

const MAX_FOLDER_NAME = 80;
// Windows 文件夹名不允许的字符：< > : " / \ | ? * 和控制字符。
const INVALID_FOLDER_CHARS = /[\u0000-\u001f\u007f<>:"/\\|?*]/g;
const RESERVED_FOLDER_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function shortHash(value) {
  return createHash('sha1').update(String(value)).digest('hex').slice(0, 6);
}

// 店铺名 → 工作区文件夹名：替换 Windows 非法字符，去掉尾随的点和空格，避开保留名。
// 合法店铺名原样返回（如 DemoKitchen），方便用户在工作区里直接按店铺名找文件夹；
// 只有名字被清空、是保留名或过长时才追加稳定短哈希，保证仍能生成文件夹。
export function shopFolderName(shopName) {
  const source = String(shopName ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  let name = source.replace(INVALID_FOLDER_CHARS, '_').replace(/[. ]+$/, '');
  if (!name) return `shop-${shortHash(source)}`;
  if (RESERVED_FOLDER_NAME.test(name)) name = `_${name}`;
  if (name.length > MAX_FOLDER_NAME) {
    name = name.slice(0, MAX_FOLDER_NAME).replace(/[. ]+$/, '');
    name = `${name}-${shortHash(source)}`;
  }
  return name;
}

// 从缓存条目取显示名：店小秘店铺名（带编号，如 SHOP01-Demo）优先，旧缓存/无该字段时退回 Etsy 店铺名。
export function entryDisplayName(entry) {
  return entry?.displayName || entry?.shopName || null;
}

// 从缓存条目取工作区文件夹名；兼容加 displayName / folder 字段前写入的旧缓存。
export function entryFolder(entry) {
  if (entry?.folder) return entry.folder;
  const displayName = entryDisplayName(entry);
  return displayName ? shopFolderName(displayName) : null;
}

// 主进程注册 IPC 时调用，让子会话的 toolWorkspace（app/main/agent/index.mjs）能按 envId 从同一份缓存解析店铺文件夹。
let configuredCacheDir = null;
export function configureShopCacheDir(dir) {
  configuredCacheDir = typeof dir === 'string' && dir.trim() ? path.resolve(dir) : null;
}

// 独立运行（CLI / 测试）时的默认目录；Electron 接入时应传入 app.getPath('userData') 下的目录。
export function defaultCacheDir() {
  const custom = process.env.ORDER_ASSISTANT_SHOPS_DIR?.trim();
  if (custom) return path.resolve(custom);
  if (configuredCacheDir) return configuredCacheDir;
  const local = process.env.LOCALAPPDATA?.trim();
  if (local) return path.join(local, 'order-workbench', 'shops');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'order-workbench', 'shops');
  return path.join(os.homedir(), '.order-workbench', 'shops');
}

export function cacheFilePath(options = {}) {
  if (options.file) return path.resolve(options.file);
  return path.join(options.dir ? path.resolve(options.dir) : defaultCacheDir(), CACHE_FILENAME);
}

export function emptyCache() {
  return { version: CACHE_VERSION, updatedAt: null, shops: {} };
}

function hasShopsShape(cache) {
  return Boolean(cache) && typeof cache === 'object' && !Array.isArray(cache)
    && Boolean(cache.shops) && typeof cache.shops === 'object' && !Array.isArray(cache.shops);
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

// 把无法解析 / 版本不兼容的原文件改名保存，绝不直接覆盖。
function backupFile(file, reason) {
  const target = `${file}.${reason}-${stamp()}.json`;
  try { fs.renameSync(file, target); return target; } catch { return null; }
}

function unreadable(file, reason, warning) {
  const backup = backupFile(file, reason);
  return {
    cache: emptyCache(),
    path: file,
    exists: false,
    corrupt: reason === 'corrupt',
    backup,
    warning: `${warning}${backup ? `，原文件已备份到 ${backup}` : '，但备份失败'}；本次按空缓存处理`,
  };
}

// 读取缓存。返回 { cache, path, exists, corrupt, backup, warning }。
// 文件不存在是正常状态；内容损坏 / 版本不兼容会先备份原文件，再返回空缓存并附带提醒。
export function readCache(options = {}) {
  const file = cacheFilePath(options);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { cache: emptyCache(), path: file, exists: false, corrupt: false, backup: null, warning: null };
    }
    throw Object.assign(new Error(`读取店铺缓存失败：${error.message}`), { code: 'CACHE_READ_FAILED', cause: error });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return unreadable(file, 'corrupt', '本地店铺缓存不是有效的 JSON');
  }
  if (!hasShopsShape(parsed)) {
    return unreadable(file, 'corrupt', '本地店铺缓存结构无效');
  }
  if (parsed.version !== CACHE_VERSION) {
    return unreadable(file, `v${parsed.version ?? 'unknown'}`, `本地店铺缓存版本 ${parsed.version ?? '未知'} 与当前版本 ${CACHE_VERSION} 不兼容`);
  }
  return { cache: parsed, path: file, exists: true, corrupt: false, backup: null, warning: null };
}

// 原子写入缓存。返回 { path, updatedAt }。不会写失败的一半文件。
export function writeCache(cache, options = {}) {
  if (!hasShopsShape(cache)) {
    throw Object.assign(new Error('店铺缓存结构无效，拒绝写入'), { code: 'CACHE_INVALID' });
  }
  const file = cacheFilePath(options);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const updatedAt = new Date().toISOString();
  const next = { version: CACHE_VERSION, updatedAt, shops: cache.shops };
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 清理失败不影响结果 */ }
  }
  return { path: file, updatedAt };
}

function entrySummary(entry) {
  const orders = Array.isArray(entry.orders) ? entry.orders : [];
  const snapshot = entry.snapshot && typeof entry.snapshot === 'object' ? entry.snapshot : {};
  return {
    key: entry.key || null,
    shopName: entry.shopName || null,
    displayName: entryDisplayName(entry),
    folder: entryFolder(entry),
    envId: entry.envId || null,
    kernel: entry.kernel || null,
    orderCount: orders.length || Number(snapshot.actualCount) || 0,
    fetchedAt: entry.fetchedAt || null,
    incomplete: Boolean(entry.incomplete),
    reportedCount: snapshot.reportedCount ?? null,
    complete: Boolean(snapshot.complete),
    warnings: Array.isArray(snapshot.warnings) ? snapshot.warnings : [],
  };
}

// 已经把缓存读进内存时，直接生成摘要（避免再次读盘）。
export function summarizeCache(cache) {
  const shops = hasShopsShape(cache) ? Object.values(cache.shops) : [];
  return shops.map(entrySummary)
    .sort((a, b) => String(a.shopName || a.key || '').localeCompare(String(b.shopName || b.key || '')));
}

// 按 ADS envId 或 Etsy 店铺名取一个店铺的缓存（订单工具用），不连 ADS。
// 返回 { found, path, updatedAt, shop, warnings }；shop 是含完整 orders/snapshot 的缓存条目。
// 同时给 envId 和 shopName 时以 envId 为准。
export function findCachedShop(options = {}) {
  const envId = typeof options.envId === 'string' ? options.envId.trim() : '';
  const shopName = typeof options.shopName === 'string' ? options.shopName.trim() : '';
  if (!envId && !shopName) throw new Error('需要 envId 或 shopName');
  const loaded = readCache(options);
  const entries = Object.values(loaded.cache.shops || {}).filter(Boolean);
  let shop = null;
  if (envId) {
    shop = entries.find(entry => entry.envId === envId) || null;
  } else {
    const wanted = shopName.toLowerCase();
    shop = entries.find(entry => String(entry.shopName || '').toLowerCase() === wanted) || null;
  }
  return {
    found: Boolean(shop),
    path: loaded.path,
    updatedAt: loaded.cache.updatedAt || null,
    shop,
    warnings: loaded.warning ? [loaded.warning] : [],
  };
}

// 店铺会话的工作区子目录名。session.shop 只保存 {name: Etsy 店名, envId}，
// 所以按 envId（其次店名）从缓存取 folder；缓存里没有时退回 shopFolderName(displayName / 店名)。
// options 可传 { dir } 用于测试；生产不传时用主进程注册 IPC 时配置的缓存目录。
export function shopWorkspaceFolder(shop, options = {}) {
  if (!shop) return null;
  if (typeof shop.folder === 'string' && shop.folder.trim()) return shop.folder;
  let cached = null;
  try {
    if (typeof shop.envId === 'string' && shop.envId.trim()) {
      cached = findCachedShop({ ...options, envId: shop.envId }).shop;
    } else if (typeof shop.name === 'string' && shop.name.trim()) {
      cached = findCachedShop({ ...options, shopName: shop.name }).shop;
    }
  } catch { cached = null; }
  if (cached?.folder) return cached.folder;
  const displayName = shop.displayName || entryDisplayName(cached) || shop.name;
  return displayName ? shopFolderName(displayName) : null;
}

// 只读摘要：用于离线展示「本地缓存里有哪些店铺、各多少单、上次成功导入时间」。
export function listCachedShops(options = {}) {
  const loaded = readCache(options);
  return {
    path: loaded.path,
    updatedAt: loaded.cache.updatedAt || null,
    shops: summarizeCache(loaded.cache),
    warnings: loaded.warning ? [loaded.warning] : [],
    corrupt: loaded.corrupt,
  };
}
