import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildOrdersRequest, normalizeOrderStatus, readEtsyOrders, readEtsyShop } from './etsy-extract.mjs';

const states = [
  { id: '1503235734456', type: 'New', name: 'New' },
  { id: '1503235734474', type: 'Completed', name: 'Completed' },
  { id: '-1', type: 'All', name: 'All' },
];
const API = 'https://www.etsy.com/api/v3/ajax/bespoke/shop/67259060/mission-control/orders/data';

test('页面没有分页请求时按店铺 ID 和待处理视图重建订单请求', () => {
  assert.equal(buildOrdersRequest({ origin: 'https://www.etsy.com', shopId: '67259060', activeState: 'new', orderStates: states }),
    `${API}?offset=0&limit=50&filters[order_state_id]=1503235734456`);
  // 标签页停在 Completed/All/自定义视图时仍读 New，保证待处理订单不漏。
  for (const activeState of ['completed', 'all', '123', 'custom']) {
    assert.equal(buildOrdersRequest({ shopId: '67259060', activeState, orderStates: states }),
      `${API}?offset=0&limit=50&filters[order_state_id]=1503235734456`, activeState);
  }
  // 页面没有 New 状态时才退回当前视图；完全未知时退回 all：宁可多读，不可漏单。
  assert.equal(buildOrdersRequest({ shopId: '67259060', activeState: 'completed', orderStates: [{ id: '9', type: 'Completed', name: 'Completed' }] }),
    `${API}?offset=0&limit=50&filters[order_state_id]=9`);
  assert.equal(buildOrdersRequest({ shopId: '67259060', activeState: 'ready-to-ship', orderStates: [{ id: '7', type: 'UserDefined', name: 'Ready to ship' }] }),
    `${API}?offset=0&limit=50&filters[order_state_id]=7`);
  assert.equal(buildOrdersRequest({ shopId: '67259060', activeState: 'custom', orderStates: [] }),
    `${API}?offset=0&limit=50&filters[order_state_id]=all`);
  assert.equal(buildOrdersRequest({ shopId: null, activeState: 'new', orderStates: states }), null);
  // 只有 Etsy 同源地址才用于重建。
  assert.equal(buildOrdersRequest({ origin: 'https://evil.example', shopId: '1', activeState: 'new', orderStates: states }),
    'https://www.etsy.com/api/v3/ajax/bespoke/shop/1/mission-control/orders/data?offset=0&limit=50&filters[order_state_id]=1503235734456');
});

// 假 CDP：页面抽取返回预置快照，分页请求按 offset 返回 35 单。
function fakeCdp(t, extract) {
  const tabs = [{ id: '1', type: 'page', url: 'https://www.etsy.com/your/orders/sold', title: 'Orders', webSocketDebuggerUrl: 'ws://localhost/1' }];
  const expressions = [];
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => tabs }));
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; queueMicrotask(() => this.onopen()); }
    close() { this.onclose?.(); }
    send(text) {
      const { id, method, params } = JSON.parse(text);
      if (method !== 'Runtime.evaluate') return;
      expressions.push(params.expression);
      let value;
      if (params.expression.includes('performance.getEntriesByType')) value = JSON.stringify(extract);
      else {
        const ids = Array.from({ length: 35 }, (_, i) => String(4263000000 + i));
        value = JSON.stringify({ reportedCount: 35, ids, orders: ids.map(orderId => ({ orderId })) });
      }
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id, result: { result: { value } } }) }));
    }
  };
  return expressions;
}

const cfg = { etsy: { ordersUrlMatch: '/your/orders/sold' } };
const env = { kernel: 'chromium', envId: 'demo', cdpPort: 9222 };

function extractSnapshot(overrides = {}) {
  return {
    page: { url: 'https://www.etsy.com/your/orders/sold', title: 'Orders', displayedCount: 35, stateLabel: 'New' },
    request: null, shopId: '67259060', activeState: 'new', orderStates: states, origin: 'https://www.etsy.com',
    orders: Array.from({ length: 20 }, (_, i) => ({ orderId: String(4263000000 + i) })),
    ...overrides,
  };
}

