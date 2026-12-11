import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { moveWarehouseOrders, planWarehouseMove, warehouseMoveBlocker } from './warehouse-tools.mjs';

const originalRehearsal = process.env.ORDER_ACTION_REHEARSAL;
after(() => {
  if (originalRehearsal === undefined) delete process.env.ORDER_ACTION_REHEARSAL;
  else process.env.ORDER_ACTION_REHEARSAL = originalRehearsal;
});

function pkg(id, overrides = {}) {
  return {
    id,
    orderId: '12345678',
    packageNumber: `PKG-${id}`,
    orderState: 'processed',
    isOverseaWarehose: 0,
    applyTrackNumStatus: 'success',
    isVoided: 0,
    isRemoved: 0,
    ...overrides,
  };
}
const detail = (orderId, packages) => ({ orderId, packages });

test('资格判定：只认申请成功且自营仓库的运单号申请包裹', () => {
  const ok = pkg('1');
  assert.equal(warehouseMoveBlocker(ok), '');
  assert.match(warehouseMoveBlocker(pkg('2', { applyTrackNumStatus: 'fail' })), /申请失败/);
  assert.match(warehouseMoveBlocker(pkg('3', { applyTrackNumStatus: 'applying' })), /申请中/);
  assert.match(warehouseMoveBlocker(pkg('4', { isOverseaWarehose: 1 })), /非自营仓库/);
  assert.match(warehouseMoveBlocker(pkg('5', { orderState: 'allocated_has' })), /待打单/);
  assert.match(warehouseMoveBlocker(pkg('6', { isVoided: 1 })), /作废/);
  assert.match(warehouseMoveBlocker(pkg('x')), /包裹 ID 无效/);

  const plan = planWarehouseMove(detail('12345678', [
    pkg('1'),
    pkg('2', { applyTrackNumStatus: 'fail' }),
    pkg('3', { isOverseaWarehose: 1 }),
  ]));
  assert.deepEqual(plan.eligible.map(row => row.packageId), ['1']);
  assert.deepEqual(plan.skipped.map(row => row.packageId), ['2', '3']);
});

test('dryRun 只计划、不提交、不回读', async () => {
  const reads = [], writes = [];
  const result = await moveWarehouseOrders({ orderIds: ['111111', '222222'], dryRun: true }, {
    envId: 'env-1',
    readDetail: async orderId => {
      reads.push(orderId);
      return orderId === '111111'
        ? detail(orderId, [pkg('1', { orderId }), pkg('2', { orderId })])
        : detail(orderId, [pkg('3', { orderId, applyTrackNumStatus: 'fail' })]);
    },
    movePackage: async packageId => { writes.push(packageId); },
  });
  assert.equal(result.dryRun, true);
  assert.deepEqual(reads, ['111111', '222222']);
  assert.deepEqual(writes, []);
  assert.deepEqual(result.planned.map(row => row.packageId), ['1', '2']);
  assert.deepEqual(result.skipped.map(row => row.packageId), ['3']);
  assert.deepEqual(result.moved, []);
  assert.deepEqual(result.readBack, []);
  assert.equal(result.confirmed, false);
  assert.match(result.message, /^演练（未向店小秘提交）/);
});

test('ORDER_ACTION_REHEARSAL=1 无条件阻止真实提交', async () => {
  const previous = process.env.ORDER_ACTION_REHEARSAL;
  process.env.ORDER_ACTION_REHEARSAL = '1';
  try {
    const writes = [];
    const result = await moveWarehouseOrders({ orderIds: ['111111'], dryRun: false }, {
      envId: 'env-1',
      readDetail: async orderId => detail(orderId, [pkg('1', { orderId })]),
      movePackage: async packageId => { writes.push(packageId); },
    });
    assert.equal(result.dryRun, true);
    assert.equal(result.intercepted, true);
    assert.match(result.message, /演练：已拦截，未提交/);
    assert.deepEqual(writes, []);
    assert.deepEqual(result.planned.map(row => row.packageId), ['1']);
    assert.deepEqual(result.moved, []);
  } finally {
    if (previous === undefined) delete process.env.ORDER_ACTION_REHEARSAL;
    else process.env.ORDER_ACTION_REHEARSAL = previous;
  }
});

