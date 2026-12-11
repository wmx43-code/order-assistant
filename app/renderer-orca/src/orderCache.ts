import { errorText } from './api.ts'
import type { OrderList, OrderDetail } from './api'

type ReadState<T> = { value?: T; readAt?: string; loading: boolean; error?: string }
const cachePrefix = 'order-panel-cache:v1:'
const shopPrefix = (envId: string) => `${cachePrefix}${encodeURIComponent(envId)}:`

function browserStorage() {
  try { return window.localStorage } catch { return undefined }
}

function storedKeys(storage: Storage | undefined, prefix: string) {
  const keys: string[] = []
  if (!storage) return keys
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key?.startsWith(prefix)) keys.push(key)
  }
  return keys
}

function validList(value: OrderList | null): boolean {
  if (!Array.isArray(value?.orders)) return false
  const validGroups = [value.sidebarCounts, value.groupCounts, value.rangeCounts].every(counts =>
    counts == null || (Array.isArray(counts) && counts.every(count => typeof count?.label === 'string')))
  return validGroups && (value.warnings == null || (Array.isArray(value.warnings) && value.warnings.every(w => typeof w === 'string'))) &&
    value.orders.every(row => typeof row?.orderId === 'string' &&
      (row.groups == null || (Array.isArray(row.groups) && row.groups.every(name => typeof name === 'string'))))
}

function validDetail(value: OrderDetail | null, orderId: string): boolean {
  return value?.orderId === orderId && (value.packages == null ||
    (Array.isArray(value.packages) && value.packages.every(pkg => pkg && typeof pkg === 'object' && !Array.isArray(pkg))))
}

// Each entry also represents an in-flight read. Remounts subscribe to the same request.
export class ShopOrders {
  readonly lists = new Map<string, ReadState<OrderList>>()
  readonly details = new Map<string, ReadState<OrderDetail>>()
  private listeners = new Set<() => void>()
  private storage?: Storage
  private prefix: string

  constructor(envId: string, storage?: Storage) {
    this.storage = storage
    this.prefix = shopPrefix(envId)
    if (!storage) return
    for (const key of storedKeys(storage, this.prefix)) {
      try {
        const entry = JSON.parse(storage.getItem(key) || 'null')
        if (typeof entry?.readAt !== 'string' || !Number.isFinite(Date.parse(entry.readAt))) continue
        const name = key.slice(this.prefix.length)
        const { value, readAt } = entry
        if (value?.envId != null && value.envId !== envId) continue
        if (name === 'list' && validList(value)) {
          this.lists.set('list', { value, readAt, loading: false })
        } else if (name.startsWith('detail:') && validDetail(value, name.slice('detail:'.length))) {
          this.details.set(value.orderId, { value, readAt, loading: false })
        }
      } catch { /* A damaged entry is a cache miss. */ }
    }
  }

  subscribe = (notify: () => void) => {
    this.listeners.add(notify)
    return () => { this.listeners.delete(notify) }
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }

  clearMemory() {
    this.lists.clear()
    this.details.clear()
    this.notify()
  }

  async read<T>(entries: Map<string, ReadState<T>>, key: string, fetch: () => Promise<T>, force = false) {
    const previous = entries.get(key)
    if (previous?.loading) {
      await new Promise<void>(resolve => {
        const unsubscribe = this.subscribe(() => {
          if (entries.get(key) === previous) return
          unsubscribe()
          resolve()
        })
      })
      return
    }
    if (previous && !force) return
    const pending = { ...previous, loading: true, error: undefined }
    entries.set(key, pending)
    this.notify()
    let next: ReadState<T>
    try {
      const value = await fetch()
      next = { value, readAt: new Date().toISOString(), loading: false }
    } catch (error) {
      next = { ...previous, error: errorText(error), loading: false }
    }
    // A write may have invalidated this shop while the old request was running.
    if (entries.get(key) !== pending) return
    entries.set(key, next)
    if (this.storage && next.value !== undefined && next.error === undefined) {
      const storageKey = this.prefix + (entries === this.lists ? 'list' : `detail:${key}`)
      try {
        this.storage.setItem(storageKey, JSON.stringify({ value: next.value, readAt: next.readAt }))
      } catch {
        // Keep the successful in-memory read if the storage quota is exhausted.
        this.storage.removeItem(storageKey)
      }
    }
    this.notify()
  }
}

export class OrderCache {
  private shops = new Map<string, ShopOrders>()
  private storage?: Storage

  constructor(storage = browserStorage()) { this.storage = storage }

  forShop(envId: string) {
    let shop = this.shops.get(envId)
    if (!shop) {
      shop = new ShopOrders(envId, this.storage)
      this.shops.set(envId, shop)
    }
    return shop
  }

  invalidate(envId: string) {
    for (const key of storedKeys(this.storage, shopPrefix(envId))) this.storage?.removeItem(key)
    this.shops.get(envId)?.clearMemory()
  }

  keepShops(envIds: Set<string>) {
    // The catalog can remove a shop before its panel has been opened this session.
    const retained = new Set([...envIds].map(shopPrefix))
    for (const key of storedKeys(this.storage, cachePrefix)) {
      const prefix = key.slice(0, key.indexOf(':', cachePrefix.length) + 1)
      if (!retained.has(prefix)) this.storage?.removeItem(key)
    }
    for (const [id, shop] of this.shops) {
      if (envIds.has(id)) continue
      shop.clearMemory()
      this.shops.delete(id)
    }
  }
}
