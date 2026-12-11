import { isDeepStrictEqual } from 'node:util';
import { declareFor } from '../app/sku/declare.mjs';
import { findCachedShop } from '../app/shops/cache.mjs';
import { discoverEnvs } from './ads.mjs';
import { loadConfig } from './config.mjs';
import { dxmOrderPage, evaluateDxmPage, decodeEntities } from './dxm.mjs';
import { readEtsyOrders, readEtsyShop } from './etsy-extract.mjs';

// Only a completed live declaration save produces a receipt usable for this package.
const declarationReceipts = new WeakMap();
const paths = {
  shops: '/api/userIn.json', pending: '/api/package/list.json', detail: '/api/package/detail.json',
  inventory: '/api/dxmCommodityProduct/getProductsOrderPageList.json',
  pair: '/api/dxmCommodityProduct/addProductRealition.json', declaration: '/api/customsForm/updateCustomForm.json',
  shippingForm: '/api/package/showAddProduct.json', shippingSave: '/api/package/addProduct.json',
  audit: '/api/package/audit.json',
};
const customFields = ['nameCh','nameEn','exportDeclaredValue','material','purpose','hsCode','inHsCode','mid','cpscTemplateId','cpscTemplateName','mpid','nspid','spid','isBattery','isAneroidMarkup','isSpecialGoods'];
function identifier(value) {
  if ((typeof value === 'number' && !Number.isSafeInteger(value)) || !/^[1-9]\d*$/.test(String(value))) throw Error('店小秘标识缺失或失去精度');
  return String(value);
}
const recordId = row => identifier(row.idStr || row.id);
const enabled = value => value != null && ![false, 0, '0', '', 'false'].includes(value);
function fields(object) { return Object.fromEntries(Object.entries(object).filter(([,v]) => v != null).map(([k,v]) => [k,String(v)])); }
async function requestPage(origin, request) {
  if (location.origin !== origin) throw Error('店小秘页面已切换');
  const result = await fetch(request.path, {method:request.method, body:request.method === 'GET' ? undefined : new URLSearchParams(request.fields), mode:'same-origin', credentials:'same-origin', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(18000)});
  if (!result.ok) throw Error(`店小秘 HTTP ${result.status}`);
  const response = await result.json();
  if (![0,'0'].includes(response?.code)) throw Error(`店小秘 ${response?.code}：${response?.msg || response?.message || '操作失败'}`);
  return response.data;
}
function makeRequest(operation, params) {
  return {method:operation === 'shops' ? 'GET' : 'POST', path:paths[operation], fields:fields(params || {})};
}
async function pages(readPage, key) {
  const result = [], seen = new Set();
  let total;
  for (let n = 1;; n++) {
    const page = await readPage(n);
    if (!Array.isArray(page?.list) || page.pageNo !== n || !Number.isSafeInteger(page.totalSize) || page.totalSize < 0 || (total !== undefined && total !== page.totalSize)) throw Error('店小秘分页发生变化，请重新读取');
    total = page.totalSize;
    for (const row of page.list) {
      const id = key(row);
      if (seen.has(id)) throw Error('分页返回了重复记录，请重新读取');
      seen.add(id); result.push(row);
    }
    if (result.length === total) return result;
    if (!page.list.length || result.length > total) throw Error('店小秘返回的记录数不完整');
  }
}
function reviewImage(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const url = decodeEntities(value.trim());
  if (url.startsWith('//')) return `https:${url}`;
  return /^https?:\/\//i.test(url) ? url : undefined;
}
function reviewAttributes(product) {
  const attributes = (product.attrList || []).map(({pName, pValue}) => ({
    label: decodeEntities(pName || ''), value: decodeEntities(pValue || ''),
  }));
  const props = Array.isArray(product.props) ? product.props : Object.entries(product.props || {}).map(([label,value]) => ({label,value}));
  for (const prop of props) {
    const label = String(prop?.label || prop?.name || prop?.key || '').trim();
    const value = String(prop?.value || '').trim();
    if (!/^(colou?r|size)$/i.test(label) || !value) continue;
    const attribute = attributes.find(a => a.label.toLowerCase() === label.toLowerCase());
    if (attribute) attribute.value = value;
    else attributes.push({label, value});
  }
  return attributes;
}
const platformSkuOf = row => decodeEntities(String(row.productDisplaySku || row.productSubSku || row.productSku || ''));
function matchedSnapshotItem(order, product, snapshot) {
  if (!snapshot || enabled(order.isSplit) || [product.addProduct, product.addGift, product.cancelCount, product.splitNum].some(enabled)) return null;
  const sku = platformSkuOf(product);
  if (!sku) return null;
  const transaction = String(product.transactionId || '');
  const sameLine = row => !transaction || String(row.transactionId || '') === transaction;
  const local = order.productList.filter(row => platformSkuOf(row) === sku && sameLine(row));
  const matches = (snapshot.items || []).filter(item => item.sku?.trim() === sku && sameLine(item));
  if (local.length !== 1 || matches.length !== 1) return null;
  return matches[0];
}
function purchasedQuantity(snapshotItem) {
  if (!snapshotItem || !/^[1-9]\d*$/.test(String(snapshotItem.quantity))) return null;
  const quantity = Number(snapshotItem.quantity);
  return Number.isSafeInteger(quantity) ? quantity : null;
}
function orderBuyerNote(data, order, snapshot) {
  const parts = [
    data?.buyerMessage,
    order.buyerMessage,
    order.commentStr,
    order.jhComment,
    order.ebayOrderMessage,
    ...(Array.isArray(order.messageList) ? order.messageList.map(m => typeof m === 'string' ? m : (m?.content || m?.message || '')) : []),
    ...(Array.isArray(order.commentList) ? order.commentList.map(c => typeof c === 'string' ? c : (c?.content || c?.comment || '')) : []),
    ...(Array.isArray(order.msgCommentList) ? order.msgCommentList.map(c => typeof c === 'string' ? c : (c?.content || c?.comment || '')) : []),
    snapshot?.note,
  ].map(s => decodeEntities(String(s ?? '')).trim()).filter(Boolean);
  return [...new Set(parts)].join(' / ');
}
export function reviewDetail(data, packageId, platformOrders = []) {
  const pkg = data?.parentOrder;
  if (!pkg || recordId(pkg) !== packageId || pkg.orderState !== 'paid' || +pkg.isVoided || +pkg.isRemoved || +pkg.isBatch) throw Error('包裹状态已变化或不允许编辑，请刷新待审核列表');
  if (enabled(data.packCf?.isUsed)) throw Error('包裹启用了手动整包报关，无法编辑单件报关');
  const shopId = identifier(pkg.shopId);
  const rows = [];
  const relationIds = new Set();
  for (const order of [pkg,...(+pkg.isMerge ? pkg.subOrderList || [] : [])]) {
    if (identifier(order.shopId) !== shopId) throw Error('合并订单的店铺不一致');
    const shippingRows = (order.otherProductList || []).filter(p => !enabled(p.isCancel) && !enabled(p.cancelFlag));
    const shipping = new Map(shippingRows.map(p => [recordId(p), p]));
    if (shipping.size !== shippingRows.length) throw Error('发货清单商品行标识重复');
    const snapshots = order.orderId == null ? [] : platformOrders.filter(item => String(item.orderId) === String(order.orderId));
    const snapshot = snapshots.length === 1 ? snapshots[0] : null;
    const buyerNote = orderBuyerNote(data, order, snapshot);
    for (const product of order.productList || []) {
      if (enabled(product.isCancel) || enabled(product.cancelFlag)) continue;
      const rowId = recordId(product), customsQuantity = Number(product.productCount);
      if (!Number.isSafeInteger(customsQuantity) || customsQuantity <= 0 || rows.some(row=>row.rowId === rowId)) throw Error('商品行或数量无效');
      const snapshotItem = matchedSnapshotItem(order, product, snapshot);
      const quantity = purchasedQuantity(snapshotItem);
      const personalization = decodeEntities(String(snapshotItem?.personalization || '')).trim();
      const form = product.customsForm || {};
      // 同一配对记录可以被多行共用，relationCount 和 orderNum 此时是合计数。
      const shipped = order.otherProductList?.length ? shipping.get(rowId) : product;
      if (!shipped) throw Error('发货清单无法对应原订单行，请在店小秘核对');
      shipping.delete(rowId);
      const cpr = shipped.dxmCpr;
      const relationId = cpr?.idStr || cpr?.id;
      if (relationId && relationIds.has(String(relationId))) throw Error('多行共用库存配对，无法逐行分摊总数量，请在店小秘库存详情中核对');
      if (relationId) relationIds.add(String(relationId));
      const relationCount = Number(shipped.relationCount ?? 0);
      if (!Number.isSafeInteger(relationCount) || relationCount < 0) throw Error('库存配对数量无效');
      const orderCount = relationCount || Number(shipped.productCount);
      const currentQuantity = Number(cpr?.orderNum ?? orderCount);
      if (cpr?.sku && (!Number.isSafeInteger(currentQuantity) || currentQuantity < 1 || (relationCount && relationCount !== currentQuantity))) throw Error('库存配对总数与库存需求不一致，请检查包裹库存详情');
      const pairFields = {pid:product.productId, vid:product.stockProductId, pt:pkg.platform, shopId, orderId:recordId(order), orderCount, orderStatus:'paid', orderWarehoseId:pkg.storageId};
      const declFields = {orderId:recordId(order),sku:product.productSku,subSku:product.productSubSku,displaySku:product.productDisplaySku,...Object.fromEntries(customFields.map(k=>[k,form[k]])),isAddProduct:0};
      rows.push({rowId, platformSku:platformSkuOf(product), title:decodeEntities(product.productName || ''), attributes:reviewAttributes(product),
        personalization, buyerNote, quantity, dxmQuantity:customsQuantity, currentQuantity, customsQuantity,
        currentSku:cpr?.sku || '', currentProductId:cpr?.productIdStr || cpr?.productId ? identifier(cpr.productIdStr || cpr.productId) : '',
        image:reviewImage(product.productImg), unitPrice:form.declaredValue, unitWeight:form.weight, pairFields,
        searchFields:{...pairFields,packageId, platform:pkg.platform,ovAuthId:data.apAuth?.overseaAuthId || '',ovWarehoseId:data.apAuth?.overseaWareId || '',poRelationId:relationId || '',isAdd:0,isGift:product.addGift ? 1 : 2}, declFields});
    }
    if (shipping.size) throw Error('发货清单包含无法对应原订单的商品，请在店小秘核对');
  }
  if (!rows.length) throw Error('包裹缺少可审核商品行');
  return {packageId,shopId,packageNumber:pkg.packageNumber,orderId:pkg.orderId,country:data.address?.country || pkg.buyerCountry,rows};
}
// 先按买家件数分摊整包申报额度，再按店小秘表头实际乘的 productCount 换算每行单价、单重。
export function reviewDeclaration(country, lines) {
  const rule = declareFor({country, lines});
  const byId = new Map(lines.map(line => [line.lineId, line]));
  const region = rule.region === 'international' ? 'other' : rule.region;
  for (const row of rule.rows) {
    const line = byId.get(row.lineId);
    if (line.customsQuantity === line.quantity || line.customsQuantity == null) continue;
    const share = row.quantity / rule.totalQuantity;
    const settings = {...rule.settings, [region]:{valueUsd:rule.totalValueUsd * share, weightG:rule.totalWeightG * share}};
    const perGroup = declareFor({country, lines:[{quantity:line.customsQuantity, sku:row.sku}], settings});
    Object.assign(row, {unitValueUsd:perGroup.unitValueUsd, unitWeightG:perGroup.unitWeightG,
      valueUsd:perGroup.rows[0].valueUsd, weightG:perGroup.rows[0].weightG});
  }
  const [first] = rule.rows;
  rule.unitValueUsd = rule.rows.every(r=>r.unitValueUsd===first.unitValueUsd) ? first?.unitValueUsd : undefined;
  rule.unitWeightG = rule.rows.every(r=>r.unitWeightG===first.unitWeightG) ? first?.unitWeightG : undefined;
  return rule;
}
async function readOpenEtsyOrders(cfg, merchant) {
  const envId = findCachedShop({shopName:merchant}).shop?.envId;
  if (!envId) return [];
  const env = (await discoverEnvs()).find(candidate => candidate.envId === envId);
  if (!env) return [];
  const {shopName} = await readEtsyShop(cfg, env);
  if (shopName.trim().toLowerCase() !== merchant.trim().toLowerCase()) return [];
  return (await readEtsyOrders(cfg, env)).orders;
}

