import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDxmPage, dxmSearch, dxmSnapshot, dxmStatus } from '../../lib/dxm.mjs';
import { readDxmShop, readDxmOrderDetail } from '../../lib/dxm-shop.mjs';
import { readEtsyOrders } from '../../lib/etsy-extract.mjs';
import { readOrderPages } from '../../lib/etsy-pagination.mjs';

const cfg = { etsy: { ordersUrlMatch: '/your/orders/sold' }, dxm: { cdpPort: 9222 } };
const env = { kernel: 'chromium', envId: 'demo', cdpPort: 9222 };
const order = { shopId: '1', platform: 'etsy', id: '1', orderId: '123456', orderState: 'approved' };
const shop = { id: '1', name: 'Demo', etsyName: 'Demo', platform: 'etsy' };
const tabs = ['www.dianxiaomi.com/web/order/paid', 'www.etsy.com/your/orders/sold?first', 'www.etsy.com/your/orders/sold?current']
  .map((url, i) => ({ id: String(i), type: 'page', url: 'https://' + url, webSocketDebuggerUrl: `ws://localhost/${i}` }));

function browser(t, reply, pages = tabs) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => ({ ok: true, json: async () => url.endsWith('/version') ? { Browser: 'Edg/123' } : pages }));
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; queueMicrotask(() => this.onopen()); }
    close() { this.onclose?.(); }
    send(text) {
      const { id, method, params } = JSON.parse(text);
      calls.push(method);
      const value = reply(this, method, params);
      if (value !== undefined) queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id, result: { result: { value } } }) }));
    }
  };
  return calls;
}

test('后台 Edge 每次连接先恢复，再执行查单、状态列表与详情读取', async t => {
  const calls = browser(t, (socket, method, params) => {
    if (method === 'Page.setWebLifecycleState') {
      assert.equal(params.state, 'active');
      socket.awake = true;
      return true;
    }
    if (method === 'Emulation.setFocusEmulationEnabled') {
      assert.equal(params.enabled, true);
      return true;
    }
    assert.equal(method, 'Runtime.evaluate');
    assert.ok(socket.awake, '冻结页直接执行查询');
    const expr = params.expression;
    if (expr.includes('document.body.innerText')) return JSON.stringify({ text: 'demo' });
    if (expr.includes('queryPackageList')) return [order];
    if (expr.endsWith(',null)')) return shop;
    const filter = JSON.parse(expr.slice(expr.lastIndexOf(',{') + 1, -1));
    const list = !filter.history && ['', 'approved'].includes(filter.state) && Number(filter.isVoided) !== 1 ? [order] : [];
    return { total: list.length, size: 100, list, pageIds: list.map(p => p.id) };
  });
  assert.equal((await dxmStatus(cfg)).loggedIn, true);
  assert.equal(calls.length, 0);
  assert.equal((await dxmSearch(cfg, order.orderId)).found, true);
  assert.equal((await dxmSnapshot(cfg)).text, 'demo');
  assert.equal((await readDxmShop(cfg, 'Demo')).packages.length, 1);
  assert.equal((await readDxmOrderDetail(cfg, 'Demo', order.orderId)).packages[0].orderId, order.orderId);
});

test('后台恢复和执行阶段的超时分别报告', async t => {
  let allowWake = false;
  browser(t, (_, method) => allowWake && ['Page.setWebLifecycleState','Emulation.setFocusEmulationEnabled'].includes(method) ? true : undefined);
  const tab = { ws: tabs[0].webSocketDebuggerUrl };
  await assert.rejects(evaluateDxmPage(tab, '1', 20), /恢复店小秘后台标签页超时/);
  allowWake = true;
  await assert.rejects(evaluateDxmPage(tab, '1', 20), /等待店小秘页面响应超时/);
});

test('三张 Etsy 订单页按单号去重，保留最完整的卡，按日期和数字单号降序', async t => {
  const rich = { orderId: '123456', orderedText: 'Ordered Dec 5, 2026', items: [{ title: 'item', quantity: '2' }] };
  const contents = [
    [{ ...rich, items: [] }, { orderId: '999999' }],
    [rich, { orderId: '1000000', orderedShort: 'Ordered 12/05/2026' }],
    [{ orderId: '111111', orderedText: 'Ordered Dec 6, 2026' }, { orderId: '2000000', orderedText: 'unknown' }],
  ];
  const pages = [...tabs, { ...tabs[1], id: '3', webSocketDebuggerUrl: 'ws://localhost/3' }];
  browser(t, (socket, method, { expression }) => {
    assert.equal(method, 'Runtime.evaluate');
    assert.ok(!expression.includes('document.visibilityState'));
    const i = Number(new URL(socket.url).pathname.slice(1));
    return JSON.stringify({ page: { url: pages[i].url }, orders: contents[i - 1] });
  }, pages);
  const result = await readEtsyOrders(cfg, env);
  assert.equal(result.pageCount, 3);
  assert.deepEqual(result.pages.map(p => p.orderCount), [2, 2, 2]);
  assert.deepEqual(result.orders.map(o => o.orderId), ['111111', '1000000', '123456', '2000000', '999999']);
  assert.deepEqual(result.orders[2], rich);
  assert.equal(result.complete, false);
  assert.equal(result.reportedCount, null);
  assert.ok(result.warnings.length);
});

test('分页从 0 开始，遇到提前结束、重复或请求失败时保留已有订单并提示', async () => {
  const request = 'https://www.etsy.com/api/v3/ajax/bespoke/shop/1/mission-control/orders/data?limit=2&offset=2';
  for (const scenario of ['all', 'repeated', 'missing', 'failure', 'empty']) {
    const offsets = [];
    const result = await readOrderPages(request, async expression => {
      const offset = Number(expression.match(/,(\d+)\)$/)[1]);
      offsets.push(offset);
      if (offset && scenario === 'failure') throw Error('HTTP 429');
      const ids = scenario === 'empty' ? [] : !offset || scenario === 'repeated' ? ['11','12'] : scenario === 'missing' ? [] : ['13'];
      return JSON.stringify({ reportedCount: scenario === 'empty' ? 0 : 3, ids, orders: ids.map(orderId => ({ orderId })) });
    });
    assert.deepEqual(offsets, scenario === 'empty' ? [0] : [0, 2]);
    assert.equal(result.complete, ['all', 'empty'].includes(scenario));
    assert.equal(result.orders.size, scenario === 'empty' ? 0 : scenario === 'all' ? 3 : 2);
  }
});