test('没有分页请求时按待处理视图读全部分页，快照覆盖页面报告的全部订单', async t => {
  const expressions = fakeCdp(t, extractSnapshot());
  const result = await readEtsyOrders(cfg, env);
  const pages = expressions.filter(expression => !expression.includes('performance.getEntriesByType'));
  assert.equal(pages.length, 1);
  assert.ok(pages[0].includes('shop/67259060/mission-control/orders/data'));
  assert.ok(pages[0].includes('limit=50'));
  assert.ok(pages[0].includes('filters[order_state_id]=1503235734456'));
  assert.equal(result.complete, true);
  assert.equal(result.reportedCount, 35);
  assert.equal(result.actualCount, 35);
  assert.equal(result.pages[0].requestSource, 'built');
  assert.deepEqual(result.warnings, []);
});

test('页面保留了有效分页请求时优先按原请求读取', async t => {
  const request = `${API}?offset=0&limit=20&filters[order_state_id]=1503235734456`;
  const expressions = fakeCdp(t, extractSnapshot({ request }));
  const result = await readEtsyOrders(cfg, env);
  const pages = expressions.filter(expression => !expression.includes('performance.getEntriesByType'));
  assert.equal(pages.length, 1);
  assert.ok(pages[0].includes('limit=20'));
  assert.equal(result.pages[0].requestSource, 'page');
});

test('分页请求页大小不可用时（如缓存里的旧探测记录）改用待处理视图重建', async t => {
  const request = `${API}?offset=0&limit=500&filters[order_state_id]=1503235734456`;
  const expressions = fakeCdp(t, extractSnapshot({ request }));
  const result = await readEtsyOrders(cfg, env);
  const pages = expressions.filter(expression => !expression.includes('performance.getEntriesByType'));
  assert.ok(pages[0].includes('limit=50'));
  assert.equal(result.pages[0].requestSource, 'built');
  assert.equal(result.orders.length, 35);
});

test('连店铺 ID 都拿不到时退回可见订单卡并标记不完整', async t => {
  fakeCdp(t, extractSnapshot({ shopId: null }));
  const result = await readEtsyOrders(cfg, env);
  assert.equal(result.orders.length, 20);
  assert.equal(result.complete, false);
  assert.equal(result.reportedCount, 35);
  assert.equal(result.pages[0].requestSource, null);
  assert.ok(result.warnings.some(warning => /只能读取已显示的订单卡/.test(warning)));
  assert.ok(result.warnings.some(warning => /Etsy 订单只读到 20\/35 单，请刷新/.test(warning)));
});

// 支持多标签和自定义分页响应的假 CDP，用于模拟 All/Completed/带搜索参数以及不完整分页场景。
function fakeMultiTabCdp(t, tabSpecs, respondPage) {
  const tabs = tabSpecs.map((spec, i) => ({
    id: String(i + 1), type: 'page', url: spec.url, title: 'Orders', webSocketDebuggerUrl: `ws://localhost/${i + 1}`,
  }));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: async () => tabs }));
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; queueMicrotask(() => this.onopen()); }
    close() { this.onclose?.(); }
    send(text) {
      const { id, method, params } = JSON.parse(text);
      if (method !== 'Runtime.evaluate') return;
      const index = Number(new URL(this.url).pathname.slice(1)) - 1;
      let value;
      if (params.expression.includes('performance.getEntriesByType')) {
        value = JSON.stringify(tabSpecs[index].extract);
      } else {
        requests.push({ tabIndex: index, expression: params.expression });
        value = JSON.stringify(respondPage(params.expression, index));
      }
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id, result: { result: { value } } }) }));
    }
  };
  return requests;
}

// 在独立的模拟页面执行真实店铺识别表达式，确保不读取订单正文或点击页面。
function mockShopTabs(t, pages) {
  const tabs = pages.map(() => ({url:'https://www.etsy.com/en-GB/your/orders/sold/new'}));
  return fakeMultiTabCdp(t, tabs, (expression, index) => {
    const page = typeof pages[index] === 'function' ? pages[index]() : pages[index];
    const document = {
      querySelectorAll(selector) {
        assert.equal(selector, '#shop-manager--channels-list a[href]');
        return (page.links || []).map(href => ({href}));
      },
    };
    return JSON.parse(runInNewContext(expression, {
      URL, document, location: new URL(page.url || tabs[index].url),
      window: { Etsy: { Context: { data: { current_shop: page.current, shop_name: 'NotCurrent' } } } },
    }));
  });
}

test('卖家导航识别地区前缀，忽略站外、无效及非店铺链接，其他订单页大小写不影响核对', async t => {
  const calls = mockShopTabs(t, [
    { links: ['https://fake.example/shop/Other', 'http://[', '/shop/Other/reviews', '/en-GB/shop/ExampleShop/?ref=nav'] },
    { links: ['/fr_CA/shop/exampleshop'] },
    { links: ['/de/shop/ExampleShop'] },
  ]);
  assert.deepEqual(await readEtsyShop(cfg, env), {envId: 'demo', shopName: 'ExampleShop'});
  assert.equal(calls.length, 3);
});

