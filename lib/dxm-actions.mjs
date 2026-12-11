import { createHash } from 'node:crypto';
import { evaluateDxmPage, dxmOrderPage, compareOrders, dxmSearch, packageStatus } from './dxm.mjs';

const endpoints = {
  ship: '/api/package/moveProcessed.json',
  address: '/api/dxmPackageAddr/update.json', email: '/api/package/updateBuyerEmail.json',
};

// These are the same single-package forms the order detail and row action buttons submit.
export async function submitPackageForm(cfg, operation, fields) {
  if (operation === 'audit') throw Error('请先配对 SKU、保存并核对报关，再在审核卡上确认');
  if (!Object.hasOwn(endpoints, operation) || !/^\d+$/.test(fields.packageId)) throw Error('订单操作参数无效');
  const tab = await dxmOrderPage(cfg);
  async function submit(origin, endpoint, fields) {
    if (location.origin !== origin) throw Error('店小秘页面已切换');
    const response = await fetch(endpoint, { method: 'POST', body: new URLSearchParams(fields), mode: 'same-origin', redirect: 'error', credentials: 'same-origin', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error(`店小秘返回 HTTP ${response.status}`);
    const result = await response.json();
    if (![0, '0'].includes(result?.code)) throw Error(`店小秘未完成操作：${result?.msg || result?.message || result?.code}`);
    return true;
  }
  return evaluateDxmPage(tab, `(${submit})(${JSON.stringify(new URL(tab.url).origin)},${JSON.stringify(endpoints[operation])},${JSON.stringify(fields)})`, 19000);
}

export function activePackages(detail, action) {
  const expected = action === 'audit' ? 'paid' : 'approved';
  const live = detail.packages.filter(p => String(p.isVoided) !== '1' && String(p.isRemoved) !== '1');
  if (!live.length || !live.every(p => p.orderState === expected)) {
    const required = action === 'audit' ? '待审核' : '待处理';
    const states = [...new Set(live.map(p => (p.dxmStatus || packageStatus(p)).label))];
    const current = states.length ? `店小秘实时查询为${states.join('、')}` : '店小秘实时查询无有效包裹';
    throw Error(`该订单的包裹未全部处于${required}（${current}），请刷新订单面板`);
  }
  return live;
}

const addressFields = { contact: 'contactPerson', phone: 'phoneNumber', mobile: 'mobile', detailAddr: 'detailAddress', address2: 'address2', city: 'city', province: 'province', zip: 'zip', country: 'country', companyName: 'companyName', apartmentNumber: 'apartmentNumber', taxNumber: 'taxNumber', district: 'district', shortAddress: 'shortAddress' };
export function auditPlan(etsy, detail, dxm) {
  const live = activePackages(detail, 'audit');
  const packages = dxm.packages.filter(p => live.some(l => String(l.id) === String(p.id)));
  if (packages.length !== live.length) throw Error('包裹清单发生变化，请重新核对');
  const fields = [], blockers = new Set();
  const address = etsy.address || {};
  const countries = new Intl.DisplayNames(['en'], {type:'region',fallback:'none'});
  function countryCode(name) {
    if (/^[A-Z]{2}$/i.test(name)) return name.toUpperCase();
    for (let i = 0; i < 676; i++) {
      const code = String.fromCharCode(65 + Math.floor(i/26), 65 + i%26);
      if (countries.of(code)?.toLowerCase() === name?.toLowerCase()) return code;
    }
  }
  const whole = compareOrders(etsy,{ packages });
  for (const row of whole.rows.filter(r => r.match !== true && /^(商品|订单号|金额|下单日期|运送方式)/.test(r.field))) blockers.add(row.field);
  for (const pkg of live) {
    const match = packages.find(p => String(p.id) === String(pkg.id));
    const addr = pkg.dxmPackageAddr || {};
    const form = Object.fromEntries(Object.entries(addressFields).map(([dest,src]) => [dest, String(addr[src] ?? '')]));
    const updates = {};
    const rows = compareOrders(etsy, { packages:[match] }).rows.filter(r=>r.match === false);
    const assign = (key,value) => { if (value != null && String(value).trim()) updates[key] = value; };
    for (const row of rows) {
      if (row.field === '买家邮箱 Email') fields.push({operation:'email',fields:{packageId:String(pkg.id),buyerEmail:etsy.buyer.email},labels:[row.field]});
      if (row.field === '收件人 Ship to') assign('contact',address.name);
      if (row.field === '地址 Address') { assign('detailAddr',address.line1); assign('address2',address.line2); }
      if (row.field === '城市/州/邮编') { assign('city',address.city); assign('province',address.state); assign('zip',address.zip); }
      if (row.field === '国家 Country') { const code=countryCode(address.country); if (code) assign('country',code); else blockers.add(row.field); }
    }
    const digits = v => String(v || '').replace(/\D/g,'');
    if (address.phone && ![form.phone,form.mobile].some(n=>digits(n)===digits(address.phone))) assign('phone',address.phone);
    if (Object.keys(updates).length) {
      if (Object.values(form).some(value=>/\*{3,}/.test(value))) blockers.add('店小秘收件信息被遮蔽，无法完整保留原字段');
      else fields.push({operation:'address',fields:{...form,...updates,packageId:String(pkg.id)},labels:Object.keys(updates)});
    }
  }
  return {fields, blockers:[...blockers]};
}

export async function reconcileAudit(cfg, etsy, detail, dryRun, expectedPlan, signal, onWrite) {
  const plan = auditPlan(etsy,detail,await dxmSearch(cfg,etsy.orderId));
  const fingerprint = createHash('sha256').update(JSON.stringify(plan)).digest('hex');
  if (expectedPlan && expectedPlan !== fingerprint) throw Error('待补填字段或内容已变化，请重新核对');
  if (!dryRun && !plan.blockers.length) for (const step of plan.fields) {
    signal?.throwIfAborted();
    onWrite?.();
    await submitPackageForm(cfg,step.operation,step.fields);
  }
  return { changes:plan.fields.flatMap(step=>step.labels), blockers:plan.blockers, fingerprint };
}
