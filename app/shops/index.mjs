// ADS 店铺数据：检测 → 导入 → 本地缓存 → 刷新再检测（独立模块，第一步）。
// 检测和刷新只读。仅用户点击「打开订单页并导入」时，可在所选环境新建一个 Etsy 订单标签。
// 缓存失败原则：任何一次读取失败都不写盘，旧缓存原样保留，并在返回值里给出提醒。
import { discoverEnvs, envTabs } from '../../lib/ads.mjs';
import { withBidi } from '../../lib/bidi.mjs';
import { cdpPageForUrl } from '../../lib/cdp.mjs';
import { readEtsyShop, readEtsyOrders } from '../../lib/etsy-extract.mjs';
import {
  CACHE_VERSION, cacheFilePath, defaultCacheDir, emptyCache, readCache, writeCache,
  listCachedShops, findCachedShop, summarizeCache, shopFolderName, entryFolder, entryDisplayName,
  configureShopCacheDir, shopWorkspaceFolder,
} from './cache.mjs';
import { DEFAULT_DXM_OPTIONS, readDxmShopNames, dxmDisplayName } from './dxm-names.mjs';

export {
  CACHE_VERSION, cacheFilePath, defaultCacheDir, emptyCache, readCache, writeCache,
  listCachedShops, findCachedShop, summarizeCache, shopFolderName, entryFolder, entryDisplayName,
  configureShopCacheDir, shopWorkspaceFolder, readDxmShopNames, DEFAULT_DXM_OPTIONS,
};

const DEFAULT_CFG = { ads: {}, etsy: { ordersUrlMatch: '/your/orders/sold' }, dxm: DEFAULT_DXM_OPTIONS };
const nowIso = () => new Date().toISOString();
const ordersUrl = 'https://www.etsy.com/your/orders/sold/new';

async function openOrdersTab(env) {
  if (env.kernel === 'flower') return withBidi(env.bidiPort, session => session.pageForUrl(ordersUrl));
  if (env.kernel === 'chromium') return cdpPageForUrl(env.cdpPort, ordersUrl);
  throw Error('暂不支持此 AdsPower 浏览器内核');
}

function resolveCfg(cfg) {
  return {
    ads: cfg?.ads || {},
    etsy: { ...DEFAULT_CFG.etsy, ...(cfg?.etsy || {}) },
    dxm: { ...DEFAULT_DXM_OPTIONS, ...(cfg?.dxm || {}) },
  };
}

// 可注入的浏览器依赖：测试用假的，生产默认走 lib/。
// readShopNames 读取店小秘店铺目录，只用于给缓存店铺加带编号的 displayName；失败由调用方退回 Etsy 店名。
export function defaultBrowserDeps() {
  return {
    discoverEnvs: options => discoverEnvs(options),
    envTabs: env => envTabs(env),
    openOrdersTab,
    readShop: (cfg, env) => readEtsyShop(cfg, env),
    readOrders: (cfg, env) => readEtsyOrders(cfg, env),
    readShopNames: cfg => readDxmShopNames(cfg),
  };
}

