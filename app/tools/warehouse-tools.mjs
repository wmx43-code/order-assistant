import { packageStatus } from '../../lib/dxm.mjs';
import { dedicatedPort } from '../../lib/dedicated-port.mjs';

// 仓库组「移入待打单」只走店小秘的单笔接口：页面行按钮也是这个调用
// （POST /api/package/moveAllocated.json，表单 {packageId}，返回 code == 0 即成功）。
// 批量接口依赖当前页勾选和库存分配方式，这里不用，逐包裹提交语义更明确。
const MOVE_ENDPOINT = '/api/package/moveAllocated.json';
const REHEARSAL_MESSAGE = '演练在最终确认前结束，禁止向店小秘提交';
const MAX_ORDERS = 100;
const cfg = { dxm: { get cdpPort() { return dedicatedPort; } } };

function orderIdsOf(value) {
  if (!Array.isArray(value) || !value.length) throw Error('请选择要移入待打单的订单');
  const ids = [...new Set(value)];
  if (ids.length > MAX_ORDERS) throw Error(`一次最多处理 ${MAX_ORDERS} 单`);
  for (const id of ids) if (typeof id !== 'string' || !/^\d{5,30}$/.test(id)) throw Error('请提供有效的 Etsy 订单号');
  return ids;
}

function isLive(pkg) {
  return String(pkg?.isVoided) !== '1' && String(pkg?.isRemoved) !== '1';
}

function applyStatusLabel(value) {
  if (value === 'success') return '申请成功';
  if (value === 'fail') return '申请失败';
  if (value === 'applying') return '申请中';
  return value || '未知';
}

// 返回无法移入待打单的原因；空字符串表示符合条件。
// 店小秘只在自营仓库、运单号申请成功的行上显示「移入待打单」按钮，
// 且按钮展示条件为 orderState === processed、isOverseaWarehose === 0、applyTrackNumStatus !== applying。
// 产品要求只移申请成功的订单，所以这里把 applyTrackNumStatus !== 'success' 也判为跳过。
export function warehouseMoveBlocker(pkg) {
  if (!pkg || !isLive(pkg)) return '包裹已作废或移除';
  const status = pkg.dxmStatus || packageStatus(pkg);
  if (!/^\d+$/.test(String(pkg.id ?? ''))) return '包裹 ID 无效';
  if (pkg.orderState !== 'processed') return `包裹不在运单号申请状态（${status.label}）`;
  if (String(pkg.isOverseaWarehose) !== '0') return `非自营仓库包裹（${status.label}）`;
  if (String(pkg.applyTrackNumStatus ?? '') !== 'success')
    return `运单号申请未成功（${applyStatusLabel(String(pkg.applyTrackNumStatus ?? ''))}）`;
  return '';
}

export function planWarehouseMove(detail) {
  const eligible = [], skipped = [];
  for (const pkg of detail?.packages || []) {
    const row = {
      orderId: String(pkg.orderId ?? detail?.orderId ?? ''),
      packageId: String(pkg.id ?? ''),
      packageNumber: String(pkg.packageNumber ?? ''),
    };
    const reason = warehouseMoveBlocker(pkg);
    if (reason) skipped.push({ ...row, reason });
    else eligible.push(row);
  }
  return { eligible, skipped };
}