export function createReviewApi({
  cfg = loadConfig(), transport, signal,
  loadShopOrders = name => findCachedShop({shopName:name}).shop?.orders || [],
  loadLiveShopOrders = name => readOpenEtsyOrders(cfg, name),
} = {}) {
  let shopMap;
  const liveOrdersByMerchant = new Map();
  async function send(request) {
    signal?.throwIfAborted();
    if (transport) return transport(request);
    const tab = await dxmOrderPage(cfg);
    signal?.throwIfAborted();
    return evaluateDxmPage(tab,`(${requestPage})(${JSON.stringify(new URL(tab.url).origin)},${JSON.stringify(request)})`);
  }
  async function write(operation,params,dryRun) {
    if (typeof dryRun !== 'boolean') throw Error('必须指定 dryRun');
    const request = makeRequest(operation,params);
    if (!dryRun && process.env.ORDER_ACTION_REHEARSAL === '1') return {...request, rehearsal:true};
    if (!dryRun) await send(request);
    return request;
  }
  async function listPendingReview({shop,boundMerchant}) {
    shopMap = (await send(makeRequest('shops')))?.shopMap;
    const norm = s=>String(s ?? '').trim().toLowerCase();
    const matches = Object.values(shopMap || {}).filter(s=>norm(shop) &&
      (!boundMerchant || (s.platform === 'etsy' && norm(s.merchantUserName) === norm(boundMerchant))) &&
      [s.idStr || s.id,s.name,s.merchantUserName].some(v=>norm(v)===norm(shop)));
    if (matches.length !== 1) throw Error(`店铺「${shop}」匹配 ${matches.length} 家，请指定店小秘完整店铺名或 ID`);
    const selected = matches[0], shopId = recordId(selected);
    const packages = await pages(async pageNo => (await send(makeRequest('pending',{shopId,platform:selected.platform,state:'paid',isVoided:0,isRemoved:0,isOversea:-1,storageId:0,isFree:0,isBatch:-1,authId:-1,history:'',pageSize:100,pageNo}))).page,recordId);
    return {shopId,shop:selected.name || selected.merchantUserName,packages:packages.map(p=>{
      if (identifier(p.shopId)!==shopId || p.platform!==selected.platform || p.orderState!=='paid' || +p.isVoided || +p.isRemoved) throw Error('待审核列表出现不属于所选店铺或状态的包裹');
      return {packageId:recordId(p),packageNumber:p.packageNumber,orderId:p.orderId};
    })};
  }
  async function getReviewDetail(packageId) {
    const id=identifier(packageId);
    const data = await send(makeRequest('detail',{packageId:id,history:'',detailType:''}));
    const parent = data?.parentOrder;
    if (parent?.platform !== 'etsy') return reviewDetail(data,id);
    shopMap ??= (await send(makeRequest('shops')))?.shopMap;
    const shop = Object.values(shopMap || {}).find(s => s.platform === 'etsy' && recordId(s) === String(parent.shopId));
    const merchant = shop?.merchantUserName;
    if (!merchant) return reviewDetail(data,id);

    let orders = [];
    try { orders = loadShopOrders(merchant); }
    catch (error) { if (error.code !== 'CACHE_READ_FAILED') throw error; }
    const detail = reviewDetail(data,id,orders);
    if (enabled(parent.isSplit) || detail.rows.every(row => row.quantity !== null)) return detail;

    // 新订单可能尚未同步到缓存。店小秘的 quantity 和 productCount 会随发货组数改变。
    if (!liveOrdersByMerchant.has(merchant)) {
      liveOrdersByMerchant.set(merchant, Promise.resolve().then(() => loadLiveShopOrders(merchant)).catch(() => []));
    }
    const liveOrders = await liveOrdersByMerchant.get(merchant);
    signal?.throwIfAborted();
    if (!liveOrders.length) return detail;
    const liveIds = new Set(liveOrders.map(order => String(order.orderId)));
    return reviewDetail(data,id,[...liveOrders,...orders.filter(order => !liveIds.has(String(order.orderId)))]);
  }
  async function searchInventory(keyword,type='sku',{row,exact=true}={}) {
    const selector = { sku: 1, 商品SKU: 1, name: 2, 商品名称: 2, code: 3, 商品编码: 3, identifier: 4, 识别码: 4 }[type];
    if (!selector || !row?.searchFields) throw Error('库存搜索缺少订单行或搜索类型');
    const found=await pages(async pageNo=>(await send(makeRequest('inventory',{...row.searchFields,pageNo,pageSize:100,searchSelectType:selector,searchSelectValue:keyword,searchMode:selector===1 && exact ? 1 : 0}))).page,recordId);
    return found.map(item=>({id:recordId(item),sku:item.sku,name:item.name || item.dxmSkuName || '',
      image:reviewImage(item.tinyImgUrl) || reviewImage(item.imgUrl), stock:item.stockNum ?? null}));
  }
  async function pairSku(row,item,{dryRun=true, quantity=Number(row.pairFields.orderCount)}={}) {
    if (!row.pairFields.pid || !item.sku || !Number.isSafeInteger(quantity) || quantity < 1) throw Error('缺少配对商品标识或库存数量无效');
    if (quantity !== Number(row.pairFields.orderCount) || (item.sku === row.currentSku && quantity !== row.currentQuantity)) throw Error('配对接口沿用当前数量，请在店小秘「编辑/追加」调整发货数量');
    return write('pair',{...row.pairFields,changeRelation:0,productId:identifier(item.id)},dryRun);
  }
  async function shippingForm(detail) {
    const packageId = identifier(detail.packageId);
    const form = await send(makeRequest('shippingForm',{packageId}));
    if (!form || recordId(form) !== packageId || identifier(form.shopId) !== detail.shopId || form.orderState !== 'paid' ||
        [form.isMerge,form.isRemoved,form.isVoided,form.isBatch].some(enabled) || !Array.isArray(form.productList) || !form.productList.length) {
      throw Error('包裹状态或发货清单已变化，无法调整发货数量');
    }
    const originalsLocked = enabled(form.isSplit) || (['lazada','gearbest','tophatter','pddkj','shein','shopyy','shopyy2'].includes(form.platform) && packageId === String(form.originId));
    const rows = form.productList.map(p => {
      const quantity = Number(p.productCount);
      if (!Number.isSafeInteger(quantity) || quantity < 1) throw Error('发货清单数量无效');
      return {rowId:recordId(p), added:enabled(p.addProduct), gift:enabled(p.addGift), quantity, sku:p.dxmCpr?.sku || '',
        productId:p.dxmCpr ? identifier(p.dxmCpr.productIdStr || p.dxmCpr.productId) : '0'};
    });
    if (new Set(rows.map(r=>r.rowId)).size !== rows.length) throw Error('发货清单商品行标识重复');
    return {originalsLocked,rows};
  }
  async function saveShippingQuantities(detail,changes,{dryRun=true,expectedRequest}={}) {
    const form = await shippingForm(detail);
    const rows = structuredClone(form.rows);
    const seen = new Set();
    for (const {rowId,sku,productId,quantity} of changes) {
      const row = rows.find(r=>r.rowId === rowId);
      const original = detail.rows.find(r=>r.rowId === rowId);
      if (!row || !original || seen.has(rowId) || !sku || !Number.isSafeInteger(quantity) || quantity < 1 ||
          (form.originalsLocked && !row.added)) throw Error('发货行无效或店小秘已禁止编辑其数量');
      seen.add(rowId);
      if (row.sku !== original.currentSku || row.productId !== (original.currentProductId || '0') || row.quantity !== original.currentQuantity) throw Error('编辑清单与包裹详情的配对或数量不一致');
      const id = identifier(productId);
      // 「编辑/追加」只允许用于已配对 SKU 正确但库存组数不等于店小秘订单行数量 D 的情况，禁止修改 D 本身。
      if (row.sku !== sku || row.productId !== id) throw Error('发货行尚未配对到目标库存商品');
      const dxmQuantity = original.dxmQuantity ?? original.customsQuantity;
      if (quantity !== dxmQuantity || original.currentQuantity === dxmQuantity) {
        throw Error('「编辑/追加」仅用于修正库存组数使其等于店小秘订单行数量，禁止修改店小秘订单行数量');
      }
      Object.assign(row,{sku,productId:id,quantity});
    }
    if (!seen.size) throw Error('未指定要调整的发货行');
    const params = {packageId:detail.packageId, param:rows.map(r=>[r.added?1:0,r.quantity,r.productId,r.rowId,r.gift?1:2].join('±')).join(';'),addFromOrderDetail:1};
    if (expectedRequest && !isDeepStrictEqual(expectedRequest,makeRequest('shippingSave',params))) throw Error('发货清单已变化，请重新处理');
    const request = await write('shippingSave',params,dryRun);
    if (!dryRun && !request.rehearsal && !isDeepStrictEqual((await shippingForm(detail)).rows,rows)) throw Error('发货数量保存后清单回读与计划不符');
    return request;
  }
  async function saveDeclaration(packageId,rows,{dryRun=true,onRow}={}) {
    const requests=[];
    for (const row of rows) {
      onRow?.(row.rowId);
      if (row.searchFields.packageId !== identifier(packageId) || !row.declFields.displaySku || !Number.isFinite(row.unitPrice) || row.unitPrice<=0 || !Number.isFinite(row.unitWeight) || row.unitWeight<=0) throw Error('报关商品或单件金额、重量无效');
      requests.push(await write('declaration',{...row.declFields,declaredValue:row.unitPrice,weight:row.unitWeight},dryRun));
    }
    if (!dryRun) declarationReceipts.set(requests, {packageId, rows:rows.map(savedLine)});
    return requests;
  }
  function savedLine(row) {
    return [row.rowId,row.quantity,row.customsQuantity,row.currentSku,row.currentQuantity,Number(row.unitPrice),Number(row.unitWeight)];
  }
  async function audit(packageId,{dryRun=true,receipt,snapshot}={}) {
    const id = identifier(packageId);
    if (!dryRun) {
      const saved = declarationReceipts.get(receipt);
      if (!saved || saved.packageId !== id) throw Error('缺少本包裹的报关保存记录，请先配对并保存报关');
      declarationReceipts.delete(receipt);
      const fresh = await getReviewDetail(id);
      if (fresh.rows.some(row=>!row.currentSku.trim() || !Number.isSafeInteger(row.currentQuantity) || row.currentQuantity < 1)) throw Error('包裹还有未配对的商品行，请先完成 SKU 配对');
      if (fresh.rows.some(row=>row.quantity == null)) throw Error('无法核实原始购买数量，请重新核对报关保存记录');
      const rule = reviewDeclaration(fresh.country, fresh.rows.map(row=>({...row,lineId:row.rowId,sku:row.currentSku})));
      if (!isDeepStrictEqual(saved.rows,fresh.rows.map(savedLine)) || fresh.rows.some((row,i)=>Number(row.unitPrice)!==rule.rows[i].unitValueUsd || Number(row.unitWeight)!==rule.rows[i].unitWeightG)) throw Error('配对或报关与规则、保存记录不一致，请重新保存核对');
      if (!isDeepStrictEqual(snapshot,fresh)) throw Error('包裹内容已变化，请重新处理');
    }
    return write('audit',{packageId:id},dryRun);
  }
  return {listPendingReview,getReviewDetail,searchInventory,pairSku,repairSku:pairSku,saveShippingQuantities,saveDeclaration,audit};
}
