// 店铺缓存 IPC（第二步接入）。只提供 handler，不改动 app/main/index.mjs 或 preload.cjs。
// 两种接入方式：
//  1) 现有主进程 methods 表：展开 shopIpcMethods({ cacheDir }) →
//     agent:shopDetect / agent:shopImportOrRefresh / agent:shopCacheList（沿用它已有的来源校验）；
//  2) 独立注册：registerShopIpc(ipcMain, { userDataDir }) →
//     shops:list / shops:detectAndImport / shops:refresh。
// 两种方式下 list 都只读本地 JSON，不连 ADS；刷新失败时 importOrRefresh 保证旧缓存不写盘并返回沿用提醒。
import path from 'node:path';
import { readCache, writeCache } from '../shops/cache.mjs';
import {
  detect as detectShops,
  importOrRefresh as importOrRefreshShops,
  listCachedShops as listCachedShopsFromDisk,
  configureShopCacheDir,
} from '../shops/index.mjs';

// 任务约定的独立 IPC 通道。
export const SHOP_IPC_CHANNELS = Object.freeze({
  list: 'shops:list',
  detectAndImport: 'shops:detectAndImport',
  refresh: 'shops:refresh',
});

// Electron 主进程里：shopCacheDir(app.getPath('userData')) → …\shop-cache。
// 与 app/main/index.mjs 的 managedShops() 使用同一个目录。
export function shopCacheDir(userDataPath) {
  if (typeof userDataPath !== 'string' || !userDataPath.trim()) {
    throw new Error('缺少 Electron userData 目录');
  }
  return path.join(userDataPath, 'shop-cache');
}

// 独立通道传入裸 envId（shops:refresh(envId)），methods 表传入 { envId }；两种都接受。
function parseEnvId(payload) {
  const envId = typeof payload === 'string' ? payload : payload?.envId;
  if (envId === undefined || envId === null || envId === '') return undefined;
  if (typeof envId !== 'string' || envId.length > 200 || /[\u0000-\u001f]/.test(envId)) {
    throw new Error('envId 无效');
  }
  return envId;
}

// 主进程和导入共用串行队列。只按 envId 操作本地缓存、归属和子会话。
export function removeLocalShop(envId, {cacheDir, store, stopSession}) {
  if (typeof envId !== 'string' || !parseEnvId(envId)?.trim() || envId.trim() !== envId) throw Error('envId 无效');
  const {cache, warning} = readCache({dir:cacheDir});
  if (warning) throw Error(warning);
  const entries = Object.entries(cache.shops).filter(([, shop]) => shop.envId === envId);
  const children = [...store.sessions.values()].filter(session => session.shop?.envId === envId);
  for (const child of children) stopSession(child.id);
  for (const manager of store.sessions.values()) {
    if (manager.role === 'manager' && manager.managedShops.includes(envId)) {
      store.setShops(manager.id, manager.managedShops.filter(id => id !== envId));
    }
  }
  for (const child of children) store.remove(child.id);
  if (entries.length) {
    for (const [key] of entries) delete cache.shops[key];
    writeCache(cache, {dir:cacheDir});
  }
  store.forgetRemovedShipper?.(envId);
  return {ok:true};
}

// 返回可直接展开进现有 methods 表的方法集合，现有主进程的 `agent:${name}` 注册和来源校验会自动套用：
//
//   const methods = {
//     ...otherMethods,
//     ...shopIpcMethods({ cacheDir: shopCacheDir(app.getPath('userData')) }),
//   };
//
// options:
//   cacheDir         必填，店铺缓存目录（缓存文件固定为 <cacheDir>/shops-cache.json）
//   cfg              可选，传给 lib/etsy-extract 的配置
//   deps             可选，仅测试/嵌入时注入浏览器依赖；生产不要传
//   detect / importOrRefresh / listCachedShops  可选，覆盖默认实现（例如用 serial() 包一层 detect）
export function shopIpcMethods(options = {}) {
  const { cacheDir, cfg, deps } = options;
  if (typeof cacheDir !== 'string' || !cacheDir.trim()) {
    throw new Error('缺少店铺缓存目录 cacheDir');
  }
  const detect = options.detect || (args => detectShops(args));
  const importOrRefresh = options.importOrRefresh || (args => importOrRefreshShops(args));
  const listCachedShops = options.listCachedShops || (args => listCachedShopsFromDisk(args));
  // 子会话（app/main/agent/index.mjs）按 envId 查缓存解析店铺文件夹时用同一目录。
  configureShopCacheDir(cacheDir);
  return {
    shopDetect: () => detect({ cfg, deps }),
    // 只接受 { envId? }：缓存目录由主进程固定，渲染端不能指定文件路径。
    shopImportOrRefresh: (payload = {}) => importOrRefresh({
      cfg, deps, dir: cacheDir, envId: parseEnvId(payload),
    }),
    // 只读本地缓存文件，不触发 detect / importOrRefresh。
    shopCacheList: () => listCachedShops({ dir: cacheDir }),
  };
}

