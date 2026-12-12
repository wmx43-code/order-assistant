import { setTimeout as delay } from 'node:timers/promises';
import { cdpPages, closeCreatedTarget, createBackgroundPage } from './cdp.mjs';
import { dxmOrderPage, evaluateDxmPage, isAppTab, orderTab, packageStatus } from './dxm.mjs';
import { salesWindow, summarizeSales } from './dxm-sales.mjs';

// 店小秘各状态页的筛选条件。每个列表的 totalSize 跟随 shopId，侧栏 getStateCount 为全账号计数。
const statuses = [
  ['待审核', { state: 'paid' }],
  ['待处理', { state: 'approved' }],
  ['运单号申请-自营仓库', { state: 'processed', isOversea: 0 }],
  ['运单号申请-海外仓库', { state: 'processed', isOversea: 1 }],
  ['待打单-有货', { state: 'allocated_has' }],
  ['待打单-缺货', { state: 'allocated_out' }],
  ['待打单-有异常', { state: 'allocated_exception' }],
  ['已交运-发货失败', { state: 'shipped', commitPlatform: 'fail', isFree: -1, isBatch: -1, behindTrack: 0 }],
  ['已交运-发货成功', { state: 'shipped', commitPlatform: 'success', isFree: -1, isBatch: -1 }],
  ['已退款', { state: 'refound', isFree: -1, isBatch: -1 }],
  ['已搁置', { state: '', isVoided: 1 }],
];
const all = { state: '', isVoided: -1, isRemoved: -1, isOversea: -1, isFree: -1, isBatch: -1 };
const ranges = [['120 天内订单', all], ['历史订单', { ...all, history: 'all' }]];