// 店小秘店铺目录是可选增强：拿不到（Edge 没开、未登录、接口失败）不是检测失败，
// 返回空映射，显示名退回 Etsy 店铺名。
async function resolveDisplayNames(browsers, cfg) {
  if (typeof browsers.readShopNames !== 'function') return new Map();
  try {
    const result = await browsers.readShopNames(cfg);
    if (result?.byEtsyName instanceof Map) return result.byEtsyName;
    return new Map(Object.entries(result?.byEtsyName || {}));
  } catch {
    return new Map();
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function isOrdersTab(tab, cfg) {
  try {
    const url = new URL(tab.url);
    return url.protocol === 'https:'
      && /(^|\.)etsy\.com$/i.test(url.hostname)
      && url.pathname.includes(cfg.etsy.ordersUrlMatch);
  } catch { return false; }
}

function isEtsySignIn(tab) {
  try {
    const url = new URL(tab.url);
    return url.protocol === 'https:' && /(^|\.)etsy\.com$/i.test(url.hostname)
      && /\/(?:signin|sign-in|login|captcha|challenge)(?:\/|$)/i.test(url.pathname);
  } catch { return false; }
}

function detectionBrief(detection) {
  return {
    ok: Boolean(detection?.ok),
    checkedAt: detection?.checkedAt || null,
    envCount: detection?.envCount ?? 0,
    shops: Array.isArray(detection?.shops) ? detection.shops : [],
    warnings: Array.isArray(detection?.warnings) ? detection.warnings : [],
  };
}

// 与 lib/etsy-extract.mjs 的排序一致：按可解析的下单时间从新到旧，其次按订单号降序。
function orderTime(order) {
  if (Number.isFinite(order.orderedAt)) return order.orderedAt;
  for (const text of [order.orderedText, order.orderedShort]) {
    if (!text) continue;
    const time = Date.parse(String(text).replace(/^Ordered\s+/i, ''));
    if (Number.isFinite(time)) return time;
  }
  return -Infinity;
}

function sortOrders(orders) {
  return [...orders].sort((a, b) => orderTime(b) - orderTime(a)
    || String(b.orderId).length - String(a.orderId).length
    || String(b.orderId).localeCompare(String(a.orderId)));
}

function findCachedByEnv(cache, envId) {
  return Object.values(cache.shops || {}).find(entry => entry && entry.envId === envId) || null;
}

function keptShopResult({ key, envId, shopName, displayName, error, oldEntry }) {
  const count = Array.isArray(oldEntry?.orders) ? oldEntry.orders.length : 0;
  const when = oldEntry?.fetchedAt || null;
  const name = displayName || entryDisplayName(oldEntry) || shopName || key || envId;
  const warning = oldEntry
    ? `读取店铺 ${name} 失败：${error}。已保留${when ? ` ${when} ` : '上次'}成功导入的本地缓存（${count} 单），本次不写入。`
    : `读取店铺 ${name} 失败：${error}。本地暂无该店铺缓存。`;
  const keptDisplayName = displayName || entryDisplayName(oldEntry) || null;
  return {
    key: key || oldEntry?.key || null,
    envId,
    shopName: shopName || oldEntry?.shopName || null,
    displayName: keptDisplayName,
    folder: oldEntry?.folder || (keptDisplayName ? shopFolderName(keptDisplayName) : null),
    ok: false,
    action: oldEntry ? 'kept' : 'none',
    error,
    warning,
    orderCount: count,
    fetchedAt: when,
    incomplete: Boolean(oldEntry?.incomplete),
    orders: Array.isArray(oldEntry?.orders) ? oldEntry.orders : [],
    snapshot: oldEntry?.snapshot || null,
  };
}

// 检测 ADS 环境与店铺，不读写本地缓存。打开订单页需同时指定所选环境和显式授权。
// options: { cfg?, deps?, refresh?, onlyEnvId?, openOrdersPage? }
// 返回 { ok, checkedAt, envCount, shops[], warnings[] }。
// shops[] 每项：{ key, envId, kernel, pid, shopName, etsyOrdersTab, orderTabCount, readable, error, duplicateEnvIds? }
export async function detect(options = {}) {
  const cfg = resolveCfg(options.cfg);
  const browsers = { ...defaultBrowserDeps(), ...(options.deps || {}) };
  const checkedAt = nowIso();
  let envs;
  try {
    envs = await browsers.discoverEnvs({ force: Boolean(options.refresh) });
  } catch (error) {
    return { ok: false, checkedAt, envCount: 0, shops: [], warnings: [`无法检测 AdsPower 环境：${errorMessage(error)}`] };
  }
  if (!Array.isArray(envs) || envs.length === 0) {
    return {
      ok: false, checkedAt, envCount: 0, shops: [],
      warnings: ['未发现已打开的 AdsPower 环境。请先在 AdsPower 里打开店铺环境，并进入 Etsy → Shop Manager → Orders 页面'],
    };
  }
  const shops = [];
  for (const env of envs) {
    if (options.onlyEnvId && env.envId !== options.onlyEnvId) continue;
    const base = { envId: env.envId, kernel: env.kernel || null, pid: env.pid ?? null };
    let tabs;
    let opened = false;
    try {
      tabs = await browsers.envTabs(env);
      if (!Array.isArray(tabs)) throw Error('未取得标签页列表，请重新检测');
      if (options.openOrdersPage === true && options.onlyEnvId && options.onlyEnvId === env.envId &&
          !tabs.some(tab => isOrdersTab(tab, cfg) || isEtsySignIn(tab))) {
        opened = true;
        await browsers.openOrdersTab(env);
        tabs = await browsers.envTabs(env);
      }
    } catch (error) {
      shops.push({ ...base, key: null, shopName: null, folder: null, etsyOrdersTab: null, orderTabCount: 0, readable: false,
        error: (opened ? '无法打开 Etsy 订单页，请在所选环境中检查登录或验证。' : '无法读取该环境的标签页：') + errorMessage(error) });
      continue;
    }
    const orderTabs = (Array.isArray(tabs) ? tabs : []).filter(tab => isOrdersTab(tab, cfg));
    if (orderTabs.length === 0) {
      const loginRequired = opened || tabs?.some(isEtsySignIn);
      shops.push({ ...base, key: null, shopName: null, folder: null, etsyOrdersTab: null, orderTabCount: 0, readable: false,
        needsOrdersTab: !loginRequired,
        error: loginRequired ? '未进入 Etsy 订单页。请在所选环境完成登录或验证，再重新检测。'
          : '该环境没有打开 Etsy 订单页。可在此环境新开订单页并导入。' });
      continue;
    }
    let shopName = null;
    let error = null;
    try {
      shopName = (await browsers.readShop(cfg, env))?.shopName || null;
    } catch (e) {
      error = errorMessage(e);
    }
    if (!shopName && !error) error = '未能从 Etsy 店铺管理页识别店铺名';
    shops.push({
      ...base,
      key: shopName ? `etsy:${shopName}` : null,
      shopName,
      displayName: null,
      folder: null,
      etsyOrdersTab: orderTabs[0].url,
      orderTabCount: orderTabs.length,
      readable: Boolean(shopName),
      error,
    });
  }

  // 同一店铺同时开在多个 ADS 环境时合并成一条，优先保留可读的环境。
  const byKey = new Map();
  for (const shop of shops) {
    if (!shop.key) continue;
    const existing = byKey.get(shop.key);
    if (!existing) { byKey.set(shop.key, shop); continue; }
    if (!existing.readable && shop.readable) {
      shop.duplicateEnvIds = [...(existing.duplicateEnvIds || []), existing.envId];
      byKey.set(shop.key, shop);
    } else {
      existing.duplicateEnvIds = [...(existing.duplicateEnvIds || []), shop.envId];
    }
  }
  const merged = [];
  const seen = new Set();
  for (const shop of shops) {
    if (!shop.key) { merged.push(shop); continue; }
    if (seen.has(shop.key)) continue;
    seen.add(shop.key);
    merged.push(byKey.get(shop.key));
  }

  // 店小秘店铺名（带编号，如 SHOP01-Demo）作为显示名和工作区文件夹名；拿不到就退回 Etsy 店铺名。
  // dxmName 单独保留「本次是否真的拿到店小秘名」，导入刷新时好决定要不要沿用旧缓存里的 displayName。
  const readableShops = merged.filter(shop => shop.readable && shop.shopName);
  const byEtsyName = readableShops.length ? await resolveDisplayNames(browsers, cfg) : new Map();
  for (const shop of merged) {
    if (!shop.shopName) { shop.dxmName = null; shop.displayName = null; shop.folder = null; continue; }
    shop.dxmName = dxmDisplayName(byEtsyName, shop.shopName);
    shop.displayName = shop.dxmName || shop.shopName;
    shop.folder = shopFolderName(shop.displayName);
  }

  const warnings = [];
  for (const shop of merged) {
    if (shop.duplicateEnvIds?.length) {
      warnings.push(`店铺 ${shop.shopName} 同时开在多个 ADS 环境（${[shop.envId, ...shop.duplicateEnvIds].join('、')}），只使用 ${shop.envId}`);
    }
  }
  const readable = merged.filter(shop => shop.readable).length;
  if (readable === 0) warnings.push(merged.length === 1 && merged[0].error
    ? merged[0].error : '没有检测到可读取的 Etsy 店铺页；本地缓存不会被修改');
  return { ok: readable > 0, checkedAt, envCount: envs.length, shops: merged, warnings };
}

// 检测后导入 / 刷新：读取 Etsy 订单并写入本地缓存。
// options: { cfg?, deps?, dir?, file?, envId?, detection? }
//  - envId 省略时刷新本次检测到的全部可读店铺。
//  - detection 可传入 detect() 的结果，避免重复检测；不传则内部先 detect()。
// 返回 { ok, checkedAt, attemptedAt, cachePath, cacheUpdatedAt, detection, shops[], warnings[], cached[], error? }。
// 任一店铺读取失败时：该店铺旧缓存原样保留（不写盘），返回里的 warning 说明沿用了哪份缓存。
export async function importOrRefresh(options = {}) {
  const cfg = resolveCfg(options.cfg);
  const browsers = { ...defaultBrowserDeps(), ...(options.deps || {}) };
  const attemptedAt = nowIso();

  let loaded;
  try {
    loaded = readCache(options);
  } catch (error) {
    return {
      ok: false, checkedAt: null, attemptedAt, cachePath: cacheFilePath(options), cacheUpdatedAt: null,
      detection: null, shops: [], cached: [],
      warnings: [`本地缓存读取失败：${errorMessage(error)}；为避免覆盖，本次未执行导入。`],
      error: { code: 'CACHE_READ_FAILED', message: errorMessage(error) },
    };
  }
  const cache = loaded.cache;
  const warnings = loaded.warning ? [loaded.warning] : [];

  let detection = options.detection || null;
  if (!detection) {
    try {
      detection = await detect({ ...options, cfg });
    } catch (error) {
      const message = `店铺检测失败：${errorMessage(error)}`;
      warnings.push(`${message}。本地缓存保持不变，继续显示上次成功导入的数据。`);
      return {
        ok: false, checkedAt: null, attemptedAt, cachePath: loaded.path, cacheUpdatedAt: cache.updatedAt || null,
        detection: null, shops: [], warnings, cached: summarizeCache(cache),
        error: { code: 'DETECT_FAILED', message },
      };
    }
  }
  const detectionShops = Array.isArray(detection.shops) ? detection.shops : [];
  const readable = detectionShops.filter(shop => shop.readable && shop.key);
  const targets = options.envId ? readable.filter(shop => shop.envId === options.envId) : readable;

  if (targets.length === 0) {
    const detail = options.envId
      ? (detectionShops.find(shop => shop.envId === options.envId)?.error || `未找到可读取的 ADS 环境 ${options.envId}`)
      : (detection.warnings?.[0] || '没有检测到可读取的 Etsy 店铺页');
    const message = options.envId ? detail : `没有可刷新的店铺：${detail}`;
    warnings.push(`${message}。本地缓存保持不变（${summarizeCache(cache).length} 个店铺）。`);
    return {
      ok: false, checkedAt: detection.checkedAt || attemptedAt, attemptedAt,
      cachePath: loaded.path, cacheUpdatedAt: cache.updatedAt || null,
      detection: detectionBrief(detection), shops: [], warnings, cached: summarizeCache(cache),
      error: { code: 'NO_READABLE_SHOP', message },
    };
  }

  // detect() 正常已带 dxmName/displayName；外部传入旧版 detection 时补查一次店小秘店铺目录，失败则退回 Etsy 店名。
  let byEtsyName = new Map();
  if (readable.some(shop => shop.shopName && shop.dxmName === undefined && !shop.displayName)) {
    byEtsyName = await resolveDisplayNames(browsers, cfg);
  }
  const detectedDxmName = shop => {
    if (typeof shop.dxmName === 'string' && shop.dxmName.trim()) return shop.dxmName.trim();
    if (shop.displayName && shop.shopName && shop.displayName !== shop.shopName) return shop.displayName;
    return dxmDisplayName(byEtsyName, shop.shopName);
  };

  let envs;
  try {
    envs = (await browsers.discoverEnvs()) || [];
  } catch (error) {
    const message = `无法重新发现 AdsPower 环境：${errorMessage(error)}`;
    const results = targets.map(shop => keptShopResult({
      key: shop.key, envId: shop.envId, shopName: shop.shopName, displayName: detectedDxmName(shop), error: message,
      oldEntry: cache.shops[shop.key] || findCachedByEnv(cache, shop.envId),
    }));
    warnings.push(`${message}。本地缓存保持不变。`);
    return {
      ok: false, checkedAt: detection.checkedAt || attemptedAt, attemptedAt,
      cachePath: loaded.path, cacheUpdatedAt: cache.updatedAt || null,
      detection: detectionBrief(detection), shops: results, cached: summarizeCache(cache),
      warnings: [...new Set([...warnings, ...results.map(result => result.warning)])],
      error: { code: 'DETECT_FAILED', message },
    };
  }
  const envById = new Map((envs || []).map(env => [env.envId, env]));

  const results = [];
  for (const shop of targets) {
    const key = shop.key;
    const oldEntry = cache.shops[key] || findCachedByEnv(cache, shop.envId) || null;
    const shopName = shop.shopName || oldEntry?.shopName || null;
    // DXM 名优先；本次拿不到时沿用旧缓存里的 displayName（避免每次 DXM 没开就退回 Etsy 名）；最后才退回 Etsy 店名。
    const displayName = detectedDxmName(shop)
      || (oldEntry && oldEntry.shopName === shopName ? entryDisplayName(oldEntry) : null)
      || shopName || null;
    const env = envById.get(shop.envId);
    if (env && shop.pid && env.pid !== shop.pid) {
      results.push(keptShopResult({ key, envId: shop.envId, shopName, displayName, error: 'AdsPower 环境已重启，请重新检测', oldEntry }));
      continue;
    }
    if (!env) {
      const result = keptShopResult({ key, envId: shop.envId, shopName, displayName, error: `ADS 环境 ${shop.envId} 已不可用`, oldEntry });
      results.push(result);
      continue;
    }
    let snapshot;
    try {
      snapshot = await browsers.readOrders(cfg, env);
    } catch (error) {
      results.push(keptShopResult({ key, envId: shop.envId, shopName, displayName, error: errorMessage(error), oldEntry }));
      continue;
    }
    if (!snapshot || !Array.isArray(snapshot.orders)) {
      results.push(keptShopResult({ key, envId: shop.envId, shopName, displayName, error: '订单读取结果为空或格式不正确', oldEntry }));
      continue;
    }

    const fetchedAt = nowIso();
    const previousOrders = Array.isArray(oldEntry?.orders) ? oldEntry.orders : [];
    const previousById = new Map(previousOrders.map(order => [order.orderId, order]));
    const readOrders = snapshot.orders;
    const readById = new Map(readOrders.map(order => [order.orderId, order]));
    const rawPages = Array.isArray(snapshot.pages) ? snapshot.pages : [];
    const pageExpectedCount = page => {
      if (typeof page?.displayedCount === 'number' && Number.isSafeInteger(page.displayedCount) && page.displayedCount >= 0) {
        return page.displayedCount;
      }
      if (typeof page?.newDisplayedCount === 'number' && Number.isSafeInteger(page.newDisplayedCount) && page.newDisplayedCount >= 0) {
        return page.newDisplayedCount;
      }
      return null;
    };
    const displayedCounts = rawPages.map(pageExpectedCount).filter(n => n !== null);
    const maxDisplayed = displayedCounts.length ? Math.max(...displayedCounts) : null;
    const reportedCount = typeof snapshot.reportedCount === 'number' && Number.isSafeInteger(snapshot.reportedCount) && snapshot.reportedCount >= 0
      ? snapshot.reportedCount
      : maxDisplayed;
    const anyPageShort = rawPages.some(page => {
      const expected = pageExpectedCount(page);
      const actual = typeof page?.orderCount === 'number' ? page.orderCount : null;
      return expected !== null && actual !== null && expected > actual;
    });
    const expectedTotal = Math.max(reportedCount ?? -1, maxDisplayed ?? -1);
    const totalShort = expectedTotal >= 0 && readOrders.length < expectedTotal;
    const complete = snapshot.complete === true && !anyPageShort && !totalShort;
    if (!oldEntry && !complete && !readOrders.length && reportedCount !== 0) {
      results.push(keptShopResult({ key, envId: shop.envId, shopName, displayName, oldEntry,
        error: '店铺已识别，但尚未读到订单列表。请等订单页加载完成后重新检测。' }));
      continue;
    }

    const addedOrderIds = [...readById.keys()].filter(orderId => !previousById.has(orderId));
    const updatedOrderIds = [...readById.entries()]
      .filter(([orderId, order]) => previousById.has(orderId) && JSON.stringify(previousById.get(orderId)) !== JSON.stringify(order))
      .map(([orderId]) => orderId);
    const shopWarnings = [];
    let orders;
    let removedOrderIds = [];
    if (complete) {
      // 完整读取才是当前筛选的权威快照，可以删掉已经离开列表的订单。
      orders = [...readOrders];
      removedOrderIds = [...previousById.keys()].filter(orderId => !readById.has(orderId));
    } else {
      // 读取不完整时与旧缓存合并，避免分页失败把好数据冲掉。
      const extras = previousOrders.filter(order => !readById.has(order.orderId));
      orders = sortOrders([...readOrders, ...extras]);
      if (expectedTotal >= 0 && readOrders.length < expectedTotal) {
        shopWarnings.push(`Etsy 订单只读到 ${readOrders.length}/${expectedTotal} 单，请刷新`);
      }
      shopWarnings.push(`本次读取不完整，已与旧缓存合并：保留旧缓存中的 ${extras.length} 单，不执行删除`);
    }

    const mergedWarnings = [...new Set([...(Array.isArray(snapshot.warnings) ? snapshot.warnings : []), ...shopWarnings])];
    const entry = {
      key,
      shopName,
      displayName,
      folder: displayName ? shopFolderName(displayName) : null,
      envId: shop.envId,
      kernel: env.kernel || shop.kernel || null,
      detectedAt: detection.checkedAt || attemptedAt,
      fetchedAt,
      incomplete: !complete,
      orders,
      snapshot: {
        fetchedAt,
        page: snapshot.page || null,
        pageCount: snapshot.pageCount ?? rawPages.length,
        pages: rawPages,
        reportedCount,
        actualCount: orders.length,
        readCount: readOrders.length,
        complete,
        warnings: mergedWarnings,
      },
    };
    cache.shops[key] = entry;

    results.push({
      key,
      envId: shop.envId,
      shopName,
      displayName: entry.displayName,
      folder: entry.folder,
      kernel: entry.kernel,
      ok: true,
      action: oldEntry ? 'refreshed' : 'imported',
      orderCount: orders.length,
      readCount: readOrders.length,
      added: addedOrderIds.length,
      updated: updatedOrderIds.length,
      removed: removedOrderIds.length,
      addedOrderIds,
      updatedOrderIds,
      removedOrderIds,
      incomplete: !complete,
      fetchedAt,
      warnings: mergedWarnings,
      orders,
      snapshot: entry.snapshot,
    });
  }

  let cacheUpdatedAt = cache.updatedAt || null;
  if (results.some(result => result.ok)) {
    cacheUpdatedAt = writeCache(cache, options).updatedAt;
  } else {
    warnings.push('本次没有成功刷新任何店铺，本地缓存保持不变。');
  }

  const successCount = results.filter(result => result.ok).length;
  if (successCount > 0 && successCount < results.length) {
    warnings.push(`部分店铺刷新失败（成功 ${successCount}/${results.length}），失败店铺继续使用其本地缓存。`);
  }
  return {
    ok: successCount > 0,
    checkedAt: detection.checkedAt || attemptedAt,
    attemptedAt,
    cachePath: loaded.path,
    cacheUpdatedAt,
    detection: detectionBrief(detection),
    shops: results,
    warnings: [...new Set([...warnings, ...results.filter(result => !result.ok).map(result => result.warning)])],
    cached: summarizeCache(cache),
  };
}
