import { keepArtworkDetail, takeArtworkDetail } from '../tools/artwork-detail.mjs';
import { definitions, getOrderDetail, getOrderStates, identifyOrderShop, orderToolPackage, toolContext } from '../tools/orders-tools.mjs';
import { compareOrders } from '../../lib/dxm.mjs';
import { orderStates } from '../tools/order-states.mjs';

import { matchesShopName } from './manager.mjs';

export function assertShopBinding(shop, envId, name) {
  if (!shop) return;
  if (!shop.envId || !shop.name || (envId !== undefined && envId !== shop.envId) ||
      (name !== undefined && !matchesShopName(shop, name))) {
    throw Error('该会话已绑定店铺，无法切换店铺或 AdsPower 环境');
  }
}

export async function checkActionOrders(shop, orders, signal, {identify = identifyOrderShop, readStates = getOrderStates, artwork = false, readDetail = getOrderDetail} = {}) {
  signal.throwIfAborted();
  const envId = shop?.envId ?? orders[0]?.envId;
  if (!envId || !orders.length || orders.some(order => order.envId !== envId)) throw Error('当前订单流程包含其他店铺或无法核实的订单，请核对绑定店铺');
  const identity = await identify(envId);
  const bound = shop ?? {envId, name:identity.shopName};
  assertShopBinding(bound, identity.envId ?? '', identity.shopName ?? '');
  for (const order of orders) assertShopBinding(bound, order.envId, order.shopName);
  signal.throwIfAborted();
  if (artwork && shop && orders.length === 1 && /^\d{5,30}$/.test(orders[0].orderId)) {
    const [order] = orders;
    const detail = takeArtworkDetail(order) ?? await readDetail({envId,orderId:order.orderId});
    signal.throwIfAborted();
    assertShopBinding(bound,detail.envId ?? '',detail.shop?.etsyName ?? '');
    if (detail.orderId !== order.orderId || !Array.isArray(detail.packages) || !detail.packages.length ||
        detail.packages.some(pkg => String(pkg.orderId) !== order.orderId)) throw Error('当前订单流程包含其他店铺或无法核实的订单');
    keepArtworkDetail(order, detail);
    return {source:'dxm-detail', fetchedAt:detail.fetchedAt, snapshotFetchedAt:identity.fetchedAt};
  }
  const panel = await readStates({envId});
  signal.throwIfAborted();
  assertShopBinding(bound, panel.envId ?? '', panel.shop?.etsyName ?? '');
  const ids = new Set(panel.orders.map(row => row.orderId));
  if (orders.some(order => !order.orderId || !ids.has(order.orderId))) throw Error('当前订单流程包含其他店铺或无法核实的订单');
  return {source:'dxm-shop', fetchedAt:panel.fetchedAt, snapshotFetchedAt:identity.fetchedAt};
}

export async function scopedPanelRead(read, shop, args = {}, identify = identifyOrderShop) {
  assertShopBinding(shop, args.envId);
  const current = await identify(shop.envId);
  assertShopBinding(shop, current.envId, current.shopName ?? '');
  const result = await read({...args, envId:shop.envId});
  assertShopBinding(shop, result.envId, result.shop?.etsyName ?? '');
  return result;
}

