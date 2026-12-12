import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_PARALLEL_ORDERS,
  buildCliWorkerPool,
  formatBatchDispatchSummary,
  normalizeListingImageKey,
  planListingWaves,
} from './batch-planner.mjs';

test('同 listing 订单合并给同一个子助理，不同 listing 轮转分配不同 CLI 并行', () => {
  const clis = [
    { id: 'claude', name: 'Claude Code', available: true, models: [{ id: 'sonnet', recommended: true, promptCapabilities: { image: true } }] },
    { id: 'codex', name: 'Codex', available: true, models: [{ id: 'gpt-5', recommended: true, promptCapabilities: { image: true } }] },
    { id: 'antigravity', name: 'Antigravity CLI', available: true, models: [{ id: 'gemini', recommended: true, promptCapabilities: { image: true } }] },
    { id: 'offline', name: 'Offline', available: false, models: [{ id: 'x', recommended: true }] },
  ];
  const pool = buildCliWorkerPool(clis, 'codex:gpt-5', { requireImage: true });
  assert.deepEqual(pool.map(p => p.cliId), ['codex', 'claude', 'antigravity']);

  const orders = [
    { orderId: '10001', listingIds: ['4558458033'] },
    { orderId: '10002', listingIds: ['4596614120'] },
    { orderId: '10003', listingIds: ['4558458033'] },
    { orderId: '10004', listingIds: ['8800000002'] },
  ];
  const plan = planListingWaves(orders, { cliPool: pool });
  assert.equal(plan.maxOrders, MAX_PARALLEL_ORDERS);
  assert.equal(plan.waves.length, 1);
  assert.equal(plan.waves[0].orderCount, 4);
  assert.equal(plan.waves[0].workers.length, 3);
  assert.deepEqual(
    plan.waves[0].workers.map(w => [w.cli.cliId, w.listingIds, w.orders.map(o => o.orderId)]),
    [
      ['codex', ['4558458033'], ['10001', '10003']],
      ['claude', ['4596614120'], ['10002']],
      ['antigravity', ['8800000002'], ['10004']],
    ],
  );
  const text = formatBatchDispatchSummary(plan);
  assert.match(text, /同 Listing 4558458033（2 单：#10001、#10003）/);
  assert.match(text, /子助理 1 \[Codex\]/);
  assert.match(text, /子助理 2 \[Claude Code\]/);
});

test('超过 5 单严格切分波次，单批并发绝不超过 5 单', () => {
  const orders = [
    { orderId: '20001', listingIds: ['111111'] },
    { orderId: '20002', listingIds: ['111111'] },
    { orderId: '20003', listingIds: ['222222'] },
    { orderId: '20004', listingIds: ['222222'] },
    { orderId: '20005', listingIds: ['333333'] },
    { orderId: '20006', listingIds: ['444444'] },
    { orderId: '20007', listingIds: ['555555'] },
  ];
  const plan = planListingWaves(orders);
  assert.equal(plan.waves.length, 2);
  assert.equal(plan.waves[0].orderCount, 5);
  assert.equal(plan.waves[1].orderCount, 2);
  for (const wave of plan.waves) assert.ok(wave.orderCount <= 5);
});

test('同一 listing 超过 5 单时拆片保证每批最多 5 单', () => {
  const orders = Array.from({ length: 8 }, (_, i) => ({ orderId: String(30001 + i), listingIds: ['999999'] }));
  const plan = planListingWaves(orders);
  assert.equal(plan.waves.length, 2);
  assert.deepEqual(plan.waves.map(w => w.orderCount), [5, 3]);
});

test('设置 allowedClis 后仅允许勾选的 CLI 进入并行池', () => {
  const clis = [
    { id: 'codex', name: 'Codex', available: true, models: [{ id: 'gpt-5', recommended: true }] },
    { id: 'claude', name: 'Claude Code', available: true, models: [{ id: 'sonnet', recommended: true }] },
    { id: 'grok', name: 'Grok Build', available: true, models: [{ id: 'grok-4', recommended: true }] },
  ];
  const restricted = buildCliWorkerPool(clis, 'codex:gpt-5', { allowedClis: ['codex', 'claude'] });
  assert.deepEqual(restricted.map(p => p.cliId), ['codex', 'claude']);

  const single = buildCliWorkerPool(clis, 'grok:grok-4', { allowedClis: ['codex'] });
  assert.deepEqual(single.map(p => p.cliId), ['codex']);
});

test('同店铺不同 listing 但店铺图片或图册一致时合并到同一队伍，跨店铺绝不混队', () => {
  const imgSmall = 'https://i.etsystatic.com/67259060/c/1851/1851/67/74/il/3d237f/8402339958/il_75x75.8402339958_hf21.jpg';
  const imgLarge = 'https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_fullxfull.8402339958_hf21.jpg';
  assert.equal(normalizeListingImageKey(imgSmall), 'etsy:67259060:8402339958');
  assert.equal(normalizeListingImageKey(imgLarge), 'etsy:67259060:8402339958');

  const orders = [
    { orderId: '40001', shopName: 'ShopA', displayShopName: 'DemoShopA', listingIds: ['500001'], listingImageKeys: [imgSmall] },
    { orderId: '40002', shopName: 'ShopA', displayShopName: 'DemoShopA', listingIds: ['500002'], listingImageKeys: [imgLarge] },
    { orderId: '40003', shopName: 'ShopA', displayShopName: 'DemoShopA', listingIds: ['500003'], listingGallerySets: ['gallery-hash-1'] },
    { orderId: '40004', shopName: 'ShopA', displayShopName: 'DemoShopA', listingIds: ['500004'], listingGallerySets: ['gallery-hash-1'] },
    { orderId: '40005', shopName: 'ShopB', displayShopName: 'DemoShopB', listingIds: ['500001'], listingImageKeys: [imgSmall] },
  ];
  const plan = planListingWaves(orders, { maxOrders: 5 });
  assert.equal(plan.waves.length, 1);
  assert.equal(plan.waves[0].workers.length, 3);
  assert.deepEqual(
    plan.waves[0].workers.map(w => ({
      shop: w.shopLabel,
      ids: w.orders.map(o => o.orderId),
      sharedByImages: w.sharedByImages,
      listingIds: w.listingIds,
    })),
    [
      { shop: 'DemoShopA', ids: ['40001', '40002'], sharedByImages: true, listingIds: ['500001', '500002'] },
      { shop: 'DemoShopA', ids: ['40003', '40004'], sharedByImages: true, listingIds: ['500003', '500004'] },
      { shop: 'DemoShopB', ids: ['40005'], sharedByImages: false, listingIds: ['500001'] },
    ],
  );
  const summary = formatBatchDispatchSummary(plan);
  assert.match(summary, /同店铺链接与同图分队/);
  assert.match(summary, /DemoShopA · 同店铺同图链接（500001 \/ 500002）（2 单：#40001、#40002）/);
  assert.match(summary, /DemoShopA · 同店铺同图链接（500003 \/ 500004）（2 单：#40003、#40004）/);
  assert.match(summary, /DemoShopB · Listing 500001（#40005）/);
});

test('同店铺多商品订单与单品订单共享 listing 时归入同一队伍', () => {
  const orders = [
    { orderId: '50001', shopName: 'ShopA', listingIds: ['700001'] },
    { orderId: '50002', shopName: 'ShopA', listingIds: ['700001', '700002'] },
    { orderId: '50003', shopName: 'ShopA', listingIds: ['700002'] },
    { orderId: '50004', shopName: 'ShopA', listingIds: ['700009'] },
  ];
  const plan = planListingWaves(orders);
  assert.equal(plan.waves.length, 1);
  assert.equal(plan.waves[0].workers.length, 2);
  assert.deepEqual(
    plan.waves[0].workers.map(w => w.orders.map(o => o.orderId)),
    [['50001', '50002', '50003'], ['50004']],
  );
});
