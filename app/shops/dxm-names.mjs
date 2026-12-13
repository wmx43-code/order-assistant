// 店小秘店铺目录（只读）：把 Etsy 店铺名映射到店小秘里给店铺起的显示名（带编号，如 SHOP01-Demo）。
// 数据来源是专用浏览器已登录的店小秘页面，调用页面自己的 /api/userIn.json（店铺目录），
// 只读店铺名，不读订单、不点按、不导航、不修改任何数据；不读取或保存 cookie / 登录信息。
// 店小秘不可用（Edge 没开、没登录、接口失败）时不抛给调用方当致命错误：调用方捕获后退回 Etsy 店铺名。
import { dxmOrderPage, evaluateDxmPage } from '../../lib/dxm.mjs';
import { dedicatedPort } from '../../lib/dedicated-port.mjs';

// 只用到端口和默认页地址；与 app/tools/order-actions.mjs 的专用浏览器一致。
export const DEFAULT_DXM_OPTIONS = Object.freeze({
  get cdpPort() { return dedicatedPort; },
  startUrl: 'https://www.dianxiaomi.com/web/order/paid',
});

// 在已登录的店小秘标签页里执行；只投影 Etsy 店铺的「店小秘名 + Etsy 名」。
async function readShopDirectory(pageOrigin) {
  if (location.origin !== pageOrigin) throw Error('店小秘标签页已切换');
  const response = await fetch('/api/userIn.json', {
    credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error(`店小秘店铺目录返回 HTTP ${response.status}`);
  const result = await response.json().catch(() => { throw Error('请在专用浏览器登录店小秘并打开订单页'); });
  if (![0, '0'].includes(result?.code) || !result.data?.shopMap || typeof result.data.shopMap !== 'object') {
    const detail = String(result?.msg || result?.message || '无错误说明').slice(0, 160);
    throw Error(`店小秘店铺目录返回 ${result?.code ?? '无状态码'}：${detail}`);
  }
  return Object.values(result.data.shopMap)
    .filter(shop => shop?.platform === 'etsy')
    .map(shop => ({
      dxmName: String(shop.name ?? '').trim(),
      etsyName: String(shop.merchantUserName ?? '').trim(),
    }))
    .filter(shop => shop.dxmName && shop.etsyName);
}

// 兼容传 {dxm:{...}} 的完整配置或只传 dxm 选项。
function dxmOptions(options = {}) {
  const dxm = options?.dxm && typeof options.dxm === 'object' ? options.dxm : options;
  return { ...DEFAULT_DXM_OPTIONS, ...(dxm || {}) };
}

// 读取店小秘店铺目录。返回 { shops: [{dxmName, etsyName}], byEtsyName: Map<小写 Etsy 名, 店小秘名> }。
// 失败时抛错（带中文原因），由调用方决定是否退回 Etsy 店铺名。
export async function readDxmShopNames(options = {}, deps = {}) {
  const openPage = deps.dxmOrderPage || dxmOrderPage;
  const evaluate = deps.evaluateDxmPage || evaluateDxmPage;
  const tab = await openPage({ dxm: dxmOptions(options) });
  const origin = new URL(tab.url).origin;
  const raw = await evaluate(tab, `(${readShopDirectory})(${JSON.stringify(origin)}).then(JSON.stringify)`);
  let shops;
  try { shops = JSON.parse(raw); } catch { throw Error('店小秘店铺目录格式无效'); }
  if (!Array.isArray(shops)) throw Error('店小秘店铺目录格式无效');
  const byEtsyName = new Map();
  for (const shop of shops) {
    const key = shop.etsyName.toLowerCase();
    // 同一 Etsy 店在店小秘目录里通常只有一条；重复时保留第一条，与 DXM 查询「精确匹配唯一店铺」的约束一致。
    if (!byEtsyName.has(key)) byEtsyName.set(key, shop.dxmName);
  }
  return { shops, byEtsyName };
}

// 在检测/导入结果里按 Etsy 店铺名补 displayName；找不到时返回 null，由调用方退回 Etsy 名。
export function dxmDisplayName(byEtsyName, etsyName) {
  if (!byEtsyName || typeof etsyName !== 'string' || !etsyName.trim()) return null;
  return byEtsyName.get(etsyName.trim().toLowerCase()) || null;
}