// 此函数在已登录标签页内执行。只投影店铺匹配结果或面板展示字段。
// 导出仅为单测能在 Node 里用假 fetch 跑同一份投影代码（toString 后注入页面，不依赖模块作用域）。
export async function readShopPage(origin, shopName, params, salesPeriod) {
  if (location.origin !== origin) throw Error('店小秘标签页已切换');
  const body = params && new URLSearchParams(params);
  const response = await fetch(body ? '/api/package/list.json' : '/api/userIn.json', {
    method: body ? 'POST' : 'GET', body, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error(`店小秘查询返回 HTTP ${response.status}`);
  const result = await response.json().catch(() => { throw Error('请在专用 Edge 登录店小秘并打开订单页'); });
  if (![0, '0'].includes(result?.code) || !result.data) {
    const detail = String(result?.msg || result?.message || '无错误说明').slice(0, 160);
    throw Error(`店小秘${body ? `订单列表第 ${params.pageNo} 页` : '店铺目录'}返回 ${result?.code ?? '无状态码'}：${detail}`);
  }
  if (!body) {
    if (!result.data.shopMap || typeof result.data.shopMap !== 'object') throw Error('店小秘未返回店铺目录');
    const shops = Object.values(result.data.shopMap).filter(shop => shop.platform === 'etsy' &&
      String(shop.merchantUserName || '').toLowerCase() === shopName.toLowerCase());
    if (shops.length !== 1) throw Error(`Etsy 店铺 ${shopName} 在店小秘目录中匹配 ${shops.length} 家，请确认店铺对应关系`);
    const shop = shops[0];
    const id = String(shop.idStr || shop.id || '');
    if (!/^\d+$/.test(id) || id === '0') throw Error('店小秘目录缺少有效店铺 ID');
    return { id, name: shop.name, etsyName: shop.merchantUserName, platform: shop.platform };
  }
  const page = result.data.page;
  if (!Array.isArray(page?.list) || !Number.isSafeInteger(page.totalSize) || page.totalSize < 0 ||
      page.pageNo !== Number(params.pageNo) || !Number.isSafeInteger(page.pageSize) || page.pageSize < 1) throw Error('店小秘返回的分页信息无效');
  const list = page.list.filter(p => !params.orderId || String(p.orderId) === params.orderId).map(p => {
    if (String(p.shopId) !== String(params.shopId) || p.platform !== 'etsy') throw Error('店小秘返回了所选店铺以外的订单，请刷新重试');
    if (!p.id || !p.orderId) throw Error('店小秘返回了缺少包裹或订单标识的记录');
    if (salesPeriod) {
      // 在店小秘页内缩减数据，分页核对只需要范围外记录的包裹标识。
      const id = String(p.idStr || p.id);
      const time = Number(p.orderCreateTime);
      if (!Number.isSafeInteger(time) || time < 1e12) throw Error('店小秘订单缺少有效下单时间');
      if (time < salesPeriod.start || time > salesPeriod.end) return { id };
      const on = v => v === true || Number(v) > 0 || v === 'true';
      const excluded = on(p.isVoided) || on(p.isRemoved) || on(p.isFree) || on(p.refunded)
        || on(p.refundAmount) || on(p.refundAmountUsd) || !(Number(p.orderPayTime) > 0)
        || /cancel|ref[ou]+nd|void|unpaid|ignore|risk_control|已取消|退款|未付/i.test([p.orderState, p.orderStatePlatform].join(' '))
        || p.orderState === 'ordered';
      if (excluded) return { id, excluded: true };
      const items = (p.productList || []).filter(x => !on(x.addGift) && !on(x.cancelFlag)).map(x => ({
        listing: String(x.productUrl || x.productSnapUrl || '').match(/\/listing\/(\d+)/)?.[1] || '',
        sku: String(x.productDisplaySku || x.productSubSku || '').trim(),
        title: String(x.productName || '').trim().slice(0, 180),
        quantity: Number(x.quantity), cancelled: Number(x.cancelCount || 0),
      }));
      return { id, orderId: String(p.orderId), time, amount: p.orderAmount, currency: p.orderUnit, items };
    }
    if (params.orderId) return p;
    return { id: String(p.id), orderId: String(p.orderId), orderState: p.orderState, isVoided: p.isVoided,
      isOverseaWarehose: p.isOverseaWarehose, commitPlatformStatus: p.commitPlatformStatus,
      applyTrackNumStatus: p.applyTrackNumStatus,
      buyerName: String(p.buyerName ?? '').trim(), orderAmount: String(p.orderAmount ?? '').trim(),
      orderUnit: String(p.orderUnit ?? '').trim(), errorMsg: String(p.errorMsg ?? '').trim(),
      packageNumber: p.packageNumber, agentProviderName: p.agentProviderName };
  });
  return { total: page.totalSize, size: page.pageSize, list,
    ...(params.orderId ? { pageIds: page.list.map(p => String(p.id)) } : {}) };
}

const dxmShopTabs = new Map();
const dxmShopAliases = new Map();
const dxmShopQueues = new Map();
let dxmSlotLock = Promise.resolve();

function withDxmSlotLock(fn) {
  const next = dxmSlotLock.then(fn, fn);
  dxmSlotLock = next.catch(() => {});
  return next;
}

function rawDxmShopKey(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function canonicalDxmShopKey(shopKey) {
  const raw = rawDxmShopKey(shopKey);
  if (!raw) return '__default__';
  return dxmShopAliases.get(raw) || raw;
}

export function registerDxmShopAlias(envId, ...aliases) {
  const canonical = rawDxmShopKey(envId);
  if (!canonical) return;
  for (const alias of aliases) {
    const key = rawDxmShopKey(alias);
    if (!key || key === canonical) continue;
    dxmShopAliases.set(key, canonical);
    for (const [slotKey, tabId] of [...dxmShopTabs.entries()]) {
      const idx = slotKey.indexOf(':');
      if (idx > 0 && slotKey.slice(idx + 1) === key) {
        const nextSlot = `${slotKey.slice(0, idx)}:${canonical}`;
        if (!dxmShopTabs.has(nextSlot)) dxmShopTabs.set(nextSlot, tabId);
        dxmShopTabs.delete(slotKey);
      }
    }
  }
}

export function dxmShopTabsSnapshot() {
  return Object.fromEntries(dxmShopTabs.entries());
}

export function resetDxmShopTabs() {
  dxmShopTabs.clear();
  dxmShopAliases.clear();
  dxmShopQueues.clear();
}

export async function dxmShopTab(cfg, shopKey) {
  const port = cfg?.dxm?.cdpPort;
  if (!Number.isInteger(port) || port <= 0) return dxmOrderPage(cfg);
  const canonical = canonicalDxmShopKey(shopKey);
  const slotKey = `${port}:${canonical}`;
  const portPrefix = `${port}:`;
  return withDxmSlotLock(async () => {
    const pages = await cdpPages(port).catch(() => {
      throw Object.assign(Error(`无法连接店小秘 Edge（端口 ${port}）`), { code: 'DXM_NO_EDGE' });
    });
    const liveById = new Map(pages.map(p => [p.id, p]));
    for (const [key, id] of [...dxmShopTabs.entries()]) {
      if (!key.startsWith(portPrefix)) continue;
      const live = liveById.get(id);
      if (!live || !isAppTab(live)) dxmShopTabs.delete(key);
    }
    const existingId = dxmShopTabs.get(slotKey);
    if (existingId && liveById.has(existingId)) return liveById.get(existingId);

    const appTabs = pages.filter(isAppTab);
    if (!appTabs.length) {
      const tab = await dxmOrderPage(cfg);
      dxmShopTabs.set(slotKey, tab.id);
      return tab;
    }
    const claimedByOthers = new Set();
    for (const [key, id] of dxmShopTabs.entries()) {
      if (key.startsWith(portPrefix) && key !== slotKey) claimedByOthers.add(id);
    }
    const unclaimed = appTabs.filter(t => !claimedByOthers.has(t.id));
    let tab = orderTab(unclaimed) || unclaimed[0] || null;
    if (!tab) {
      const startUrl = cfg?.dxm?.startUrl || appTabs[0]?.url || 'https://www.dianxiaomi.com/web/order/paid';
      tab = await createBackgroundPage(port, startUrl);
      if (!isAppTab(tab)) {
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          await delay(150);
          const live = (await cdpPages(port).catch(() => [])).find(p => p.id === tab.id);
          if (live) tab = live;
          if (isAppTab(tab)) break;
        }
      }
      if (!isAppTab(tab)) {
        await closeCreatedTarget(port, tab.id).catch(() => {});
        throw Object.assign(Error('请在专用 Edge 登录店小秘'), { code: 'DXM_NOT_LOGGED_IN' });
      }
    }
    dxmShopTabs.set(slotKey, tab.id);
    return tab;
  });
}

function withDxmShopQueue(cfg, shopKey, fn) {
  const port = cfg?.dxm?.cdpPort ?? 'default';
  const queueKey = `${port}:${canonicalDxmShopKey(shopKey)}`;
  const prev = dxmShopQueues.get(queueKey) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  dxmShopQueues.set(queueKey, tail);
  tail.finally(() => {
    if (dxmShopQueues.get(queueKey) === tail) dxmShopQueues.delete(queueKey);
  });
  return next;
}

export function withDxmShop(cfg, shopKey, fn) {
  return withDxmShopQueue(cfg, shopKey, async () => {
    const tab = await dxmShopTab(cfg, shopKey);
    return fn(tab);
  });
}

async function openShop(cfg, shopName, tab) {
  const resolvedTab = tab || await dxmShopTab(cfg, cfg?.envId || shopName);
  const origin = new URL(resolvedTab.url).origin;
  async function request(params = null, salesPeriod = null) {
    const args = [origin, shopName, params];
    if (salesPeriod) args.push(salesPeriod);
    const expression = `(${readShopPage})(${args.map(v => JSON.stringify(v)).join(',')})`;
    return evaluateDxmPage(resolvedTab, expression);
  }
  const shop = await request();
  return { shop, request };
}

function pageParams(shopId, filters, pageNo) {
  return { shopId, platform: 'etsy', authId: -1, orderField: 'order_create_time',
    isVoided: 0, isRemoved: 0, isOversea: -1, storageId: 0, isFree: 0, isBatch: 0, history: '',
    ...filters, pageSize: 100, pageNo };
}

// 与发货员的待处理订单缓存完全分开。店小秘的日期筛选和列表排序不能保证按下单时间截断。
export async function readDxmWeeklySales(cfg, shopName, now = new Date()) {
  if (!shopName?.trim()) throw Error('缺少 Etsy 店铺名，无法核对店小秘店铺');
  return withDxmShop(cfg, cfg.envId || shopName, async tab => {
    const { shop, request } = await openShop(cfg, shopName, tab);
    const period = salesWindow(now);
    const seen = new Set(), packages = [];
    let total, size;
    for (let pageNo = 1; ; pageNo++) {
      const page = await request(pageParams(shop.id, all, pageNo), period);
      total ??= page.total;
      size ??= page.size;
      if (total !== page.total || size !== page.size || page.list.length !== Math.min(size, total - seen.size)) {
        throw Error('店小秘分页有变化或未读全，请重新同步销量');
      }
      for (const row of page.list) {
        if (seen.has(row.id)) throw Error('店小秘返回重复包裹，请重新同步销量');
        seen.add(row.id);
        if (row.orderId || row.excluded) packages.push(row);
      }
      if (seen.size === total) break;
      await delay(180);
    }
    return summarizeSales(packages, period);
  });
}

export async function readDxmOrderDetail(cfg, shopName, orderId, options = {}) {
  if (typeof orderId !== 'string' || !/^\d{5,30}$/.test(orderId)) throw Error('请提供有效的 Etsy 订单号');
  const shopKey = options?.envId || cfg?.envId || shopName;
  return withDxmShop(cfg, shopKey, async tab => {
    const { shop, request } = await openShop(cfg, shopName, tab);
    async function lookup(filters) {
      const rows = [], seen = new Set();
      let total, lastPage = 1;
      for (let pageNo = 1; pageNo <= lastPage; pageNo++) {
        const params = pageParams(shop.id, { ...filters, isSearch: 1, searchType: 'orderId', orderId }, pageNo);
        let page;
        try { page = await request(params); }
        catch (err) {
          if (!/返回 2005：系统繁忙|超时/.test(err.message)) throw err;
          await delay(2500);
          page = await request(params);
        }
        total ??= page.total;
        if (total !== page.total) throw Error('查询期间包裹数发生变化，请刷新后重试');
        lastPage = Math.ceil(total / page.size);
        for (const id of page.pageIds) {
          if (seen.has(id)) throw Error('店小秘返回了重复的包裹，请刷新后重试');
          seen.add(id);
        }
        rows.push(...page.list);
      }
      if (seen.size !== total) throw Error('未能读取完整包裹列表，请刷新后重试');
      return rows;
    }
    const byId = new Map();
    for (const [, filters] of ranges) {
      for (const row of await lookup(filters)) {
        const id = String(row.id);
        if (!byId.has(id)) byId.set(id, { ...row, dxmStatus: packageStatus(row) });
      }
    }
    const packages = [...byId.values()];
    if (!packages.length) throw Error('所选店铺中未找到这笔订单，请刷新订单列表');
    // 全部订单中的状态码有时只有主状态。按店小秘侧栏筛选复核子状态。
    const unresolved = new Set(packages.filter(p => !p.dxmStatus.sub && ['待打单', '运单号申请', '已交运'].includes(p.dxmStatus.main)));
    for (const [label, filters] of statuses) {
      const [main, sub] = label.split('-');
      if (!sub || ![...unresolved].some(p => p.dxmStatus.main === main)) continue;
      for (const row of await lookup(filters)) {
        const pkg = byId.get(String(row.id));
        if (unresolved.has(pkg)) { pkg.dxmStatus = { main, sub, label }; unresolved.delete(pkg); }
      }
    }
    return { shop, orderId, packages };
  });
}

export async function readDxmShop(cfg, shopName, options = {}) {
  const shopKey = options?.envId || cfg?.envId || shopName;
  return withDxmShop(cfg, shopKey, async tab => {
    const { shop, request } = await openShop(cfg, shopName, tab);
    const packages = new Map(), warnings = new Set(), rangeCounts = [], sidebarCounts = [];
    const baseline = new Set();
    async function readList(label, filters, isRange) {
      const ids = new Set(), orders = new Set();
      let reportedCount, lastPage = 1;
      for (let pageNo = 1; pageNo <= lastPage; pageNo++) {
        const params = pageParams(shop.id, filters, pageNo);
        let page;
        try {
          try { page = await request(params); }
          catch (err) {
            if (!/返回 2005：系统繁忙/.test(err.message)) throw err;
            await delay(5000);
            page = await request(params);
          }
        } catch (err) { throw Error(`读取${label}失败：${err.message}`); }
        if (pageNo === 1) {
          reportedCount = page.total;
          lastPage = Math.max(1, Math.ceil(reportedCount / page.size));
        } else if (reportedCount !== page.total) warnings.add(`${label}分页期间店小秘总数从 ${reportedCount} 变为 ${page.total}，请刷新复核`);
        let added = 0;
        for (const p of page.list) {
          if (!ids.has(p.id)) added++;
          ids.add(p.id);
          orders.add(p.orderId);
          if (isRange) baseline.add(p.id);
          const pkg = packages.get(p.id) || p;
          if (pkg === p) packages.set(p.id, p);
          else {
            // 同一包裹会出现在多个列表；后读到的非空字段可补齐先前的记录。
            // applyTrackNumStatus 决定仓库行能否移入待打单，不能丢。
            for (const field of ['buyerName', 'orderAmount', 'orderUnit', 'errorMsg', 'applyTrackNumStatus']) pkg[field] ||= p[field];
          }
          if (!isRange) {
            if (!baseline.has(p.id)) warnings.add(`${label}有包裹未出现在全部订单分页中，请刷新复核`);
            if (pkg.dxmStatus && pkg.dxmStatus.label !== label) warnings.add(`同一包裹在读取期间出现于多个状态，请刷新复核`);
            const [main, sub = ''] = label.split('-');
            pkg.dxmStatus = { main, sub, label };
          }
        }
        if (!added && pageNo < lastPage) { warnings.add(`${label}提前返回空页或重复页，请刷新复核`); break; }
      }
      if (reportedCount !== ids.size) warnings.add(`${label}店小秘报 ${reportedCount} 条，实际读到 ${ids.size} 条包裹，请刷新复核`);
      if (ids.size !== orders.size) warnings.add(`${label}有 ${ids.size} 条包裹，合并后为 ${orders.size} 单`);
      return { label, reportedCount, packageCount: ids.size, orderCount: orders.size };
    }
    for (const [label, filters] of ranges) rangeCounts.push(await readList(label, filters, true));
    for (const [label, filters] of statuses) sidebarCounts.push(await readList(label, filters, false));
    return { shop, packages: [...packages.values()], sidebarCounts, rangeCounts, warnings: [...warnings] };
  });
}

async function readShopListingPage(origin, shopName, params) {
  if (location.origin !== origin) throw Error('店小秘标签页已切换');
  const body = new URLSearchParams(params);
  const response = await fetch('/api/package/list.json', {
    method: 'POST', body, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
    cache: 'no-store', signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error(`店小秘查询返回 HTTP ${response.status}`);
  const result = await response.json().catch(() => { throw Error('请在专用 Edge 登录店小秘并打开订单页'); });
  if (![0, '0'].includes(result?.code) || !result.data) {
    const detail = String(result?.msg || result?.message || '无错误说明').slice(0, 160);
    throw Error(`店小秘订单列表第 ${params.pageNo} 页返回 ${result?.code ?? '无状态码'}：${detail}`);
  }
  const page = result.data.page;
  if (!Array.isArray(page?.list) || !Number.isSafeInteger(page.totalSize) || page.totalSize < 0 ||
      !Number.isSafeInteger(page.pageSize) || page.pageSize < 1) throw Error('店小秘返回的分页信息无效');
  const rows = [];
  for (const p of page.list) {
    if (String(p.shopId) !== String(params.shopId) || p.platform !== 'etsy') continue;
    const orderId = String(p.orderId || '');
    for (const x of (p.productList || [])) {
      rows.push({
        orderId,
        name: String(x.productName || '').trim(),
        sku: String(x.productDisplaySku || x.productSubSku || '').trim(),
        img: String(x.productImg || '').trim(),
        url: String(x.productUrl || x.productSnapUrl || '').trim(),
      });
    }
  }
  return { total: page.totalSize, size: page.pageSize, rows };
}

export async function readDxmShopListings(cfg, shopName, options = {}) {
  const shopKey = options?.envId || cfg?.envId || shopName;
  const maxPagesPerRange = Number.isInteger(options?.maxPagesPerRange) && options.maxPagesPerRange > 0 ? options.maxPagesPerRange : 6;
  return withDxmShop(cfg, shopKey, async tab => {
    const { shop } = await openShop(cfg, shopName, tab);
    const origin = new URL(tab.url).origin;
    const byListing = new Map();
    const seenOrders = new Map();
    for (const [, filters] of ranges) {
      let lastPage = 1;
      for (let pageNo = 1; pageNo <= Math.min(lastPage, maxPagesPerRange); pageNo++) {
        const params = pageParams(shop.id, filters, pageNo);
        const expr = `(${readShopListingPage})(${JSON.stringify(origin)},${JSON.stringify(shopName)},${JSON.stringify(params)})`;
        let page;
        try {
          page = await evaluateDxmPage(tab, expr);
        } catch (err) {
          if (!/返回 2005：系统繁忙/.test(err.message)) throw err;
          await delay(3000);
          page = await evaluateDxmPage(tab, expr);
        }
        if (pageNo === 1) lastPage = Math.max(1, Math.ceil(page.total / page.size));
        for (const row of page.rows) {
          const match = /\/listing\/(\d{5,30})(?:\/|$)/i.exec(row.url);
          if (!match) continue;
          const listingId = match[1];
          let entry = byListing.get(listingId);
          if (!entry) {
            entry = { listingId, title: row.name || '', skus: new Set(), imageUrl: row.img || '', orderCount: 0 };
            byListing.set(listingId, entry);
            seenOrders.set(listingId, new Set());
          }
          if (!entry.title && row.name) entry.title = row.name;
          if (!entry.imageUrl && row.img) entry.imageUrl = row.img;
          if (row.sku) entry.skus.add(row.sku);
          if (row.orderId) {
            const set = seenOrders.get(listingId);
            if (!set.has(row.orderId)) {
              set.add(row.orderId);
              entry.orderCount++;
            }
          }
        }
        if (!page.rows.length) break;
      }
    }
    return {
      shop,
      listings: [...byListing.values()].map(item => ({
        listingId: item.listingId,
        title: item.title,
        skus: [...item.skus],
        imageUrl: item.imageUrl,
        orderCount: item.orderCount,
      })),
    };
  });
}

async function readWarehouseItemsInPage(origin, packageIds) {
  if (location.origin !== origin) throw Error('店小秘页面已切换');
  const enabled = v => v != null && ![false, 0, '0', '', 'false'].includes(v);
  const decodeText = s => String(s || '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
  const invCache = new Map();
  async function lookupWarehouseName(sku) {
    const key = String(sku || '').trim();
    if (!key) return '';
    if (invCache.has(key)) return invCache.get(key);
    let found = '';
    try {
      const resp = await fetch('/api/dxmCommodityProduct/getProductsOrderPageList.json', {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        body: new URLSearchParams({
          pageNo: '1',
          pageSize: '10',
          searchSelectType: '1',
          searchSelectValue: key,
          searchMode: '1',
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (resp.ok) {
        const json = await resp.json();
        const rows = json?.data?.page?.list || json?.data?.list || [];
        const exact = rows.find(r => String(r?.sku || '').trim().toLowerCase() === key.toLowerCase()) || rows[0];
        found = decodeText(exact?.name || exact?.dxmSkuName || '');
      }
    } catch {}
    invCache.set(key, found);
    return found;
  }

  const out = [];
  for (const pid of Array.isArray(packageIds) ? packageIds : []) {
    const id = String(pid || '').trim();
    if (!/^[1-9]\d*$/.test(id)) continue;
    try {
      const resp = await fetch('/api/package/detail.json', {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'same-origin',
        cache: 'no-store',
        body: new URLSearchParams({ packageId: id, history: '', detailType: '' }),
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) continue;
      const json = await resp.json();
      const parent = json?.data?.parentOrder;
      if (!parent) continue;
      const orders = [parent, ...(enabled(parent.isMerge) ? (parent.subOrderList || []) : [])];
      for (const order of orders) {
        const list = (Array.isArray(order.otherProductList) && order.otherProductList.length)
          ? order.otherProductList
          : (Array.isArray(order.productList) ? order.productList : []);
        for (const row of list) {
          if (enabled(row.isCancel) || enabled(row.cancelFlag)) continue;
          const cpr = row.dxmCpr || null;
          const sku = decodeText(cpr?.sku || row.productDisplaySku || row.productSubSku || row.productSku || '');
          let warehouseName = decodeText(cpr?.name || '');
          if (!warehouseName && sku) {
            warehouseName = await lookupWarehouseName(sku);
          }
          const qty = Number(cpr?.orderNum || row.relationCount || row.productCount || row.quantity || 1);
          out.push({
            sku,
            warehouseName,
            quantity: Number.isFinite(qty) && qty > 0 ? Math.round(qty) : 1,
          });
        }
      }
    } catch {}
  }
  return out;
}

export async function readDxmPackageWarehouseItems(cfg, packageIds, options = {}) {
  const ids = [...new Set((Array.isArray(packageIds) ? packageIds : []).map(id => String(id || '').trim()).filter(id => /^[1-9]\d*$/.test(id)))];
  if (!ids.length) return [];
  const tab = await dxmOrderPage(cfg);
  const origin = new URL(tab.url).origin;
  const expr = `(${readWarehouseItemsInPage})(${JSON.stringify(origin)},${JSON.stringify(ids)})`;
  return evaluateDxmPage(tab, expr, options?.signal);
}