test('提交后逐单回读，确认包裹进入待打单', async () => {
  const moved = new Set();
  const result = await moveWarehouseOrders({ orderIds: ['111111', '222222'] }, {
    envId: 'env-1',
    readDetail: async orderId => {
      const ids = orderId === '111111' ? ['11', '12'] : ['21', '22'];
      return detail(orderId, ids.map(id => pkg(id, {
        orderId,
        orderState: moved.has(id) ? (id === '22' ? 'allocated_out' : 'allocated_has') : 'processed',
      })));
    },
    movePackage: async packageId => { moved.add(packageId); },
  });
  assert.equal(result.dryRun, false);
  assert.equal(result.moved.length, 4);
  assert.equal(result.movedOrders, 2);
  assert.equal(result.readBack.length, 4);
  assert.ok(result.readBack.every(row => row.confirmed));
  assert.equal(result.confirmed, true);
  assert.match(result.message, /已移入待打单 4 个包裹（2 单）/);
  assert.match(result.message, /回读确认 4\/4/);
});

test('单个包裹提交失败不影响同批其它包裹，且失败项不回读', async () => {
  const reads = [], moved = new Set();
  const result = await moveWarehouseOrders({ orderIds: ['111111'] }, {
    envId: 'env-1',
    readDetail: async orderId => {
      reads.push(orderId);
      return detail(orderId, [
        pkg('1', { orderId, orderState: moved.has('1') ? 'allocated_has' : 'processed' }),
        pkg('2', { orderId, orderState: moved.has('2') ? 'allocated_has' : 'processed' }),
      ]);
    },
    movePackage: async packageId => {
      if (packageId === '2') throw Error('店小秘未完成操作：库存不足');
      moved.add(packageId);
    },
  });
  assert.deepEqual(result.moved.map(row => row.packageId), ['1']);
  assert.deepEqual(result.failed.map(row => row.packageId), ['2']);
  assert.match(result.failed[0].error, /库存不足/);
  assert.equal(result.readBack.length, 1);
  assert.equal(result.readBack[0].packageId, '1');
  assert.equal(reads.length, 2, '一次读详情、一次回读');
});

test('回读仍为运单号申请时明确标为未确认', async () => {
  const result = await moveWarehouseOrders({ orderIds: ['111111'] }, {
    envId: 'env-1',
    readDetail: async orderId => detail(orderId, [pkg('1', { orderId })]),
    movePackage: async () => {},
  });
  assert.equal(result.moved.length, 1);
  assert.equal(result.readBack[0].confirmed, false);
  assert.equal(result.readBack[0].after, '运单号申请-自营仓库');
  assert.equal(result.confirmed, false);
  assert.match(result.message, /回读未确认/);
});

test('读取详情失败的订单记为失败，其它订单继续处理', async () => {
  let moved = false;
  const result = await moveWarehouseOrders({ orderIds: ['111111', '222222'] }, {
    envId: 'env-1',
    readDetail: async orderId => {
      if (orderId === '111111') throw Error('店小秘未登录');
      return detail(orderId, [pkg('1', { orderId, orderState: moved ? 'allocated_has' : 'processed' })]);
    },
    movePackage: async () => { moved = true; },
  });
  assert.deepEqual(result.failed.map(row => row.orderId), ['111111']);
  assert.match(result.failed[0].error, /未登录/);
  assert.deepEqual(result.moved.map(row => row.orderId), ['222222']);
});

test('参数校验：订单号、数量与依赖接口', async () => {
  await assert.rejects(moveWarehouseOrders({ orderIds: [] }, {}), /请选择/);
  await assert.rejects(moveWarehouseOrders({ orderIds: ['abc'] }, {}), /有效/);
  await assert.rejects(moveWarehouseOrders({ orderIds: Array.from({ length: 101 }, (_, i) => String(100000 + i)) }, {}), /最多/);
  await assert.rejects(moveWarehouseOrders({ orderIds: ['12345'] }, {}), /读取接口/);
});
