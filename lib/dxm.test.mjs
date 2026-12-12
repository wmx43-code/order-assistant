import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryPackageList, packageStatus, evaluateDxmPage } from './dxm.mjs';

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

test('evaluateDxmPage 解除后台节流、同标签串行执行，并在瞬时超时后自动重试恢复', async t => {
  const OriginalWebSocket = globalThis.WebSocket;
  let evalCount = 0;
  let inFlight = 0;
  let maxConcurrent = 0;
  const seenMethods = new Set();
  globalThis.WebSocket = class FakeCdpSocket {
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }
    send(raw) {
      const { id, method } = JSON.parse(raw);
      seenMethods.add(method);
      if (method === 'Runtime.evaluate') {
        evalCount++;
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        const attempt = evalCount;
        if (attempt === 1) {
          // 模拟第 1 次在后台标签节流下挂起直到超时
          setTimeout(() => { inFlight--; }, 90);
          return;
        }
        setTimeout(() => {
          inFlight--;
          this.onmessage?.({ data: JSON.stringify({ id, result: { result: { value: `ok-${attempt}` } } }) });
        }, 15);
        return;
      }
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id, result: {} }) }));
    }
    close() { this.onclose?.(); }
  };
  t.after(() => { globalThis.WebSocket = OriginalWebSocket; });

  const tab = { ws: 'ws://127.0.0.1:9222/devtools/page/dxm-test' };
  const [first, second] = await Promise.all([
    evaluateDxmPage(tab, '1', 60, { retries: 1 }),
    evaluateDxmPage(tab, '2', 200, { retries: 1 }),
  ]);
  assert.equal(first, 'ok-2');
  assert.equal(second, 'ok-3');
  assert.equal(maxConcurrent, 1);
  assert.ok(seenMethods.has('Page.setWebLifecycleState'));
  assert.ok(seenMethods.has('Emulation.setFocusEmulationEnabled'));
});
