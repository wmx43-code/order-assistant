import assert from 'node:assert/strict'
import test from 'node:test'
import { OrderCache } from './src/orderCache.ts'

class MemoryStorage extends Map {
  get length() { return this.size }
  key(i) { return [...this.keys()][i] ?? null }
  setItem(key, value) { this.set(key, value) }
  getItem(key) { return this.get(key) ?? null }
  removeItem(key) { this.delete(key) }
}
const list = { orders: [{ orderId: '100001' }], fetchedAt: '2026-01-02T03:04:05Z' }
const detail = { orderId: '100001', packages: [{ idStr: '9876543210987654321' }] }
const listKey = 'order-panel-cache:v1:A:list'
const saveList = (shop, value = list) => shop.read(shop.lists, 'list', async () => value)
const saveDetail = shop => shop.read(shop.details, detail.orderId, async () => detail)

test('重启恢复列表、详情和原读取时间；普通读取零请求，强制刷新更新磁盘', async () => {
  const storage = new MemoryStorage()
  const first = new OrderCache(storage).forShop('A')
  await Promise.all([saveList(first), saveDetail(first)])
  assert.equal(storage.size, 2)
  const cached = new OrderCache(storage).forShop('A')
  let calls = 0
  const refreshList = async () => { calls++; return { orders: [] } }
  await cached.read(cached.lists, 'list', refreshList)
  await cached.read(cached.details, detail.orderId, async () => { calls++; return detail })
  assert.equal(calls, 0)
  assert.deepEqual(cached.lists.get('list'), first.lists.get('list'))
  assert.deepEqual(cached.details.get(detail.orderId), first.details.get(detail.orderId))
  assert.equal(cached.lists.get('list').value.fetchedAt, list.fetchedAt)
  await cached.read(cached.lists, 'list', refreshList, true)
  assert.equal(calls, 1)
  assert.deepEqual(new OrderCache(storage).forShop('A').lists.get('list').value, { orders: [] })
})

test('写后清除当前店铺，并丢弃写操作前尚未返回的读取', async () => {
  const storage = new MemoryStorage(), cache = new OrderCache(storage)
  const a = cache.forShop('A'), b = cache.forShop('A:B')
  await Promise.all([saveList(a), saveDetail(a), saveList(b)])
  let finish
  const stale = a.read(a.lists, 'list', () => new Promise(resolve => { finish = resolve }), true)
  const notifications = []
  const unsubscribe = a.subscribe(() => notifications.push(a.lists.get('list')))
  cache.invalidate('A')
  unsubscribe()
  assert.deepEqual(notifications, [undefined])
  finish(list)
  await stale
  assert.equal(storage.size, 1)
  assert.equal(a.details.size, 0)
  assert.deepEqual(new OrderCache(storage).forShop('A:B').lists.get('list').value, list)
  let calls = 0
  await a.read(a.lists, 'list', async () => { calls++; return { orders: [] } })
  assert.equal(calls, 1)
  assert.deepEqual(new OrderCache(storage).forShop('A').lists.get('list').value, { orders: [] })
})

test('关闭后未再打开的店铺也能失效或删除，保留其他界面偏好', async () => {
  const storage = new MemoryStorage(), cache = new OrderCache(storage)
  const kept = cache.forShop('A:B')
  await Promise.all([saveList(cache.forShop('A')), saveList(kept), saveDetail(kept), saveList(cache.forShop('C'))])
  storage.setItem('theme', 'dark')
  const restart = new OrderCache(storage)
  restart.invalidate('C')
  restart.keepShops(new Set(['A:B', 'C']))
  assert.equal(storage.size, 3)
  assert.equal(storage.getItem('theme'), 'dark')
  assert.equal(restart.forShop('A').lists.size, 0)
  assert.equal(restart.forShop('C').lists.size, 0)
  assert.deepEqual(restart.forShop('A:B').details.get(detail.orderId).value, detail)
})

test('JSON、数据结构、读取时间损坏或版本不匹配时重新读取', async () => {
  const readAt = '2026-01-01T12:00:00Z'
  for (const [key, raw] of [
    [listKey, '{'], [listKey, 'null'],
    [listKey, JSON.stringify({ readAt, value: { orders: [null] } })],
    [listKey, JSON.stringify({ readAt, value: { ...list, rangeCounts: {} } })],
    [listKey, JSON.stringify({ readAt: 'invalid', value: list })],
    [listKey.replace(':v1:', ':v0:'), JSON.stringify({ readAt, value: list })],
  ]) {
    const storage = new MemoryStorage([[key, raw]])
    const shop = new OrderCache(storage).forShop('A')
    assert.equal(shop.lists.size, 0)
    let calls = 0
    await shop.read(shop.lists, 'list', async () => { calls++; return list })
    assert.equal(calls, 1)
    assert.deepEqual(JSON.parse(storage.getItem(listKey)).value, list)
  }
})

test('刷新失败后重启仍显示上次成功结果；首次失败不写入', async () => {
  const storage = new MemoryStorage(), cache = new OrderCache(storage)
  const shop = cache.forShop('A')
  const fail = async () => { throw Error('读取失败') }
  await shop.read(shop.lists, 'list', fail)
  assert.equal(storage.size, 0)
  await shop.read(shop.lists, 'list', async () => list, true)
  const previous = shop.lists.get('list')
  await shop.read(shop.lists, 'list', fail, true)
  assert.equal(shop.lists.get('list').error, '读取失败')
  assert.deepEqual(new OrderCache(storage).forShop('A').lists.get('list'), previous)
})
