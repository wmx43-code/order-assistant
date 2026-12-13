// 美术设计方案 Canva 效果图生成模块：
// 严格复用现有 Canva 后台流程（lib/canva-editor.mjs、lib/browser.mjs），只调用、不改共享模块。
// 硬边界：
// 1) 专用 Edge 未打开时直接提示「请先打开专用浏览器」，不自动启动、不前置窗口、不抢鼠标。
// 2) 准备阶段只读查样例与预览，绝不新建/修改/删除任何 Canva 设计。
// 3) 必须经用户显式确认（confirm === true）后才调用 createCanvaProof 贴字导出，绝不删除任何 Canva 设计。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { browserStatus as defaultBrowserStatus } from './browser.mjs';
import { canvaVerificationError } from './canva-verification.mjs';
import { dedicatedPort as DEFAULT_CDP_PORT } from './dedicated-port.mjs';
import {
  canvaPageIndex as defaultCanvaPageIndex,
  canvaProjects as defaultCanvaProjects,
  createCanvaProof as defaultCreateCanvaProof,
  previewCanvaExample as defaultPreviewCanvaExample,
  resolveCanvaOptions as defaultResolveCanvaOptions,
  reviewedExample as defaultReviewedExample,
  reviewedProductExample as defaultReviewedProductExample,
} from './canva-editor.mjs';
import { copySelection, pasteSelection } from './canva-layout.mjs';
import { cdpPages, createBackgroundPage, evalResult, withCdp } from './cdp.mjs';
import { dxmOrderPage, evaluateDxmPage } from './dxm.mjs';
import { pageKey } from './page-url.mjs';
import { canvaWriteExpression } from './canva-write-target.mjs';

export const CANVA_HOST = 'www.canva.com';
export { DEFAULT_CDP_PORT };
export const BROWSER_NOT_OPEN_MESSAGE = '请先打开专用浏览器';
export const CANVA_LOGIN_REQUIRED_MESSAGE = '请在专用浏览器里登录 Canva 后再试';

// 公开版不内置任何私有店铺的 Canva 设计映射，由各店铺通过店铺设置与本地清单配置。
export const BUILTIN_CANVA_SKU_EXAMPLES = Object.freeze([]);
const SKU_FAMILY_HINTS = [
  { prefix: 'TKCOOK', templateHints: ['kitchen', 'cook'], keywords: ['kitchen', 'pizza', 'grater', 'opener', 'scoop'] },
  { prefix: 'TKCACOOK', templateHints: ['cake'], keywords: ['cake', 'server', 'pie'] },
  { prefix: 'TKGSBBQ', templateHints: ['bbq'], keywords: ['bbq', 'grill'] },
];

const SKU_MAP_VERSION = 1;
const IMAGE_FETCH_MAX_BYTES = 4 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 10_000;
const TRUSTED_IMAGE_HOSTS = [
  /^i\.etsystatic\.com$/i,
  /^(?:media|media-public|document-export)\.canva\.com$/i,
  /^productimage\.dianxiaomi\.com$/i,
  /^productimage-[\w-]+\.pic[\w-]*\.myqcloud\.com$/i,
  /^[\w-]+\.etsystatic\.com$/i,
  /^(?:m\.media-amazon\.com|images-na\.ssl-images-amazon\.com)$/i,
];

const PRODUCT_GENERIC_WORDS = new Set([
  'gift', 'gifts', 'custom', 'customized', 'personalized', 'personalised', 'handmade',
  'engraved', 'wedding', 'anniversary', 'birthday', 'christmas', 'mothers', 'fathers',
  'housewarming', 'decor', 'decoration', 'vintage', 'rustic', 'modern', 'minimalist',
  'unique', 'special', 'set', 'pack', 'kit', 'piece', 'pieces', 'pcs', 'single',
  'small', 'medium', 'large', 'black', 'white', 'brown', 'wood', 'wooden', 'bamboo',
  'handle', 'handles', 'stainless', 'steel', 'metal', 'acacia', 'walnut', 'best',
  'seller', 'bestseller', 'home', 'kitchen', 'party', 'favor', 'favors', 'idea',
  'ideas', 'present', 'for', 'him', 'her', 'mom', 'dad', 'and', 'with', 'the', 'from',
  'bulk', 'lover', 'tool', 'tools', 'utensil', 'utensils', 'new', 'first', 'night',
  '定制', '刻字', '礼物', '礼品', '套装', '组合', '创意', '手工', '现货', '包邮',
  '新款', '木柄', '竹柄', '手柄', '不锈钢', '厨房', '厨具', '新婚', '新家', '家庭',
]);

export function createMockupIo(overrides = {}) {
  const mockedBrowser = typeof overrides.browserStatus === 'function';
  const mockedProjects = typeof overrides.canvaProjects === 'function';
  return {
    browserStatus: defaultBrowserStatus,
    canvaProjects: defaultCanvaProjects,
    canvaCatalog: mockedProjects
      ? async (signal, query) => {
          const list = await overrides.canvaProjects(signal, query);
          return {
            designs: (Array.isArray(list) ? list : []).map(item => {
              const url = canonicalCanvaEditUrl(item?.url) || String(item?.url || '').trim();
              const designId = extractCanvaDesignId(url) || String(item?.designId || '').trim();
              return {
                designId,
                name: String(item?.name || item?.label || '').trim(),
                label: String(item?.label || item?.name || '').trim(),
                url,
                thumbnailUrl: item?.thumbnailUrl || item?.img || null,
                thumbnailDataUrl: item?.thumbnailDataUrl || null,
                source: item?.source || 'canva-projects',
              };
            }).filter(d => d.name && d.url),
            searchedOrderIds: [],
          };
        }
      : defaultCanvaCatalog,
    dxmOrdersForSku: mockedBrowser ? async () => null : defaultDxmOrdersForSku,
    fetchImageDataUrl: mockedBrowser
      ? async (url) => (validImageDataUrl(url) ? String(url).trim() : null)
      : defaultFetchImageDataUrl,
    compareImages: null,
    canvaPageIndex: defaultCanvaPageIndex,
    previewCanvaExample: defaultPreviewCanvaExample,
    resolveCanvaOptions: defaultResolveCanvaOptions,
    reviewedProductExample: defaultReviewedProductExample,
    reviewedExample: defaultReviewedExample,
    createCanvaProof: defaultCreateCanvaProof,
    createCanvaMockupFromDesign: mockedBrowser && typeof overrides.createCanvaProof === 'function'
      ? async (sourceDesign, canvaItem, designName, signal, adjustment, prior, itemCount, index) =>
          overrides.createCanvaProof(sourceDesign, canvaItem, designName, signal, adjustment, prior, itemCount, index)
      : defaultCreateCanvaMockupFromDesign,
    ...overrides,
  };
}

export function cleanSkuCode(raw) {
  return String(raw ?? '')
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/[\s,;，；]+/)[0]
    ?.trim() || '';
}

export function normalizeSkuKey(raw) {
  return cleanSkuCode(raw).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function safeFileSlug(text, fallback = 'mockup') {
  const cleaned = String(text ?? '')
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

function parseExplicitSkuList(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(/[/,，、\n;；]+/);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const code = cleanSkuCode(item);
    const key = normalizeSkuKey(code);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(code);
    }
  }
  return out;
}

// 从设计方案中提取目标仓库 SKU（支持单品 SKU 及如 TKCOOK-PC / TKCOOK-G / TKCOOK-O 的多件组合）。
export function extractDesignSkus(plan, explicitSkus = null) {
  const explicit = parseExplicitSkuList(explicitSkus);
  if (explicit.length) return explicit;

  const own = plan?.ownProduct || {};
  const baseCodes = parseExplicitSkuList([
    ...(Array.isArray(own.warehouseCodes) ? own.warehouseCodes : []),
    own.primaryCode,
    own.warehouseSku,
  ].filter(Boolean));

  const narrative = [
    plan?.title,
    plan?.positioning,
    plan?.visualSpec?.layout,
    plan?.visualSpec?.motif,
    plan?.visualSpec?.personalization,
    plan?.notes,
  ].filter(Boolean).join('\n');

  const subMatches = [];
  const seenSub = new Set();
  for (const base of baseCodes) {
    if (!/^[A-Za-z][A-Za-z0-9]{2,}$/.test(base)) continue;
    const re = new RegExp(`\\b(${escapeRegExp(base)}-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)\\b`, 'gi');
    let m;
    while ((m = re.exec(narrative))) {
      const code = m[1].toUpperCase();
      const key = normalizeSkuKey(code);
      if (key && !seenSub.has(key)) {
        seenSub.add(key);
        subMatches.push(code);
      }
    }
  }

  if (subMatches.length) return subMatches;
  return baseCodes;
}

// 从设计方案中提取刻字示例文字、字体建议、图案建议。
export function extractDesignMockupSpec(plan, overrides = {}) {
  const explicitText = String(overrides?.engravingText ?? overrides?.text ?? '').trim();
  const v = plan?.visualSpec || {};
  const sources = [
    v.personalization,
    v.layout,
    plan?.notes,
    plan?.positioning,
    plan?.copywriting?.titleEn,
  ].filter(Boolean);

  let inferredText = '';
  if (!explicitText) {
    for (const src of sources) {
      const text = String(src);
      const patterns = [
        /(?:示例(?:名|文字|姓氏|刻字)?|刻字示例|sample(?:\s+name|\s+text)?)\s*(?:为|是|:|：)?\s*[「『"'`]?([A-Za-z][A-Za-z0-9 '&.\-]{1,24}?)[」』"'`]?(?=[\s，。,.;；、)）]|$)/i,
        /用\s+([A-Z][A-Za-z0-9 '&.\-]{1,20})\s+(?:和|与|做|进行|测试|作为)/,
        /[「『"]([A-Z][A-Z0-9 '&.\-]{1,20})[」』"]/,
      ];
      for (const pattern of patterns) {
        const match = pattern.exec(text);
        const candidate = match?.[1]?.trim();
        if (candidate && !/^(?:TK[A-Z0-9-]+|GRATE|SLICE|SIP|SKU|PNG|JPG|PDF|CM|MM)$/i.test(candidate)) {
          inferredText = candidate;
          break;
        }
      }
      if (inferredText) break;
    }
  }

  const engravingText = explicitText || inferredText || 'SAMPLE';
  return {
    engravingText,
    textSource: explicitText ? 'override' : (inferredText ? 'plan' : 'fallback'),
    fontHint: String(overrides?.fontHint ?? v.typography ?? '').trim(),
    motifHint: String(overrides?.motifHint ?? v.motif ?? '').trim(),
    layoutHint: String(v.layout || '').trim(),
    personalizationHint: String(v.personalization || '').trim(),
    styleHint: String(v.style || '').trim(),
  };
}

// 只读检查专用浏览器（店小秘 Edge）是否打开及 Canva 登录状态；不启动、不前置窗口。
export async function ensureDedicatedBrowserReady({ cdpPort = DEFAULT_CDP_PORT, io = createMockupIo() } = {}) {
  const status = await io.browserStatus({ dxm: { cdpPort } });
  if (!status?.edge?.running) {
    const err = new Error(BROWSER_NOT_OPEN_MESSAGE);
    err.code = 'BROWSER_NOT_OPEN';
    throw err;
  }
  if (status.canva?.verificationRequired) throw canvaVerificationError();
  if (status.canva?.loggedIn === false) {
    const err = new Error(CANVA_LOGIN_REQUIRED_MESSAGE);
    err.code = 'CANVA_LOGIN_REQUIRED';
    throw err;
  }
  return status;
}

// 读取应用已保存的雕刻类 Canva 样例映射（userData/canva-matches/*.json）。
export function loadSavedCanvaMatches(matchesDir) {
  if (!matchesDir || !fs.existsSync(matchesDir)) return [];
  const entries = [];
  let files = [];
  try {
    files = fs.readdirSync(matchesDir).filter(name => /\.json$/i.test(name));
  } catch {
    return [];
  }
  for (const name of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(matchesDir, name), 'utf8'));
      if (
        !raw ||
        typeof raw.sku !== 'string' ||
        typeof raw.template !== 'string' ||
        !/^[\w-]+$/.test(String(raw.designId || '')) ||
        !Array.isArray(raw.pages) ||
        raw.pages.length !== 3 ||
        !raw.pages.every(n => Number.isSafeInteger(n) && n > 0)
      ) {
        continue;
      }
      const listingId = name.match(/^(\d+)-/)?.[1] || raw.listingId || '';
      entries.push({
        sku: raw.sku,
        listingId,
        template: raw.template,
        designId: raw.designId,
        templateUrl: `https://${CANVA_HOST}/design/${raw.designId}/edit`,
        examplePage: raw.pages[0],
        fontPage: raw.pages[1],
        designPage: raw.pages[2],
        pieces: Number.isSafeInteger(raw.pieces) && raw.pieces > 0 ? raw.pieces : 1,
        canvaFont: Number.isSafeInteger(raw.canvaFont) && raw.canvaFont > 0 ? raw.canvaFont : 1,
        canvaDesign: Number.isSafeInteger(raw.canvaDesign) && raw.canvaDesign > 0 ? raw.canvaDesign : 1,
        font: typeof raw.font === 'string' ? raw.font : '',
        design: typeof raw.design === 'string' ? raw.design : '',
        galleryHash: typeof raw.gallery === 'string' ? raw.gallery : '',
        source: 'canva-matches',
      });
    } catch {
      // 忽略损坏的单个映射文件
    }
  }
  return entries;
}

