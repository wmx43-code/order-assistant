// ADS 店铺数据独立模块测试：不连浏览器，所有 ADS / Etsy 读取都通过注入的假依赖。
// 运行：node --test app/shops/test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  readCache, writeCache, listCachedShops, findCachedShop, shopFolderName,
  entryDisplayName, shopWorkspaceFolder,
} from '../cache.mjs';
import { detect, importOrRefresh } from '../index.mjs';

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const ORDERS_URL = 'https://www.etsy.com/your/orders/sold';

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'shops-test-'));
}

function env(envId, kernel = 'flower') {
  return { envId, kernel, bidiPort: 9000, cdpPort: null };
}

function ordersTab(id) {
  return { id: `tab-${id}`, url: ORDERS_URL };
}

function makeDeps({ envs, tabs = {}, shop = {}, orders = {}, dxmNames = {} }) {
  return {
    discoverEnvs: async () => envs,
    envTabs: async item => (tabs[item.envId] ?? [ordersTab(item.envId)]),
    readShop: async (cfg, item) => {
      const value = shop[item.envId];
      if (value instanceof Error) throw value;
      if (value === undefined) throw new Error(`环境 ${item.envId} 没有店铺名`);
      return { envId: item.envId, shopName: value };
    },
    readOrders: async (cfg, item) => {
      const value = orders[item.envId];
      if (value instanceof Error) throw value;
      if (typeof value === 'function') return value(item);
      if (value === undefined) throw new Error(`环境 ${item.envId} 没有订单桩`);
      return value;
    },
    // 假店小秘店铺目录：{ Etsy 店名: 店小秘显示名 }。
    readShopNames: async () => ({
      shops: Object.entries(dxmNames).map(([etsyName, dxmName]) => ({ etsyName, dxmName })),
      byEtsyName: new Map(Object.entries(dxmNames).map(([etsyName, dxmName]) => [etsyName.toLowerCase(), dxmName])),
    }),
  };
}

function order(id, extra = {}) {
  return {
    orderId: String(id),
    status: 'Open',
    buyer: { name: `买家${id}` },
    total: '10.00 USD',
    orderedText: 'Ordered on December 1, 2026',
    orderedShort: null,
    items: [],
    ...extra,
  };
}

function snapshot(orders, { complete = true, warnings = [], reportedCount } = {}) {
  return {
    envId: 'e1',
    fetchedAt: new Date().toISOString(),
    page: { url: ORDERS_URL },
    pageCount: 1,
    pages: [{ url: ORDERS_URL, orderCount: orders.length, complete, warnings }],
    reportedCount: reportedCount === undefined ? orders.length : reportedCount,
    actualCount: orders.length,
    complete,
    warnings,
    orders,
  };
}

