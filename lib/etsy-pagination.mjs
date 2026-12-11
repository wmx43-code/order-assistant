// 只改变原列表查询的 offset；片段标记不发送到 Etsy，用于排除工作台自己的资源记录。
export async function fetchOrderPage(template, offset) {
  const url = new URL(template);
  if (url.origin !== location.origin || !/^\/api\/v3\/ajax\/bespoke\/shop\/\d+\/mission-control\/orders\/data$/.test(url.pathname)) {
    throw Error('Etsy 分页请求与当前订单页不匹配');
  }
  url.searchParams.set('offset', String(offset));
  url.hash = 'workbench-read';
  const response = await fetch(url, { method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
    signal: AbortSignal.timeout(6500), cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!response.ok) throw Error(`Etsy 分页接口 HTTP ${response.status}`);
  const result = (await response.json()).orders_search;
  if (!Array.isArray(result?.orders) || !Array.isArray(result.order_ids)) throw Error('Etsy 分页响应缺少订单列表');
  const reportedCount = url.searchParams.get('search_terms')?.trim() ? result.total_search_hit_count : result.total_count;
  if (!Number.isSafeInteger(reportedCount) || reportedCount < 0) throw Error('Etsy 分页响应缺少有效总数');
  const groups = new Map((result.order_groups || []).flatMap(g => g.order_ids.map(id => [String(id), g.display_name])));
  const buyers = new Map((result.buyers || []).map(buyer => [buyer.buyer_id, buyer]));
  const states = new Map((result.order_states || []).map(state => [String(state.order_state_id), state.name]));
  const date = (seconds, short) => new Date(seconds * 1000).toLocaleDateString('en-US', {
    year: 'numeric', month: short ? '2-digit' : 'short', day: short ? '2-digit' : 'numeric',
  });
  // Etsy HTML-encodes some buyer-entered values in JSON. Parse as text in an inert document.
  const displayText = value => {
    if (typeof value !== 'string' || !value.includes('&')) return value;
    return new DOMParser().parseFromString(`<textarea>${value.replace(/</g, '&lt;')}</textarea>`, 'text/html').querySelector('textarea').textContent;
  };
  const orders = result.orders.map(o => {
    const orderId = String(o.order_id);
    const orderedAt = Number(o.order_date) > 0 ? o.order_date * 1000 : null;
    const b = buyers.get(o.buyer_id);
    const f = o.fulfillment || {};
    const addr = f.to_address;
    const cost = o.payment?.cost_breakdown;
    const group = groups.get(orderId) || null;
    const status = f.was_shipped || f.is_complete ? states.get(String(o.order_state_id)) :
      f.days_from_due_date === 0 ? group : f.expected_ship_date ? `Ship by ${date(f.expected_ship_date)}` : group;
    const items = (o.transactions || []).map(t => {
      const product = t.product || {};
      const quantity = t.quantity == null ? null : String(t.quantity);
      const sku = product.product_identifier || null;
      const variants = (t.variations || []).map(v => ({ label: displayText(v.property), value: displayText(v.value) }));
      const props = [{ label: 'Quantity', value: quantity }, { label: 'SKU', value: sku }].filter(p => p.value).concat(variants);
      return { transactionId: String(t.transaction_id), title: product.title, image: product.image_url_75x75 || null,
        quantity, sku, props, personalization: variants.find(v => /^personalization$/i.test(v.label))?.value || null };
    });
    const discounts = (o.payment?.sellermarketing_coupons || []).map(c => ({
      text: c.percentage == null ? c.code : `${c.code} (${c.percentage}% off)`, kind: 'Shop coupon',
    }));
    const noteParts = [o.message_from_buyer, o.buyer_note, o.note, o.gift_info?.gift_message]
      .map(v => displayText(typeof v === 'string' ? v.trim() : ''));
    const buyerNotes = [...new Set(noteParts.slice(0,-1).filter(Boolean))];
    const note = noteParts.filter(Boolean).join(' / ') || null;
    return { orderId, orderedAt, group, status: status || group, buyer: { name: b?.name || addr?.name || null,
      id: o.buyer_id == null ? null : String(o.buyer_id), email: b?.email || null, conversation: b?.convo_history?.url || null },
      total: cost?.total_cost?.formatted_value || null, discounts, note, buyerNotes,
      orderedText: orderedAt ? `Ordered ${date(o.order_date)}` : null, orderedShort: orderedAt ? `Ordered ${date(o.order_date, true)}` : null,
      shipping: { method: f.shipping_method || null, cost: cost?.shipping_cost?.formatted_value ? `(${cost.shipping_cost.formatted_value})` : null },
      address: addr ? { name: addr.name, line1: addr.first_line, line2: addr.second_line || '', city: addr.city, state: addr.state,
        zip: addr.zip, country: addr.country, phone: addr.phone || null, verified: addr.is_usps_verified ? 'USPS Verified' : null } : null,
      items, checkboxLabel: null, orderUrl: o.order_url || null };
  });
  return JSON.stringify({ reportedCount, ids: result.order_ids.map(String), orders });
}

export async function readOrderPages(request, evaluate) {
  const orders = new Map();
  let reportedCount = null, fetchedPages = 0;
  const warnings = [];
  try {
    const limit = Number(new URL(request).searchParams.get('limit'));
    if (!Number.isSafeInteger(limit) || limit <= 0) throw Error('Etsy 分页大小无效');
    for (let offset = 0; reportedCount === null || offset < reportedCount; offset += limit) {
      const expression = `(${fetchOrderPage})(${JSON.stringify(request)},${offset})`;
      const page = JSON.parse(await evaluate(expression));
      fetchedPages++;
      if (reportedCount === null) reportedCount = page.reportedCount;
      if (reportedCount !== page.reportedCount) {
        warnings.push(`分页期间 Etsy 报告总数从 ${reportedCount} 变为 ${page.reportedCount}`);
        break;
      }
      const ids = new Set(page.ids);
      const before = orders.size;
      for (const order of page.orders) if (ids.has(order.orderId)) orders.set(order.orderId, order);
      if (page.ids.length !== ids.size || [...ids].some(id => !orders.has(id))) warnings.push(`offset=${offset} 的订单卡片与单号列表不一致`);
      if (offset + limit < reportedCount && (page.ids.length !== limit || before === orders.size)) {
        warnings.push(`offset=${offset} 的分页提前结束或重复`);
        break;
      }
    }
  } catch (error) { warnings.push(`读取 Etsy 第 ${fetchedPages + 1} 个分页失败（此前已取得 ${orders.size} 单）：${error.message}`); }
  const complete = reportedCount === orders.size && warnings.length === 0;
  return { orders, reportedCount, fetchedPages, warnings, complete };
}
