import { pageKey } from './page-url.mjs';

// 只有本次运行创建并成功到达目标的工作页能登记。用户已有的标签即使地址相同也不归工作台。
export function createCanvaTabCleanup() {
  const owned = new Map();
  const busy = new Set();
  function created(id) { owned.set(id, null); }
  function arrived(tab) {
    if (owned.has(tab.id)) owned.set(tab.id, tab.url);
    return tab;
  }
  async function using(roles, work) {
    const token = new Set(roles);
    busy.add(token);
    try { return await work(); }
    finally { busy.delete(token); }
  }
  async function clean({ orderId, designPath, slots, pages, protectedTab, saved, close }) {
    if (!owned.size || !/^\d{5,30}$/.test(orderId)) return;
    const design = pageKey('https://www.canva.com' + designPath);
    if (!design?.startsWith('canva:edit:')) return;
    const live = await pages();
    const inUse = role => [...busy].some(roles => roles.has(role));
    for (const [role, id] of Object.entries(slots)) {
      const expected = owned.get(id);
      if (!expected || inUse(role) || protectedTab(id)) continue;
      const tab = live.find(t => t.id === id);
      if (!tab || tab.url !== expected) continue;
      const url = new URL(tab.url);
      if (url.origin !== 'https://www.canva.com') continue;
      if (role === 'production' || role.startsWith('shopProduction:')) {
        if (pageKey(tab.url) !== design || !await saved(tab).catch(() => false)) continue;
      } else if (role === 'reference' || role.startsWith('shopSearch:')) {
        if (url.pathname !== '/projects/search' || url.searchParams.get('query') !== orderId) continue;
      } else if (role === 'shopSearch') {
        if (!['/projects/search','/projects'].includes(url.pathname)) continue;
      } else if (role !== 'shopHome' || url.pathname !== '/') continue;
      // 保存校验可能耗时，其间若有新订单接手同一工作页则保留。
      if (inUse(role) || protectedTab(id) || slots[role] !== id || owned.get(id) !== expected) continue;
      if (await close(tab).catch(() => false)) {
        owned.delete(id);
        slots[role] = null;
      }
    }
    for (const id of owned.keys()) if (!Object.values(slots).includes(id)) owned.delete(id);
  }
  return { created, arrived, using, clean };
}
