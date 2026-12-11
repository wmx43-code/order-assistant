import type { AgentApi, OrderScope } from './api'
import type { ShopOrders } from './orderCache'

export async function reviewPackageIds(
  orderIds: string[], scope: OrderScope, cache: ShopOrders,
  getOrderDetail: NonNullable<AgentApi['getOrderDetail']>,
) {
  const ids = new Set<string>()
  for (const orderId of orderIds) {
    await cache.read(cache.details, orderId, () => getOrderDetail({ ...scope, orderId }),
      !!cache.details.get(orderId)?.error)
    const result = cache.details.get(orderId)
    if (result?.error) throw Error(`订单 #${orderId}：${result.error}`)
    if (result?.value?.orderId !== orderId || !Array.isArray(result.value.packages))
      throw Error(`订单 #${orderId} 的包裹详情不可用，请刷新后重试`)
    for (const pkg of result.value.packages) {
      if (String(pkg.isVoided) === '1' || String(pkg.isRemoved) === '1') continue
      if (pkg.orderState !== 'paid' && pkg.dxmStatus?.main !== '待审核') continue
      const id = pkg.idStr || pkg.id
      if (typeof id === 'string' && id.trim()) ids.add(id.trim())
      else if (Number.isSafeInteger(id)) ids.add(String(id))
      else throw Error(`订单 #${orderId} 的待审核包裹缺少有效 ID，请刷新详情后重试`)
    }
  }
  if (!ids.size) throw Error('所选订单已无待审核包裹，请刷新订单列表')
  return [...ids]
}