export function extractCanvaDesignId(url) {
  if (typeof url !== 'string' || !url.trim()) return '';
  const key = pageKey(url.trim());
  if (key?.startsWith('canva:edit:')) return key.split(':')[2] || '';
  return '';
}

export function canonicalCanvaEditUrl(url) {
  const id = extractCanvaDesignId(url);
  return id ? `https://${CANVA_HOST}/design/${id}/edit` : '';
}

function validCanvaEditUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return '';
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:' || parsed.hostname !== CANVA_HOST) return '';
    return pageKey(parsed.href)?.startsWith('canva:edit:') ? parsed.href : '';
  } catch {
    return '';
  }
}

function validImageDataUrl(value) {
  return typeof value === 'string' && /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(value.trim());
}

export function upgradeEtsyImageUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (/^i\.etsystatic\.com$/i.test(parsed.hostname)) {
      return raw.replace(/\/il_(?:75x75|100x100|170x135)\./i, '/il_300x300.');
    }
    if (/^(?:m\.media-amazon\.com|images-na\.ssl-images-amazon\.com)$/i.test(parsed.hostname)) {
      return raw.replace(/\._S[LXY]\d+_?(?=\.(?:jpg|jpeg|png|webp)$)/i, '._SL500_');
    }
    return raw;
  } catch {
    return raw;
  }
}

function isTrustedImageUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'https:') return false;
    return TRUSTED_IMAGE_HOSTS.some(re => re.test(parsed.hostname));
  } catch {
    return false;
  }
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function cleanCanvaCardTitle(raw) {
  let text = String(raw || '').split('\n')[0].trim();
  const zh = /^打开名为\s*(.+?)\s*的设计$/.exec(text);
  if (zh) text = zh[1].trim();
  const en = /^open design named\s+(.+)$/i.exec(text);
  if (en) text = en[1].trim();
  return text;
}

function isValidOrderId(value) {
  const s = String(value || '').trim();
  return /^\d{5,20}$/.test(s) || /^\d{3}-\d{7}-\d{7}$/.test(s);
}

function isOrderNumberTitle(name) {
  const cleaned = cleanCanvaCardTitle(name);
  return /^\d{5,}(?:[-_\s]\d+)?$/.test(cleaned) || /^\d{3}-\d{7}-\d{7}(?:[-_\s]\d+)?$/.test(cleaned);
}

function extractLeadingOrderId(name) {
  const cleaned = cleanCanvaCardTitle(name);
  const amz = cleaned.match(/^(\d{3}-\d{7}-\d{7})(?:$|[^0-9])/);
  if (amz) return amz[1];
  const m = cleaned.match(/^(\d{5,20})(?:$|[^0-9])/);
  return m ? m[1] : '';
}

function sortOrderIdsDesc(orderIds) {
  return [...new Set((orderIds || []).map(id => String(id || '').trim()).filter(isValidOrderId))]
    .sort((a, b) => {
      const aNum = /^\d+$/.test(a);
      const bNum = /^\d+$/.test(b);
      if (aNum && bNum) {
        if (a.length !== b.length) return b.length - a.length;
        return b.localeCompare(a);
      }
      if (aNum !== bNum) return aNum ? -1 : 1;
      return b.localeCompare(a);
    });
}

// 读取美术模块记住的 SKU → Canva 设计对应关系（确认后保存，下次直接用）。
export function loadRememberedSkuMatches(skuMapPath) {
  if (!skuMapPath || !fs.existsSync(skuMapPath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(skuMapPath, 'utf8'));
    const map = raw?.mappings && typeof raw.mappings === 'object' ? raw.mappings : {};
    const out = [];
    for (const entry of Object.values(map)) {
      if (!entry || typeof entry !== 'object') continue;
      const sku = cleanSkuCode(entry.sku);
      const url = canonicalCanvaEditUrl(entry.templateUrl || entry.url);
      const designId = extractCanvaDesignId(url) || String(entry.designId || '').trim();
      const template = String(entry.template || entry.name || '').trim();
      if (!sku || !url || !designId || !template) continue;
      out.push({
        sku,
        designId,
        template,
        templateUrl: url,
        kind: entry.kind === 'template' ? 'template' : 'order-design',
        examplePage: positiveInt(entry.examplePage) || 1,
        fontPage: positiveInt(entry.fontPage) || null,
        designPage: positiveInt(entry.designPage) || null,
        pieces: positiveInt(entry.pieces) || 1,
        canvaFont: positiveInt(entry.canvaFont) || 1,
        canvaDesign: positiveInt(entry.canvaDesign) || 1,
        font: typeof entry.font === 'string' ? entry.font : '',
        design: typeof entry.design === 'string' ? entry.design : '',
        sourceOrderId: typeof entry.sourceOrderId === 'string' ? entry.sourceOrderId : null,
        visualScore: Number.isFinite(Number(entry.visualScore)) ? Number(entry.visualScore) : null,
        thumbnailUrl: typeof entry.thumbnailUrl === 'string' && isTrustedImageUrl(entry.thumbnailUrl) ? entry.thumbnailUrl : null,
        confirmedAt: typeof entry.confirmedAt === 'string' ? entry.confirmedAt : null,
        source: 'remembered-sku-match',
      });
    }
    return out;
  } catch {
    return [];
  }
}

// 记住用户确认后的 SKU → Canva 设计对应关系，原子写盘。
export function saveRememberedSkuMatch(skuMapPath, entry, { now = () => new Date() } = {}) {
  if (!skuMapPath || !entry) return null;
  const sku = cleanSkuCode(entry.sku);
  const key = normalizeSkuKey(sku);
  const url = canonicalCanvaEditUrl(entry.templateUrl || entry.url);
  const designId = extractCanvaDesignId(url) || String(entry.designId || '').trim();
  const template = String(entry.template || entry.name || '').trim();
  if (!key || !url || !designId || !template) return null;

  let existing = {};
  if (fs.existsSync(skuMapPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(skuMapPath, 'utf8'));
      if (parsed?.mappings && typeof parsed.mappings === 'object') existing = parsed.mappings;
    } catch {
      existing = {};
    }
  }
  const confirmedAt = (typeof now === 'function' ? now() : new Date()).toISOString();
  const kind = entry.kind === 'template' || (positiveInt(entry.fontPage) && positiveInt(entry.designPage))
    ? 'template'
    : 'order-design';
  const saved = {
    sku,
    designId,
    template,
    templateUrl: url,
    kind,
    examplePage: positiveInt(entry.examplePage) || 1,
    fontPage: positiveInt(entry.fontPage) || null,
    designPage: positiveInt(entry.designPage) || null,
    pieces: positiveInt(entry.pieces) || 1,
    canvaFont: positiveInt(entry.canvaFont) || 1,
    canvaDesign: positiveInt(entry.canvaDesign) || 1,
    font: typeof entry.font === 'string' ? entry.font : '',
    design: typeof entry.design === 'string' ? entry.design : '',
    sourceOrderId: entry.sourceOrderId || entry.matchedOrderId || null,
    visualScore: Number.isFinite(Number(entry.visualScore)) ? Number(entry.visualScore) : null,
    thumbnailUrl: typeof entry.thumbnailUrl === 'string' && isTrustedImageUrl(entry.thumbnailUrl) ? entry.thumbnailUrl : null,
    confirmedAt,
  };
  const next = {
    version: SKU_MAP_VERSION,
    updatedAt: confirmedAt,
    mappings: { ...existing, [key]: saved },
  };
  writeFileAtomic(skuMapPath, Buffer.from(JSON.stringify(next, null, 2), 'utf8'));
  return saved;
}

// 清除单个 SKU 的记忆对应关系（用于用户重新挑选对应设计）。
export function forgetRememberedSkuMatch(skuMapPath, sku, { now = () => new Date() } = {}) {
  const key = normalizeSkuKey(sku);
  if (!skuMapPath || !key || !fs.existsSync(skuMapPath)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(skuMapPath, 'utf8'));
    const mappings = parsed?.mappings && typeof parsed.mappings === 'object' ? { ...parsed.mappings } : {};
    if (!(key in mappings)) return false;
    delete mappings[key];
    const updatedAt = (typeof now === 'function' ? now() : new Date()).toISOString();
    writeFileAtomic(skuMapPath, Buffer.from(JSON.stringify({
      version: SKU_MAP_VERSION,
      updatedAt,
      mappings,
    }, null, 2), 'utf8'));
    return true;
  } catch {
    return false;
  }
}

export function extractDistinctiveProductTokens(text) {
  const tokens = String(text || '')
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^a-z0-9一-鿿]+/u)
    .map(t => t.trim())
    .filter(t => t.length >= 2 && !/^\d+$/.test(t) && !PRODUCT_GENERIC_WORDS.has(t));
  return [...new Set(tokens)];
}

function extractPlanSubSkus(plan, cleanSku) {
  const codes = new Set();
  if (cleanSku) codes.add(cleanSku);
  for (const c of plan?.ownProduct?.warehouseCodes || []) {
    const cleaned = cleanSkuCode(c);
    if (cleaned) codes.add(cleaned);
  }
  // 从产品表参数字段（如订单信息属性参数）中提取形如 TKLYPCER-B / TKLYPCER-R 的子 SKU
  const baseKey = normalizeSkuKey(cleanSku);
  const specsText = Object.values(plan?.ownProduct?.specs || {}).filter(v => typeof v === 'string').join('\n');
  if (baseKey && specsText) {
    const matches = specsText.match(/\b[A-Za-z][A-Za-z0-9]{2,}-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?\b/g) || [];
    for (const m of matches) {
      if (normalizeSkuKey(m).startsWith(baseKey)) codes.add(m.toUpperCase());
    }
  }
  return [...codes];
}

function skuMatchesAny(candidateSku, targetSkus) {
  const candKey = normalizeSkuKey(candidateSku);
  if (!candKey) return false;
  const candClean = cleanSkuCode(candidateSku).toUpperCase();
  for (const target of targetSkus) {
    const tKey = normalizeSkuKey(target);
    const tClean = cleanSkuCode(target).toUpperCase();
    if (!tKey) continue;
    if (candKey === tKey) return true;
    if (candClean.startsWith(`${tClean}-`) || tClean.startsWith(`${candClean}-`)) return true;
  }
  return false;
}

function titleMatchesProductTokens(candidateTitle, productTokens) {
  if (!productTokens.length || !candidateTitle) return 0;
  const lower = String(candidateTitle).toLowerCase();
  const hits = productTokens.filter(tok => lower.includes(tok));
  if (!hits.length) return 0;
  if (productTokens.length === 1) return hits.length === 1 ? 1 : 0;
  return hits.length >= 2 ? hits.length : 0;
}

function extractListingIdFromUrl(url) {
  const m = String(url || '').match(/etsy\.com\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)/i);
  return m ? m[1] : '';
}

// 步骤 1 & 2（本地缓存部分）：从本店订单缓存与商品图册缓存提取自家商品图和历史订单号。
export function collectOwnShopOrderEvidence(sku, {
  plan = null,
  cachedShop = null,
  listingGalleries = [],
} = {}) {
  const cleanSku = cleanSkuCode(sku);
  const subSkus = extractPlanSubSkus(plan, cleanSku);
  const salesName = String(plan?.ownProduct?.salesName || '').split(/\r?\n/)[0].trim();
  const productTokens = extractDistinctiveProductTokens(salesName || plan?.title || '');

  const exactMatches = [];
  const titleMatches = [];
  const orders = Array.isArray(cachedShop?.orders) ? cachedShop.orders : [];

  for (const order of orders) {
    const orderId = String(order?.orderId || order?.id || '').trim();
    for (const item of order?.items || []) {
      const itemSku = cleanSkuCode(item?.sku);
      const itemTitle = String(item?.title || '').trim();
      const imageUrl = String(item?.image || item?.imageUrl || item?.thumbnail || '').trim();
      const listingId = String(item?.listingId || extractListingIdFromUrl(item?.url || item?.productUrl) || '').trim();
      if (skuMatchesAny(itemSku, subSkus)) {
        exactMatches.push({ orderId, sku: itemSku, title: itemTitle, imageUrl, listingId });
      } else if (productTokens.length && titleMatchesProductTokens(itemTitle, productTokens) > 0) {
        titleMatches.push({
          orderId,
          sku: itemSku,
          title: itemTitle,
          imageUrl,
          listingId,
          score: titleMatchesProductTokens(itemTitle, productTokens),
        });
      }
    }
  }

  titleMatches.sort((a, b) => b.score - a.score);
  const chosen = exactMatches.length ? exactMatches : titleMatches;
  const matchType = exactMatches.length ? 'exact-sku' : (titleMatches.length ? 'shop-title' : 'none');

  const orderIds = [];
  const seenOrder = new Set();
  const listingIds = [];
  const seenListing = new Set();
  const matchedShopSkus = [];
  const seenShopSku = new Set();
  let ownProductImage = null;

  for (const m of chosen) {
    if (m.orderId && /^\d{5,}$/.test(m.orderId) && !seenOrder.has(m.orderId)) {
      seenOrder.add(m.orderId);
      orderIds.push(m.orderId);
    }
    if (m.listingId && !seenListing.has(m.listingId)) {
      seenListing.add(m.listingId);
      listingIds.push(m.listingId);
    }
    if (m.sku && !seenShopSku.has(normalizeSkuKey(m.sku))) {
      seenShopSku.add(normalizeSkuKey(m.sku));
      matchedShopSkus.push(m.sku);
    }
    if (!ownProductImage && m.imageUrl) {
      ownProductImage = {
        url: m.imageUrl,
        upgradeUrl: upgradeEtsyImageUrl(m.imageUrl),
        dataUrl: validImageDataUrl(m.imageUrl) ? m.imageUrl : null,
        source: matchType === 'exact-sku' ? 'etsy-order-cache' : 'etsy-order-cache-title',
        sku: m.sku || cleanSku,
        title: m.title || salesName,
        listingId: m.listingId || null,
      };
    }
  }

  // 检查本地 listing-galleries 缓存：若命中 listingId 或标题，优先补充更高清的主图。
  const galleries = Array.isArray(listingGalleries) ? listingGalleries : [];
  let matchedGallery = galleries.find(g => g?.listingId && seenListing.has(String(g.listingId)));
  if (!matchedGallery && productTokens.length) {
    matchedGallery = galleries.find(g => titleMatchesProductTokens(g?.title, productTokens) > 0);
  }
  if (matchedGallery) {
    const gId = String(matchedGallery.listingId || '');
    if (gId && !seenListing.has(gId)) listingIds.push(gId);
    const firstImgUrl = matchedGallery.images?.[0]?.url || '';
    if (!ownProductImage) {
      ownProductImage = {
        url: firstImgUrl,
        upgradeUrl: upgradeEtsyImageUrl(firstImgUrl),
        dataUrl: validImageDataUrl(matchedGallery.dataUrl) ? matchedGallery.dataUrl : null,
        source: 'listing-gallery-cache',
        sku: matchedShopSkus[0] || cleanSku,
        title: matchedGallery.title || salesName,
        listingId: gId || null,
      };
    } else if (!ownProductImage.dataUrl && !ownProductImage.url && validImageDataUrl(matchedGallery.dataUrl)) {
      ownProductImage.dataUrl = matchedGallery.dataUrl;
    }
  }

  return {
    matchType,
    subSkus,
    productTokens,
    matchedShopSkus,
    orderIds: sortOrderIdsDesc(orderIds),
    listingIds,
    ownProductImage,
  };
}

