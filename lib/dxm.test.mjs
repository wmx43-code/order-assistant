import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryPackageList, packageStatus } from './dxm.mjs';

const origin = 'https://www.dianxiaomi.com';

// queryPackageList 在已登录的店小秘页面里运行；测试里用假 fetch 在 Node 中跑同一份投影代码。
function mockList(rows) {
  const bodies = [];
  globalThis.location = { origin };
  globalThis.fetch = async (url, options) => {
    bodies.push(String(options?.body ?? ''));
    return { type: 'basic', status: 200, ok: true, json: async () => ({ code: 0, data: { page: { list: rows } } }) };
  };
  return bodies;
}

function packageRow(overrides = {}) {
  return {
    id: '184804424280995475', orderId: '4271035554', shopId: 6119777, platform: 'etsy',
    orderState: 'processed', isVoided: '0', isRemoved: '0', isOverseaWarehose: 0,
    applyTrackNumStatus: 'success', packageNumber: 'PKG-1',
    ...overrides,
  };
}

test('按订单号查单投影保留 applyTrackNumStatus（成功 / 申请中）', async () => {
  const bodies = mockList([
    packageRow(),
    packageRow({ id: '9002', applyTrackNumStatus: 'applying' }),
  ]);
  const packages = await queryPackageList(origin, 'pageSize=50', '4271035554');
  assert.equal(packages.length, 2);
  assert.equal(packages[0].applyTrackNumStatus, 'success');
  assert.equal(packages[1].applyTrackNumStatus, 'applying');
  assert.equal(packageStatus(packages[0]).label, '运单号申请-自营仓库');
  assert.equal(bodies.length, 1);
  assert.match(bodies[0], /pageNo=1/);
});

test('按订单号查单投影保留失败状态与失败原因', async () => {
  mockList([packageRow({ applyTrackNumStatus: 'fail', errorMsg: '运单号已被占用' })]);
  const packages = await queryPackageList(origin, 'pageSize=50', '4271035554');
  assert.equal(packages.length, 1);
  assert.equal(packages[0].applyTrackNumStatus, 'fail');
  assert.equal(packages[0].errorMsg, '运单号已被占用');
});