export function scopedOrderTools(history, shop, {readStates = getOrderStates, readDetail = getOrderDetail, identify = identifyOrderShop} = {}) {
  // Seed the existing Etsy reader with the immutable session environment, after any old history.
  const etsy = toolContext([...history, {toolResult:{data:{envId:shop.envId}}}]);
  const panel = () => scopedPanelRead(readStates,shop,{},identify);
  const detail = orderId => scopedPanelRead(readDetail,shop,{orderId},identify);
  let listed;
  async function list(ids, args, signal) {
    const {offset = 0, limit = 50} = args;
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw Error('工具参数无效');
    if (!offset || !listed) listed = await etsy('etsy_list_orders',{envId:shop.envId},signal);
    assertShopBinding(shop, listed.data.envId ?? '', listed.data.shopName ?? '');
    const rows = listed.data.orders.filter(row=>ids.has(row.orderId));
    const batch = rows.slice(offset,offset+limit);
    const mixed = rows.length !== listed.data.orders.length;
    const counts = {actualCount:rows.length};
    if (mixed) {
      // Per-page counts and warnings refer to the original, potentially mixed-shop pages.
      counts.reportedCount = null;
      counts.warnings = ['已过滤无法确认属于本店的订单。'];
      if (!listed.data.complete) counts.warnings.push('Etsy 分页未读全。');
    }
    const data = {...listed.data,...counts,orders:args.offset === undefined && args.limit === undefined ? rows : batch};
    const summary = {...listed.summary,...counts,count:rows.length,offset,nextOffset:offset+batch.length < rows.length ? offset+batch.length : null,
      orders:batch.map(o=>({orderId:o.orderId,total:o.total,itemCount:o.items.length}))};
    if (mixed) { data.pages = []; summary.pageOrderCounts = []; summary.pageReportedCounts = []; }
    return {data,summary};
  }
  return async (name, args = {}, signal) => {
    signal?.throwIfAborted();
    const spec = definitions.find(tool=>tool.name===name)?.inputSchema;
    if (!spec || !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key=>key!=='envId' && !Object.hasOwn(spec.properties,key))) throw Error('店铺工具参数无效');
    assertShopBinding(shop, args.envId);
    if (spec.required.some(key=>!Object.hasOwn(args,key)) || (args.orderId !== undefined && (typeof args.orderId !== 'string' || !/^\d{5,30}$/.test(args.orderId))) ||
        (args.onlyUnprocessed !== undefined && typeof args.onlyUnprocessed !== 'boolean')) throw Error('请核对店铺工具参数和订单号');
    if (name === 'dxm_status') return etsy(name,{},signal);
    if (name === 'dxm_search_order') {
      const data = await detail(args.orderId);
      const packageCount = data.packages.length;
      return {data:{...data,orderNo:data.orderId,found:true,packageCount},
        summary:{orderId:data.orderId,shop:data.shop,found:true,state:data.dxmStatus.label,packageCount,hasError:data.packages.some(p=>p.errorMsg)}};
    }
    if (name === 'dxm_order_states') {
      if (args.orderIds !== undefined) {
        if (!Array.isArray(args.orderIds) || args.orderIds.some(id=>typeof id !== 'string' || !/^\d{5,30}$/.test(id))) throw Error('请指定本店的订单号');
        const rows = [];
        for (const id of new Set(args.orderIds)) { signal?.throwIfAborted(); rows.push(await detail(id)); }
        const byId = new Map(rows.map(row=>[row.orderId,row]));
        return orderStates(rows, id=>byId.get(id), args.onlyUnprocessed, signal, {sidebarWarehouses:true});
      }
      const data = await panel();
      return {data,summary:shopStatesSummary(data,args.onlyUnprocessed)};
    }
    if (!['etsy_list_orders','etsy_get_order','compare_order'].includes(name)) throw Error('此工具不适用于店铺子会话');
    // An environment may contain stale Etsy tabs. Only expose orders with verified shop membership.
    const snapshot = await panel();
    const ids = new Set(snapshot.orders.map(row=>row.orderId));
    if (name === 'etsy_list_orders') return list(ids,args,signal);
    const comparing = name === 'compare_order';
    const target = args.orderId ?? (await list(ids,{limit:1},signal)).data.orders[0]?.orderId;
    if (!ids.has(target)) throw Error('无法确认该订单属于绑定店铺');
    const result = await etsy('etsy_get_order',{orderId:target},signal);
    assertShopBinding(shop, result.data.envId ?? '', result.data.shopName ?? '');
    if (result.data.orderId !== target) throw Error('无法确认该订单属于绑定店铺');
    if (!comparing) {
      result.summary.orderId = target;
      return result;
    }
    const dxm = await detail(target);
    const compare = compareOrders(result.data, {packages:dxm.packages.map(orderToolPackage)});
    const {packageNumber, agentProviderName, trackingNumber, errorMsg} = dxm.packages[0];
    const dxmInfo = {orderStateCn:dxm.dxmStatus.label,packageNumber,agentProviderName,trackingNumber,errorMsg};
    const provenance = {source:result.data.source, fetchedAt:result.data.fetchedAt};
    return {data:{...provenance,orderId:target,found:true,compare,dxmInfo},
      summary:{...provenance,orderId:target,found:true,allMatch:compare.allMatch,mismatchCount:compare.mismatchCount,uncheckedCount:compare.uncheckedCount,
        mismatchFields:compare.rows.filter(row=>row.match===false).map(row=>row.field),orderStateCn:dxmInfo.orderStateCn,hasPackageError:!!errorMsg}};
  };
}

function shopStatesSummary(data, onlyUnprocessed) {
  const { total, groupCounts, statusCounts, warnings } = data;
  return { shop:data.shop, total, groupCounts, statusCounts, warnings,
    orders:data.orders.filter(row=>!onlyUnprocessed || row.unprocessed).map(row=>({orderId:row.orderId, state:row.dxmStatus.label, groups:row.groups})) };
}