test('导航未展开时从 Etsy 当前卖家上下文识别店铺', async t => {
  mockShopTabs(t, [{ current: { shop_name: 'ExampleShop', shop_id: 123 } }]);
  assert.equal((await readEtsyShop(cfg, env)).shopName, 'ExampleShop');
});

test('只重试仍在加载的标签页，并核对新出现的店铺名称', async t => {
  let attempts = 0;
  const calls = mockShopTabs(t, [
    () => ++attempts === 1 ? {} : { links: ['/shop/ExampleShop'] },
    { current: { name: 'ExampleShop', shop_id: 123 } },
  ]);
  assert.equal((await readEtsyShop(cfg, env)).shopName, 'ExampleShop');
  assert.deepEqual(calls.map(call => call.tabIndex), [0, 1, 0]);
});

test('卖家导航和当前店铺不一致时拒绝导入', async t => {
  mockShopTabs(t, [{ links: ['/shop/Other'], current: {shop_name:'ExampleShop'} }]);
  await assert.rejects(readEtsyShop(cfg, env), /店铺信息不一致/);
});

test('多个订单页店名不一致时拒绝导入', async t => {
  mockShopTabs(t, [{links:['/shop/First']}, {links:['/shop/Second']}]);
  await assert.rejects(readEtsyShop(cfg, env), /店铺信息不一致/);
});

test('多个订单页店铺 ID 不一致时即使店名相同也拒绝导入', async t => {
  mockShopTabs(t, [123, 456].map(shop_id => ({current: {shop_name: 'ExampleShop', shop_id}})));
  await assert.rejects(readEtsyShop(cfg, env), /店铺信息不一致/);
});

