import { packageStatus } from '../../lib/dxm.mjs';

const unfinishedGroups = ['待审核', '待处理'];
const groupOrder = [...unfinishedGroups, '仓库'];
export const stateDefinition = '没完成、未处理或没交运只统计待审核和待处理。运单号申请（自营仓库、海外仓库）归入仓库组，进入仓库即算完成。';
const sidebar = ['待审核','待处理','运单号申请','运单号申请-自营仓库','运单号申请-海外仓库','待打单','待打单-有货','待打单-缺货','待打单-有异常','已交运','已交运-发货失败','已交运-发货成功','已退款','已搁置','风控中','未付款','已完成'];
const rank = label => sidebar.includes(label) ? sidebar.indexOf(label) : sidebar.length;
function joined(values) { return [...new Set(values.filter(Boolean))].join(' / '); }

// 列表行在勾选前就要显示运单号申请状态；这里与 warehouse-tools 的 eligibility 保持同样的判定，
// 但仓库组可能同时出现自营/海外/申请中/失败多个包裹，所以按行汇总成「任一包裹可移」。
export function applyTrackNumStatusLabel(value) {
  const status = String(value ?? '');
  if (status === 'success') return '申请成功';
  if (status === 'applying') return '申请中';
  if (status === 'fail') return '申请失败';
  return status || '未知';
}

function warehousePackageBlocker(pkg) {
  if (String(pkg?.isVoided) === '1' || String(pkg?.isRemoved) === '1') return '包裹已作废或移除';
  const status = pkg?.dxmStatus || packageStatus(pkg);
  if (!/^\d+$/.test(String(pkg?.id ?? ''))) return '包裹 ID 无效';
  if (pkg.orderState !== 'processed') return `不在运单号申请状态（${status.label}）`;
  if (String(pkg.isOverseaWarehose) !== '0') return `非自营仓库（${status.label}）`;
  const apply = String(pkg.applyTrackNumStatus ?? '');
  if (apply === 'success') return '';
  if (apply === 'applying') return '运单号申请中';
  if (apply === 'fail') return `运单号申请失败${pkg.errorMsg ? `：${pkg.errorMsg}` : ''}`;
  return `运单号申请未成功（${applyTrackNumStatusLabel(apply)}）`;
}

function warehouseApplyInfo(packages) {
  const warehousePackages = packages.filter(p => (p.dxmStatus || packageStatus(p)).main === '运单号申请');
  const pool = warehousePackages.length ? warehousePackages : packages;
  const blockers = pool.map(warehousePackageBlocker);
  const movable = blockers.some(reason => !reason);
  return {
    applyTrackNumStatus: joined(pool.map(p => String(p.applyTrackNumStatus ?? ''))) || undefined,
    applyTrackNumStatusLabel: joined(pool.map(p => applyTrackNumStatusLabel(p.applyTrackNumStatus))),
    warehouseMovable: movable,
    warehouseBlocker: movable ? '' : blockers.find(Boolean) || '没有可移入待打单的包裹',
  };
}

export async function orderStates(etsyOrders, search, onlyUnprocessed, signal, { sidebarWarehouses = false } = {}) {
  const orders = [], counts = new Map();
  for (const { orderId, total, buyer } of etsyOrders) {
    signal?.throwIfAborted();
    let packages = [], lookupError = '';
    try { ({ packages } = await search(orderId)); }
    catch (err) { signal?.throwIfAborted(); lookupError = err.message || '查询失败'; }
    const found = packages.length > 0;
    const statuses = packages.map(p => p.dxmStatus || packageStatus(p));
    const labels = [...new Set(statuses.map(s => s.label))].sort((a,b) => rank(a)-rank(b));
    for (const label of labels) counts.set(label, (counts.get(label) || 0) + 1);
    const mainStatuses = new Set(statuses.map(s => s.main));
    const warehouse = sidebarWarehouses ? labels.some(label => ['运单号申请-自营仓库', '运单号申请-海外仓库'].includes(label)) : mainStatuses.has('运单号申请');
    const groups = groupOrder.filter(group => group === '仓库' ? warehouse : mainStatuses.has(group));
    const dxmStatus = { main: joined(statuses.map(s=>s.main)), sub: joined(statuses.map(s=>s.sub)), label: labels.join(' / ') || (lookupError ? '查询失败' : '未找到') };
    orders.push({orderId, etsyTotal:total || '', buyer:buyer?.name || '', found, dxmStatus, groups,
      dxmState:joined(packages.map(p=>p.orderState)), dxmStateCn:found ? dxmStatus.label : '',
      unprocessed:groups.some(group => unfinishedGroups.includes(group)), packageNumber:joined(packages.map(p=>p.packageNumber)),
      logistics:joined(packages.map(p=>p.agentProviderName)), errorMsg:joined(packages.map(p=>p.errorMsg)), lookupError,
      ...(warehouse ? warehouseApplyInfo(packages) : {})});
  }
  const priority = o => o.unprocessed ? 0 : o.found ? 2 : 1;
  orders.sort((a,b)=>priority(a)-priority(b));
  const errorCount = orders.filter(o=>o.lookupError).length;
  const totals = { definition:stateDefinition, total:orders.length, checked:orders.length-errorCount, unprocessedCount:orders.filter(o=>o.unprocessed).length,
    notFoundCount:orders.filter(o=>!o.found && !o.lookupError).length, errorCount };
  const groupCounts = groupOrder.map(label => ({ label, count:orders.filter(o => o.groups.includes(label)).length }));
  const statusCounts = [...counts].sort(([a],[b])=>rank(a)-rank(b)).map(([label,count])=>({label,count}));
  const summaryOrders = orders.filter(o => !onlyUnprocessed || o.unprocessed).map(o => {
    const groups = onlyUnprocessed ? o.groups.filter(group => unfinishedGroups.includes(group)) : o.groups;
    return { orderId:o.orderId, groups, state:onlyUnprocessed ? groups.join(' / ') : o.dxmStatus.label, hasError:Boolean(o.errorMsg || o.lookupError) };
  });
  return {
    data:{kind:'dxm-order-states', ...totals, groupCounts, statusCounts, orders},
    summary:{...totals, groupCounts:onlyUnprocessed ? groupCounts.filter(g => unfinishedGroups.includes(g.label)) : groupCounts,
      statusCounts:onlyUnprocessed ? statusCounts.filter(s => unfinishedGroups.includes(s.label)) : statusCounts, orders:summaryOrders},
  };
}
