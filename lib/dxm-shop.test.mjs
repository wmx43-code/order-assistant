import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dxmShopTab,
  dxmShopTabsSnapshot,
  readDxmOrderDetail,
  readShopPage,
  registerDxmShopAlias,
  resetDxmShopTabs,
  withDxmShop,
} from './dxm-shop.mjs';
import { activePackages } from './dxm-actions.mjs';
import { orderStates } from '../app/tools/order-states.mjs';

const origin = 'https://www.dianxiaomi.com';
const shopId = '6119777';

// readShopPage 在已登录的店小秘页面里用页面自己的 fetch；测试换成本地假 fetch，
// 跑的是同一份投影代码，防止列表映射再次丢掉接口真实返回的字段。
function mockList(rows) {
  const bodies = [];
  globalThis.location = { origin };
  globalThis.fetch = async (url, options) => {
    bodies.push(String(options?.body ?? ''));
    return { ok: true, json: async () => ({ code: 0, data: { page: { list: rows, totalSize: rows.length, pageNo: 1, pageSize: 100 } } }) };
  };
  return bodies;
}

function listRow(overrides = {}) {
  return {
    id: '184804424280995475', orderId: '4271035554', shopId, platform: 'etsy',
    orderState: 'processed', isVoided: '0', isOverseaWarehose: 0, errorMsg: '',
    applyTrackNumStatus: 'success', packageNumber: 'PKG-1', agentProviderName: '云途物流',
    ...overrides,
  };
}

test('列表投影保留真实接口的 applyTrackNumStatus（成功 / 失败 / 申请中）', async () => {
  const bodies = mockList([
    listRow(),
    listRow({ id: '184804424299862123', orderId: '4273413454', applyTrackNumStatus: 'fail', errorMsg: '运单号已被占用' }),
    listRow({ id: '184804424300000003', orderId: '4274000003', applyTrackNumStatus: 'applying' }),
  ]);
  const page = await readShopPage(origin, 'A011 ArtsAndCraftsByRonz', { shopId, pageNo: 1 });
  assert.equal(page.list.length, 3);
  assert.equal(page.list[0].applyTrackNumStatus, 'success');
  assert.equal(page.list[1].applyTrackNumStatus, 'fail');
  assert.equal(page.list[1].errorMsg, '运单号已被占用');
  assert.equal(page.list[2].applyTrackNumStatus, 'applying');
  assert.equal(bodies.length, 1);
  assert.match(bodies[0], new RegExp(`shopId=${shopId}`));
});

test('按订单号详情路径原样返回包裹，申请状态不丢', async () => {
  mockList([listRow()]);
  const page = await readShopPage(origin, 'A011 ArtsAndCraftsByRonz', { shopId, pageNo: 1, orderId: '4271035554' });
  assert.equal(page.list[0].applyTrackNumStatus, 'success');
});

test('列表投影接到状态汇总：申请成功可移，失败 / 申请中禁用并写原因', async () => {
  mockList([
    listRow(),
    listRow({ id: '9002', orderId: '4273413454', applyTrackNumStatus: 'fail', errorMsg: '运单号已被占用' }),
    listRow({ id: '9003', orderId: '4274000003', applyTrackNumStatus: 'applying' }),
  ]);
  const { list } = await readShopPage(origin, 'A011 ArtsAndCraftsByRonz', { shopId, pageNo: 1 });
  const byOrder = new Map(list.map(pkg => [pkg.orderId, [pkg]]));
  const { data } = await orderStates(
    [...byOrder.keys()].map(orderId => ({ orderId, total: '', buyer: { name: 'Amy' } })),
    async orderId => ({ packages: byOrder.get(orderId) }),
    false,
    undefined,
    { sidebarWarehouses: true },
  );
  const success = data.orders.find(order => order.orderId === '4271035554');
  assert.deepEqual(success.groups, ['仓库']);
  assert.equal(success.applyTrackNumStatus, 'success');
  assert.equal(success.applyTrackNumStatusLabel, '申请成功');
  assert.equal(success.warehouseMovable, true);
  assert.equal(success.warehouseBlocker, '');
  const failed = data.orders.find(order => order.orderId === '4273413454');
  assert.deepEqual(failed.groups, ['仓库']);
  assert.equal(failed.applyTrackNumStatus, 'fail');
  assert.equal(failed.applyTrackNumStatusLabel, '申请失败');
  assert.equal(failed.warehouseMovable, false);
  assert.equal(failed.warehouseBlocker, '运单号申请失败：运单号已被占用');
  const applying = data.orders.find(order => order.orderId === '4274000003');
  assert.deepEqual(applying.groups, ['仓库']);
  assert.equal(applying.applyTrackNumStatus, 'applying');
  assert.equal(applying.applyTrackNumStatusLabel, '申请中');
  assert.equal(applying.warehouseMovable, false);
  assert.equal(applying.warehouseBlocker, '运单号申请中');
});