// shopName 保持 Etsy 店铺名（身份/匹配用），displayName 是界面显示名（带编号，如 SHOP01-Demo）；
// 文案优先用 displayName，没有就退回 Etsy 店名。
function duplicateResult(shopName, displayName) {
  const label = displayName || shopName;
  return {
    ok: false,
    duplicate: true,
    shopName,
    displayName: label,
    message: `「${label}」已经有智能体在负责了，请不要重复导入，换一个店铺。`,
  };
}

// 导入前检查「这个店铺是否已经有智能体」：缓存里的店铺即视为已有智能体。
// ① 该 envId 已经导入过（只读本地缓存，不连 ADS）；
// ② 检测出的店铺名与缓存中任一店铺相同（不同 ADS 环境可能是同一家 Etsy 店）。
// 同一次检测用于查重和导入，避免刚读到的店铺在第二次检测时消失。
async function checkShopImport({ cacheDir, envId, cfg, deps, detect, listCachedShops, openOrdersPage }) {
  const cached = listCachedShops({ dir: cacheDir }).shops || [];
  if (envId) {
    const byEnv = cached.find(entry => entry.envId === envId);
    if (byEnv) {
      return duplicateResult(
        String(byEnv.shopName || envId).trim(),
        byEnv.displayName ? String(byEnv.displayName).trim() : null,
      );
    }
  }
  let detection;
  try {
    detection = await detect({ cfg, deps, onlyEnvId: envId, openOrdersPage: Boolean(envId && openOrdersPage) });
  } catch (error) {
    return { ok: false, message: '无法检测所选 AdsPower 环境。' + error.message };
  }
  const shops = Array.isArray(detection?.shops) ? detection.shops : [];
  // detect() 会把同一店铺的多个环境合并成一条，duplicateEnvIds 里也视为当前 envId。
  const candidates = shops.filter(shop => shop.readable && shop.shopName
    && (!envId || shop.envId === envId || shop.duplicateEnvIds?.includes(envId)));
  const normalized = entry => String(entry.shopName || '').trim().toLowerCase();
  for (const shop of candidates) {
    const wanted = String(shop.shopName).trim().toLowerCase();
    if (cached.some(entry => normalized(entry) === wanted)) {
      return duplicateResult(
        String(shop.shopName).trim(),
        shop.displayName ? String(shop.displayName).trim() : null,
      );
    }
  }
  return { ok: true, detection };
}

function resolveCacheDir(options) {
  if (typeof options.userDataDir === 'string' && options.userDataDir.trim()) {
    return shopCacheDir(options.userDataDir);
  }
  if (typeof options.cacheDir === 'string' && options.cacheDir.trim()) return options.cacheDir;
  throw new Error('缺少 userDataDir 或 cacheDir');
}

// 独立注册：适合还没接入 methods 表的主进程，或测试。
// options.userDataDir 必填（或传 cacheDir 直接指定缓存目录）；
// isTrustedSender(event) 返回 false 时拒绝。
export function registerShopIpc(ipcMain, options = {}) {
  const cacheDir = resolveCacheDir(options);
  const methods = shopIpcMethods({ ...options, cacheDir });
  const detect = options.detect || (args => detectShops(args));
  const listCachedShops = options.listCachedShops || (args => listCachedShopsFromDisk(args));
  // 只有「检测并导入」做去重；shops:refresh 不受影响，已有店铺照常刷新。
  const detectAndImport = async payload => {
    const envId = parseEnvId(payload);
    const checked = await checkShopImport({
      cacheDir,
      envId,
      openOrdersPage: payload?.openOrdersPage === true,
      cfg: options.cfg,
      deps: options.deps,
      detect,
      listCachedShops,
    });
    if (!checked.ok) return checked;
    const { detection } = checked;
    if (!Array.isArray(detection?.shops)) return methods.shopImportOrRefresh(payload);
    const importFn = options.importOrRefresh || importOrRefreshShops;
    return importFn({ cfg: options.cfg, deps: options.deps, dir: cacheDir, envId, detection });
  };
  const handlers = {
    [SHOP_IPC_CHANNELS.list]: methods.shopCacheList,
    [SHOP_IPC_CHANNELS.detectAndImport]: detectAndImport,
    [SHOP_IPC_CHANNELS.refresh]: methods.shopImportOrRefresh,
  };
  for (const [channel, handler] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, ...args) => {
      if (typeof options.isTrustedSender === 'function' && !options.isTrustedSender(event)) {
        throw new Error('未知 IPC 来源');
      }
      return handler(...args);
    });
  }
  return { cacheDir, channels: Object.keys(handlers), methods };
}
