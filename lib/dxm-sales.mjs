// 按店小秘的北京时间划分自然日。只落盘汇总，订单号只在计算去重时使用。
const dayMs = 86400000;
const offset = 8 * 3600000;
export const salesDate = ms => new Date(ms + offset).toISOString().slice(0, 10);

export function salesWindow(now) {
  const end = now.getTime();
  const start = Math.floor((end + offset) / dayMs) * dayMs - offset - 6 * dayMs;
  return { start, end };
}

export function summarizeSales(packages, { start, end }) {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: salesDate(start + i * dayMs), units: 0, orders: 0,
  }));
  const orders = new Map(), products = new Map(), listings = new Map();
  let excluded = 0, missingListingUnits = 0, units = 0, revenue = 0, currency = '', reliable = true;
  function add(map, key, item, quantity, id) {
    if (!map.has(key)) map.set(key, { key, title: item.title, units: 0, ids: new Set() });
    const row = map.get(key);
    row.units += quantity;
    row.ids.add(id);
  }
  function rank(map) {
    return [...map.values()].map(({ ids, ...row }) => ({ ...row, orders: ids.size }))
      .sort((a, b) => b.units - a.units || b.orders - a.orders || a.key.localeCompare(b.key));
  }
  for (const p of packages) {
    if (p.excluded) { excluded++; continue; }
    if (p.time < start || p.time > end) continue;
    const day = days[Math.floor((p.time - start) / dayMs)];
    if (!day || !p.orderId || !p.items?.length) { excluded++; continue; }
    let count = 0;
    for (const item of p.items) {
      const quantity = item.quantity - (item.cancelled ?? 0);
      if (!Number.isSafeInteger(quantity) || quantity < 0 || quantity > item.quantity) {
        throw Error('店小秘商品件数异常，无法准确汇总销量');
      }
      if (!quantity) continue;
      const sku = item.sku || (item.listing ? 'Listing ' + item.listing : item.title || '未标注商品');
      add(products, sku, item, quantity, p.orderId);
      if (item.listing) add(listings, item.listing, item, quantity, p.orderId);
      else missingListingUnits += quantity;
      if (item.cancelled) reliable = false;
      count += quantity;
    }
    if (!count) { excluded++; continue; }
    day.units += count;
    units += count;
    const cents = Math.round(Number(p.amount) * 100);
    currency ||= p.currency;
    if (!/^[A-Z]{3}$/.test(currency) || currency !== p.currency || p.amount == null ||
        p.amount === '' || !Number.isSafeInteger(cents) || cents < 0) reliable = false;
    if (!orders.has(p.orderId)) {
      orders.set(p.orderId, cents);
      revenue += cents;
      day.orders++;
    } else if (orders.get(p.orderId) !== cents) reliable = false;
  }
  return {
    asOf: new Date(end).toISOString(), days, units, orders: orders.size, excluded,
    revenue: reliable && orders.size ? revenue / 100 : null, currency,
    products: rank(products), listings: rank(listings), missingListingUnits,
  };
}