test('多店并发读店小秘订单：按 envId 分配独立后台标签，互不抢标签、不切前台，同店内部串行', async t => {
  resetDxmShopTabs();
  const cfg = { dxm: { cdpPort: 9222, startUrl: 'https://www.dianxiaomi.com/web/order/paid' } };
  const page = (id, url) => ({
    id,
    url,
    title: '店小秘',
    type: 'page',
    webSocketDebuggerUrl: `ws://127.0.0.1:9222/devtools/page/${id}`,
  });
  const tabs = [page('dxm-user', cfg.dxm.startUrl)];
  const created = [];
  const forbidden = [];
  const evalByShop = new Map();

  t.mock.method(globalThis, 'fetch', async endpoint => {
    const pathname = new URL(endpoint).pathname;
    if (pathname === '/json/version') {
      return { ok: true, json: async () => ({ webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/mock' }) };
    }
    return { ok: true, json: async () => tabs };
  });

  const OriginalSocket = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = OriginalSocket;
    resetDxmShopTabs();
  });

  globalThis.WebSocket = class {
    constructor(url) {
      this.target = new URL(url).pathname.split('/').at(-1);
      queueMicrotask(() => this.onopen());
    }
    close() {}
    send(raw) {
      const { id, method, params = {} } = JSON.parse(raw);
      let result = {};
      if (['Page.bringToFront', 'Target.activateTarget', 'Target.closeTarget', 'Page.close'].includes(method)) {
        forbidden.push({ method, target: this.target });
      }
      if (method === 'Target.createTarget') {
        assert.equal(params.background, true, '新店小秘标签必须在后台打开');
        const targetId = `dxm-bg-${created.length + 1}`;
        created.push({ id: targetId, url: params.url });
        tabs.push(page(targetId, params.url));
        result = { targetId };
      } else if (method === 'Page.setWebLifecycleState') {
        result = {};
      } else if (method === 'Runtime.evaluate') {
        const expr = params.expression || '';
        const shopMatch = /","([^"]+)",/.exec(expr);
        const shopName = shopMatch?.[1] || '';
        if (shopName) {
          if (!evalByShop.has(shopName)) evalByShop.set(shopName, new Set());
          evalByShop.get(shopName).add(this.target);
        }
        if (expr.endsWith(',null)')) {
          result = {
            result: {
              value: {
                id: shopName === 'DemoKitchen' ? '1001' : '1002',
                name: shopName === 'DemoKitchen' ? 'SHOP01-Demo' : 'NH017-Gifts',
                etsyName: shopName,
                platform: 'etsy',
              },
            },
          };
        } else {
          const isHistory = expr.includes('"history":"all"');
          const orderMatch = /"orderId":"(\d+)"/.exec(expr);
          const orderId = orderMatch?.[1] || '4273533707';
          const list = isHistory ? [] : [{
            id: `pkg-${orderId}`,
            orderId,
            shopId: shopName === 'DemoKitchen' ? '1001' : '1002',
            platform: 'etsy',
            orderState: shopName === 'DemoKitchen' ? 'approved' : 'processed',
            isOverseaWarehose: 0,
          }];
          result = {
            result: {
              value: { total: list.length, size: 100, list, pageIds: list.map(p => p.id) },
            },
          };
        }
      }
      queueMicrotask(() => this.onmessage({ data: JSON.stringify({ id, result }) }));
    }
  };

  registerDxmShopAlias('env-shop01', 'DemoKitchen');
  registerDxmShopAlias('env-nh017', 'OtherShop');

  const [detailA, detailB] = await Promise.all([
    readDxmOrderDetail(cfg, 'DemoKitchen', '4273533707', { envId: 'env-shop01' }),
    readDxmOrderDetail(cfg, 'OtherShop', '4275727852', { envId: 'env-nh017' }),
  ]);

  assert.equal(detailA.shop.etsyName, 'DemoKitchen');
  assert.equal(detailB.shop.etsyName, 'OtherShop');
  assert.equal(activePackages(detailA, 'ship')[0].dxmStatus.label, '待处理');
  assert.throws(() => activePackages(detailB, 'ship'), /店小秘实时查询为运单号申请-自营仓库/);
  assert.equal(created.length, 1, '已有 1 个店小秘标签时只为第 2 家店后台补开 1 个标签');
  assert.deepEqual(forbidden, [], '绝不切前台、不关闭用户标签');

  const tabsA = [...(evalByShop.get('DemoKitchen') || [])];
  const tabsB = [...(evalByShop.get('OtherShop') || [])];
  assert.equal(tabsA.length, 1);
  assert.equal(tabsB.length, 1);
  assert.notEqual(tabsA[0], tabsB[0], '两家店必须分别使用各自独立的店小秘标签');

  // 别名与 envId 指向同一标签，后续复用不再新建
  const tabByName = await dxmShopTab(cfg, 'DemoKitchen');
  const tabByEnv = await dxmShopTab(cfg, 'env-shop01');
  assert.equal(tabByName.id, tabByEnv.id);
  assert.equal(tabByEnv.id, tabsA[0]);
  assert.equal(created.length, 1);
  assert.equal(Object.keys(dxmShopTabsSnapshot()).length, 2);

  // 同店内部串行，跨店可并发
  const timeline = [];
  let releaseA1;
  const gate = new Promise(resolve => { releaseA1 = resolve; });
  const a1 = withDxmShop(cfg, 'env-shop01', async () => {
    timeline.push('A1-start');
    await gate;
    timeline.push('A1-end');
  });
  const a2 = withDxmShop(cfg, 'env-shop01', async () => {
    timeline.push('A2-start');
    timeline.push('A2-end');
  });
  const b1 = withDxmShop(cfg, 'env-nh017', async () => {
    timeline.push('B1-start');
    timeline.push('B1-end');
  });
  await b1;
  assert.deepEqual(timeline, ['A1-start', 'B1-start', 'B1-end']);
  releaseA1();
  await Promise.all([a1, a2]);
  assert.deepEqual(timeline, ['A1-start', 'B1-start', 'B1-end', 'A1-end', 'A2-start', 'A2-end']);
});
