import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adaptApi, assertShopImported, assertSuccess, preferredShop, shopAlreadyImported } from './api.ts'

test('导入店铺优先选可读的新环境，保留同店跨环境查重和重检选择', () => {
  const current = [{ envId: 'cached', shopName: 'Sample' }]
  const duplicate = { envId: 'other', shopName: 'SAMPLE', readable: true }
  const unopened = { envId: 'new', needsOrdersTab: true, readable: false }
  const ready = { envId: 'ready', readable: true }
  assert.ok(shopAlreadyImported(duplicate, current))
  assert.ok(shopAlreadyImported({ envId: 'cached' }, current))
  assert.equal(preferredShop([duplicate, unopened, ready], current), ready)
  assert.equal(preferredShop([duplicate, unopened], current), unopened)
  assert.equal(preferredShop([unopened, ready], current, 'new'), unopened)
  assert.equal(preferredShop([], current), undefined)
})

test('店铺导入核对目标结果，显示结构化错误和单店失败原因', () => {
  const failed = { ok: false, error: { code: 'DETECT_FAILED', message: '请先登录' }, shops: [] }
  assert.throws(() => assertSuccess(failed), /请先登录/)
  assert.throws(() => assertShopImported(failed, 'b'), /请先登录/)
  assert.throws(() => assertShopImported({ ok: false, warnings: ['未打开环境'] }, 'b'), /未打开环境/)
  const partial = { ok: true, shops: [{ envId: 'a', ok: true }, { envId: 'b', ok: false, error: '无法读取订单' }] }
  assert.throws(() => assertShopImported(partial, 'b'), /无法读取订单/)
  assert.throws(() => assertShopImported({ ok: true, shops: [partial.shops[0]] }, 'b'), /未确认/)
  assert.throws(() => assertShopImported(undefined, 'b'), /未完成/)
  assertShopImported(partial, 'a')
  assertShopImported({ ok: true }, 'a')
})

test('旧版导入桥接仅按明确选择打开订单页，刷新不新开页面', async () => {
  const calls = []
  const { shops } = adaptApi({ shopCacheList: () => [], shopImportOrRefresh: args => calls.push(args) })
  await shops.detectAndImport('a', false)
  await shops.detectAndImport('b', true)
  await shops.refresh('b')
  assert.deepEqual(calls, [{ envId: 'a' }, { envId: 'b', openOrdersPage: true }, { envId: 'b' }])
})