// 与 lib/dxm-actions.mjs 的 submitPackageForm 相同的页面内提交约束：
// 只在已登录的店小秘标签页里、同源 fetch，非 2xx 或 code 非 0 都视为失败。
async function submitMoveAllocated(packageId) {
  if (process.env.ORDER_ACTION_REHEARSAL === '1') throw Error(REHEARSAL_MESSAGE);
  if (!/^\d+$/.test(String(packageId))) throw Error('包裹 ID 无效');
  const { dxmOrderPage, evaluateDxmPage } = await import('../../lib/dxm.mjs');
  const tab = await dxmOrderPage(cfg);
  async function submit(origin, endpoint, fields) {
    if (location.origin !== origin) throw Error('店小秘页面已切换');
    const response = await fetch(endpoint, {
      method: 'POST',
      body: new URLSearchParams(fields),
      mode: 'same-origin',
      redirect: 'error',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error(`店小秘返回 HTTP ${response.status}`);
    const result = await response.json();
    if (![0, '0'].includes(result?.code))
      throw Error(`店小秘未完成操作：${result?.msg || result?.message || result?.code}`);
    return true;
  }
  const fields = { packageId: String(packageId) };
  return evaluateDxmPage(
    tab,
    `(${submit})(${JSON.stringify(new URL(tab.url).origin)},${JSON.stringify(MOVE_ENDPOINT)},${JSON.stringify(fields)})`,
    19000,
  );
}

async function productionDeps(envId) {
  if (typeof envId !== 'string' || !envId.trim()) throw Error('请选择店铺');
  const [{ identifyOrderShop }, { readDxmOrderDetail }] = await Promise.all([
    import('./orders-tools.mjs'),
    import('../../lib/dxm-shop.mjs'),
  ]);
  const { shopName } = identifyOrderShop(envId);
  return {
    envId,
    readDetail: orderId => readDxmOrderDetail(cfg, shopName, orderId),
    movePackage: submitMoveAllocated,
  };
}

function groupReasons(rows) {
  const counts = new Map();
  for (const row of rows) counts.set(row.reason, (counts.get(row.reason) || 0) + 1);
  return [...counts].map(([reason, count]) => `${reason} ${count}`).join('、');
}

function resultMessage(result) {
  const lines = [];
  if (result.intercepted) {
    lines.push(
      `演练：已拦截，未提交。${result.requestedOrders} 单中计划移入待打单 ${result.planned.length} 个包裹。`,
    );
  } else if (result.dryRun) {
    lines.push(
      `演练（未向店小秘提交）：${result.requestedOrders} 单中计划移入待打单 ${result.planned.length} 个包裹。`,
    );
  } else {
    lines.push(
      `已移入待打单 ${result.moved.length} 个包裹（${result.movedOrders} 单）；回读确认 ${result.readBack.filter(row => row.confirmed).length}/${result.moved.length} 个。`,
    );
  }
  if (result.skipped.length) lines.push(`跳过 ${result.skipped.length} 个包裹：${groupReasons(result.skipped)}。`);
  for (const row of result.failed)
    lines.push(`失败 #${row.orderId}${row.packageId ? ` · 包裹 ${row.packageId}` : ''}：${row.error}`);
  for (const row of result.readBack.filter(row => !row.confirmed))
    lines.push(`回读未确认 #${row.orderId} · 包裹 ${row.packageId}：${row.after || row.error || '状态未更新'}`);
  return lines.join('\n');
}

// 勾选仓库组订单后调用。先在每个订单的实时详情里筛出「申请成功 + 自营仓库」的包裹，
// dryRun 时只返回计划；真实提交后逐单回读，确认包裹已进入待打单。
// deps 仅供测试注入：{ readDetail(orderId), movePackage(packageId), envId }。
export async function moveWarehouseOrders(options = {}, deps) {
  const orderIds = orderIdsOf(options.orderIds);
  const rehearsal = process.env.ORDER_ACTION_REHEARSAL === '1';
  const dryRun = options.dryRun === true || rehearsal;
  const reader = deps || (await productionDeps(options.envId));
  if (typeof reader.readDetail !== 'function') throw Error('仓库操作缺少店小秘读取接口');
  if (!dryRun && typeof reader.movePackage !== 'function') throw Error('仓库操作缺少店小秘提交接口');

  const moved = [], planned = [], skipped = [], failed = [];
  for (const orderId of orderIds) {
    options.signal?.throwIfAborted();
    let detail;
    try {
      detail = await reader.readDetail(orderId);
    } catch (error) {
      failed.push({ orderId, error: error?.message || String(error) });
      continue;
    }
    const plan = planWarehouseMove(detail);
    for (const row of plan.skipped) skipped.push({ orderId, ...row });
    for (const row of plan.eligible) {
      options.signal?.throwIfAborted();
      if (dryRun) {
        planned.push({ orderId, ...row });
        continue;
      }
      try {
        options.recordOrderWrite?.(orderId);
        await reader.movePackage(row.packageId);
        moved.push({ orderId, ...row });
      } catch (error) {
        failed.push({ orderId, ...row, error: error?.message || String(error) });
      }
    }
  }

  const readBack = [];
  if (!dryRun && moved.length) {
    const byOrder = new Map();
    for (const row of moved) {
      if (!byOrder.has(row.orderId)) byOrder.set(row.orderId, []);
      byOrder.get(row.orderId).push(row);
    }
    for (const [orderId, rows] of byOrder) {
      let detail;
      try {
        detail = await reader.readDetail(orderId);
      } catch (error) {
        for (const row of rows)
          readBack.push({ ...row, after: '', confirmed: false, error: error?.message || String(error) });
        continue;
      }
      for (const row of rows) {
        const pkg = (detail?.packages || []).find(item => String(item.id) === row.packageId);
        const after = pkg ? packageStatus(pkg) : null;
        readBack.push({
          ...row,
          after: after?.label || '未找到',
          confirmed: after?.main === '待打单',
        });
      }
    }
  }

  const result = {
    kind: 'warehouse-move',
    envId: reader.envId ?? options.envId ?? '',
    dryRun,
    requestedOrders: orderIds.length,
    moved,
    planned,
    skipped,
    failed,
    readBack,
    movedOrders: new Set(moved.map(row => row.orderId)).size,
    confirmed: !dryRun && moved.length > 0 && readBack.every(row => row.confirmed),
    rehearsal,
    intercepted: rehearsal,
  };
  result.message = resultMessage(result);
  return result;
}
