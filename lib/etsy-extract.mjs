// 从已打开的 Etsy「Orders & Shipping / Sold orders」页面只读抽取订单。
// 读取订单卡和页面自身的订单列表 GET 请求，全程不点击、不输入、不导航、不改 DOM。
import { setTimeout as delay } from 'node:timers/promises';
import { withBidi } from './bidi.mjs';
import { cdpEval } from './cdp.mjs';
import { readOrderPages } from './etsy-pagination.mjs';

function pageExtract() {
  const T = (el) => (el ? el.textContent.trim() : '');
  const withLineBreaks = el => {
    if (!el?.querySelector('br')) return T(el);
    const copy = el.cloneNode(true);
    for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
    return T(copy);
  };
  const q = (root, sel) => root.querySelector(sel);
  const qa = (root, sel) => [...root.querySelectorAll(sel)];
  const attr = (el, a) => (el ? el.getAttribute(a) : null);

  // 以订单号链接（#4258455197）定位每张订单卡片，按订单号去重
  const links = qa(document, 'a[href*="order_id="]').filter(a => /^#\d{6,}$/.test(T(a)));
  const seen = new Set();
  const orders = [];
  for (const link of links) {
    const orderId = T(link).slice(1);
    if (seen.has(orderId)) continue;
    seen.add(orderId);
    const row = link.closest('.panel-body-row') || (() => {
      let el = link; while (el.parentElement && (el.parentElement.innerText.match(/#\d{6,}/g) || []).length <= 1) el = el.parentElement; return el;
    })();
    const panel = row.closest('.panel');
    const group = panel ? T(q(panel, '.order-group-name')) : null;

    // 买家
    const buyerBtn = q(row, 'button[data-dropdown-button]');
    const buyerName = buyerBtn ? T(buyerBtn) : null;
    const hist = q(row, 'a[href*="buyer_id="]');
    const buyerId = hist ? (attr(hist, 'href').match(/buyer_id=(\d+)/) || [])[1] || null : null;
    const mail = q(row, 'a[href^="mailto:"]');
    const convo = q(row, 'a[href*="/conversations/with/"]');
    const checkbox = q(row, 'clg-checkbox');

    // 金额 / 折扣（桌面版结构）
    const desk = link.closest('.hide-xs.hide-sm') || row;
    const totalEl = q(desk, 'span.display-inline-block > span');
    const discounts = qa(desk, '.wt-pal-grid-mb-xs-100').map(d => ({
      text: T(q(d, '.wt-display-flex-xs > span:last-child')) || T(d),
      kind: T(q(d, '.wt-display-block')),
    }));

    // 右侧列：状态 / 下单日期 / 运送方式 / 地址
    const right = q(row, '.col-md-4');
    // 状态节点常嵌套 popover/tooltip（如 Payment Processing 附带整段说明），只取触发器或剔除浮层后的短状态。
    const shortStatus = (el) => {
      if (!el) return null;
      const trigger = q(el, '.wt-popover__trigger, .wt-tooltip__trigger');
      const source = (trigger || el).cloneNode(true);
      for (const extra of source.querySelectorAll('[role="tooltip"], .wt-tooltip__body, .wt-popover__body, .wt-popover__content, .wt-text-caption, .wt-screen-reader-only, [aria-hidden="true"]')) {
        extra.remove();
      }
      const line = source.textContent.replace(/\r\n?/g, '\n').split('\n').map(s => s.trim()).find(Boolean) || '';
      return line.replace(/\s+/g, ' ').trim() || null;
    };
    const status = right ? shortStatus(q(right, '.wt-text-title-small')) : null;
    let orderedText = null;
    if (right) { const o = qa(right, '.text-body-smaller').find(e => /^Ordered\b/.test(T(e))); orderedText = o ? T(o) : null; }
    const mobileOrdered = qa(row, '.show-xs.show-sm .text-body-smaller').map(T).find(t => /^Ordered\b/.test(t)) || null;
    let shippingMethod = null, shippingCost = null;
    if (right) {
      const costEl = qa(right, 'span.mr-xs-1').find(e => /^\(.*\)$/.test(T(e)));
      if (costEl) { shippingCost = T(costEl); const prev = costEl.previousElementSibling; shippingMethod = prev ? T(prev) : null; }
    }
    const addrEl = q(row, '.address');
    const address = addrEl ? {
      name: T(q(addrEl, '.name')),
      line1: T(q(addrEl, '.first-line')),
      line2: q(addrEl, '.second-line') ? T(q(addrEl, '.second-line')) : '',
      city: T(q(addrEl, '.city')),
      state: T(q(addrEl, '.state')),
      zip: T(q(addrEl, '.zip')),
      country: T(q(addrEl, '.country-name')),
      phone: T(q(addrEl, 'a[href^="tel:"], .phone-number, [itemprop="telephone"]')) || null,
      verified: /Verified/.test(T(addrEl)) ? T(qa(addrEl, 'p').slice(-1)[0]) : null,
    } : null;

    // 商品（一单可多件）
    const items = qa(row, '.flag.mt-xs-2').filter(f => q(f, 'a[href*="/transaction/"]')).map(f => {
      const a = q(f, 'a[href*="/transaction/"]');
      const body = q(f, '.flag-body');
      const props = qa(f, 'li.clearfix').map(li => ({ label: T(q(li, '.text-gray-lighter')), value: withLineBreaks(q(li, '.strong')) })).filter(p => p.label);
      const find = (re) => (props.find(p => re.test(p.label)) || {}).value ?? null;
      const img = q(f, 'img');
      return {
        transactionId: (attr(a, 'href').match(/transaction\/(\d+)/) || [])[1] || null,
        title: attr(a, 'title') || T(q(body, '.break-word')),
        image: img ? attr(img, 'src') : null,
        quantity: find(/^Quantity$/i),
        sku: find(/^SKU$/i),
        personalization: find(/^Personalization$/i),
        props,
      };
    });

    const buyerNoteSelector = '.message-from-buyer, .buyer-note, [data-test-id*="buyer-note"]';
    const buyerNotes = [...new Set(qa(row, buyerNoteSelector).map(withLineBreaks).filter(Boolean))];
    const noteParts = qa(row, `${buyerNoteSelector}, .gift-message, [data-test-id*="gift-message"]`).map(T).filter(Boolean);
    orders.push({
      orderId,
      group,
      status,
      buyer: { name: buyerName, id: buyerId, email: mail ? T(mail) : null, conversation: convo ? attr(convo, 'href') : null },
      total: totalEl ? T(totalEl) : null,
      discounts,
      note: noteParts.length ? [...new Set(noteParts)].join(' / ') : null,
      buyerNotes,
      orderedText,
      orderedShort: mobileOrdered,
      shipping: { method: shippingMethod, cost: shippingCost },
      address,
      items,
      checkboxLabel: checkbox ? T(q(checkbox, '.wt-screen-reader-only')) : null,
      orderUrl: attr(link, 'href'),
    });
  }

  const groups = qa(document, '.panel-header').map(h => ({ name: T(q(h, '.order-group-name')), count: T(q(h, '.badge')) })).filter(g => g.name);
  const active = q(document, 'a[aria-current="page"][href*="/your/orders/sold"]');
  const captionOf = (el) => {
    const c = T(el?.querySelector('.wt-text-caption')).replace(/,/g, '');
    return /^\d+$/.test(c) ? Number(c) : null;
  };
  const displayedCount = captionOf(active);
  const newNavTab = q(document, 'a[aria-current][href*="/your/orders/sold/new"]');
  const newDisplayedCount = captionOf(newNavTab);
  const resource = performance.getEntriesByType('resource').map(r => new URL(r.name, location.href)).reverse()
    .find(u => u.hash !== '#workbench-read' && u.origin === location.origin && /^\/api\/v3\/ajax\/bespoke\/shop\/\d+\/mission-control\/orders\/data$/.test(u.pathname)
      && u.searchParams.has('offset') && u.searchParams.has('limit'));
  // 页面久未翻页时浏览器可能已丢弃分页请求的 resource 记录，只靠可见卡片会漏单。
  // 这里把页面自身的店铺 ID、当前视图和订单状态表带出去，供 Node 侧重建同源只读分页请求。
  let activeState = null;
  if (active) {
    try { activeState = (new URL(active.getAttribute('href'), location.href).pathname.match(/\/your\/orders\/sold(?:\/([^/]+))?\/?$/i) || [])[1] || null; }
    catch { activeState = null; }
  }
  let shopId = null;
  try {
    const data = window.Etsy && window.Etsy.Context && window.Etsy.Context.data;
    const candidate = data && ((data.current_shop && data.current_shop.shop_id) || data.shop_id);
    if (/^\d+$/.test(String(candidate == null ? '' : candidate))) shopId = String(candidate);
  } catch { shopId = null; }
  if (!shopId) {
    const match = document.documentElement.innerHTML.match(/"shop_id"\s*:\s*"?(\d{3,})"?/);
    if (match) shopId = match[1];
  }
  let orderStates = null;
  try {
    const data = window.Etsy && window.Etsy.Context && window.Etsy.Context.data;
    const states = data && data.order_states;
    if (Array.isArray(states)) orderStates = states.map(s => ({ id: String(s.order_state_id), type: s.state_type || null, name: s.name || null }));
  } catch { orderStates = null; }
  return JSON.stringify({ page: { url: location.href, title: document.title, groups, displayedCount, newDisplayedCount,
    stateLabel: T(active?.firstElementChild) || null }, request: resource?.href, shopId, activeState, orderStates,
    origin: location.origin, orders });
}

export const EXTRACT_EXPR = `(${pageExtract.toString()})()`;

function shopManagerIdentity(ordersPath) {
  // 标签页枚举后可能已跳转。只读取卖家当前店铺及销售渠道，不搜索订单内的店铺链接。
  if (location.protocol !== 'https:' || !/(^|\.)etsy\.com$/i.test(location.hostname)
      || !location.pathname.includes(ordersPath)) return null;
  const names = new Set();
  const add = value => {
    if (typeof value === 'string' && /^[a-z0-9]{1,60}$/i.test(value.trim())) names.add(value.trim());
  };
  const current = window.Etsy?.Context?.data?.current_shop;
  const shopId = /^\d+$/.test(String(current?.shop_id)) ? String(current.shop_id) : null;
  add(current?.shop_name || current?.name);
  for (const link of document.querySelectorAll('#shop-manager--channels-list a[href]')) {
    let url;
    try { url = new URL(link.href, location.origin); } catch { continue; }
    if (url.origin !== location.origin) continue;
    const match = url.pathname.match(/^\/(?:[a-z]{2}(?:[-_/][a-z]{2})?\/)?shop\/([a-z0-9]+)\/?$/i);
    if (match) add(match[1]);
  }
  // BiDi 的复合对象返回格式与 CDP 不同。
  return JSON.stringify({names: [...names], shopId});
}

export async function readEtsyShop(cfg, env) {
  const shopName = await withOrdersTabs(cfg, env, async (tabs, evaluate) => {
    const expression = `(${shopManagerIdentity})(${JSON.stringify(cfg.etsy.ordersUrlMatch)})`;
    const names = new Map(), ids = new Set();
    const deadline = Date.now() + 4000;
    let pending = tabs, lastError;
    while (pending.length) {
      const results = await Promise.allSettled(pending.map(tab => evaluate(tab, expression)));
      pending = pending.filter((_, i) => {
        const result = results[i];
        if (result.status === 'rejected') { lastError = result.reason; return true; }
        const identity = result.value && JSON.parse(result.value);
        if (identity?.shopId) ids.add(identity.shopId);
        for (const name of identity?.names || []) {
          const key = name.toLowerCase();
          if (!names.has(key)) names.set(key, name);
        }
        return !identity?.names?.length;
      });
      if (names.size > 1 || ids.size > 1) throw Error('Etsy 订单页的店铺信息不一致，请确认该环境只打开同一家店铺的订单页');
      if (!pending.length || Date.now() >= deadline) break;
      await delay(Math.min(400, deadline - Date.now()));
    }
    if (!names.size) {
      if (lastError) throw lastError;
      throw Error('已找到 Etsy 订单页，但无法从卖家导航识别当前店铺。请确认已登录，等订单页和销售渠道加载完成后重试');
    }
    return names.values().next().value;
  });
  return { envId: env.envId, shopName };
}

async function withOrdersTabs(cfg, env, consume) {
  const match = cfg.etsy.ordersUrlMatch;
  const ordersTab = tab => {
    try { const u = new URL(tab.url); return u.protocol === 'https:' && /(^|\.)etsy\.com$/i.test(u.hostname) && u.pathname.includes(match); }
    catch { return false; }
  };
  async function read(tabs, evaluate) {
    const orders = tabs.filter(ordersTab);
    if (!orders.length) throw Object.assign(new Error('该环境没有打开 Etsy 订单页 (' + match + ')'), { code: 'NO_ORDERS_TAB' });
    return consume(orders, evaluate);
  }
  if (env.kernel === 'flower') {
    return withBidi(env.bidiPort, async s => read(await s.tabs(), (tab, expr, wait) => s.evaluate(tab.id, expr, undefined, wait)));
  }
  if (env.kernel === 'chromium') {
    const { cdpPages } = await import('./cdp.mjs');
    return read(await cdpPages(env.cdpPort), (tab, expr, wait) => cdpEval(tab.ws, expr, 8000, wait));
  }
  throw new Error('不支持的内核: ' + env.kernel);
}

// 按实际有值的字段数比较整张订单卡，嵌套商品和地址也参与计数。
function filledFields(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value !== 'object') return 1;
  return Object.values(value).reduce((sum, field) => sum + filledFields(field), 0);
}

function orderedTime(order) {
  if (Number.isFinite(order.orderedAt)) return order.orderedAt;
  for (const text of [order.orderedText, order.orderedShort]) {
    if (!text) continue;
    const time = Date.parse(text.replace(/^Ordered\s+/i, ''));
    if (Number.isFinite(time)) return time;
  }
  return -Infinity;
}

// 规范化 Etsy 订单短状态（如「Ship by Dec 23, 2026」「Payment Processing」），剥离 popover/tooltip 附带的整段说明文字。
export function normalizeOrderStatus(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  const knownPrefix = text.match(/^(Payment Processing|Ship by [A-Z][a-z]{2,8} \d{1,2}, \d{4}|Ship today|Overdue|Pre-transit|In transit|Delivered|Completed|Canceled|Cancelled|Not shipped|Refunded|Pending|Processing)(?=\s|$|[A-Z])/i);
  if (knownPrefix && text.length > knownPrefix[1].length) {
    const rest = text.slice(knownPrefix[1].length);
    if (rest.length > 20 || /\n/.test(rest) || /^[A-Z][a-z]+\s+\w+/.test(rest)) {
      text = knownPrefix[1];
    }
  }
  text = text.split('\n').map(s => s.trim()).find(Boolean) || '';
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > 80) {
    const sentence = text.match(/^([^.。!?！？]{2,80})[.。!?！？]/);
    text = sentence ? sentence[1].trim() : text.slice(0, 80).trim();
  }
  return text || null;
}

function cleanOrder(order) {
  if (!order || typeof order.status !== 'string') return order;
  const status = normalizeOrderStatus(order.status);
  return status === order.status ? order : { ...order, status };
}

function newStateIdOf(orderStates) {
  const states = Array.isArray(orderStates) ? orderStates : [];
  const newState = states.find(state => String(state.type || '').toLowerCase() === 'new');
  return newState?.id ? String(newState.id) : null;
}

// 重建请求要读哪个订单状态：店铺缓存服务待处理订单，只要页面给出 New 状态就固定读 New，
// 避免标签页停在 Completed/All/带筛选视图时刷新反而漏掉待处理单；没有 New 时按当前视图，未知视图退回 all。
function orderStateFor(orderStates, activeState, fallbackRequest) {
  const states = Array.isArray(orderStates) ? orderStates : [];
  const byType = type => states.find(state => String(state.type || '').toLowerCase() === type);
  const newId = newStateIdOf(states);
  if (newId) return newId;
  const key = String(activeState || '').trim().toLowerCase();
  if (key === 'new' && typeof fallbackRequest === 'string') {
    try {
      const id = new URL(fallbackRequest).searchParams.get('filters[order_state_id]');
      if (/^\d+$/.test(String(id || ''))) return String(id);
    } catch { /* ignore */ }
  }
  if (key === 'all') return 'all';
  if (/^\d+$/.test(key)) return key;
  if (key === 'completed') return byType('completed')?.id || 'all';
  const named = states.find(state => String(state.name || '').trim().toLowerCase().replace(/\s+/g, '-') === key);
  return named?.id || 'all';
}

// 页面没有保留可用的无筛选 New 分页请求（久未翻页、标签停在 All/Completed、或带了 search_query/筛选参数）时，
// 用页面自身的店铺 ID 和订单状态表重建 Etsy 订单列表请求。仍是同源 GET，不点击、不导航；limit=50 是允许的最大页大小。
export function buildOrdersRequest(snapshot) {
  let shopId = String(snapshot?.shopId ?? '');
  let origin = 'https://www.etsy.com';
  if (!/^\d+$/.test(shopId) && typeof snapshot?.request === 'string') {
    try {
      const reqUrl = new URL(snapshot.request);
      const match = reqUrl.pathname.match(/^\/api\/v3\/ajax\/bespoke\/shop\/(\d+)\/mission-control\/orders\/data$/);
      if (match && reqUrl.protocol === 'https:' && /(^|\.)etsy\.com$/i.test(reqUrl.hostname)) {
        shopId = match[1];
        origin = reqUrl.origin;
      }
    } catch { /* ignore */ }
  }
  if (!/^\d+$/.test(shopId)) return null;
  try {
    const parsed = new URL(String(snapshot?.origin || origin));
    if (parsed.protocol === 'https:' && /(^|\.)etsy\.com$/i.test(parsed.hostname)) origin = parsed.origin;
  } catch { /* 用默认站 */ }
  const state = orderStateFor(snapshot?.orderStates, snapshot?.activeState, snapshot?.request);
  return `${origin}/api/v3/ajax/bespoke/shop/${shopId}/mission-control/orders/data?offset=0&limit=50&filters[order_state_id]=${encodeURIComponent(state)}`;
}

function validPageSize(request) {
  try {
    const limit = Number(new URL(request).searchParams.get('limit'));
    return Number.isSafeInteger(limit) && limit >= 20 && limit <= 50;
  } catch { return false; }
}

function hasRequestFilters(request) {
  try {
    const u = new URL(request);
    return [...u.searchParams].some(([k, v]) =>
      (k === 'search_terms' && v.trim())
      || (k === 'search_query' && v.trim())
      || (k.startsWith('filters[') && k !== 'filters[order_state_id]' && !['all', 'false', ''].includes(v)));
  } catch { return false; }
}

// 只有同时满足「页大小合法 + 无搜索/额外筛选 + 视图匹配待处理（New）」的页面请求才直接沿用；
// 否则（如停在 All/Completed、或带了 search_query/search_terms 筛选）改用 buildOrdersRequest 重建无筛选 New 请求。
function canUseCapturedRequest(request, snapshot) {
  if (!request || !validPageSize(request) || hasRequestFilters(request)) return false;
  try {
    const reqState = new URL(request).searchParams.get('filters[order_state_id]');
    const newId = newStateIdOf(snapshot?.orderStates);
    if (newId) return reqState === newId;
    const active = String(snapshot?.activeState || snapshot?.page?.stateLabel || '').trim().toLowerCase();
    if (['all', 'completed'].includes(active) || reqState === 'all') return false;
    return true;
  } catch { return false; }
}

function pageExpectedDisplayedCount(page, readingNew) {
  if (typeof page?.displayedCount === 'number' && Number.isSafeInteger(page.displayedCount) && page.displayedCount >= 0) {
    return page.displayedCount;
  }
  if (readingNew && typeof page?.newDisplayedCount === 'number' && Number.isSafeInteger(page.newDisplayedCount) && page.newDisplayedCount >= 0) {
    return page.newDisplayedCount;
  }
  return null;
}

export async function readEtsyOrders(cfg, env) {
  const byId = new Map();
  const scopes = new Map();
  const pages = await withOrdersTabs(cfg, env, async (tabs, evaluate) => {
    const pages = [];
    for (const tab of tabs) {
      let snapshot;
      try { snapshot = JSON.parse(await evaluate(tab, EXTRACT_EXPR)); }
      catch (error) {
        pages.push({ url: tab.url, displayedCount: null, visibleCount: null, reportedCount: null, orderCount: 0,
          fetchedPages: 0, complete: false, warnings: [`无法读取该 Etsy 标签页：${error.message}`] });
        continue;
      }
      const { page, orders: visible, request } = snapshot;
      // 仅当页面保留的请求是无筛选的待处理（New）分页请求且页大小合法时才沿用；
      // 停在 All/Completed 或带了搜索/筛选参数时，改按待处理（New）视图重建无筛选请求，确保 New 全量不漏。
      const captured = canUseCapturedRequest(request, snapshot) ? request : null;
      const listRequest = captured || buildOrdersRequest(snapshot);
      const builtRequest = Boolean(listRequest) && !captured;
      const newId = newStateIdOf(snapshot?.orderStates);
      let result;
      let hasFilters = false;
      let readingNew = false;
      if (listRequest) {
        const scope = new URL(listRequest);
        const reqState = scope.searchParams.get('filters[order_state_id]');
        readingNew = Boolean(newId && reqState === newId)
          || (!newId && String(snapshot?.activeState || page?.stateLabel || '').trim().toLowerCase() === 'new');
        scope.searchParams.delete('offset');
        scope.searchParams.delete('limit');
        scope.searchParams.sort();
        hasFilters = hasRequestFilters(listRequest);
        if (!scopes.has(scope.href)) scopes.set(scope.href, await readOrderPages(listRequest, expr => evaluate(tab, expr, true)));
        result = scopes.get(scope.href);
      } else {
        result = { reportedCount: null, orders: new Map(), fetchedPages: 0, complete: false, warnings: ['页面没有可用的 Etsy 订单列表分页请求，只能读取已显示的订单卡'] };
      }
      const cards = new Map();
      for (const [id, order] of result.orders) cards.set(id, cleanOrder(order));
      for (const rawOrder of visible) {
        const order = cleanOrder(rawOrder);
        const fresh = cards.get(order.orderId);
        // An old tab can still display orders that have since left this filter.
        if (!fresh && result.complete) continue;
        const card = fresh ? { ...order, orderedAt: fresh.orderedAt, buyerNotes: fresh.buyerNotes ?? order.buyerNotes } : order;
        if (!fresh || filledFields(card) >= filledFields(fresh)) cards.set(order.orderId, card);
      }
      for (const order of cards.values()) {
        const existing = byId.get(order.orderId);
        if (!existing || filledFields(order) > filledFields(existing)) byId.set(order.orderId, order);
      }
      const warnings = [...result.warnings];
      const countMismatch = result.reportedCount !== null && cards.size !== result.reportedCount;
      if (countMismatch) warnings.push(`Etsy 报告 ${result.reportedCount} 单，实际读到 ${cards.size} 单`);
      const displayedExpected = pageExpectedDisplayedCount(page, readingNew);
      const ownDisplayedShort = typeof page?.displayedCount === 'number' && page.displayedCount > cards.size;
      const expectedDisplayedShort = displayedExpected !== null && displayedExpected > cards.size;
      const displayedShort = ownDisplayedShort || expectedDisplayedShort;
      if (displayedShort) {
        const expected = Math.max(
          typeof page?.displayedCount === 'number' ? page.displayedCount : -1,
          displayedExpected ?? -1,
        );
        const label = typeof page?.displayedCount === 'number' ? (page.stateLabel || '') : 'New';
        warnings.push(`页面 ${label} 显示 ${expected} 单，实际读到 ${cards.size} 单`.replace(/\s+/g, ' '));
      } else if (!hasFilters && !builtRequest && page.displayedCount != null && page.displayedCount !== cards.size) {
        warnings.push(`页面 ${page.stateLabel || ''} 显示 ${page.displayedCount} 单，实际读到 ${cards.size} 单`.replace(/\s+/g, ' '));
      }
      const pageComplete = result.complete && !countMismatch && !displayedShort;
      pages.push({ ...page, visibleCount: visible.length, reportedCount: result.reportedCount, orderCount: cards.size,
        fetchedPages: result.fetchedPages, complete: pageComplete, requestSource: captured ? 'page' : builtRequest ? 'built' : null, warnings });
    }
    return pages;
  });
  // 有日期的在前，同一时间及无日期的订单分别按数字订单号降序。
  const orders = [...byId.values()].sort((a, b) => orderedTime(b) - orderedTime(a)
    || b.orderId.length - a.orderId.length || b.orderId.localeCompare(a.orderId));
  const warnings = pages.flatMap((p, i) => p.warnings.map(w => `标签页 ${i + 1}：${w}`));
  const displayedCounts = pages
    .map(p => (typeof p.displayedCount === 'number' ? p.displayedCount
      : typeof p.newDisplayedCount === 'number' ? p.newDisplayedCount : null))
    .filter(n => Number.isSafeInteger(n) && n >= 0);
  const maxDisplayed = displayedCounts.length ? Math.max(...displayedCounts) : null;
  let reportedCount = scopes.size === 1 && pages.every(p => p.reportedCount !== null) ? pages[0].reportedCount : null;
  if (reportedCount === null && maxDisplayed !== null) reportedCount = maxDisplayed;
  const expectedTotal = Math.max(reportedCount ?? -1, maxDisplayed ?? -1);
  const totalShort = expectedTotal >= 0 && orders.length < expectedTotal;
  const complete = pages.length > 0 && pages.every(p => p.complete) && !totalShort;
  if (!complete && expectedTotal >= 0 && orders.length < expectedTotal) {
    warnings.push(`Etsy 订单只读到 ${orders.length}/${expectedTotal} 单，请刷新`);
  }
  return { envId: env.envId, fetchedAt: new Date().toISOString(), page: pages[0], pageCount: pages.length, pages,
    reportedCount, actualCount: orders.length, complete, warnings, orders };
}
