import assert from 'node:assert/strict'
import test from 'node:test'
import { OrderCache } from './src/orderCache.ts'
import { reviewPackageIds } from './src/reviewPackageIds.ts'

const scope = { sessionId: 'demo', envId: 'sample' }
const cache = () => new OrderCache().forShop(scope.envId)

test('处理所选会等待同一订单的详情请求，保留拆包 ID 精度并过滤非待审核包裹', async () => {
  const shop = cache(), orderId = '120081'
  let finish
  const loading = shop.read(shop.details, orderId, () => new Promise(resolve => { finish = resolve }))
  const selected = reviewPackageIds([orderId], scope, shop, () => assert.fail('重复读取详情'))
  finish({ orderId, packages: [
    { orderState: 'paid', idStr: '9223372036854775801', id: 9223372036854776000 },
    { orderState: 'paid', id: '9223372036854775801' },
    { dxmStatus: { main: '待审核' }, id: 32 },
    { orderState: 'approved', id: 33 }, { orderState: 'paid', isVoided: 1, id: 34 },
    { orderState: 'paid', isRemoved: '1', id: 35 },
  ] })
  assert.deepEqual(await selected, ['9223372036854775801', '32'])
  await loading
})

test('空选择、已处理订单和无法精确识别的包裹均不能启动审核', async () => {
  const orderId = '120081'
  await assert.rejects(reviewPackageIds([], scope, cache(), () => assert.fail()), /无待审核包裹/)
  for (const [packages, error] of [
    [[{ id: 10, orderState: 'approved' }], /无待审核包裹/],
    [[{ id: 10, orderState: 'paid' }, { id: 9223372036854776000, orderState: 'paid' }], /有效 ID/],
  ]) {
    await assert.rejects(reviewPackageIds([orderId], scope, cache(), async () => ({ orderId, packages })), error)
  }
})
