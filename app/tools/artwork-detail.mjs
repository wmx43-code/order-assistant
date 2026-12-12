// Reuse only the live read made for this specific preparation. Never serialize
// package data or reuse it for approval, tracking or another order.
const details = new WeakMap();

export function keepArtworkDetail(order, detail) {
  details.set(order, { detail, until: performance.now() + 10000 });
}

export function takeArtworkDetail(order) {
  const entry = details.get(order);
  details.delete(order);
  if (entry && performance.now() < entry.until && entry.detail.orderId === order.orderId &&
      entry.detail.envId === order.envId) return entry.detail;
}

export function transferArtworkDetail(source, target) {
  const entry = details.get(source);
  details.delete(source);
  if (entry) details.set(target, entry);
}
