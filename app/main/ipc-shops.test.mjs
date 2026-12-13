// 店铺缓存 IPC 测试：不连浏览器，ADS/Etsy 读取全部通过假依赖注入。
// 运行：node --test app/main/ipc-shops.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  SHOP_IPC_CHANNELS, registerShopIpc, shopCacheDir, shopIpcMethods,
} from './ipc-shops.mjs';
import { readCache, writeCache } from '../shops/cache.mjs';
import { importOrRefresh as realImportOrRefresh } from '../shops/index.mjs';

const ORDERS_URL = 'https://www.etsy.com/your/orders/sold';

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'shop-ipc-test-'));
}

function env(envId, kernel = 'flower') {
  return { envId, kernel, bidiPort: 9000, cdpPort: null };
}

function makeDeps({ envs = [], shop = {}, orders = {}, dxmNames = {} } = {}) {
  return {
    discoverEnvs: async () => envs,
    envTabs: async item => [{ id: `tab-${item.envId}`, url: ORDERS_URL }],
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

function snapshot(orders) {
  return {
    envId: 'e1',
    fetchedAt: new Date().toISOString(),
    page: { url: ORDERS_URL },
    pageCount: 1,
    pages: [{ url: ORDERS_URL, orderCount: orders.length, complete: true, warnings: [] }],
    reportedCount: orders.length,
    actualCount: orders.length,
    complete: true,
    warnings: [],
    orders,
  };
}

function seedCache() {
  return {
    version: 1,
    shops: {
      'etsy:alpha': {
        key: 'etsy:alpha', shopName: 'alpha', folder: 'alpha', envId: 'e1',
        fetchedAt: '2026-12-01T00:00:00.000Z',
        orders: [order(1001)],
        snapshot: { actualCount: 1, complete: true, warnings: [] },
      },
    },
  };
}

test('三个 IPC 方法：参数转发、缓存目录固定、registerShopIpc 注册与来源校验', async () => {
  const calls = [];
  const cacheDir = path.join(os.tmpdir(), 'shop-ipc-forward');
  const methods = shopIpcMethods({
    cacheDir,
    detect: async args => { calls.push(['detect', args]); return { ok: true, shops: [] }; },
    importOrRefresh: async args => { calls.push(['import', args]); return { ok: true, shops: [] }; },
    listCachedShops: args => { calls.push(['list', args]); return { shops: [] }; },
  });
  assert.deepEqual(Object.keys(methods).sort(), ['shopCacheList', 'shopDetect', 'shopImportOrRefresh']);

  await methods.shopDetect();
  await methods.shopImportOrRefresh({ envId: 'e1' });
  await methods.shopImportOrRefresh();
  methods.shopCacheList();
  assert.deepEqual(calls, [
    ['detect', { cfg: undefined, deps: undefined }],
    ['import', { cfg: undefined, deps: undefined, dir: cacheDir, envId: 'e1' }],
    ['import', { cfg: undefined, deps: undefined, dir: cacheDir, envId: undefined }],
    ['list', { dir: cacheDir }],
  ]);
  // 渲染端只能传 envId，不能改缓存目录或文件名。
  assert.throws(() => methods.shopImportOrRefresh({ envId: 'e\u0001' }), /envId 无效/);
  assert.throws(() => methods.shopImportOrRefresh({ envId: 42 }), /envId 无效/);
  assert.throws(() => shopIpcMethods({}), /缺少店铺缓存目录/);
  assert.equal(shopCacheDir('C:\\Users\\tester\\AppData\\Roaming\\order-workbench'),
    path.join('C:\\Users\\tester\\AppData\\Roaming\\order-workbench', 'shop-cache'));

  // 独立注册：shops:list / shops:detectAndImport / shops:refresh，userDataDir 固定缓存目录。
  const channels = new Map();
  const userDataDir = path.join(os.tmpdir(), 'shop-ipc-userdata');
  const forwarded = [];
  const registered = registerShopIpc(
    { handle: (channel, handler) => channels.set(channel, handler) },
    {
      userDataDir,
      detect: async () => ({ ok: true }),
      importOrRefresh: async args => { forwarded.push(args); return { ok: true }; },
      listCachedShops: args => { forwarded.push(['list', args]); return { shops: [] }; },
    },
  );
  const expected = ['shops:detectAndImport', 'shops:list', 'shops:refresh'];
  assert.deepEqual(registered.channels.sort(), expected);
  assert.deepEqual([...channels.keys()].sort(), expected);
  assert.equal(registered.cacheDir, path.join(userDataDir, 'shop-cache'));

  // 独立通道接收裸 envId 或 { envId }，缓存目录始终由主进程决定。
  await channels.get(SHOP_IPC_CHANNELS.refresh)({}, 'e1');
  await channels.get(SHOP_IPC_CHANNELS.detectAndImport)({}, { envId: 'e2' });
  assert.deepEqual(channels.get(SHOP_IPC_CHANNELS.list)({}), { shops: [] });
  // detectAndImport 会先读一次本地缓存做去重，未命中才继续导入。
  assert.deepEqual(forwarded, [
    { cfg: undefined, deps: undefined, dir: registered.cacheDir, envId: 'e1' },
    ['list', { dir: registered.cacheDir }],
    { cfg: undefined, deps: undefined, dir: registered.cacheDir, envId: 'e2' },
    ['list', { dir: registered.cacheDir }],
  ]);
  assert.throws(() => registerShopIpc({ handle() {} }, {}), /缺少 userDataDir 或 cacheDir/);

  const guarded = new Map();
  registerShopIpc(
    { handle: (channel, handler) => guarded.set(channel, handler) },
    {
      cacheDir,
      isTrustedSender: event => event?.trusted === true,
      listCachedShops: () => ({ shops: [] }),
      detect: async () => ({ ok: true }),
      importOrRefresh: async () => ({ ok: true }),
    },
  );
  assert.throws(() => guarded.get(SHOP_IPC_CHANNELS.list)({ trusted: false }), /未知 IPC 来源/);
  assert.deepEqual(guarded.get(SHOP_IPC_CHANNELS.list)({ trusted: true }), { shops: [] });
});

test('shopCacheList 只读本地缓存，不连 ADS', async () => {
  const dir = await tempDir();
  try {
    writeCache(seedCache(), { dir });
    let adsCalls = 0;
    const methods = shopIpcMethods({
      cacheDir: dir,
      detect: async () => { adsCalls++; throw new Error('shopCacheList 不应检测 ADS'); },
      importOrRefresh: async () => { adsCalls++; throw new Error('shopCacheList 不应刷新 ADS'); },
    });
    const result = methods.shopCacheList();
    assert.equal(adsCalls, 0);
    assert.equal(result.shops.length, 1);
    assert.equal(result.shops[0].shopName, 'alpha');
    assert.equal(result.shops[0].folder, 'alpha');
    assert.equal(result.shops[0].envId, 'e1');
    assert.equal(result.shops[0].orderCount, 1);
    assert.equal(result.shops[0].fetchedAt, '2026-12-01T00:00:00.000Z');
    assert.equal(result.updatedAt, readCache({ dir }).cache.updatedAt);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('shopDetect + shopImportOrRefresh 成功路径：检测店铺并写入缓存', async () => {
  const dir = await tempDir();
  try {
    const methods = shopIpcMethods({
      cacheDir: dir,
      deps: makeDeps({
        envs: [env('e1')],
        shop: { e1: 'alpha' },
        orders: { e1: snapshot([order(1001)]) },
      }),
    });
    const detected = await methods.shopDetect();
    assert.equal(detected.ok, true);
    assert.equal(detected.shops[0].key, 'etsy:alpha');
    assert.equal(detected.shops[0].folder, 'alpha');
    assert.equal(detected.shops[0].envId, 'e1');

    const imported = await methods.shopImportOrRefresh({ envId: 'e1' });
    assert.equal(imported.ok, true);
    assert.equal(imported.shops[0].action, 'imported');
    assert.equal(imported.shops[0].folder, 'alpha');
    assert.equal(imported.shops[0].orderCount, 1);
    assert.equal(imported.cachePath, path.join(dir, 'shops-cache.json'));
    assert.equal(readCache({ dir }).cache.shops['etsy:alpha'].orders.length, 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('shopImportOrRefresh 刷新失败与不存在的 envId：旧缓存字节不变并返回提醒', async () => {
  const dir = await tempDir();
  try {
    writeCache(seedCache(), { dir });
    const file = path.join(dir, 'shops-cache.json');
    const before = fs.readFileSync(file);
    const methods = shopIpcMethods({
      cacheDir: dir,
      importOrRefresh: realImportOrRefresh,
      deps: makeDeps({
        envs: [env('e1')],
        shop: { e1: 'alpha' },
        orders: { e1: new Error('BiDi 无法连接 127.0.0.1:9000') },
      }),
    });
    const result = await methods.shopImportOrRefresh({});
    assert.equal(result.ok, false);
    assert.equal(result.shops.length, 1);
    assert.equal(result.shops[0].ok, false);
    assert.equal(result.shops[0].action, 'kept');
    assert.match(result.shops[0].warning, /已保留 2026-12-01T00:00:00\.000Z/);
    assert.ok(result.warnings.some(warning => /本地缓存保持不变/.test(warning)));
    assert.deepEqual(fs.readFileSync(file), before);

    // 指定不存在的 envId：返回提醒，缓存同样不变。
    const unknown = await methods.shopImportOrRefresh({ envId: 'nope' });
    assert.equal(unknown.ok, false);
    assert.match(unknown.error.message, /未找到可读取的 ADS 环境 nope/);
    assert.ok(unknown.warnings.some(warning => /本地缓存保持不变/.test(warning)));
    assert.deepEqual(fs.readFileSync(file), before);
    assert.equal(readCache({ dir }).cache.shops['etsy:alpha'].orders[0].orderId, '1001');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('shops:detectAndImport 去重①：envId 已导入时返回 duplicate，不写缓存也不连 ADS', async () => {
  const dir = await tempDir();
  try {
    writeCache(seedCache(), { dir });
    const file = path.join(dir, 'shops-cache.json');
    const before = fs.readFileSync(file);
    let detectCalls = 0;
    const handlers = new Map();
    registerShopIpc(
      { handle: (channel, handler) => handlers.set(channel, handler) },
      {
        cacheDir: dir,
        deps: makeDeps({
          envs: [env('e1')],
          shop: { e1: 'alpha' },
          orders: { e1: snapshot([order(1002)]) },
        }),
        detect: async () => { detectCalls++; return { ok: false, shops: [], warnings: [] }; },
      },
    );
    const result = await handlers.get(SHOP_IPC_CHANNELS.detectAndImport)({}, 'e1');
    assert.deepEqual(result, {
      ok: false,
      duplicate: true,
      shopName: 'alpha',
      displayName: 'alpha',
      message: '「alpha」已经有智能体在负责了，请不要重复导入，换一个店铺。',
    });
    assert.equal(detectCalls, 0);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(Object.keys(readCache({ dir }).cache.shops), ['etsy:alpha']);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('shops:detectAndImport 去重②：不同 envId 检测出同名店铺时返回 duplicate', async () => {
  const dir = await tempDir();
  try {
    writeCache(seedCache(), { dir });
    const file = path.join(dir, 'shops-cache.json');
    const before = fs.readFileSync(file);
    let importCalls = 0;
    const handlers = new Map();
    registerShopIpc(
      { handle: (channel, handler) => handlers.set(channel, handler) },
      {
        cacheDir: dir,
        deps: makeDeps({
          envs: [env('e2')],
          shop: { e2: 'Alpha' },          // 同一家 Etsy 店，不同 ADS 环境
          orders: { e2: snapshot([order(2001)]) },
        }),
        importOrRefresh: async () => { importCalls++; return { ok: true, shops: [] }; },
      },
    );
    const result = await handlers.get(SHOP_IPC_CHANNELS.detectAndImport)({}, 'e2');
    assert.deepEqual(result, {
      ok: false,
      duplicate: true,
      shopName: 'Alpha',
      displayName: 'Alpha',
      message: '「Alpha」已经有智能体在负责了，请不要重复导入，换一个店铺。',
    });
    assert.equal(importCalls, 0);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(Object.keys(readCache({ dir }).cache.shops), ['etsy:alpha']);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('shops:refresh 不受去重影响：已有店铺照常刷新', async () => {
  const dir = await tempDir();
  try {
    writeCache(seedCache(), { dir });
    const handlers = new Map();
    registerShopIpc(
      { handle: (channel, handler) => handlers.set(channel, handler) },
      {
        cacheDir: dir,
        deps: makeDeps({
          envs: [env('e1')],
          shop: { e1: 'alpha' },
          orders: { e1: snapshot([order(1002)]) },
        }),
      },
    );
    const result = await handlers.get(SHOP_IPC_CHANNELS.refresh)({}, 'e1');
    assert.equal(result.ok, true);
    assert.equal(result.duplicate, undefined);
    assert.equal(result.shops[0].action, 'refreshed');
    assert.equal(result.shops[0].duplicate, undefined);
    assert.deepEqual(readCache({ dir }).cache.shops['etsy:alpha'].orders.map(item => item.orderId), ['1002']);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('只在主动导入时为选中环境补订单页，检测/刷新/其他店铺均不打开新页', async t => {
  const dir = await tempDir();
  t.after(() => fsp.rm(dir, {recursive:true, force:true}));
  const handlers = new Map(), opened = [], reads = [];
  const deps = makeDeps({envs:[env('e1'),env('e2')], shop:{e2:'KitchenShop'}, orders:{e2:snapshot([order(12345)])}});
  deps.envTabs = async ({ envId }) => {
    reads.push(envId);
    return [{url: opened.includes(envId) ? ORDERS_URL + '/new' : 'https://www.etsy.com/your/shops/me/dashboard'}];
  };
  deps.openOrdersTab = async ({ envId }) => opened.push(envId);
  const ipc = registerShopIpc({handle:(name,fn) => handlers.set(name,fn)}, {cacheDir:dir, deps});
  const detected = await ipc.methods.shopDetect();
  assert.ok(detected.shops.every(s => !s.readable && s.needsOrdersTab));
  const payload = {envId:'e2', openOrdersPage:true};
  assert.equal((await handlers.get(SHOP_IPC_CHANNELS.refresh)({}, payload)).ok,false);
  const submit = handlers.get(SHOP_IPC_CHANNELS.detectAndImport);
  assert.equal((await submit({},'e2')).ok,false);
  assert.deepEqual(opened,[]);
  reads.length = 0;
  const result = await submit({},payload);
  assert.equal(result.ok,true);
  assert.deepEqual(opened,['e2']);
  assert.deepEqual(reads,['e2','e2']);
  assert.equal(readCache({dir}).cache.shops['etsy:KitchenShop'].envId,'e2');
  assert.equal((await submit({},payload)).duplicate,true);
  assert.deepEqual(opened,['e2']);
});

test('已打开订单页时直接复用，遇登录重定向或店铺重复不写入旧缓存', async t => {
  const dir = await tempDir();
  t.after(() => fsp.rm(dir,{recursive:true,force:true}));
  writeCache(seedCache(), {dir});
  const file = path.join(dir, 'shops-cache.json');
  const before = fs.readFileSync(file);
  const deps = makeDeps({envs:[env('e2')],shop:{e2:'ALPHA'}});
  const handlers = new Map();
  let url = 'https://www.etsy.com/your/shops/me/dashboard', count = 0;
  deps.envTabs = async () => [{url}];
  deps.openOrdersTab = async () => { count++; url = 'https://www.etsy.com/signin'; };
  registerShopIpc({handle:(name,fn) => handlers.set(name,fn)}, {cacheDir:dir,deps});
  const submit = () => handlers.get(SHOP_IPC_CHANNELS.detectAndImport)({}, {envId:'e2',openOrdersPage:true});
  const blocked = await submit();
  assert.equal(blocked.ok,false);
  assert.match(blocked.error.message,/登录或验证/);
  assert.equal((await submit()).ok,false);
  assert.equal(count,1);
  url = ORDERS_URL;
  assert.equal((await submit()).duplicate,true);
  assert.equal(count,1);
  assert.deepEqual(fs.readFileSync(file),before);
});

test('shops:detectAndImport 无重复时正常导入', async () => {
  const dir = await tempDir();
  try {
    const handlers = new Map();
    registerShopIpc(
      { handle: (channel, handler) => handlers.set(channel, handler) },
      {
        cacheDir: dir,
        deps: makeDeps({
          envs: [env('e1')],
          shop: { e1: 'alpha' },
          orders: { e1: snapshot([order(1001)]) },
        }),
      },
    );
    const result = await handlers.get(SHOP_IPC_CHANNELS.detectAndImport)({}, 'e1');
    assert.equal(result.ok, true);
    assert.equal(result.duplicate, undefined);
    assert.equal(result.shops[0].action, 'imported');
    assert.equal(readCache({ dir }).cache.shops['etsy:alpha'].orders.length, 1);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('店铺显示名带编号：缓存写 displayName/folder，去重消息用 displayName', async () => {
  const dir = await tempDir();
  try {
    const deps = makeDeps({
      envs: [env('e1')],
      shop: { e1: 'DemoKitchen' },
      orders: { e1: snapshot([order(1001)]) },
      dxmNames: { DemoKitchen: 'SHOP01-Demo' },
    });
    const methods = shopIpcMethods({ cacheDir: dir, deps });
    const imported = await methods.shopImportOrRefresh({ envId: 'e1' });
    assert.equal(imported.ok, true);
    assert.equal(imported.shops[0].shopName, 'DemoKitchen');
    assert.equal(imported.shops[0].displayName, 'SHOP01-Demo');
    assert.equal(imported.shops[0].folder, 'SHOP01-Demo');

    const entry = readCache({ dir }).cache.shops['etsy:DemoKitchen'];
    assert.equal(entry.displayName, 'SHOP01-Demo');
    assert.equal(entry.folder, 'SHOP01-Demo');
    const summary = methods.shopCacheList().shops[0];
    assert.equal(summary.shopName, 'DemoKitchen');
    assert.equal(summary.displayName, 'SHOP01-Demo');
    assert.equal(summary.folder, 'SHOP01-Demo');

    // 再去重导入同一 envId：消息使用带编号的显示名。
    const handlers = new Map();
    registerShopIpc(
      { handle: (channel, handler) => handlers.set(channel, handler) },
      { cacheDir: dir, deps },
    );
    const duplicate = await handlers.get(SHOP_IPC_CHANNELS.detectAndImport)({}, 'e1');
    assert.deepEqual(duplicate, {
      ok: false,
      duplicate: true,
      shopName: 'DemoKitchen',
      displayName: 'SHOP01-Demo',
      message: '「SHOP01-Demo」已经有智能体在负责了，请不要重复导入，换一个店铺。',
    });
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
