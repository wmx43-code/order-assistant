import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderStates } from './order-states.mjs';

function pkg(overrides = {}) {
  return {
    id: '9001',
    orderState: 'processed',
    isOverseaWarehose: '0',
    applyTrackNumStatus: 'success',
    packageNumber: 'PKG-9001',
    agentProviderName: '云途物流',
    ...overrides,
  };
}

async function rowsByOrder(packagesByOrder) {
  const orders = Object.keys(packagesByOrder).map(orderId => ({ orderId, total: '', buyer: { name: 'Amy' } }));
  const { data } = await orderStates(
    orders,
    async orderId => ({ packages: packagesByOrder[orderId] }),
    false,
    undefined,
    { sidebarWarehouses: true },
  );
  return new Map(data.orders.map(row => [row.orderId, row]));
}

test('仓库行：运单号申请成功时标记可移并带中文状态', async () => {
  const rows = await rowsByOrder({ '10001': [pkg()] });
  const row = rows.get('10001');
  assert.deepEqual(row.groups, ['仓库']);
  assert.equal(row.applyTrackNumStatus, 'success');
  assert.equal(row.applyTrackNumStatusLabel, '申请成功');
  assert.equal(row.warehouseMovable, true);
  assert.equal(row.warehouseBlocker, '');
});

test('仓库行：申请中映射为不可移并写明原因', async () => {
  const rows = await rowsByOrder({ '10002': [pkg({ id: '9002', applyTrackNumStatus: 'applying' })] });
  const row = rows.get('10002');
  assert.deepEqual(row.groups, ['仓库']);
  assert.equal(row.applyTrackNumStatus, 'applying');
  assert.equal(row.applyTrackNumStatusLabel, '申请中');
  assert.equal(row.warehouseMovable, false);
  assert.equal(row.warehouseBlocker, '运单号申请中');
});

test('仓库行：申请失败映射为不可移并带失败原因', async () => {
  const rows = await rowsByOrder({
    '10003': [pkg({ id: '9003', applyTrackNumStatus: 'fail', errorMsg: '运单号已被占用' })],
  });
  const row = rows.get('10003');
  assert.deepEqual(row.groups, ['仓库']);
  assert.equal(row.applyTrackNumStatus, 'fail');
  assert.equal(row.applyTrackNumStatusLabel, '申请失败');
  assert.equal(row.warehouseMovable, false);
  assert.equal(row.warehouseBlocker, '运单号申请失败：运单号已被占用');
});

test('仓库行：海外仓库申请成功也不可移', async () => {
  const rows = await rowsByOrder({ '10004': [pkg({ id: '9004', isOverseaWarehose: '1' })] });
  const row = rows.get('10004');
  assert.deepEqual(row.groups, ['仓库']);
  assert.equal(row.warehouseMovable, false);
  assert.equal(row.warehouseBlocker, '非自营仓库（运单号申请-海外仓库）');
});

test('仓库行：同单多个包裹时任一可移即可移', async () => {
  const rows = await rowsByOrder({
    '10005': [
      pkg({ id: '9005' }),
      pkg({ id: '9006', applyTrackNumStatus: 'applying' }),
    ],
  });
  const row = rows.get('10005');
  assert.equal(row.applyTrackNumStatus, 'success / applying');
  assert.equal(row.applyTrackNumStatusLabel, '申请成功 / 申请中');
  assert.equal(row.warehouseMovable, true);
  assert.equal(row.warehouseBlocker, '');
});