// 安全拉取可信来源商品图或 Canva 缩略图为 data URL（不读 cookie，不访问非白名单域名）。
export async function defaultFetchImageDataUrl(url, { upgradeUrl = '', signal } = {}) {
  const candidates = [...new Set([upgradeUrl, url].map(s => String(s || '').trim()).filter(Boolean))];
  for (const target of candidates) {
    if (validImageDataUrl(target)) return target;
    if (!isTrustedImageUrl(target)) continue;
    try {
      const timeoutSig = AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      const res = await fetch(target, { credentials: 'omit', redirect: 'error', signal: combined });
      if (!res.ok) continue;
      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > IMAGE_FETCH_MAX_BYTES) continue;
      const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      const isWebp = buf.length >= 12
        && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
        && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
      const mime = isPng
        ? 'image/png'
        : (isJpg
          ? 'image/jpeg'
          : (isWebp
            ? 'image/webp'
            : (contentType.includes('png')
              ? 'image/png'
              : (contentType.includes('webp')
                ? 'image/webp'
                : (contentType.includes('jpeg') || contentType.includes('jpg') ? 'image/jpeg' : '')))));
      if (!mime) continue;
      return `data:${mime};base64,${buf.toString('base64')}`;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return null;
}

// 步骤 1 & 2（店小秘只读部分）：仅在专用 Edge 已登录店小秘标签页后台同源只读查询（含 120 天内 + 已交运/历史订单）。
// 不读 cookie、不切前台、不写入任何店小秘接口。
export async function defaultDxmOrdersForSku({
  sku,
  subSkus = [],
  productTokens = [],
  shopName = '',
  displayName = '',
  cdpPort = DEFAULT_CDP_PORT,
  signal,
} = {}) {
  signal?.throwIfAborted();
  let tab;
  try {
    tab = await dxmOrderPage({ dxm: { cdpPort } });
  } catch {
    return null;
  }
  const origin = new URL(tab.url).origin;
  const targets = [...new Set([cleanSkuCode(sku), ...subSkus.map(cleanSkuCode)].filter(Boolean))];
  const tokens = Array.isArray(productTokens) ? productTokens.filter(Boolean) : [];
  const expr = `(async (origin, shopName, displayName, targets, tokens) => {
    if (location.origin !== origin) throw new Error('店小秘标签页已切换');
    const normSku = s => String(s || '').replace(/[（(][^）)]*[）)]/g, ' ').trim().split(/[\\s,;，；]+/)[0]?.toUpperCase().replace(/[^A-Z0-9]/g, '') || '';
    const cleanSku = s => String(s || '').replace(/[（(][^）)]*[）)]/g, ' ').trim().split(/[\\s,;，；]+/)[0]?.toUpperCase() || '';
    const targetPairs = targets.map(t => ({ key: normSku(t), clean: cleanSku(t) })).filter(x => x.key);
    const skuHit = raw => {
      const k = normSku(raw), c = cleanSku(raw);
      if (!k) return false;
      return targetPairs.some(t =>
        k === t.key
        || c.startsWith(t.clean + '-')
        || c.startsWith(t.clean + '_')
        || t.clean.startsWith(c + '-')
        || t.clean.startsWith(c + '_'),
      );
    };
    const titleHit = title => {
      if (!tokens.length || !title) return 0;
      const lower = String(title).toLowerCase();
      const hits = tokens.filter(tok => lower.includes(tok));
      return tokens.length === 1 ? (hits.length === 1 ? 1 : 0) : (hits.length >= 2 ? hits.length : 0);
    };

    const userRes = await fetch('/api/userIn.json', { credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(12000) });
    if (!userRes.ok) throw new Error('店小秘店铺目录返回 HTTP ' + userRes.status);
    const userJson = await userRes.json();
    const shops = Object.values(userJson?.data?.shopMap || {}).filter(s => s.platform === 'etsy');
    const wantedShop = String(shopName || '').trim().toLowerCase();
    const wantedDisp = String(displayName || '').trim().toLowerCase();
    const shop = shops.find(s => wantedShop && String(s.merchantUserName || '').trim().toLowerCase() === wantedShop)
      || shops.find(s => wantedDisp && String(s.name || '').trim().toLowerCase() === wantedDisp)
      || null;
    const shopId = shop ? String(shop.idStr || shop.id || '') : '';

    const exact = [];
    const byTitle = [];
    const seenPkg = new Set();
    let scannedPackages = 0;

    const queryDefs = [
      { label: '120天内订单', maxPages: 4, extra: {} },
      { label: '已发货订单', maxPages: 3, extra: { state: 'shipped', commitPlatform: 'success' } },
      { label: '历史订单', maxPages: 2, extra: { history: 'all' } },
    ];
    const fetchPage = async (q, pageNo, overrideShopId = shopId) => {
      const params = {
        pageNo: String(pageNo), pageSize: '100', state: '', isVoided: '-1', isRemoved: '-1',
        isOversea: '-1', isFree: '-1', isBatch: '-1',
        ...(overrideShopId ? { shopId: overrideShopId } : {}),
        ...(q.useDefaultSort ? {} : { orderField: 'order_create_time' }),
        ...q.extra,
      };
      const body = new URLSearchParams(params);
      const r = await fetch('/api/package/list.json', { method: 'POST', body, credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      if (![0, '0'].includes(j?.code)) return null;
      return j?.data?.page || null;
    };
    const isOrderId = oid => /^\\d{5,20}$/.test(oid) || /^\\d{3}-\\d{7}-\\d{7}$/.test(oid);
    const ingestList = (list, label, exactOnly = false) => {
      for (const pkg of list) {
        const pid = String(pkg.id || '');
        if (pid && seenPkg.has(pid)) continue;
        if (pid) seenPkg.add(pid);
        scannedPackages++;
        const orderId = String(pkg.orderId || '').trim();
        if (!isOrderId(orderId)) continue;
        for (const x of (pkg.productList || [])) {
          const pSku = x.productDisplaySku || x.productSubSku || '';
          const pName = String(x.productName || '').trim();
          const pImg = String(x.productImg || '').trim();
          const pUrl = String(x.productUrl || x.productSnapUrl || '').trim();
          if (skuHit(pSku)) {
            exact.push({ orderId, sku: pSku, title: pName, imageUrl: pImg, productUrl: pUrl, range: label });
          } else if (!exactOnly) {
            const sc = titleHit(pName);
            if (sc > 0) byTitle.push({ orderId, sku: pSku, title: pName, imageUrl: pImg, productUrl: pUrl, range: label, score: sc });
          }
        }
      }
    };
    for (const q of queryDefs) {
      const first = await fetchPage(q, 1);
      const firstList = first?.list || [];
      if (!firstList.length) continue;
      ingestList(firstList, q.label);
      const totalPage = Math.max(1, Number(first?.totalPage || 1));
      if (exact.length < 8 && totalPage > 1) {
        // 店小秘按 shopId 分页有时从旧到新排列，优先反扫尾部最新页，再补扫第 2 页起。
        const nextPages = [];
        const seenPage = new Set([1]);
        for (let p = totalPage; p >= 2 && nextPages.length < q.maxPages - 1; p--) {
          if (!seenPage.has(p)) { seenPage.add(p); nextPages.push(p); }
        }
        for (let p = 2; p <= totalPage && nextPages.length < q.maxPages - 1; p++) {
          if (!seenPage.has(p)) { seenPage.add(p); nextPages.push(p); }
        }
        for (const pageNo of nextPages) {
          const page = await fetchPage(q, pageNo);
          const list = page?.list || [];
          if (!list.length) continue;
          ingestList(list, q.label);
          if (exact.length >= 8) break;
        }
      }
      if (exact.length >= 8) break;
    }
    // 若本店未找到该仓库 SKU 的精确订单，再只读扫描同店小秘账号下其他自家店铺最近 2 页，仅匹配精确 SKU 以获取真实商品图与历史订单号。
    if (exact.length === 0 && shopId) {
      for (const pageNo of [1, 2]) {
        const page = await fetchPage({ label: '同账号自家店铺订单', useDefaultSort: true, extra: {} }, pageNo, '');
        const list = page?.list || [];
        if (!list.length) break;
        ingestList(list, '同账号自家店铺订单', true);
        if (exact.length >= 4) break;
      }
    }
    const cmpOrderDesc = (a, b) => {
      if (a.orderId.length !== b.orderId.length) return b.orderId.length - a.orderId.length;
      return b.orderId.localeCompare(a.orderId);
    };
    exact.sort(cmpOrderDesc);
    byTitle.sort((a, b) => (b.score - a.score) || cmpOrderDesc(a, b));
    return { shopId, shopName: shop?.name || '', scannedPackages, exact: exact.slice(0, 20), byTitle: byTitle.slice(0, 20) };
  })(${JSON.stringify(origin)}, ${JSON.stringify(shopName)}, ${JSON.stringify(displayName)}, ${JSON.stringify(targets)}, ${JSON.stringify(tokens)})`;

  const raw = await evaluateDxmPage(tab, expr, 30_000);
  const chosen = (raw?.exact?.length ? raw.exact : raw?.byTitle) || [];
  const matchType = raw?.exact?.length ? 'dxm-exact-sku' : (raw?.byTitle?.length ? 'dxm-title' : 'none');

  const orderIds = [];
  const seenOrder = new Set();
  const listingIds = [];
  const seenListing = new Set();
  const matchedShopSkus = [];
  const seenSku = new Set();
  let ownProductImage = null;

  for (const row of chosen) {
    if (row.orderId && !seenOrder.has(row.orderId)) {
      seenOrder.add(row.orderId);
      orderIds.push(row.orderId);
    }
    const lid = extractListingIdFromUrl(row.productUrl);
    if (lid && !seenListing.has(lid)) {
      seenListing.add(lid);
      listingIds.push(lid);
    }
    const cleanRowSku = cleanSkuCode(row.sku);
    if (cleanRowSku && !seenSku.has(normalizeSkuKey(cleanRowSku))) {
      seenSku.add(normalizeSkuKey(cleanRowSku));
      matchedShopSkus.push(cleanRowSku);
    }
    if (!ownProductImage && row.imageUrl) {
      ownProductImage = {
        url: row.imageUrl,
        upgradeUrl: upgradeEtsyImageUrl(row.imageUrl),
        dataUrl: null,
        source: matchType === 'dxm-exact-sku' ? 'dxm-orders' : 'dxm-orders-title',
        sku: cleanRowSku || cleanSkuCode(sku),
        title: row.title || '',
        listingId: lid || null,
      };
    }
  }

  return {
    matchType,
    scannedPackages: raw?.scannedPackages || 0,
    orderIds: sortOrderIdsDesc(orderIds),
    listingIds,
    matchedShopSkus,
    ownProductImage,
  };
}

// 步骤 2 & 3（Canva 只读目录与订单号检索）：
// 严格后台只读：不切前台、不抢鼠标、不新建/修改/删除任何 Canva 设计。
// 与 lib/canva-editor.mjs 的 canvaProjects 不同，本函数保留按订单号命名的设计（如 4272146243）并采集设计缩略图 URL。
export async function defaultCanvaCatalog(signal, { orderIds = [], searchTerms = [], cdpPort = DEFAULT_CDP_PORT } = {}) {
  signal?.throwIfAborted();
  const tabs = (await cdpPages(cdpPort)).filter(t => t.url.startsWith(`https://${CANVA_HOST}/`));
  let projectsTab = tabs.find(t => /^https:\/\/www\.canva\.com\/(?:your-)?projects/i.test(t.url));
  const homeTab = tabs.find(t => /^https:\/\/www\.canva\.com\/(?:\?|$)/i.test(t.url));
  if (!projectsTab && !homeTab) {
    projectsTab = await createBackgroundPage(cdpPort, `https://${CANVA_HOST}/projects`);
    await delay(2500, undefined, { signal });
  }

  const found = new Map();
  const addCard = (card, source) => {
    const name = cleanCanvaCardTitle(card?.name || '');
    const url = canonicalCanvaEditUrl(card?.href || card?.url);
    const designId = extractCanvaDesignId(url);
    if (!name || !url || !designId) return;
    if (/^(?:创建新|create a new)/i.test(name)) return;
    const prev = found.get(designId);
    const thumbnailUrl = card?.img || card?.thumbnailUrl || prev?.thumbnailUrl || null;
    found.set(designId, {
      designId,
      name,
      label: name,
      url,
      thumbnailUrl,
      source: prev?.source || source,
    });
  };

  const collectExpr = `(selector => [...document.querySelectorAll(selector)].map(a => {
    let el = a;
    let img = a.querySelector('img');
    for (let i = 0; !img && i < 4 && el?.parentElement; i++) {
      el = el.parentElement;
      img = el.querySelector('img');
    }
    const textName = (a.innerText || '').split('\\n').map(s => s.trim()).find(Boolean) || '';
    const ariaName = (a.ariaLabel || '').split('\\n')[0].trim();
    return {
      name: textName || ariaName,
      href: a.href,
      img: img?.currentSrc || img?.src || null,
    };
  }))`;

  const readTabCards = async (tab, selector, source) => {
    if (!tab?.ws) return;
    await withCdp(tab.ws, async s => {
      await s('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
      const r = await s('Runtime.evaluate', {
        expression: `${collectExpr}(${JSON.stringify(selector)})`,
        returnByValue: true,
      });
      for (const card of evalResult(r) || []) addCard(card, source);
    }, 15_000);
  };

  if (projectsTab) {
    await readTabCards(projectsTab, 'main a[href*="/design/"]', 'canva-projects');
  }
  if (homeTab) {
    await readTabCards(homeTab, 'a[href*="/design/"][href*="/edit"], a[href*="/design/editor/shell"]', 'canva-recent');
  }

  const targetOrderIds = [...new Set((orderIds || []).map(id => String(id || '').trim()).filter(isValidOrderId))];
  const matchedAlready = targetOrderIds.filter(oid =>
    [...found.values()].some(d => extractLeadingOrderId(d.name) === oid),
  );

  // 若已有可见列表未命中足够的历史订单号，在 Canva 搜索框里按最新订单号（最多 5 个）及备用关键词只读搜索。
  const searchedOrderIds = [];
  const toSearch = targetOrderIds.filter(oid => !matchedAlready.includes(oid)).slice(0, Math.max(0, 5 - matchedAlready.length));
  const fallbackTerms = [...new Set((searchTerms || []).map(t => String(t || '').trim()).filter(t => t.length >= 2))].slice(0, 3);
  const searchTab = projectsTab || homeTab;
  if ((toSearch.length || fallbackTerms.length) && searchTab?.ws) {
    await withCdp(searchTab.ws, async s => {
      await s('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
      await s('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
      await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 }).catch(() => {});
      const readOptions = async () => evalResult(await s('Runtime.evaluate', {
        expression: `${collectExpr}('a[role=option][href*="/design/"]')`,
        returnByValue: true,
      })) || [];
      const optionSig = (opts) => opts.map(o => `${o?.href || ''}|${o?.name || ''}`).join('\n');
      let lastSig = '';
      const searchFocused = async (select) => evalResult(await s('Runtime.evaluate', {
        expression: `(${select => {
          if (!/^\/(?:(?:your-)?projects(?:\/|$)|$)/.test(location.pathname)) return false;
          const input = document.querySelector('input[type="search"]');
          if (!input) return false;
          if (select) { input.focus(); input.select(); }
          return document.activeElement === input;
        }})(${select})`,
        returnByValue: true,
      }));
      const runDropdownSearch = async (queryText, matchFn = null) => {
        const beforeSig = optionSig(await readOptions()) || lastSig;
        if (!await searchFocused(true)) throw Error('Canva 项目搜索框失去焦点，已停止输入');
        for (const type of ['keyDown', 'keyUp']) {
          await s('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }).catch(() => {});
        }
        await delay(150, undefined, { signal });
        if (!await searchFocused(false)) throw Error('Canva 项目搜索框失去焦点，已停止输入');
        await s('Input.insertText', { text: queryText });
        const started = Date.now();
        let latest = [];
        while (Date.now() - started < 2400) {
          await delay(300, undefined, { signal });
          latest = await readOptions();
          const curSig = optionSig(latest);
          if (matchFn) {
            if (latest.some(matchFn)) {
              lastSig = curSig;
              return latest;
            }
          } else if (latest.length && curSig !== beforeSig && Date.now() - started >= 900) {
            lastSig = curSig;
            return latest;
          }
        }
        const finalSig = optionSig(latest);
        lastSig = finalSig;
        if (!matchFn && finalSig === beforeSig) return [];
        return latest;
      };
      try {
        const hasSearch = evalResult(await s('Runtime.evaluate', {
          expression: 'Boolean(document.querySelector(\'input[type="search"]\'))',
          returnByValue: true,
        }));
        if (!hasSearch) return;
        for (const oid of toSearch) {
          signal?.throwIfAborted();
          searchedOrderIds.push(oid);
          const isHit = card => cleanCanvaCardTitle(card?.name || '').includes(oid);
          const opts = await runDropdownSearch(oid, isHit);
          for (const card of opts) {
            // 过滤旧下拉残留：仅保留名称确实包含该订单号的搜索结果
            if (isHit(card)) {
              addCard(card, 'canva-order-search');
            }
          }
          if ([...found.values()].filter(d => targetOrderIds.includes(extractLeadingOrderId(d.name))).length >= 3) break;
        }
        const matchedOrderHits = [...found.values()].filter(d => targetOrderIds.includes(extractLeadingOrderId(d.name))).length;
        if (matchedOrderHits === 0 && fallbackTerms.length) {
          for (const term of fallbackTerms) {
            signal?.throwIfAborted();
            const opts = await runDropdownSearch(term);
            for (const card of opts) addCard(card, 'canva-keyword-search');
            if (opts.length >= 3) break;
          }
        }
        // 按 Escape 收起搜索下拉，不留脏状态
        for (const type of ['keyDown', 'keyUp']) {
          await s('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }).catch(() => {});
        }
      } finally {
        await s('Emulation.clearDeviceMetricsOverride').catch(() => {});
        await s('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
      }
    }, 45_000).catch(() => {});
  }

  return {
    designs: [...found.values()],
    searchedOrderIds,
  };
}

// 替换从原订单设计复制出的 Canva 剪贴板 JSON 中的刻字文字（纯函数，不改原对象，保留字体/图标/产品底图）。
export function replaceClipEngravingText(clip, newText) {
  if (!clip || typeof clip !== 'object') throw new Error('Canva 复制的设计图层为空');
  const cloned = structuredClone(clip);
  const replacement = String(newText || '').trim();
  if (!replacement) return cloned;

  const paragraphs = replacement.split('\n').map(line => line.trim()).filter(Boolean);
  const textParagraphs = paragraphs.length ? paragraphs : [replacement];
  const newPlain = textParagraphs.join('\n');
  const newLength = textParagraphs.join('').length;

  let replacedCount = 0;
  const visit = (nodes) => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!node || typeof node !== 'object') continue;
      if (node['A?'] === 'H' && Array.isArray(node.c)) {
        visit(node.c);
        continue;
      }
      if (node['A?'] === 'K' && node.a?.C) {
        const oldText = Array.isArray(node.a.C.A) ? node.a.C.A.join('').trim() : '';
        const styles = Array.isArray(node.a.C.C) ? node.a.C.C : [];
        const style = styles[0] ? structuredClone(styles[0]) : {};
        const end = styles.length > 1 ? structuredClone(styles[styles.length - 1]) : {};
        const oldLen = Math.max(1, oldText.length);
        // 若新文字显著长于原文字，按比例适度放宽文本框并保持水平居中
        if (typeof node.D === 'number' && typeof node.B === 'number' && newPlain.length > oldLen) {
          const factor = Math.min(1.8, newPlain.length / oldLen);
          const nextW = node.D * factor;
          const centerX = node.B + node.D / 2;
          node.B = centerX - nextW / 2;
          node.D = nextW;
        }
        node.a.C = {
          A: textParagraphs,
          B: [newLength],
          C: [style, end],
          D: [0, newLength],
        };
        node.b = { A: textParagraphs.map(p => p.length) };
        replacedCount += 1;
      }
    }
  };

  visit(cloned.A);
  if (replacedCount === 0) {
    throw new Error('原设计中未找到可替换的刻字文字图层');
  }
  return cloned;
}

// 步骤 5：基于已确认的历史订单设计生成效果图——绝不修改原设计，复制图层到新建的 20×20 cm Canva 设计再改字导出。
export async function defaultCreateCanvaMockupFromDesign(
  sourceDesign,
  canvaItem,
  designName,
  signal,
  _adjustment,
  prior,
  _itemCount = 1,
  index = 0,
  cdpPort = DEFAULT_CDP_PORT,
) {
  signal?.throwIfAborted();
  const sourceUrl = canonicalCanvaEditUrl(sourceDesign?.templateUrl || sourceDesign?.url);
  if (!sourceUrl) throw new Error('原 Canva 设计链接无效');
  const sourceId = extractCanvaDesignId(sourceUrl);
  const sourcePage = positiveInt(sourceDesign?.examplePage) || 1;
  const priorUrl = prior?.designPath ? new URL(prior.designPath, `https://${CANVA_HOST}`).href : null;
  const priorKey = pageKey(priorUrl);
  const sourceKey = pageKey(sourceUrl);
  if (prior && (prior.designName !== designName || !priorKey?.startsWith('canva:edit:') || priorKey === sourceKey)) {
    throw Error('Canva 原设计只允许读取和复制，请核对新品效果图设计地址');
  }

  const evalInCdp = async (s, fn, ...args) => {
    const res = await s('Runtime.evaluate', {
      expression: `(${fn})(${args.map(a => JSON.stringify(a)).join(',')})`,
      returnByValue: true,
      awaitPromise: true,
    });
    return evalResult(res);
  };
  const sendKey = async (s, k, ctrl = false) => {
    const code = k.length === 1 ? `Key${k.toUpperCase()}` : k;
    const vk = { Enter: 13, Escape: 27, Backspace: 8 }[k] || k.toUpperCase().charCodeAt(0);
    for (const type of ['keyDown', 'keyUp']) {
      await s('Input.dispatchKeyEvent', { type, key: k, code, windowsVirtualKeyCode: vk, modifiers: ctrl ? 2 : 0 });
    }
  };
  const waitUntil = async (fn, msg, ms = 25_000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      signal?.throwIfAborted();
      const val = await fn();
      if (val) return val;
      await delay(180, undefined, { signal });
    }
    throw new Error(msg);
  };
  const canvasPoint = (pageNum) => {
    const page = document.querySelector(`[id^=accessibility_dom][aria-label="第${pageNum}页"], [id^=accessibility_dom][aria-label="Page ${pageNum}"]`);
    let box = page, canvas;
    while (box && !(canvas = box.querySelector('[lang][style*="width:"][style*="height:"]'))) box = box.parentElement;
    if (!canvas) return null;
    canvas.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = canvas.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = Math.max(110, Math.min(innerHeight - 120, r.top + r.height / 2));
    const hit = document.elementFromPoint(x, y);
    return canvas.contains(hit) && !hit.isContentEditable ? { x, y } : null;
  };

  // 1) 后台只读打开原订单设计，复制其画布元素（绝不修改原设计！）
  const existingTabs = await cdpPages(cdpPort);
  let refTab = existingTabs.find(t => extractCanvaDesignId(t.url) === sourceId);
  if (!refTab) {
    refTab = await createBackgroundPage(cdpPort, sourceUrl);
  }
  let copiedClip = null;
  let sourceFont = sourceDesign?.font || '';
  await withCdp(refTab.ws, async s => {
    await s('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
    await s('Emulation.setFocusEmulationEnabled', { enabled: true });
    await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 });
    try {
      await waitUntil(
        () => evalInCdp(s, n => Boolean(document.querySelector(`[id^=accessibility_dom][aria-label="第${n}页"], [id^=accessibility_dom][aria-label="Page ${n}"]`)), sourcePage).catch(() => false),
        `Canva 原设计「${sourceDesign.template || sourceId}」画布未就绪`,
        30_000,
      );
      const pt = await waitUntil(() => evalInCdp(s, canvasPoint, sourcePage).catch(() => null), '找不到原设计画布区域', 10_000);
      await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await delay(150, undefined, { signal });
      await sendKey(s, 'a', true);
      await delay(150, undefined, { signal });
      copiedClip = await evalInCdp(s, copySelection);
      sourceFont = await evalInCdp(s, () => {
        const p = document.querySelector('p[style*="font-family"]');
        return p ? p.style.fontFamily.split(',')[0].replace(/^["']|["']$/g, '').trim() : '';
      }).catch(() => sourceFont) || sourceFont;
      await sendKey(s, 'Escape');
    } finally {
      await s('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await s('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    }
  }, 60_000);

  const modifiedClip = replaceClipEngravingText(copiedClip, canvaItem.text);

  // 2) 创建全新的 20×20 cm Canva 设计（或复用同一批组合的 prior 新设计），粘贴改字后的副本
  const createUrl = priorUrl ?? `https://${CANVA_HOST}/design/editor/shell?create=&width=20&height=20&units=cm&ui=e30`;
  const targetPage = prior ? index + 1 : 1;
  const prodTab = priorUrl
    ? ((await cdpPages(cdpPort)).find(t => pageKey(t.url) === priorKey) || await createBackgroundPage(cdpPort, createUrl))
    : await createBackgroundPage(cdpPort, createUrl);

  let dataUrl = '';
  let finalPath = '';
  await withCdp(prodTab.ws, async s => {
    await s('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
    await s('Emulation.setFocusEmulationEnabled', { enabled: true });
    await s('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 });
    try {
      const readyKey = await waitUntil(async () => {
        const url = await evalInCdp(s, () => document.querySelector('[id^=accessibility_dom][aria-label^="第"], [id^=accessibility_dom][aria-label^="Page "]') && location.href).catch(() => null);
        const key = pageKey(url);
        return key?.startsWith('canva:edit:') ? key : null;
      }, 'Canva 新建 20×20 厘米画布未就绪', 30_000);
      const key = priorKey || readyKey;
      if (BUILTIN_CANVA_SKU_EXAMPLES.some(sample => key === pageKey(sample.templateUrl))) {
        throw Error('Canva 素材库只允许读取和复制');
      }
      const target = { key, name: designName, sourceKey };
      const write = (fn, ...args) => evalInCdp(s, canvaWriteExpression(target, fn), ...args);
      if (!prior) {
        const selector = 'input[aria-label="设计名称"],input[aria-label="Design name"]';
        await waitUntil(() => evalInCdp(s, sel => !!document.querySelector(sel), selector), '找不到 Canva 新设计名称输入框', 10_000);
        const focused = await evalInCdp(s, canvaWriteExpression({ ...target, naming: true }, sel => {
          const input = document.querySelector(sel);
          input?.focus();
          input?.select();
          return document.activeElement?.matches(sel);
        }), selector);
        if (!focused) throw Error('Canva 设计名称输入框失去焦点');
        await s('Input.insertText', { text: designName });
        if (!await write(sel => document.activeElement?.matches(sel), selector)) throw Error('Canva 设计名称输入框失去焦点');
        await sendKey(s, 'Enter');
      } else if (targetPage > 1) {
        await write(() => {
          const btn = [...document.querySelectorAll('button')].find(b => /添加页面|Add page/i.test(b.ariaLabel || b.innerText || ''));
          if (btn) btn.click();
        });
        await delay(500, undefined, { signal });
      }

      const pt = await waitUntil(() => evalInCdp(s, canvasPoint, targetPage).catch(() => null), `找不到新设计第 ${targetPage} 页画布`, 10_000);
      await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
      await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
      await delay(150, undefined, { signal });
      await write(pasteSelection, modifiedClip);
      await delay(800, undefined, { signal });
      await sendKey(s, 'Escape');

      // 等待图片解码与 Canva 保存确认
      await waitUntil(
        () => evalInCdp(s, () => {
          const labels = [...document.querySelectorAll('button[aria-label], [role=status]')].map(e => `${e.ariaLabel || ''} ${e.textContent || ''}`);
          return labels.some(t => /已保存所有更改|所有更改已保存|all changes saved/i.test(t));
        }).catch(() => false),
        'Canva 尚未确认保存新设计',
        12_000,
      ).catch(() => {});

      const printId = `meishu_print_${Date.now()}`;
      const clipRect = await evalInCdp(s, (n, id) => {
        const page = document.querySelector(`[id^=accessibility_dom][aria-label="第${n}页"], [id^=accessibility_dom][aria-label="Page ${n}"]`);
        let box = page, canvas;
        while (box && !(canvas = box.querySelector('[lang][style*="width:"][style*="height:"]'))) box = box.parentElement;
        if (!canvas) return null;
        const side = Math.floor(Math.min(640, innerWidth / 2, innerHeight));
        const sheet = document.createElement('div');
        const art = canvas.cloneNode(true);
        sheet.id = id;
        sheet.style.cssText = `position:fixed;inset:0 auto auto 0;width:${side}px;height:${side}px;overflow:hidden;background:white;z-index:2147483647;pointer-events:none;`;
        Object.assign(art.style, { position: 'absolute', left: '0', top: '0', transformOrigin: 'top left', transform: `scale(${side / parseFloat(canvas.style.width)})` });
        const originals = canvas.querySelectorAll('canvas');
        art.querySelectorAll('canvas').forEach((copy, idx) => copy.getContext('2d')?.drawImage(originals[idx], 0, 0));
        sheet.append(art);
        document.body.append(sheet);
        return { x: 0, y: 0, width: side, height: side, scale: 1 };
      }, targetPage, printId);
      if (!clipRect) throw new Error('无法截取新 Canva 设计画布');
      try {
        const shot = await s('Page.captureScreenshot', { format: 'jpeg', quality: 90, clip: clipRect });
        dataUrl = `data:image/jpeg;base64,${shot.data}`;
      } finally {
        await evalInCdp(s, id => document.getElementById(id)?.remove(), printId).catch(() => {});
      }

      const liveUrl = await write(() => location.href);
      const newId = extractCanvaDesignId(liveUrl);
      if (newId) finalPath = `/design/${newId}/edit`;
    } finally {
      await s('Emulation.clearDeviceMetricsOverride').catch(() => {});
      await s('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    }
  }, 90_000);

  return {
    reused: false,
    text: canvaItem.text,
    designPath: finalPath,
    designUrl: finalPath ? `https://${CANVA_HOST}${finalPath}` : '',
    designName,
    template: sourceDesign.template || sourceId,
    examplePage: sourcePage,
    font: sourceFont,
    design: sourceDesign.design || '',
    dataUrl,
    placement: { ok: true, warning: null },
  };
}

function matchProjectCardsForSku(projects, sku, productTitle = '') {
  if (!Array.isArray(projects) || !projects.length) return [];
  const skuKey = normalizeSkuKey(sku);
  const skuLower = cleanSkuCode(sku).toLowerCase();
  const family = SKU_FAMILY_HINTS.find(h => skuKey.startsWith(h.prefix));
  const titleWords = String(productTitle || '')
    .toLowerCase()
    .split(/[^a-z0-9一-鿿]+/u)
    .filter(w => w.length >= 2 && !['gift', 'custom', 'personalized', 'set', 'wood', 'wooden', 'tool', 'kitchen'].includes(w));

  const scored = [];
  for (const card of projects) {
    const name = String(card?.name || card?.label || '').trim();
    const url = validCanvaEditUrl(card?.url);
    if (!name || !url) continue;
    const nameLower = name.toLowerCase();
    const nameKey = normalizeSkuKey(name);
    let score = 0;
    if (skuKey && nameKey.includes(skuKey)) score += 100;
    else if (skuLower && nameLower.includes(skuLower)) score += 90;
    if (family) {
      if (family.templateHints.some(hint => nameLower.includes(hint.toLowerCase()))) score += 70;
      if (family.keywords.some(kw => nameLower.includes(kw))) score += 35;
    }
    for (const w of titleWords) {
      if (nameLower.includes(w)) score += 20;
    }
    if (score > 0) scored.push({ card: { name, label: card.label || name, url }, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map(s => s.card);
}

function buildKnownExampleForSku(sku, savedMatches, io) {
  const key = normalizeSkuKey(sku);
  if (!key) return null;

  const saved = savedMatches.find(entry => normalizeSkuKey(entry.sku) === key);
  if (saved) return { ...saved };

  const builtin = BUILTIN_CANVA_SKU_EXAMPLES.find(entry => normalizeSkuKey(entry.sku) === key);
  if (!builtin) return null;

  // 若 lib/canva-editor.mjs 中已有对应 reviewedProductExample，优先同步其模板页码和地址。
  let reviewed = null;
  try {
    reviewed = io.reviewedProductExample?.({
      listingId: builtin.listingId,
      sku: builtin.sku,
      pieces: builtin.pieces,
      font: builtin.canvaFont,
      design: builtin.canvaDesign,
      galleryHash: builtin.galleryHash,
    });
  } catch {
    reviewed = null;
  }

  return {
    ...builtin,
    ...(reviewed ? {
      template: reviewed.template,
      templateUrl: reviewed.templateUrl,
      examplePage: reviewed.examplePage,
      fontPage: reviewed.fontPage,
      designPage: reviewed.designPage,
      font: reviewed.font,
      design: reviewed.design,
      canvaFont: reviewed.canvaFont,
      canvaDesign: reviewed.canvaDesign,
      ...(reviewed.cutterRows ? { cutterRows: true } : {}),
    } : {}),
    source: 'reviewed-sku',
  };
}

function findItemOverride(sku, overrides = {}, skuCount = 1) {
  const key = normalizeSkuKey(sku);
  if (Array.isArray(overrides?.itemOverrides)) {
    const matched = overrides.itemOverrides.find(o => o && normalizeSkuKey(o.sku) === key);
    if (matched) return matched;
  }
  if (
    skuCount === 1
    && (
      overrides?.template
      || overrides?.templateUrl
      || overrides?.designId
      || overrides?.examplePage
      || overrides?.canvaFont
      || overrides?.canvaDesign
    )
  ) {
    return {
      sku,
      designId: overrides.designId,
      kind: overrides.kind,
      template: overrides.template,
      templateUrl: overrides.templateUrl,
      examplePage: overrides.examplePage,
      fontPage: overrides.fontPage,
      designPage: overrides.designPage,
      canvaFont: overrides.canvaFont,
      canvaDesign: overrides.canvaDesign,
      pieces: overrides.pieces,
      text: overrides.engravingText ?? overrides.text,
      sourceOrderId: overrides.sourceOrderId,
      visualScore: overrides.visualScore,
      thumbnailUrl: overrides.thumbnailUrl,
      thumbnailDataUrl: overrides.thumbnailDataUrl,
      remember: overrides.remember,
      confirmMatch: overrides.confirmMatch,
    };
  }
  return null;
}

// 综合自家商品图 + 历史订单号（本店缓存 / 图册缓存 / 店小秘只读订单）+ Canva 目录与订单号搜索 + 视觉对照，
// 为单个 SKU 发现并排序 Canva 候选设计（严格只读，绝不新建/修改/删除 Canva 设计）。
async function discoverCanvaCandidatesForSku(cleanSku, {
  plan,
  productTitle,
  cachedShop = null,
  listingGalleries = [],
  shopName = '',
  displayName = '',
  cdpPort = DEFAULT_CDP_PORT,
  includePreview = true,
  catalogCache = null,
  signal,
  io,
}) {
  const localEvidence = collectOwnShopOrderEvidence(cleanSku, {
    plan,
    cachedShop,
    listingGalleries,
  });

  // 本地缓存未精确命中 SKU 订单号或缺少自家商品图时，只读补充查店小秘历史订单。
  let dxmEvidence = null;
  if (!localEvidence.orderIds.length || !localEvidence.ownProductImage || localEvidence.matchType !== 'exact-sku') {
    try {
      dxmEvidence = await io.dxmOrdersForSku?.({
        sku: cleanSku,
        subSkus: localEvidence.subSkus,
        productTokens: localEvidence.productTokens,
        shopName,
        displayName,
        cdpPort,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      dxmEvidence = null;
    }
  }

  const exactGroups = [
    ...(localEvidence.matchType === 'exact-sku' ? (localEvidence.orderIds || []) : []),
    ...(dxmEvidence?.matchType === 'dxm-exact-sku' ? (dxmEvidence.orderIds || []) : []),
  ];
  const fallbackGroups = [
    ...(localEvidence.matchType !== 'exact-sku' ? (localEvidence.orderIds || []) : []),
    ...(dxmEvidence?.matchType !== 'dxm-exact-sku' ? (dxmEvidence?.orderIds || []) : []),
  ];
  const mergedOrderIds = [...new Set([
    ...sortOrderIdsDesc(exactGroups),
    ...sortOrderIdsDesc(fallbackGroups),
  ])];
  const mergedListingIds = [...new Set([...(localEvidence.listingIds || []), ...(dxmEvidence?.listingIds || [])].filter(Boolean))];
  const mergedShopSkus = [...new Set([...(localEvidence.matchedShopSkus || []), ...(dxmEvidence?.matchedShopSkus || [])].filter(Boolean))];

  let ownProductImage = null;
  if (localEvidence.matchType === 'exact-sku' && localEvidence.ownProductImage) {
    ownProductImage = { ...localEvidence.ownProductImage };
  } else if (dxmEvidence?.matchType === 'dxm-exact-sku' && dxmEvidence.ownProductImage) {
    ownProductImage = { ...dxmEvidence.ownProductImage };
  } else if (localEvidence.ownProductImage) {
    ownProductImage = { ...localEvidence.ownProductImage };
  } else if (dxmEvidence?.ownProductImage) {
    ownProductImage = { ...dxmEvidence.ownProductImage };
  } else if (plan?.ownProduct?.imageUrl) {
    const rawUrl = String(plan.ownProduct.imageUrl).trim();
    ownProductImage = {
      url: rawUrl,
      upgradeUrl: upgradeEtsyImageUrl(rawUrl),
      dataUrl: validImageDataUrl(rawUrl) ? rawUrl : null,
      source: 'plan-own-product',
      sku: cleanSku,
      title: productTitle,
      listingId: mergedListingIds[0] || null,
    };
  }

  if (ownProductImage && !ownProductImage.dataUrl && includePreview) {
    ownProductImage.dataUrl = await io.fetchImageDataUrl?.(ownProductImage.url, {
      upgradeUrl: ownProductImage.upgradeUrl,
      signal,
    }).catch(() => null) || null;
  }

  const skuKey = normalizeSkuKey(cleanSku);
  const skuLower = cleanSku.toLowerCase();
  const family = SKU_FAMILY_HINTS.find(h => skuKey.startsWith(h.prefix));
  const titleWords = extractDistinctiveProductTokens(productTitle);
  const searchTerms = [...new Set([cleanSku, ...(family?.templateHints || []), ...titleWords.slice(0, 2)].filter(Boolean))];

  const catalogKey = `${normalizeSkuKey(cleanSku)}|${mergedOrderIds.slice(0, 5).join(',')}`;
  let catalog = catalogCache?.get(catalogKey);
  if (!catalog) {
    catalog = await io.canvaCatalog(signal, {
      sku: cleanSku,
      title: productTitle,
      orderIds: mergedOrderIds,
      searchTerms,
      cdpPort,
    });
    catalogCache?.set(catalogKey, catalog);
  }

  const designs = Array.isArray(catalog?.designs) ? catalog.designs : [];
  const searchedOrderIds = Array.isArray(catalog?.searchedOrderIds) ? catalog.searchedOrderIds : [];
  const orderIdRank = new Map(mergedOrderIds.map((oid, idx) => [oid, idx]));

  const scored = [];
  const unmatchedWithThumb = [];
  for (const card of designs) {
    const name = String(card?.name || card?.label || '').trim();
    const url = canonicalCanvaEditUrl(card?.url);
    const designId = extractCanvaDesignId(url) || String(card?.designId || '').trim();
    if (!name || !url || !designId) continue;

    const leadingOrderId = extractLeadingOrderId(name);
    const matchedOrderId = leadingOrderId && orderIdRank.has(leadingOrderId) ? leadingOrderId : null;
    const kind = (isOrderNumberTitle(name) || Boolean(leadingOrderId)) ? 'order-design' : 'template';

    const nameLower = name.toLowerCase();
    const nameKey = normalizeSkuKey(name);
    let heuristicScore = 0;
    const matchReasons = [];

    if (matchedOrderId) {
      heuristicScore += 140 - Math.min(20, (orderIdRank.get(matchedOrderId) || 0) * 2);
      matchReasons.push(`命中历史订单号 ${matchedOrderId}`);
    }
    if (skuKey && nameKey.includes(skuKey)) {
      heuristicScore += 100;
      matchReasons.push(`名称包含 SKU ${cleanSku}`);
    } else if (skuLower && nameLower.includes(skuLower)) {
      heuristicScore += 90;
      matchReasons.push(`名称包含 SKU ${cleanSku}`);
    }
    if (family) {
      if (family.templateHints.some(hint => nameLower.includes(hint.toLowerCase()))) {
        heuristicScore += 70;
        matchReasons.push(`命中系列模板「${family.prefix}」`);
      }
      if (family.keywords.some(kw => nameLower.includes(kw))) {
        heuristicScore += 35;
      }
    }
    const wordHits = titleWords.filter(w => nameLower.includes(w));
    if (wordHits.length) {
      heuristicScore += wordHits.length * 20;
      matchReasons.push(`名称命中商品词「${wordHits.slice(0, 3).join('/')}」`);
    }
    if (card.source === 'canva-keyword-search') {
      heuristicScore += 25;
      matchReasons.push('Canva 关键词检索命中');
    }

    const entry = {
      designId,
      name,
      label: card.label || name,
      url,
      kind,
      examplePage: 1,
      matchedOrderId,
      matchReasons,
      heuristicScore,
      score: heuristicScore,
      visualScore: null,
      visualMatched: null,
      visualReason: null,
      thumbnailUrl: card.thumbnailUrl || null,
      thumbnailDataUrl: validImageDataUrl(card.thumbnailDataUrl) ? card.thumbnailDataUrl : null,
      source: card.source || 'canva-projects',
    };

    if (heuristicScore > 0) scored.push(entry);
    else if (entry.thumbnailUrl || entry.thumbnailDataUrl) unmatchedWithThumb.push(entry);
  }

  scored.sort((a, b) => b.score - a.score);
  const pool = scored.slice(0, 6);
  // 若已有自家商品图且候选不足 6 个，补入带缩略图的近期 Canva 设计参与视觉对照。
  if (ownProductImage?.dataUrl && pool.length < 6 && unmatchedWithThumb.length) {
    for (const extra of unmatchedWithThumb.slice(0, 6 - pool.length)) {
      pool.push({
        ...extra,
        matchReasons: ['Canva 近期设计（待视觉对照）'],
      });
    }
  }

  // 并行拉取候选设计的缩略图（安全白名单、只读不读 cookie）。
  if (includePreview && pool.length) {
    await Promise.all(pool.map(async candidate => {
      if (candidate.thumbnailDataUrl || !candidate.thumbnailUrl) return;
      candidate.thumbnailDataUrl = await io.fetchImageDataUrl?.(candidate.thumbnailUrl, { signal }).catch(() => null) || null;
    }));
  }

  let visualCompared = false;
  if (ownProductImage?.dataUrl && typeof io.compareImages === 'function') {
    const comparable = pool.filter(c => Boolean(c.thumbnailDataUrl));
    if (comparable.length) {
      try {
        const visualResults = await io.compareImages({
          sku: cleanSku,
          productTitle,
          ownProductImage,
          candidates: comparable,
          signal,
        });
        if (Array.isArray(visualResults) && visualResults.length) {
          visualCompared = true;
          const byId = new Map(visualResults.map(r => [String(r?.designId || '').trim(), r]));
          for (const candidate of pool) {
            const vr = byId.get(candidate.designId);
            if (!vr) continue;
            const rawScore = Number(vr.score);
            const vScore = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : null;
            candidate.visualScore = vScore;
            candidate.visualMatched = typeof vr.matched === 'boolean' ? vr.matched : (vScore != null ? vScore >= 60 : null);
            candidate.visualReason = typeof vr.reason === 'string' && vr.reason.trim() ? vr.reason.trim() : null;
            if (vScore != null) {
              candidate.score = candidate.heuristicScore + vScore + (candidate.visualMatched ? 30 : 0);
              candidate.matchReasons = [
                ...candidate.matchReasons.filter(r => r !== 'Canva 近期设计（待视觉对照）'),
                candidate.visualReason ? `视觉对照 ${vScore}%：${candidate.visualReason}` : `视觉对照相似度 ${vScore}%`,
              ];
            }
          }
        }
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
  }

  pool.sort((a, b) => b.score - a.score);

  const strongCandidates = pool.filter(c =>
    Boolean(c.matchedOrderId)
    || c.heuristicScore > 0
    || c.visualMatched === true
    || (c.visualScore != null && c.visualScore >= 40),
  );
  // 若强匹配为空，但我们确实有自家商品图与 Canva 设计缩略图，则仍展示前 4 个供人工视觉对照。
  const visualFallbackCandidates = (!strongCandidates.length && ownProductImage?.dataUrl)
    ? pool.filter(c => Boolean(c.thumbnailDataUrl)).slice(0, 4)
    : [];
  const finalCandidates = strongCandidates.length ? strongCandidates.slice(0, 6) : visualFallbackCandidates;

  const evidence = {
    matchType: dxmEvidence?.matchType === 'dxm-exact-sku' && localEvidence.matchType !== 'exact-sku'
      ? 'dxm-exact-sku'
      : (localEvidence.matchType !== 'none' ? localEvidence.matchType : (dxmEvidence?.matchType || 'none')),
    matchedShopSkus: mergedShopSkus,
    orderIds: mergedOrderIds,
    listingIds: mergedListingIds,
    searchedOrderIds,
    dxmScannedPackages: dxmEvidence?.scannedPackages || 0,
    visualCompared,
  };

  return {
    ownProductImage,
    evidence,
    candidates: finalCandidates,
  };
}

// 为单个 SKU 查找 Canva 样例模板（纯只读，不会新建或修改任何 Canva 设计）。
export async function findCanvaExampleForSku(sku, {
  plan,
  spec,
  override = null,
  savedMatches = [],
  rememberedMatches = [],
  ignoreRemembered = false,
  cachedShop = null,
  listingGalleries = [],
  shopName = '',
  displayName = '',
  cdpPort = DEFAULT_CDP_PORT,
  projectCache = null,
  catalogCache = null,
  includePreview = true,
  autoPreview = true,
  signal,
  io = createMockupIo(),
} = {}) {
  const cleanSku = cleanSkuCode(sku);
  const text = String(override?.text ?? spec?.engravingText ?? 'SAMPLE').trim() || 'SAMPLE';
  const productTitle = plan?.ownProduct?.salesName || plan?.title || cleanSku;

  const loadProjects = async () => {
    const cacheKey = normalizeSkuKey(cleanSku) || productTitle;
    if (projectCache?.has(cacheKey)) return projectCache.get(cacheKey);
    const list = await io.canvaProjects(signal, { sku: cleanSku, title: productTitle });
    const normalized = Array.isArray(list) ? list : [];
    projectCache?.set(cacheKey, normalized);
    return normalized;
  };

  // 1) 显式指定设计/模板（既支持用户确认的历史订单设计，也支持传统模板 + 页码）
  if (override?.template || override?.templateUrl || override?.designId) {
    let templateName = String(override.template || '').trim();
    let templateUrl = canonicalCanvaEditUrl(override.templateUrl)
      || (override.designId ? `https://${CANVA_HOST}/design/${String(override.designId).trim()}/edit` : '');
    let matchedCard = null;
    if (!templateUrl && templateName) {
      const projects = await loadProjects();
      const hit = projects.find(p => p.name === templateName || p.label === templateName)
        || projects.find(p => String(p.name || '').toLowerCase().includes(templateName.toLowerCase()));
      if (hit) {
        matchedCard = hit;
        templateName = hit.name;
        templateUrl = canonicalCanvaEditUrl(hit.url);
      }
    }
    if (!templateName && templateUrl) templateName = cleanSku;
    if (!templateName && !templateUrl) {
      return {
        sku: cleanSku,
        status: 'missing',
        reason: `指定的 Canva 模板无效或未找到`,
      };
    }

    const designId = extractCanvaDesignId(templateUrl) || String(override.designId || '').trim();
    const pieces = positiveInt(override.pieces) || 1;
    const examplePage = positiveInt(override.examplePage);
    const fontPage = positiveInt(override.fontPage);
    const designPage = positiveInt(override.designPage);
    const isOrderDesign = override.kind === 'order-design'
      || (!fontPage && !designPage && (isOrderNumberTitle(templateName) || Boolean(override.sourceOrderId) || override.confirmMatch === true));

    if (isOrderDesign) {
      const thumbUrl = override.thumbnailUrl || matchedCard?.thumbnailUrl || null;
      let previewDataUrl = validImageDataUrl(override.thumbnailDataUrl) ? override.thumbnailDataUrl : null;
      if (!previewDataUrl && includePreview && thumbUrl) {
        previewDataUrl = await io.fetchImageDataUrl?.(thumbUrl, { signal }).catch(() => null) || null;
      }
      return {
        sku: cleanSku,
        status: 'matched',
        kind: 'order-design',
        source: 'user-selected-design',
        listingId: `meishu-${normalizeSkuKey(cleanSku)}`,
        designId,
        pieces,
        text,
        template: templateName,
        templateUrl,
        examplePage: examplePage || 1,
        fontPage: null,
        designPage: null,
        canvaFont: 1,
        canvaDesign: 1,
        font: String(override.font || ''),
        design: String(override.design || ''),
        sourceOrderId: override.sourceOrderId || extractLeadingOrderId(templateName) || null,
        visualScore: Number.isFinite(Number(override.visualScore)) ? Number(override.visualScore) : null,
        thumbnailUrl: thumbUrl,
        previewDataUrl,
        remember: override.remember !== false,
      };
    }

    const selected = (examplePage && fontPage && designPage) ? { examplePage, fontPage, designPage } : null;
    const preview = await io.previewCanvaExample(templateName, { sku: cleanSku, pieces, title: productTitle }, signal, templateUrl || undefined, selected);
    const canvaFont = positiveInt(override.canvaFont) || 1;
    const canvaDesign = positiveInt(override.canvaDesign) || 1;
    const resolved = await io.resolveCanvaOptions(preview, canvaFont, canvaDesign, signal);
    return {
      sku: cleanSku,
      status: 'matched',
      kind: 'template',
      source: 'explicit-template',
      listingId: `meishu-${normalizeSkuKey(cleanSku)}`,
      designId: extractCanvaDesignId(preview.templateUrl || templateUrl) || designId,
      pieces,
      text,
      template: preview.template || templateName,
      templateUrl: preview.templateUrl || templateUrl || '',
      examplePage: preview.examplePage,
      fontPage: preview.charts?.font?.page ?? fontPage,
      designPage: preview.charts?.design?.page ?? designPage,
      canvaFont: resolved.canvaFont ?? canvaFont,
      canvaDesign: resolved.canvaDesign ?? canvaDesign,
      font: resolved.font || '',
      design: resolved.design || '',
      previewDataUrl: preview.dataUrl || null,
      remember: override.remember !== false,
    };
  }

  // 2) 优先命中用户确认后记住的 SKU → Canva 对应关系
  if (!ignoreRemembered && Array.isArray(rememberedMatches) && rememberedMatches.length) {
    const remembered = rememberedMatches.find(m => normalizeSkuKey(m.sku) === normalizeSkuKey(cleanSku));
    if (remembered) {
      if (remembered.kind === 'order-design') {
        let previewDataUrl = null;
        if (includePreview && remembered.thumbnailUrl) {
          previewDataUrl = await io.fetchImageDataUrl?.(remembered.thumbnailUrl, { signal }).catch(() => null) || null;
        }
        return {
          sku: cleanSku,
          status: 'matched',
          kind: 'order-design',
          source: 'remembered-sku-match',
          remembered: true,
          listingId: `meishu-${normalizeSkuKey(cleanSku)}`,
          designId: remembered.designId,
          pieces: positiveInt(override?.pieces) || remembered.pieces || 1,
          text,
          template: remembered.template,
          templateUrl: remembered.templateUrl,
          examplePage: remembered.examplePage || 1,
          fontPage: null,
          designPage: null,
          canvaFont: 1,
          canvaDesign: 1,
          font: remembered.font || '',
          design: remembered.design || '',
          sourceOrderId: remembered.sourceOrderId || null,
          visualScore: remembered.visualScore ?? null,
          thumbnailUrl: remembered.thumbnailUrl || null,
          confirmedAt: remembered.confirmedAt || null,
          previewDataUrl,
        };
      }
      const canvaFont = positiveInt(override?.canvaFont) || remembered.canvaFont || 1;
      const canvaDesign = positiveInt(override?.canvaDesign) || remembered.canvaDesign || 1;
      let font = remembered.font || '';
      let design = remembered.design || '';
      let previewDataUrl = null;
      if ((canvaFont !== remembered.canvaFont || canvaDesign !== remembered.canvaDesign) && remembered.fontPage && remembered.designPage) {
        const preview = await io.previewCanvaExample(
          remembered.template,
          { sku: cleanSku, pieces: remembered.pieces, title: productTitle },
          signal,
          remembered.templateUrl,
          { examplePage: remembered.examplePage, fontPage: remembered.fontPage, designPage: remembered.designPage },
        );
        const resolved = await io.resolveCanvaOptions(preview, canvaFont, canvaDesign, signal);
        font = resolved.font || font;
        design = resolved.design || design;
        previewDataUrl = preview.dataUrl || null;
      } else if (includePreview && remembered.thumbnailUrl) {
        previewDataUrl = await io.fetchImageDataUrl?.(remembered.thumbnailUrl, { signal }).catch(() => null) || null;
      }
      return {
        sku: cleanSku,
        status: 'matched',
        kind: 'template',
        source: 'remembered-sku-match',
        remembered: true,
        listingId: `meishu-${normalizeSkuKey(cleanSku)}`,
        designId: remembered.designId,
        pieces: positiveInt(override?.pieces) || remembered.pieces || 1,
        text,
        template: remembered.template,
        templateUrl: remembered.templateUrl,
        examplePage: remembered.examplePage || 1,
        fontPage: remembered.fontPage || null,
        designPage: remembered.designPage || null,
        canvaFont,
        canvaDesign,
        font,
        design,
        sourceOrderId: remembered.sourceOrderId || null,
        visualScore: remembered.visualScore ?? null,
        thumbnailUrl: remembered.thumbnailUrl || null,
        confirmedAt: remembered.confirmedAt || null,
        previewDataUrl,
      };
    }
  }

  // 3) 命中已核实样例（canva-matches 或雕刻类内置样例）
  const known = !ignoreRemembered ? buildKnownExampleForSku(cleanSku, savedMatches, io) : null;
  if (known) {
    const canvaFont = positiveInt(override?.canvaFont) || known.canvaFont || 1;
    const canvaDesign = positiveInt(override?.canvaDesign) || known.canvaDesign || 1;
    let font = known.font;
    let design = known.design;
    let previewDataUrl = null;

    if (canvaFont !== known.canvaFont || canvaDesign !== known.canvaDesign) {
      const preview = await io.previewCanvaExample(
        known.template,
        { sku: cleanSku, pieces: known.pieces, title: productTitle },
        signal,
        known.templateUrl,
        { examplePage: known.examplePage, fontPage: known.fontPage, designPage: known.designPage },
      );
      const resolved = await io.resolveCanvaOptions(preview, canvaFont, canvaDesign, signal);
      font = resolved.font || font;
      design = resolved.design || design;
      previewDataUrl = preview.dataUrl || null;
    } else if (includePreview) {
      try {
        const rev = await io.reviewedExample?.(
          {
            listingId: known.listingId,
            sku: known.sku,
            pieces: known.pieces,
            font: canvaFont,
            design: canvaDesign,
            galleryHash: known.galleryHash,
          },
          known.galleryHash,
          signal,
          true,
        );
        previewDataUrl = rev?.dataUrl || null;
      } catch {
        previewDataUrl = null;
      }
    }

    return {
      sku: cleanSku,
      status: 'matched',
      kind: 'template',
      source: known.source,
      listingId: known.listingId || `meishu-${normalizeSkuKey(cleanSku)}`,
      designId: extractCanvaDesignId(known.templateUrl) || known.designId || '',
      pieces: known.pieces,
      text,
      template: known.template,
      templateUrl: known.templateUrl,
      examplePage: known.examplePage,
      fontPage: known.fontPage,
      designPage: known.designPage,
      canvaFont,
      canvaDesign,
      font,
      design,
      ...(known.cutterRows ? { cutterRows: true } : {}),
      previewDataUrl,
    };
  }

  // 4) 自家商品图对照 + 历史订单号检索 + Canva 目录搜索 + 视觉对照
  const discovered = await discoverCanvaCandidatesForSku(cleanSku, {
    plan,
    productTitle,
    cachedShop,
    listingGalleries,
    shopName,
    displayName,
    cdpPort,
    includePreview,
    catalogCache,
    signal,
    io,
  });

  if (!discovered.candidates.length) {
    return {
      sku: cleanSku,
      status: 'missing',
      ownProductImage: discovered.ownProductImage,
      evidence: discovered.evidence,
      reason: `未在 Canva 找到 SKU「${cleanSku}」对应的产品样例或模板`,
    };
  }

  const hasOrderOrVisualDiscovery = discovered.candidates.some(c =>
    Boolean(c.matchedOrderId)
    || c.kind === 'order-design'
    || c.visualScore != null
    || Boolean(c.thumbnailDataUrl && discovered.ownProductImage?.dataUrl),
  );

  // 仅当未进入订单号/视觉对照发现，且仅命中传统系列模板名时，保持原有自动预览逻辑。
  if (!hasOrderOrVisualDiscovery) {
    if (autoPreview) {
      const primary = discovered.candidates[0];
      try {
        const pieces = positiveInt(override?.pieces) || 1;
        const preview = await io.previewCanvaExample(primary.name, { sku: cleanSku, pieces, title: productTitle }, signal, primary.url, null);
        const canvaFont = positiveInt(override?.canvaFont) || 1;
        const canvaDesign = positiveInt(override?.canvaDesign) || 1;
        const resolved = await io.resolveCanvaOptions(preview, canvaFont, canvaDesign, signal);
        return {
          sku: cleanSku,
          status: 'matched',
          kind: 'template',
          source: 'canva-projects',
          listingId: `meishu-${normalizeSkuKey(cleanSku)}`,
          designId: extractCanvaDesignId(preview.templateUrl || primary.url) || primary.designId,
          pieces,
          text,
          template: preview.template || primary.name,
          templateUrl: preview.templateUrl || primary.url,
          examplePage: preview.examplePage,
          fontPage: preview.charts?.font?.page ?? null,
          designPage: preview.charts?.design?.page ?? null,
          canvaFont: resolved.canvaFont ?? canvaFont,
          canvaDesign: resolved.canvaDesign ?? canvaDesign,
          font: resolved.font || '',
          design: resolved.design || '',
          previewDataUrl: preview.dataUrl || null,
        };
      } catch {
        // 模板页数多或含多个子品时退回候选列表，请用户/模型选定页码。
      }
    }

    return {
      sku: cleanSku,
      status: 'needs_page_selection',
      candidates: discovered.candidates.map(c => ({ name: c.name, label: c.label, url: c.url })),
      reason: `找到候选 Canva 模板「${discovered.candidates.map(c => c.name).join(' / ')}」，需确认 SKU「${cleanSku}」对应的样例页、字体表页和图案表页`,
    };
  }

  const hintParts = [];
  if (discovered.ownProductImage?.url || discovered.ownProductImage?.dataUrl) hintParts.push('自家商品图');
  if (discovered.evidence.orderIds.length) hintParts.push(`历史订单号（${discovered.evidence.orderIds.slice(0, 3).join('、')}）`);
  if (discovered.evidence.visualCompared) hintParts.push('视觉对照');

  return {
    sku: cleanSku,
    status: 'needs_design_confirmation',
    ownProductImage: discovered.ownProductImage,
    evidence: discovered.evidence,
    candidates: discovered.candidates,
    reason: `已通过${hintParts.join(' + ') || 'Canva 目录'}找到 ${discovered.candidates.length} 个候选设计（${discovered.candidates.slice(0, 3).map(c => c.name).join(' / ')}），请对照自家商品图确认 SKU「${cleanSku}」对应的设计；确认后会自动记住，且不会修改原设计。`,
  };
}

// 准备阶段：只读检查专用浏览器、按 SKU 查找 Canva 样例与贴字清单；绝不创建或修改 Canva 设计。
export async function prepareDesignMockup({
  plan,
  overrides = {},
  matchesDir = null,
  skuMapPath = null,
  cachedShop = null,
  listingGalleries = [],
  shopName = '',
  displayName = '',
  cdpPort = DEFAULT_CDP_PORT,
  includePreview = true,
  autoPreview = true,
  signal,
  io = createMockupIo(),
} = {}) {
  if (!plan?.id) throw new Error('缺少设计方案信息');
  await ensureDedicatedBrowserReady({ cdpPort, io });

  const skus = extractDesignSkus(plan, overrides?.skus);
  if (!skus.length) {
    return {
      ok: false,
      noTemplate: true,
      designId: plan.id,
      designTitle: plan.title,
      skus: [],
      matchedItems: [],
      needsDesignConfirmationItems: [],
      needsSelectionItems: [],
      missingItems: [{ sku: '', reason: '该设计方案未绑定有效的自家仓库 SKU' }],
      message: '该设计方案未绑定有效的自家仓库 SKU，无法查找 Canva 样例模板。',
    };
  }

  const spec = extractDesignMockupSpec(plan, overrides);
  const savedMatches = loadSavedCanvaMatches(matchesDir);
  const rememberedMatches = loadRememberedSkuMatches(skuMapPath);
  const projectCache = new Map();
  const catalogCache = new Map();

  // 若用户/模型明确要求查看某个候选模板的页码缩略图索引（只读），直接返回页码索引图。
  if (overrides?.inspectTemplate) {
    const query = String(overrides.inspectTemplate).trim();
    let card = validCanvaEditUrl(query) ? { name: query, url: validCanvaEditUrl(query) } : null;
    if (!card) {
      const projects = await io.canvaProjects(signal, { sku: skus[0], title: plan?.ownProduct?.salesName || plan.title });
      const hit = (projects || []).find(p => p.name === query || p.label === query)
        || (projects || []).find(p => String(p.name || '').toLowerCase().includes(query.toLowerCase()));
      if (hit && validCanvaEditUrl(hit.url)) card = { name: hit.name, label: hit.label || hit.name, url: hit.url };
    }
    if (!card) {
      return {
        ok: false,
        noTemplate: true,
        designId: plan.id,
        designTitle: plan.title,
        skus,
        spec,
        matchedItems: [],
        needsDesignConfirmationItems: [],
        needsSelectionItems: [],
        missingItems: [{ sku: skus[0], reason: `Canva 项目中未找到模板「${query}」` }],
        message: `Canva 项目中未找到模板「${query}」。`,
      };
    }
    const index = await io.canvaPageIndex(card, signal);
    return {
      ok: true,
      stage: 'inspect_template',
      designId: plan.id,
      designTitle: plan.title,
      template: card.name,
      templateUrl: card.url,
      pageCount: index?.total ?? 0,
      indexImages: Array.isArray(index?.images) ? index.images : [],
      skus,
      spec,
      message: `已读取模板「${card.name}」的页码索引（共 ${index?.total ?? 0} 页）。请选定样例页、字体表页和图案表页后再次调用准备工具。`,
    };
  }

  const matchedItems = [];
  const needsDesignConfirmationItems = [];
  const needsSelectionItems = [];
  const missingItems = [];

  for (const sku of skus) {
    signal?.throwIfAborted();
    const override = findItemOverride(sku, overrides, skus.length);
    const found = await findCanvaExampleForSku(sku, {
      plan,
      spec,
      override,
      savedMatches,
      rememberedMatches,
      ignoreRemembered: Boolean(overrides?.ignoreRemembered),
      cachedShop,
      listingGalleries,
      shopName,
      displayName,
      cdpPort,
      projectCache,
      catalogCache,
      includePreview,
      autoPreview,
      signal,
      io,
    });
    if (found.status === 'matched') matchedItems.push(found);
    else if (found.status === 'needs_design_confirmation') needsDesignConfirmationItems.push(found);
    else if (found.status === 'needs_page_selection') needsSelectionItems.push(found);
    else missingItems.push(found);
  }

  if (!matchedItems.length && needsDesignConfirmationItems.length) {
    const summaryLines = needsDesignConfirmationItems.map((item, idx) => {
      const top = (item.candidates || []).slice(0, 3).map(c => {
        const badges = [];
        if (c.matchedOrderId) badges.push(`订单 ${c.matchedOrderId}`);
        if (c.visualScore != null) badges.push(`视觉 ${c.visualScore}%`);
        return `「${c.name}」${badges.length ? `（${badges.join('，')}）` : ''}`;
      });
      return `${idx + 1}. SKU \`${item.sku}\` → 候选设计：${top.join(' / ')}`;
    });
    return {
      ok: true,
      noTemplate: false,
      stage: 'awaiting_design_confirmation',
      designId: plan.id,
      designTitle: plan.title,
      skus,
      spec,
      matchedItems: [],
      needsDesignConfirmationItems,
      needsSelectionItems,
      missingItems,
      message: `已通过自家商品图与历史订单号在 Canva 找到候选设计，请向用户展示对照图并确认哪个是对应设计（确认后会自动记住，且绝不修改原设计）：\n${summaryLines.join('\n')}`,
    };
  }

  if (!matchedItems.length) {
    const missingSkus = missingItems.map(i => i.sku).filter(Boolean);
    const needSkus = needsSelectionItems.map(i => i.sku).filter(Boolean);
    const candidateNames = [...new Set(needsSelectionItems.flatMap(i => (i.candidates || []).map(c => c.name)))];
    const message = needsSelectionItems.length
      ? `已找到候选 Canva 模板（${candidateNames.join('、')}），但需先为 SKU「${needSkus.join(' / ')}」确认样例页、字体表页和图案表页后再生成。`
      : `未在 Canva 找到仓库 SKU「${missingSkus.join(' / ') || skus.join(' / ')}」对应的产品样例或模板，请先在 Canva 准备该产品的样例模板后再试。`;
    return {
      ok: false,
      noTemplate: true,
      designId: plan.id,
      designTitle: plan.title,
      skus,
      spec,
      matchedItems: [],
      needsDesignConfirmationItems: [],
      needsSelectionItems,
      missingItems,
      message,
    };
  }

  const checklistLines = matchedItems.map((item, idx) => {
    const kindNote = item.kind === 'order-design'
      ? `Canva 历史订单设计「${item.template}」（复制后新建，不改原设计${item.remembered ? '，已记住' : ''}）`
      : `Canva 模板「${item.template}」第 ${item.examplePage} 页（${item.pieces} 件${item.remembered ? '，已记住' : ''}）`;
    const styleNote = item.kind === 'order-design'
      ? `｜刻字：\`${item.text}\``
      : `｜刻字：\`${item.text}\`｜字体：${item.font || `#${item.canvaFont}`}｜图案：${item.design || `#${item.canvaDesign}`}`;
    return `${idx + 1}. SKU \`${item.sku}\` → ${kindNote}${styleNote}`;
  });
  if (needsDesignConfirmationItems.length) {
    checklistLines.push(`待图对照确认 SKU：${needsDesignConfirmationItems.map(i => `${i.sku}（候选：${(i.candidates || []).slice(0, 3).map(c => c.name).join(' / ')}）`).join('；')}`);
  }
  if (needsSelectionItems.length) {
    checklistLines.push(`待选页 SKU：${needsSelectionItems.map(i => `${i.sku}（候选模板：${(i.candidates || []).map(c => c.name).join(' / ')}）`).join('；')}`);
  }
  if (missingItems.length) {
    checklistLines.push(`暂无 Canva 样例的 SKU：${missingItems.map(i => i.sku).join('、')}`);
  }

  return {
    ok: true,
    stage: 'awaiting_confirmation',
    designId: plan.id,
    designTitle: plan.title,
    skus,
    spec,
    matchedItems,
    needsDesignConfirmationItems,
    needsSelectionItems,
    missingItems,
    confirmationChecklist: checklistLines.join('\n'),
    message: `已找到可用 Canva 样例（${matchedItems.length}/${skus.length} 个 SKU）。请向用户列出以下样例与贴字内容，等待用户明确确认后再执行生成：\n${checklistLines.join('\n')}`,
  };
}

export function decodeImageDataUrl(dataUrl) {
  const match = /^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || '').trim());
  if (!match) throw new Error('Canva 导出的效果图格式无效（仅支持 JPG / PNG）');
  const mimeSub = match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buffer.length) throw new Error('Canva 导出的效果图内容为空');
  const isPng = buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  const isJpg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const ext = isPng ? 'png' : (isJpg ? 'jpg' : (mimeSub === 'png' ? 'png' : 'jpg'));
  const mimeType = ext === 'png' ? 'image/png' : 'image/jpeg';
  return { ext, mimeType, buffer };
}

function writeFileAtomic(targetPath, bytes) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmp = `${targetPath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, targetPath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function resolveInsideWorkspace(workspaceDir, relPath) {
  const root = fs.realpathSync(path.resolve(workspaceDir));
  const full = path.resolve(root, relPath);
  const rel = path.relative(root, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`文件路径超出工作区边界：${relPath}`);
  }
  return full;
}

export function buildMockupDesignName(planId, version = 1) {
  const shortId = String(planId || 'plan').replace(/^des_/, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || 'plan';
  return `MEISHU-${shortId}-v${Math.max(1, Number(version) || 1)}`;
}

// 执行阶段：必须 confirm === true 后才调用 Canva 贴字导出并保存到 <workspace>/<shopFolder>/新品设计/。
// 不切前台、不删任何 Canva 设计、保留历史效果图文件。
export async function generateDesignMockup({
  plan,
  prepared,
  confirm = false,
  version = 1,
  adjustment = undefined,
  workspaceDir,
  shopFolder,
  skuMapPath = null,
  cdpPort = DEFAULT_CDP_PORT,
  now = () => new Date(),
  signal,
  io = createMockupIo(),
} = {}) {
  if (confirm !== true) {
    const err = new Error('生成效果图前必须先经用户确认，未确认时不会操作 Canva');
    err.code = 'CONFIRMATION_REQUIRED';
    throw err;
  }
  if (!plan?.id) throw new Error('缺少设计方案信息');
  if (!prepared || !Array.isArray(prepared.matchedItems) || !prepared.matchedItems.length) {
    throw new Error('缺少已确认的 Canva 样例清单，请先准备并确认样例');
  }
  if (!workspaceDir || !shopFolder) throw new Error('缺少工作区或店铺目录配置');

  await ensureDedicatedBrowserReady({ cdpPort, io });

  const safeVersion = Math.max(1, positiveInt(version) || 1);
  const designName = buildMockupDesignName(plan.id, safeVersion);
  const materialCache = new Map();
  const allTexts = [...new Set(prepared.matchedItems.map(i => i.text).filter(Boolean))];

  const subDir = path.join(shopFolder, '新品设计');
  const fullSubDir = path.join(path.resolve(workspaceDir), subDir);
  fs.mkdirSync(fullSubDir, { recursive: true });
  resolveInsideWorkspace(workspaceDir, subDir);

  const mdStem = plan.fileName
    ? plan.fileName.replace(/\.md$/i, '')
    : `${safeFileSlug(plan.title, 'design')}-${String(plan.id).slice(-6)}`;

  let firstProof = null;
  let canvaDesignPath = '';
  let canvaDesignUrl = '';
  const savedItems = [];
  const savedAbsolutePaths = [];
  const captures = [];
  const rememberedUpdates = [];

  for (let index = 0; index < prepared.matchedItems.length; index++) {
    signal?.throwIfAborted();
    const item = prepared.matchedItems[index];
    const isOrderDesign = item.kind === 'order-design'
      || (!item.fontPage && !item.designPage && (item.source === 'user-selected-design' || item.source === 'remembered-sku-match'));
    const confirmed = {
      kind: isOrderDesign ? 'order-design' : 'template',
      designId: item.designId || extractCanvaDesignId(item.templateUrl) || '',
      template: item.template,
      templateUrl: item.templateUrl,
      examplePage: item.examplePage || 1,
      fontPage: item.fontPage,
      designPage: item.designPage,
      font: item.font,
      design: item.design,
      canvaFont: item.canvaFont,
      canvaDesign: item.canvaDesign,
      ...(item.cutterRows ? { cutterRows: true } : {}),
    };
    const canvaItem = {
      listingId: item.listingId || `meishu-${normalizeSkuKey(item.sku)}`,
      sku: item.sku,
      pieces: item.pieces || 1,
      text: item.text,
      font: item.canvaFont || 1,
      design: item.canvaDesign || 1,
    };
    const prior = firstProof ? { designPath: firstProof.designPath, designName: firstProof.designName } : undefined;
    const proof = isOrderDesign
      ? await io.createCanvaMockupFromDesign(
          confirmed,
          canvaItem,
          designName,
          signal,
          adjustment,
          prior,
          prepared.matchedItems.length,
          index,
          cdpPort,
        )
      : await io.createCanvaProof(
          confirmed,
          canvaItem,
          designName,
          signal,
          adjustment,
          prior,
          prepared.matchedItems.length,
          index,
          materialCache,
          allTexts.length ? allTexts : [item.text],
        );
    if (!proof?.dataUrl) throw new Error(`Canva 未返回 SKU「${item.sku}」的效果图`);
    if (!firstProof) firstProof = proof;

    if (skuMapPath && item.remember !== false && (item.source === 'user-selected-design' || item.source === 'explicit-template' || isOrderDesign)) {
      const remembered = saveRememberedSkuMatch(skuMapPath, {
        ...item,
        kind: isOrderDesign ? 'order-design' : 'template',
        template: proof.template || item.template,
        examplePage: proof.examplePage ?? item.examplePage ?? 1,
        font: proof.font || item.font || '',
        design: proof.design || item.design || '',
      }, { now });
      if (remembered) rememberedUpdates.push(remembered);
    }

    if (proof.designPath) {
      canvaDesignPath = proof.designPath;
      canvaDesignUrl = `https://${CANVA_HOST}${proof.designPath.startsWith('/') ? '' : '/'}${proof.designPath}`;
    } else if (proof.designUrl && validCanvaEditUrl(proof.designUrl)) {
      canvaDesignUrl = validCanvaEditUrl(proof.designUrl);
      canvaDesignPath = new URL(canvaDesignUrl).pathname;
    }

    const decoded = decodeImageDataUrl(proof.dataUrl);
    const suffix = prepared.matchedItems.length > 1
      ? `-效果图-v${safeVersion}-${index + 1}-${safeFileSlug(item.sku, `part${index + 1}`)}.${decoded.ext}`
      : `-效果图-v${safeVersion}.${decoded.ext}`;
    const fileName = `${mdStem}${suffix}`;
    const relPath = path.join(subDir, fileName).replaceAll('\\', '/');
    const targetFull = resolveInsideWorkspace(workspaceDir, relPath);
    writeFileAtomic(targetFull, decoded.buffer);

    savedAbsolutePaths.push(targetFull);
    savedItems.push({
      sku: item.sku,
      pieces: item.pieces || 1,
      text: item.text,
      template: proof.template || item.template,
      templateUrl: item.templateUrl || '',
      examplePage: proof.examplePage ?? item.examplePage,
      font: proof.font || item.font || '',
      design: proof.design || item.design || '',
      canvaFont: item.canvaFont || 1,
      canvaDesign: item.canvaDesign || 1,
      format: decoded.ext,
      fileName,
      workspaceRelPath: relPath,
      placementWarning: proof.placement?.warning || null,
    });
    captures.push({
      sku: item.sku,
      title: `Canva · ${plan.title} · ${item.sku} · 效果图 v${safeVersion}`,
      url: canvaDesignUrl || item.templateUrl || '',
      dataUrl: proof.dataUrl,
      workspaceRelPath: relPath,
      format: decoded.ext,
    });
  }

  const createdAt = (typeof now === 'function' ? now() : new Date()).toISOString();
  const primary = savedItems[0];
  const mockup = {
    id: `mck_${randomUUID().slice(0, 8)}`,
    version: safeVersion,
    createdAt,
    canvaDesignName: designName,
    canvaDesignPath: canvaDesignPath || null,
    canvaDesignUrl: canvaDesignUrl || null,
    template: primary.template,
    templateUrl: primary.templateUrl || null,
    engravingText: primary.text,
    format: primary.format,
    workspaceRelPath: primary.workspaceRelPath,
    workspaceRelPaths: savedItems.map(i => i.workspaceRelPath),
    items: savedItems,
  };

  return {
    ok: true,
    mockup,
    files: savedAbsolutePaths,
    captures,
    rememberedUpdates,
  };
}