test('情况 1：本地缓存读写：原子写入、可读回，损坏文件先备份再按空缓存处理', async () => {
  const dir = await tempDir();
  try {
    const missing = readCache({ dir });
    assert.equal(missing.exists, false);
    assert.deepEqual(missing.cache.shops, {});
    assert.equal(missing.warning, null);

    const saved = writeCache({
      version: 1,
      shops: { 'etsy:alpha': { key: 'etsy:alpha', shopName: 'alpha', orders: [order(1001)] } },
    }, { dir });
    assert.equal(saved.path, path.join(dir, 'shops-cache.json'));
    assert.ok(fs.existsSync(saved.path));

    const loaded = readCache({ dir });
    assert.equal(loaded.exists, true);
    assert.equal(loaded.cache.version, 1);
    assert.equal(loaded.cache.shops['etsy:alpha'].orders.length, 1);

    const listed = listCachedShops({ dir });
    assert.equal(listed.shops.length, 1);
    assert.equal(listed.shops[0].orderCount, 1);
    assert.equal(listed.shops[0].shopName, 'alpha');

    // 损坏：必须备份原文件，不能直接丢掉。
    fs.writeFileSync(saved.path, '{not json');
    const corrupt = readCache({ dir });
    assert.equal(corrupt.corrupt, true);
    assert.match(corrupt.warning, /备份/);
    assert.ok(corrupt.backup && fs.existsSync(corrupt.backup));
    assert.deepEqual(corrupt.cache.shops, {});
    assert.equal(fs.readFileSync(corrupt.backup, 'utf8'), '{not json');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('情况 2：检测 ADS 环境：可读店铺、没有订单页、店铺名识别失败、多环境去重', async () => {
  const envs = [env('e1'), env('e2'), env('e3'), env('e4')];
  const deps = makeDeps({
    envs,
    tabs: {
      e1: [ordersTab('e1')],
      e2: [{ id: 'shop-page', url: 'https://www.etsy.com/shop/alpha' }],
      e3: [ordersTab('e3')],
      e4: [ordersTab('e4')],
    },
    shop: { e1: 'alpha', e3: new Error('无法从 Etsy 店铺管理导航唯一识别当前店铺'), e4: 'alpha' },
  });
  const result = await detect({ deps });
  assert.equal(result.ok, true);
  assert.equal(result.envCount, 4);
  const byEnv = new Map(result.shops.map(shop => [shop.envId, shop]));
  assert.equal(byEnv.get('e1').readable, true);
  assert.equal(byEnv.get('e1').key, 'etsy:alpha');
  assert.equal(byEnv.get('e1').orderTabCount, 1);
  assert.equal(byEnv.get('e2').readable, false);
  assert.match(byEnv.get('e2').error, /没有打开 Etsy 订单页/);
  assert.equal(byEnv.get('e3').readable, false);
  assert.match(byEnv.get('e3').error, /无法从 Etsy 店铺管理导航唯一识别当前店铺/);
  // 同一店铺出现在 e4 时合并到 e1，并记录下来源环境。
  assert.deepEqual(byEnv.get('e1').duplicateEnvIds, ['e4']);
  assert.equal(result.shops.some(shop => shop.envId === 'e4'), false);
  assert.ok(result.warnings.some(warning => /同时开在多个 ADS 环境/.test(warning)));

  const none = await detect({ deps: makeDeps({ envs: [] }) });
  assert.equal(none.ok, false);
  assert.deepEqual(none.shops, []);
  assert.match(none.warnings[0], /未发现已打开的 AdsPower 环境/);
});

test('情况 3：首次导入写入缓存；刷新后更新并统计新增、更新、删除', async () => {
  const dir = await tempDir();
  try {
    const state = { orders: [order(1001)] };
    const deps = makeDeps({
      envs: [env('e1')],
      shop: { e1: 'alpha' },
      orders: { e1: () => snapshot(state.orders) },
    });

    const first = await importOrRefresh({ dir, deps });
    assert.equal(first.ok, true);
    assert.equal(first.shops.length, 1);
    assert.equal(first.shops[0].action, 'imported');
    assert.equal(first.shops[0].orderCount, 1);
    assert.deepEqual(first.shops[0].addedOrderIds, ['1001']);
    const cachedAfterFirst = readCache({ dir }).cache.shops['etsy:alpha'];
    assert.equal(cachedAfterFirst.orders.length, 1);
    assert.ok(cachedAfterFirst.fetchedAt);
    assert.equal(first.cached.length, 1);
    assert.equal(first.cacheUpdatedAt, readCache({ dir }).cache.updatedAt);

    // 刷新：新增 1002，1001 金额变化。
    state.orders = [order(1002), order(1001, { total: '12.00 USD' })];
    const second = await importOrRefresh({ dir, deps });
    assert.equal(second.ok, true);
    assert.equal(second.shops[0].action, 'refreshed');
    assert.deepEqual(second.shops[0].addedOrderIds, ['1002']);
    assert.deepEqual(second.shops[0].updatedOrderIds, ['1001']);
    assert.equal(second.shops[0].removed, 0);
    assert.equal(readCache({ dir }).cache.shops['etsy:alpha'].orders.length, 2);

    // 完整读取里少了 1002：视为已离开当前筛选，允许删除。
    state.orders = [order(1001)];
    const third = await importOrRefresh({ dir, deps });
    assert.deepEqual(third.shops[0].removedOrderIds, ['1002']);
    assert.equal(readCache({ dir }).cache.shops['etsy:alpha'].orders.length, 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('情况 4：读取失败时旧缓存一字节也不动，并返回沿用提醒', async () => {
  const dir = await tempDir();
  try {
    const seed = {
      version: 1,
      shops: {
        'etsy:alpha': {
          key: 'etsy:alpha', shopName: 'alpha', envId: 'e1',
          fetchedAt: '2026-12-01T00:00:00.000Z',
          orders: [order(1001)],
          snapshot: { actualCount: 1, complete: true, warnings: [] },
        },
      },
    };
    writeCache(seed, { dir });
    const file = path.join(dir, 'shops-cache.json');
    const before = fs.readFileSync(file);

    const deps = makeDeps({
      envs: [env('e1')],
      shop: { e1: 'alpha' },
      orders: { e1: new Error('BiDi 无法连接 127.0.0.1:9000') },
    });
    const result = await importOrRefresh({ dir, deps });
    assert.equal(result.ok, false);
    assert.equal(result.shops.length, 1);
    assert.equal(result.shops[0].ok, false);
    assert.equal(result.shops[0].action, 'kept');
    assert.match(result.shops[0].warning, /已保留 2026-12-01T00:00:00\.000Z/);
    assert.equal(result.shops[0].orderCount, 1);
    assert.equal(result.shops[0].orders[0].orderId, '1001');
    assert.ok(result.warnings.some(warning => /本地缓存保持不变/.test(warning)));
    assert.deepEqual(fs.readFileSync(file), before);

    // 连 ADS 环境都检测不到时同样不写盘。
    const none = await importOrRefresh({ dir, deps: makeDeps({ envs: [] }) });
    assert.equal(none.ok, false);
    assert.ok(none.warnings.some(warning => /本地缓存保持不变/.test(warning)));
    assert.equal(none.cached.length, 1);
    assert.deepEqual(fs.readFileSync(file), before);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('不完整读取：与旧缓存合并，不删除旧单', async () => {
  const dir = await tempDir();
  try {
    writeCache({
      version: 1,
      shops: {
        'etsy:alpha': {
          key: 'etsy:alpha', shopName: 'alpha', envId: 'e1',
          fetchedAt: '2026-12-01T00:00:00.000Z',
          orders: [order(1001)],
          snapshot: { actualCount: 1, complete: true, warnings: [] },
        },
      },
    }, { dir });
    const deps = makeDeps({
      envs: [env('e1')],
      shop: { e1: 'alpha' },
      orders: { e1: snapshot([order(1002)], { complete: false, warnings: ['标签页 1：分页接口未完整读取'] }) },
    });
    const result = await importOrRefresh({ dir, deps });
    assert.equal(result.ok, true);
    assert.equal(result.shops[0].incomplete, true);
    assert.equal(result.shops[0].removed, 0);
    assert.ok(result.shops[0].warnings.some(warning => /已与旧缓存合并/.test(warning)));
    const entry = readCache({ dir }).cache.shops['etsy:alpha'];
    assert.equal(entry.incomplete, true);
    assert.deepEqual(entry.orders.map(item => item.orderId), ['1002', '1001']);
    assert.ok(entry.snapshot.warnings.some(warning => /分页接口未完整读取/.test(warning)));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('完整性兜底：reportedCount 为 null 且某页 displayedCount 大于实读单数时，绝不标 complete 并提示 X/Y', async () => {
  const dir = await tempDir();
  try {
    writeCache({
      version: 1,
      shops: {
        'etsy:LheraGiftStudio': {
          key: 'etsy:LheraGiftStudio', shopName: 'LheraGiftStudio', envId: 'e1',
          fetchedAt: '2026-12-01T00:00:00.000Z',
          orders: [order(4270682337)],
          snapshot: { actualCount: 1, complete: true, warnings: [] },
        },
      },
    }, { dir });
    const badSnapshot = {
      envId: 'e1',
      fetchedAt: new Date().toISOString(),
      page: { url: 'https://www.etsy.com/your/orders/sold/all', stateLabel: 'All', displayedCount: null },
      pageCount: 2,
      pages: [
        { url: 'https://www.etsy.com/your/orders/sold/all', stateLabel: 'All', displayedCount: null, orderCount: 1, complete: true, warnings: [] },
        { url: 'https://www.etsy.com/your/orders/sold/new', stateLabel: 'New', displayedCount: 16, orderCount: 1, complete: true, warnings: [] },
      ],
      reportedCount: null,
      actualCount: 2,
      complete: true,
      warnings: [],
      orders: [order(4272746033), order(4274838412)],
    };
    const deps = makeDeps({
      envs: [env('e1')],
      shop: { e1: 'LheraGiftStudio' },
      orders: { e1: badSnapshot },
    });
    const result = await importOrRefresh({ dir, deps });
    assert.equal(result.ok, true);
    assert.equal(result.shops[0].incomplete, true);
    assert.equal(result.shops[0].removed, 0);
    assert.ok(result.shops[0].warnings.some(w => /Etsy 订单只读到 2\/16 单，请刷新/.test(w)));
    const entry = readCache({ dir }).cache.shops['etsy:LheraGiftStudio'];
    assert.equal(entry.incomplete, true);
    assert.equal(entry.snapshot.complete, false);
    assert.equal(entry.snapshot.reportedCount, 16);
    assert.ok(entry.orders.some(o => o.orderId === '4270682337'));
    assert.ok(entry.snapshot.warnings.some(w => /Etsy 订单只读到 2\/16 单，请刷新/.test(w)));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('店铺记录包含工作区文件夹名和 ADS 环境 ID：非法字符替换、旧缓存兼容', async () => {
  const dir = await tempDir();
  try {
    // 店铺名 → 文件夹名：合法名字原样保留；非法字符替换成下划线。
    assert.equal(shopFolderName('DemoKitchen'), 'DemoKitchen');
    assert.equal(shopFolderName('Alpha: Shop/One?'), 'Alpha_ Shop_One_');
    assert.equal(shopFolderName('A. '), 'A');
    assert.equal(shopFolderName('CON'), '_CON');
    assert.match(shopFolderName('  '), /^shop-[0-9a-f]{6}$/);
    assert.doesNotMatch(shopFolderName('A<>:"/\\|?*\u0001B'), /[<>:"/\\|?*\u0000-\u001f]/);

    const shopName = 'Alpha: Shop/One?';
    const deps = makeDeps({
      envs: [env('e1')],
      shop: { e1: shopName },
      orders: { e1: snapshot([order(1001)]) },
    });
    const imported = await importOrRefresh({ dir, deps });
    assert.equal(imported.shops[0].displayName, shopName);
    assert.equal(imported.shops[0].folder, 'Alpha_ Shop_One_');
    const entry = readCache({ dir }).cache.shops[`etsy:${shopName}`];
    assert.equal(entry.shopName, shopName);
    assert.equal(entry.displayName, shopName);
    assert.equal(entry.folder, 'Alpha_ Shop_One_');
    assert.equal(entry.envId, 'e1');

    const summary = listCachedShops({ dir }).shops[0];
    assert.equal(summary.shopName, shopName);
    assert.equal(summary.displayName, shopName);
    assert.equal(summary.folder, 'Alpha_ Shop_One_');
    assert.equal(summary.envId, 'e1');

    // detect 结果同样带显示名和文件夹名，便于接入层直接定位工作区子目录。
    const detected = await detect({ deps: makeDeps({ envs: [env('e1')], shop: { e1: shopName } }) });
    assert.equal(detected.shops[0].displayName, shopName);
    assert.equal(detected.shops[0].folder, 'Alpha_ Shop_One_');

    // 加入 displayName / folder 前写入的旧缓存：摘要按 shopName 动态补出显示名和文件夹名。
    const legacyDir = await tempDir();
    try {
      writeCache({
        version: 1,
        shops: { 'etsy:Old Shop': { key: 'etsy:Old Shop', shopName: 'Old Shop', envId: 'e9', orders: [] } },
      }, { dir: legacyDir });
      const legacy = listCachedShops({ dir: legacyDir }).shops[0];
      assert.equal(legacy.displayName, 'Old Shop');
      assert.equal(legacy.folder, 'Old Shop');
      assert.equal(legacy.envId, 'e9');
      assert.equal(entryDisplayName({ shopName: 'Old Shop' }), 'Old Shop');
      assert.equal(entryDisplayName({ shopName: 'Old Shop', displayName: 'SHOP01-Demo' }), 'SHOP01-Demo');
    } finally {
      await fsp.rm(legacyDir, { recursive: true, force: true });
    }
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('店铺显示名：店小秘店铺名（带编号，如 SHOP01-Demo）优先，folder 也用它', async () => {
  const dir = await tempDir();
  try {
    const deps = makeDeps({
      envs: [env('e1')],
      shop: { e1: 'DemoKitchen' },
      orders: { e1: snapshot([order(1001)]) },
      dxmNames: { DemoKitchen: 'SHOP01-Demo' },
    });

    const detected = await detect({ deps });
    assert.equal(detected.shops[0].shopName, 'DemoKitchen');
    assert.equal(detected.shops[0].displayName, 'SHOP01-Demo');
    assert.equal(detected.shops[0].folder, 'SHOP01-Demo');

    const imported = await importOrRefresh({ dir, deps });
    assert.equal(imported.shops[0].shopName, 'DemoKitchen');
    assert.equal(imported.shops[0].displayName, 'SHOP01-Demo');
    assert.equal(imported.shops[0].folder, 'SHOP01-Demo');

    const entry = readCache({ dir }).cache.shops['etsy:DemoKitchen'];
    assert.equal(entry.shopName, 'DemoKitchen');
    assert.equal(entry.displayName, 'SHOP01-Demo');
    assert.equal(entry.folder, 'SHOP01-Demo');
    assert.deepEqual(entry.orders.map(item => item.orderId), ['1001']);

    const summary = listCachedShops({ dir }).shops[0];
    assert.equal(summary.shopName, 'DemoKitchen');
    assert.equal(summary.displayName, 'SHOP01-Demo');
    assert.equal(summary.folder, 'SHOP01-Demo');
    assert.equal(findCachedShop({ dir, envId: 'e1' }).shop.displayName, 'SHOP01-Demo');
    assert.equal(findCachedShop({ dir, shopName: 'demokitchen' }).shop.folder, 'SHOP01-Demo');

    // 店铺子会话按 envId 解析工作区目录：得到 SHOP01-Demo；缓存没有的店铺退回 Etsy 店名。
    assert.equal(shopWorkspaceFolder({ name: 'DemoKitchen', envId: 'e1' }, { dir }), 'SHOP01-Demo');
    assert.equal(shopWorkspaceFolder({ name: 'NewShop', envId: 'e2' }, { dir }), 'NewShop');
    assert.equal(shopWorkspaceFolder({ name: 'NewShop', displayName: 'NH099-New', envId: 'e2' }, { dir }), 'NH099-New');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('店小秘不可用或目录里没有该店：displayName 退回 Etsy 店名；刷新保留旧 displayName', async () => {
  const dir = await tempDir();
  try {
    const base = {
      envs: [env('e1')],
      shop: { e1: 'DemoKitchen' },
      orders: { e1: snapshot([order(1001)]) },
    };
    const unavailable = makeDeps(base);
    unavailable.readShopNames = async () => { throw new Error('无法连接店小秘专用浏览器（端口 9222）'); };

    const detected = await detect({ deps: unavailable });
    assert.equal(detected.shops[0].displayName, 'DemoKitchen');
    assert.equal(detected.shops[0].folder, 'DemoKitchen');

    const imported = await importOrRefresh({ dir, deps: unavailable });
    assert.equal(imported.shops[0].displayName, 'DemoKitchen');
    assert.equal(imported.shops[0].folder, 'DemoKitchen');
    assert.equal(readCache({ dir }).cache.shops['etsy:DemoKitchen'].displayName, 'DemoKitchen');

    // 旧缓存已有带编号显示名时，本次店小秘不可用也不退回 Etsy 名。
    writeCache({
      version: 1,
      shops: {
        'etsy:DemoKitchen': {
          key: 'etsy:DemoKitchen', shopName: 'DemoKitchen', displayName: 'SHOP01-Demo', folder: 'SHOP01-Demo',
          envId: 'e1', fetchedAt: '2026-12-01T00:00:00.000Z',
          orders: [order(1001)], snapshot: { actualCount: 1, complete: true, warnings: [] },
        },
      },
    }, { dir });
    const refreshed = await importOrRefresh({ dir, deps: unavailable });
    assert.equal(refreshed.shops[0].displayName, 'SHOP01-Demo');
    assert.equal(refreshed.shops[0].folder, 'SHOP01-Demo');
    assert.equal(readCache({ dir }).cache.shops['etsy:DemoKitchen'].displayName, 'SHOP01-Demo');

    // 店小秘里的名字变化时，刷新后更新显示名和文件夹。
    const renamed = makeDeps({ ...base, dxmNames: { DemoKitchen: 'SHOP01-Demo-New' } });
    const again = await importOrRefresh({ dir, deps: renamed });
    assert.equal(again.shops[0].displayName, 'SHOP01-Demo-New');
    assert.equal(again.shops[0].folder, 'SHOP01-Demo-New');
    assert.equal(readCache({ dir }).cache.shops['etsy:DemoKitchen'].folder, 'SHOP01-Demo-New');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('findCachedShop：按 ADS envId 或店铺名取缓存，不连 ADS、不创建目录', async () => {
  const dir = await tempDir();
  try {
    writeCache({
      version: 1,
      shops: {
        'etsy:Alpha Shop': {
          key: 'etsy:Alpha Shop', shopName: 'Alpha Shop', folder: 'Alpha Shop', envId: 'e1',
          fetchedAt: '2026-12-01T00:00:00.000Z',
          orders: [order(1001)],
          snapshot: { actualCount: 1, complete: true, warnings: [] },
        },
      },
    }, { dir });

    const byEnv = findCachedShop({ dir, envId: 'e1' });
    assert.equal(byEnv.found, true);
    assert.equal(byEnv.shop.shopName, 'Alpha Shop');
    assert.equal(byEnv.shop.folder, 'Alpha Shop');
    assert.equal(byEnv.shop.orders[0].orderId, '1001');
    assert.equal(byEnv.updatedAt, readCache({ dir }).cache.updatedAt);

    // 店铺名匹配不区分大小写，并忽略首尾空格。
    const byName = findCachedShop({ dir, shopName: ' alpha shop ' });
    assert.equal(byName.found, true);
    assert.equal(byName.shop.envId, 'e1');

    assert.equal(findCachedShop({ dir, envId: 'nope' }).found, false);
    assert.equal(findCachedShop({ dir, shopName: 'nope' }).shop, null);
    assert.throws(() => findCachedShop({ dir }), /需要 envId 或 shopName/);

    const missingDir = path.join(dir, 'missing');
    const miss = findCachedShop({ dir: missingDir, envId: 'e1' });
    assert.equal(miss.found, false);
    assert.equal(fs.existsSync(missingDir), false);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('独立运行：CLI 的 show / path / help 不依赖 Electron 和浏览器', async () => {
  const dir = await tempDir();
  try {
    const shown = await execFileAsync(process.execPath, [cliPath, 'show', '--dir', dir], { windowsHide: true });
    assert.equal(shown.stderr, '');
    assert.match(shown.stdout, /本地还没有店铺缓存/);
    assert.match(shown.stdout, /shops-cache\.json/);

    const jsonShown = await execFileAsync(process.execPath, [cliPath, 'show', '--dir', dir, '--json'], { windowsHide: true });
    const parsed = JSON.parse(jsonShown.stdout);
    assert.deepEqual(parsed.shops, []);

    const printedPath = await execFileAsync(process.execPath, [cliPath, 'path', '--dir', dir], { windowsHide: true });
    assert.equal(printedPath.stdout.trim(), path.join(dir, 'shops-cache.json'));

    const help = await execFileAsync(process.execPath, [cliPath, '--help'], { windowsHide: true });
    assert.match(help.stdout, /node app\/shops\/cli\.mjs/);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