test('标签页停在 All/Completed 或带搜索筛选参数时，舍弃原请求并读全 New 全部订单', async t => {
  const newIds = Array.from({ length: 16 }, (_, i) => String(4270682330 + i));
  const requests = fakeMultiTabCdp(t, [
    {
      url: 'https://www.etsy.com/your/orders/sold/all?search_query=4272746033',
      extract: {
        page: { url: 'https://www.etsy.com/your/orders/sold/all?search_query=4272746033', title: 'Orders', displayedCount: null, newDisplayedCount: 16, stateLabel: 'All' },
        request: `${API}?offset=0&limit=20&filters[order_state_id]=all&search_terms=4272746033`,
        shopId: '67259060', activeState: 'all', orderStates: states, origin: 'https://www.etsy.com',
        orders: [{ orderId: '4272746033', status: 'Ship by Dec 23, 2026' }],
      },
    },
    {
      url: 'https://www.etsy.com/your/orders/sold/new?search_query=4274838412',
      extract: {
        page: { url: 'https://www.etsy.com/your/orders/sold/new?search_query=4274838412', title: 'Orders', displayedCount: 16, newDisplayedCount: 16, stateLabel: 'New' },
        request: `${API}?offset=0&limit=20&filters[order_state_id]=1503235734456&search_terms=4274838412`,
        shopId: '67259060', activeState: 'new', orderStates: states, origin: 'https://www.etsy.com',
        orders: [{ orderId: '4274838412', status: 'Payment ProcessingMost orders are processed within 72 hours, but sometimes\n they may take up to 5 days.' }],
      },
    },
  ], () => ({
    reportedCount: 16,
    ids: newIds,
    orders: newIds.map(orderId => ({ orderId, status: 'Ship by Dec 23, 2026' })),
  }));

  const result = await readEtsyOrders(cfg, env);
  assert.equal(requests.length, 1);
  const reqUrl = new URL(JSON.parse(requests[0].expression.match(/\)\(("https:\/\/[^"]+"),\d+\)$/)[1]));
  assert.equal(reqUrl.searchParams.get('filters[order_state_id]'), '1503235734456');
  assert.equal(reqUrl.searchParams.has('search_terms'), false);
  assert.equal(result.complete, true);
  assert.equal(result.reportedCount, 16);
  assert.equal(result.actualCount, 16);
  assert.ok(result.orders.some(o => o.orderId === '4270682337'));
  assert.deepEqual(result.pages.map(p => p.requestSource), ['built', 'built']);
  assert.deepEqual(result.warnings, []);
});

test('标签页停在 All（无搜索）或 Completed（无搜索）时也读全 New 订单', async t => {
  for (const [view, reqState, label] of [
    ['all', 'all', 'All'],
    ['completed', '1503235734474', 'Completed'],
  ]) {
    const ids = Array.from({ length: 16 }, (_, i) => String(4271000000 + i));
    const requests = fakeMultiTabCdp(t, [{
      url: `https://www.etsy.com/your/orders/sold/${view}`,
      extract: {
        page: { url: `https://www.etsy.com/your/orders/sold/${view}`, title: 'Orders', displayedCount: null, newDisplayedCount: 16, stateLabel: label },
        request: `${API}?offset=0&limit=20&filters[order_state_id]=${reqState}`,
        shopId: '67259060', activeState: view, orderStates: states, origin: 'https://www.etsy.com',
        orders: [{ orderId: '4279999999' }],
      },
    }], () => ({ reportedCount: 16, ids, orders: ids.map(orderId => ({ orderId })) }));
    const result = await readEtsyOrders(cfg, env);
    assert.equal(requests.length, 1);
    assert.ok(requests[0].expression.includes('filters[order_state_id]=1503235734456'), view);
    assert.equal(result.complete, true, view);
    assert.equal(result.actualCount, 16, view);
    assert.equal(result.pages[0].requestSource, 'built', view);
  }
});

test('displayedCount 大于实际读到单数时不能标 complete，并提示 X/Y', async t => {
  fakeMultiTabCdp(t, [{
    url: 'https://www.etsy.com/your/orders/sold/new',
    extract: {
      page: { url: 'https://www.etsy.com/your/orders/sold/new', title: 'Orders', displayedCount: 16, newDisplayedCount: 16, stateLabel: 'New' },
      request: `${API}?offset=0&limit=20&filters[order_state_id]=1503235734456`,
      shopId: '67259060', activeState: 'new', orderStates: states, origin: 'https://www.etsy.com',
      orders: [{ orderId: '4272746033' }, { orderId: '4274838412' }],
    },
  }], () => ({
    reportedCount: 2,
    ids: ['4272746033', '4274838412'],
    orders: [{ orderId: '4272746033' }, { orderId: '4274838412' }],
  }));

  const result = await readEtsyOrders(cfg, env);
  assert.equal(result.complete, false);
  assert.equal(result.pages[0].complete, false);
  assert.equal(result.actualCount, 2);
  assert.ok(result.warnings.some(w => /显示 16 单，实际读到 2 单/.test(w)));
  assert.ok(result.warnings.some(w => /Etsy 订单只读到 2\/16 单，请刷新/.test(w)));
});

test('订单 status 只保留短状态，剥离 Payment Processing 等长段说明文字', async t => {
  assert.equal(normalizeOrderStatus('Ship by Dec 23, 2026'), 'Ship by Dec 23, 2026');
  assert.equal(
    normalizeOrderStatus('Payment ProcessingMost orders are processed within 72 hours, but sometimes\n                            they may take up to 5 days. Once the order is fully\n                            processed, you’ll get an email confirmation.'),
    'Payment Processing',
  );
  assert.equal(normalizeOrderStatus('Ship by Dec 23, 2026\nYour buyer expects this item to ship soon.'), 'Ship by Dec 23, 2026');
  assert.equal(normalizeOrderStatus('   '), null);

  fakeMultiTabCdp(t, [{
    url: 'https://www.etsy.com/your/orders/sold/new',
    extract: {
      page: { url: 'https://www.etsy.com/your/orders/sold/new', title: 'Orders', displayedCount: 2, newDisplayedCount: 2, stateLabel: 'New' },
      request: null, shopId: '67259060', activeState: 'new', orderStates: states, origin: 'https://www.etsy.com',
      orders: [
        { orderId: '4272746033', status: 'Ship by Dec 23, 2026' },
        { orderId: '4274838412', status: 'Payment ProcessingMost orders are processed within 72 hours, but sometimes\n they may take up to 5 days. Ship within 5-7 days once payment is complete' },
      ],
    },
  }], () => ({
    reportedCount: 2,
    ids: ['4272746033', '4274838412'],
    orders: [
      { orderId: '4272746033', status: 'Ship by Dec 23, 2026' },
      { orderId: '4274838412', status: 'No estimate' },
    ],
  }));

  const result = await readEtsyOrders(cfg, env);
  const map = new Map(result.orders.map(o => [o.orderId, o.status]));
  assert.equal(map.get('4272746033'), 'Ship by Dec 23, 2026');
  assert.equal(map.get('4274838412'), 'Payment Processing');
});
