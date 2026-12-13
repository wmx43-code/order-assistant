// 店铺美术子智能体：竞品爆款趋势分析（多日快照，潜力/稳定/乏力）+ 新品设计（严格限自家产品/仓库已有货物）。
// 不依赖 Electron，供主进程 registerIpc 和独立 stdio MCP 进程（scoped-mcp.mjs）共同导入。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { dedicatedPort } from '../../lib/dedicated-port.mjs';
import {
  findSheetMatches,
  loadProductSheet,
  normalizeLookup,
  resolveProductSheetSource,
  salesNameAliases,
} from '../sku/product-sheet.mjs';
import { compactKey, significantTokens } from '../sku/text.mjs';
import {
  defaultCacheDir,
  findCachedShop,
  shopFolderName,
  shopWorkspaceFolder,
} from '../shops/cache.mjs';
import { defaultWorkspace, ensureWorkspace, workspacePath } from './workspace.mjs';
import {
  DEFAULT_MAX_ITEMS,
  TREND_LABELS,
  analyzeTrends,
  fetchPublicEtsySnapshot,
  formatLocalDate,
  listSnapshots,
  normalizeDateKey,
  recordSnapshot,
  safeShopKey,
} from '../../lib/etsy-trends.mjs';
import { readDxmWeeklySales } from '../../lib/dxm-shop.mjs';
import { salesDate, salesWindow } from '../../lib/dxm-sales.mjs';
import {
  canonicalCanvaEditUrl,
  createMockupIo,
  decodeImageDataUrl,
  extractCanvaDesignId,
  forgetRememberedSkuMatch,
  loadRememberedSkuMatches,
  saveRememberedSkuMatch,
} from '../../lib/meishu-mockup.mjs';
import {
  AI_MOCKUP_SLOTS,
  REAL_PHOTO_MAX_COUNT,
  createAiImageIo,
  detectImageBufferFormat,
  generateDesignAiMockup,
  prepareDesignAiMockup,
  regenerateDesignAiMockupSlots,
} from '../../lib/meishu-ai-image.mjs';

import defaultThemesConfig from './meishu-themes.json' with { type: 'json' };

const DESIGNS_VERSION = 1;
const MOCKUP_PREP_TTL_MS = 30 * 60 * 1000;
const MOCKUP_PREP_MAX = 50;
const MOCKUP_JOB_FINISHED_TTL_MS = 30 * 60 * 1000;
const MOCKUP_JOB_FINISHED_MAX = 50;
const MOCKUP_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
const MOCKUP_READ_MAX_BYTES = 12 * 1024 * 1024;
const IMAGE_MIME_BY_EXT = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
});
const DESIGN_STATUSES = new Set(['draft', 'approved', 'archived']);
const DESIGN_STATUS_LABELS = Object.freeze({
  draft: '草稿',
  approved: '已采纳',
  archived: '已归档',
});

export const MEISHU_DESIGN_OUTPUT_RULE = [
  '新品设计严格按「店铺设计表」格式与思维导图配置（meishu_list_themes）输出：',
  '1) 主题=导图主题；细分场景=导图细分场景+产品组合；文字模板从关键词选；背景提示词从元素选；TAG 参考关键词和词表并以 " / " 分隔；节日可按当前日期优先临近的（建议，不强制）。',
  '2) 成本取自自家产品表，组合成本按各件相加；定制成本没有就留空并标「待补」，绝不编造；70%off 标价 = 成本÷0.3（保留1位小数向上取整），75%off 标价 = 成本÷0.25（保留1位小数向上取整）。',
  '3) 对话回复给方案时，只输出这张设计表的内容，再加一句简短结论；不写长段解释、依据或打样重点。',
].join('\n');

let cachedThemesConfig = null;

function resolveNthWeekdayDate(year, month, weekday, nth) {
  const firstDay = new Date(year, month - 1, 1);
  const delta = (weekday - firstDay.getDay() + 7) % 7;
  const day = 1 + delta + (nth - 1) * 7;
  return new Date(year, month - 1, day);
}

function nextHolidayOccurrence(holiday, refDate) {
  if (!holiday || typeof holiday !== 'object') return null;
  const base = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
  const candidates = [base.getFullYear(), base.getFullYear() + 1].map(year => {
    if (holiday.type === 'fixed') {
      return new Date(year, holiday.month - 1, holiday.day);
    }
    if (holiday.type === 'nthWeekday') {
      return resolveNthWeekdayDate(year, holiday.month, holiday.weekday, holiday.nth);
    }
    return null;
  }).filter(Boolean);

  for (const dt of candidates) {
    const daysAway = Math.round((dt.getTime() - base.getTime()) / 86400000);
    if (daysAway >= 0) {
      return {
        date: formatLocalDate(dt),
        daysAway,
      };
    }
  }
  return null;
}

export function loadDesignThemes({ now } = {}) {
  if (!cachedThemesConfig) {
    cachedThemesConfig = defaultThemesConfig;
  }
  const ref = now instanceof Date ? now : (typeof now === 'function' ? now() : nowDate());
  const upcomingHolidays = [];
  for (const theme of cachedThemesConfig.themes || []) {
    for (const scenario of theme.scenarios || []) {
      if (!scenario.holiday) continue;
      const next = nextHolidayOccurrence(scenario.holiday, ref);
      if (!next) continue;
      upcomingHolidays.push({
        themeId: theme.id,
        themeLabel: theme.label,
        scenarioId: scenario.id,
        scenarioLabel: scenario.label,
        date: next.date,
        daysAway: next.daysAway,
      });
    }
  }
  upcomingHolidays.sort((a, b) => a.daysAway - b.daysAway);
  return {
    version: cachedThemesConfig.version || 1,
    title: cachedThemesConfig.title || '',
    themes: cachedThemesConfig.themes || [],
    commonTags: cachedThemesConfig.commonTags || [],
    asOf: formatLocalDate(ref),
    upcomingHolidays,
  };
}

// 价格公式：保留 1 位小数向上取整（核对设计表 14 行实数全部吻合）
export function ceilTo1Decimal(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.ceil(n * 10 - 1e-9) / 10;
}

export function toOptionalCost(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || /^(待补|-|—|无|null|n\/a)$/i.test(trimmed)) return null;
    const cleaned = trimmed.replace(/^[$￥¥]\s*/, '');
    if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

export function formatPriceNumber(value) {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return String(Number(n.toFixed(2)));
}

export function calcDiscountListPrice(cost, offPercent) {
  const c = toOptionalCost(cost);
  if (c === null) return null;
  const divisor = offPercent === 75 ? 0.25 : 0.3;
  return ceilTo1Decimal(c / divisor);
}

export function calculateDesignRowPricing({ costPlain, costCustom, doubleSidedCost, doubleSided } = {}) {
  const plain = toOptionalCost(costPlain);
  const custom = toOptionalCost(costCustom);
  const dsCost = toOptionalCost(doubleSidedCost);
  let dsText = cleanText(doubleSided, 60);
  if (!dsText && dsCost !== null) {
    const ds70 = calcDiscountListPrice(dsCost, 70);
    dsText = `${formatPriceNumber(dsCost)}/${formatPriceNumber(ds70)}`;
  }
  return {
    costPlain: plain,
    costCustom: custom,
    price70Plain: plain !== null ? calcDiscountListPrice(plain, 70) : null,
    price70Custom: custom !== null ? calcDiscountListPrice(custom, 70) : null,
    price75Plain: plain !== null ? calcDiscountListPrice(plain, 75) : null,
    price75Custom: custom !== null ? calcDiscountListPrice(custom, 75) : null,
    doubleSided: dsText,
  };
}

export function extractProductCosts(specs = {}) {
  let plain = null;
  let custom = null;
  if (!specs || typeof specs !== 'object') return { plain, custom };

  for (const [rawKey, rawVal] of Object.entries(specs)) {
    const key = String(rawKey ?? '').trim();
    const val = String(rawVal ?? '').trim();
    if (!val) continue;

    // 1) 显式「不定制成本 / 基础成本 / 成本」列（优先匹配，避免「不定制成本」被误判为「定制成本」）
    if (/不定制.*成本|基础.*成本|单件成本|成本价|成本价格|^成本$|plain\s*cost|^cost$/i.test(key)) {
      const parsed = toOptionalCost(val);
      if (parsed !== null) plain = parsed;
      continue;
    }
    // 2) 显式「定制成本」列
    if (/定制.*成本|成本.*定制|custom\s*cost/i.test(key)) {
      const parsed = toOptionalCost(val);
      if (parsed !== null) custom = parsed;
      continue;
    }
    // 3) 综合「产品价格和信息参数」列：仅提取无歧义的单品明确数字，不编造定制成本
    if (/价格|price/i.test(key)) {
      const direct = toOptionalCost(val);
      if (direct !== null && plain === null) {
        plain = direct;
        continue;
      }
      // 跳过包含多个尺码/子件的文本（避免把某一个尺码价格当成全系列成本）
      const hasMultipleSizes = /\bS\s*[:：]/i.test(val) && /\bM\s*[:：]/i.test(val);
      const hasSubSkuList = (val.match(/[A-Z]{2,}-[A-Z0-9]+/g) || []).length >= 2;
      if (hasMultipleSizes || hasSubSkuList) continue;

      if (plain === null) {
        const plainMatch = /(?:不定制(?:成本|价|价格)?|套装价格|价格|单价)\s*[:：]?\s*[$￥¥]?\s*(\d+(?:\.\d+)?)/i.exec(val)
          || /^[^0-9\n]{0,12}(\d+(?:\.\d+)?)\s*(?:元|usd|\$)/i.exec(val);
        if (plainMatch) {
          const n = toOptionalCost(plainMatch[1]);
          if (n !== null) plain = n;
        }
      }
      if (custom === null) {
        const customMatch = /定制(?:成本|价|价格)\s*[:：]?\s*[$￥¥]?\s*(\d+(?:\.\d+)?)/i.exec(val);
        if (customMatch) {
          const n = toOptionalCost(customMatch[1]);
          if (n !== null) custom = n;
        }
      }
    }
  }
  return { plain, custom };
}

export function sumProductCosts(products = []) {
  const list = (products || []).filter(Boolean);
  if (!list.length) return { plain: null, custom: null };
  const allHavePlain = list.every(p => typeof p?.costs?.plain === 'number' && Number.isFinite(p.costs.plain));
  const allHaveCustom = list.every(p => typeof p?.costs?.custom === 'number' && Number.isFinite(p.costs.custom));
  const plain = allHavePlain
    ? Math.round(list.reduce((s, p) => s + p.costs.plain, 0) * 100) / 100
    : null;
  const custom = allHaveCustom
    ? Math.round(list.reduce((s, p) => s + p.costs.custom, 0) * 100) / 100
    : null;
  return { plain, custom };
}

// 避免按泛化电商词（gift/custom/personalized 等）误匹配到非自家产品。
const GENERIC_TOKENS = new Set([
  'gift', 'gifts', 'custom', 'customized', 'personalized', 'personalised', 'handmade',
  'engraved', 'wedding', 'anniversary', 'birthday', 'christmas', 'mothers', 'fathers',
  'housewarming', 'decor', 'decoration', 'vintage', 'rustic', 'modern', 'minimalist',
  'unique', 'special', 'set', 'pack', 'kit', 'piece', 'pieces', 'small', 'medium', 'large',
  'black', 'white', 'brown', 'wood', 'wooden', 'metal', 'best', 'seller', 'bestseller',
  'home', 'kitchen', 'party', 'favor', 'favors', 'idea', 'ideas', 'present', 'for', 'him', 'her',
  '定制', '刻字', '礼物', '礼品', '套装', '组合', '创意', '手工', '现货', '包邮', '新款',
]);

let runtimeConfig = {
  dataDir: null,
  workspaceDir: null,
  cacheDir: null,
  matchesDir: null,
  skuMapPath: null,
  cdpPort: undefined,
  salesReader: undefined,
  productSheetPath: undefined,
  fetcher: undefined,
  ads: undefined,
  mockupIo: undefined,
  aiImageIo: undefined,
  compareImages: undefined,
  rateLimit: undefined,
  now: () => new Date(),
};

const pendingMockupPreparations = new Map();
const mockupJobs = new Map();

let ipcBridge = {
  notify: null,
  sessions: null,
};

export function configureMeishu(overrides = {}) {
  runtimeConfig = { ...runtimeConfig, ...overrides };
}

export function resetMeishuConfig() {
  pendingMockupPreparations.clear();
  mockupJobs.clear();
  runtimeConfig = {
    dataDir: null,
    workspaceDir: null,
    cacheDir: null,
    matchesDir: null,
    skuMapPath: null,
    cdpPort: undefined,
    salesReader: undefined,
    productSheetPath: undefined,
    fetcher: undefined,
    ads: undefined,
    mockupIo: undefined,
    aiImageIo: undefined,
    compareImages: undefined,
    rateLimit: undefined,
    now: () => new Date(),
  };
}

function resolveCanvaMatchesDir() {
  if (runtimeConfig.matchesDir) return path.resolve(runtimeConfig.matchesDir);
  if (process.env.ORDER_ASSISTANT_CANVA_MATCHES_DIR?.trim()) {
    return path.resolve(process.env.ORDER_ASSISTANT_CANVA_MATCHES_DIR.trim());
  }
  return path.join(path.dirname(defaultCacheDir()), 'canva-matches');
}

export function resolveSkuMapPath(shop) {
  if (runtimeConfig.skuMapPath) return path.resolve(runtimeConfig.skuMapPath);
  const dataDir = resolveMeishuDataDir();
  const key = shopIdentityKey(shop);
  return path.join(dataDir, safeShopKey(key), 'sku-matches.json');
}

function loadShopEvidenceContext(shop) {
  const dir = runtimeConfig.cacheDir || defaultCacheDir();
  let cachedShop = null;
  try {
    cachedShop = findCachedShop({
      dir,
      envId: shop?.envId,
      shopName: shop?.name || shop?.shopName,
    })?.shop || null;
  } catch {
    cachedShop = null;
  }

  const listingGalleries = [];
  const envId = String(shop?.envId || cachedShop?.envId || '').trim();
  const shopName = String(shop?.name || shop?.shopName || cachedShop?.shopName || cachedShop?.name || '').trim().toLowerCase();
  if (envId && shopName) {
    try {
      const shopHash = createHash('sha256').update(JSON.stringify([envId, shopName])).digest('hex');
      const galleryDir = path.join(dir, 'listing-galleries', shopHash);
      if (fs.existsSync(galleryDir)) {
        const files = fs.readdirSync(galleryDir).filter(f => f.endsWith('.json')).slice(0, 50);
        for (const file of files) {
          try {
            const parsed = JSON.parse(fs.readFileSync(path.join(galleryDir, file), 'utf8'));
            if (parsed?.gallery && typeof parsed.gallery === 'object') {
              listingGalleries.push({
                listingId: String(parsed.listingId || path.basename(file, '.json')),
                title: parsed.gallery.title || '',
                images: Array.isArray(parsed.gallery.images) ? parsed.gallery.images : [],
                dataUrl: typeof parsed.gallery.dataUrl === 'string' ? parsed.gallery.dataUrl : null,
              });
            }
          } catch {
            // 忽略单条损坏的商品图册缓存
          }
        }
      }
    } catch {
      // 忽略图册目录读取失败
    }
  }

  return {
    envId,
    cachedShop,
    listingGalleries,
    shopName: String(shop?.name || shop?.shopName || cachedShop?.shopName || cachedShop?.name || '').trim(),
    displayName: String(shop?.displayName || cachedShop?.displayName || '').trim(),
  };
}

function parseDataUrlParts(dataUrl) {
  const m = /^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || '').trim());
  if (!m) return null;
  return { mimeType: m[1].toLowerCase(), data: m[2].replace(/\s+/g, '') };
}

function parseVisualCompareJson(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : text;
  const start = body.indexOf('[');
  const end = body.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(body.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// 懒加载多模态 CLI 视觉对照：避免在文件顶层 import cli.mjs（防止影响测试模块缓存）。
export async function defaultVisualCompareImages({
  sku,
  productTitle,
  ownProductImage,
  candidates = [],
  modelId = null,
  signal,
} = {}) {
  const ownParts = parseDataUrlParts(ownProductImage?.dataUrl);
  const validCandidates = (candidates || [])
    .map(c => ({ candidate: c, parts: parseDataUrlParts(c?.thumbnailDataUrl) }))
    .filter(x => x.parts && x.candidate?.designId)
    .slice(0, 6);
  if (!ownParts || !validCandidates.length) return null;

  let clis = [];
  try {
    const { detectClis } = await import('./agent/cli-detect.mjs');
    clis = await detectClis();
  } catch {
    return null;
  }
  const available = (clis || []).filter(c => c?.available && (c.id === 'claude' || c.id === 'codex'));
  if (!available.length) return null;

  let pickedCli = null;
  let pickedModel = null;
  if (modelId && String(modelId).includes(':')) {
    const [cid, mid] = String(modelId).split(':');
    const found = available.find(c => c.id === cid);
    if (found) {
      pickedCli = found;
      pickedModel = mid || found.defaultModel || 'default';
    }
  }
  if (!pickedCli) {
    pickedCli = available.find(c => c.id === 'claude') || available[0];
    pickedModel = pickedCli.defaultModel || pickedCli.models?.[0]?.id || 'default';
  }

  let runCli;
  try {
    ({ runCli } = await import('./agent/cli.mjs'));
  } catch {
    return null;
  }

  const promptLines = [
    `图 1 是我们自家 Etsy 商品的参考图（SKU: ${sku}，品名: ${productTitle || sku}）。`,
    `图 2 到图 ${validCandidates.length + 1} 是 Canva 里的候选设计缩略图，依次对应：`,
    ...validCandidates.map((x, idx) => `- 图 ${idx + 2}: designId="${x.candidate.designId}", 名称="${x.candidate.name}"`),
    '请判断每张 Canva 候选图是否画的是图 1 同一种实体产品（忽略刻字内容、背景、拍摄角度或线稿/矢量差异，重点看产品器型、轮廓、组件结构）。',
    '只输出严格 JSON 数组，不要输出任何多余解释：',
    '[{"designId":"...","score":0到100整数,"matched":true或false,"reason":"不超过16字的简短中文判断"}]',
  ];

  const blocks = [
    { type: 'image', mimeType: ownParts.mimeType, data: ownParts.data },
    ...validCandidates.map(x => ({ type: 'image', mimeType: x.parts.mimeType, data: x.parts.data })),
  ];
  const attachmentInput = {
    async blocks() {
      return blocks;
    },
  };

  let raw = '';
  const timeoutSignal = AbortSignal.timeout(35_000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  try {
    await runCli({
      cli: pickedCli,
      model: pickedModel,
      settings: { maxSteps: 1 },
      tools: [],
      restricted: true,
      signal: combinedSignal,
      cwd: os.tmpdir(),
      attachmentInput,
      messages: [
        { role: 'system', content: '你是电商产品图与 Canva 设计稿的视觉比对助手。只返回 JSON 数组。' },
        { role: 'user', content: promptLines.join('\n') },
      ],
      event: (item) => { if (item?.type === 'text-delta' && item.text) raw += item.text; },
      onClose: () => {},
      permission: () => { throw Error('视觉比对不使用工具'); },
      call: async () => ({ ok: false, error: '视觉比对不使用工具' }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }

  const parsed = parseVisualCompareJson(raw);
  if (!parsed) return null;
  return parsed
    .filter(item => item && typeof item.designId === 'string')
    .map(item => ({
      designId: item.designId.trim(),
      score: Math.max(0, Math.min(100, Math.round(Number(item.score) || 0))),
      matched: typeof item.matched === 'boolean' ? item.matched : Number(item.score) >= 60,
      reason: typeof item.reason === 'string' ? item.reason.trim().slice(0, 40) : '',
    }));
}

function resolveMockupIo(modelId = null) {
  if (runtimeConfig.mockupIo) return runtimeConfig.mockupIo;
  const compareImages = runtimeConfig.compareImages !== undefined
    ? runtimeConfig.compareImages
    : (args) => defaultVisualCompareImages({ ...args, modelId });
  return createMockupIo({ compareImages });
}

function resolveAiImageIo() {
  if (runtimeConfig.aiImageIo) return runtimeConfig.aiImageIo;
  return createAiImageIo();
}

function nowDate() {
  return typeof runtimeConfig.now === 'function' ? runtimeConfig.now() : new Date();
}

export function resolveMeishuDataDir() {
  if (runtimeConfig.dataDir) return path.resolve(runtimeConfig.dataDir);
  if (process.env.ORDER_ASSISTANT_MEISHU_DIR?.trim()) {
    return path.resolve(process.env.ORDER_ASSISTANT_MEISHU_DIR.trim());
  }
  return path.join(path.dirname(defaultCacheDir()), 'meishu');
}

function resolveWorkspaceDir() {
  if (runtimeConfig.workspaceDir) return ensureWorkspace(path.resolve(runtimeConfig.workspaceDir));
  const settingsFile = path.join(path.dirname(defaultCacheDir()), 'settings.json');
  try {
    if (fs.existsSync(settingsFile)) {
      const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      if (typeof parsed?.workspaceDir === 'string' && parsed.workspaceDir.trim()) {
        return ensureWorkspace(parsed.workspaceDir);
      }
    }
  } catch {
    // 读设置失败时退回默认工作区
  }
  return ensureWorkspace(defaultWorkspace);
}

function shopIdentityKey(shop) {
  const key = String(shop?.envId || shop?.name || shop?.shopName || '').trim();
  if (!key) throw new Error('缺少当前店铺信息');
  return key;
}

function resolveShopEnvId(shop) {
  const direct = String(shop?.envId || '').trim();
  if (direct) return direct;
  const shopName = String(shop?.name || shop?.shopName || '').trim();
  if (!shopName) return '';
  try {
    const dir = runtimeConfig.cacheDir;
    const found = findCachedShop({ ...(dir ? { dir } : {}), shopName });
    return String(found?.shop?.envId || '').trim();
  } catch {
    return '';
  }
}

function resolveShopFolder(shop) {
  const cacheOpts = runtimeConfig.cacheDir ? { dir: runtimeConfig.cacheDir } : undefined;
  return shopWorkspaceFolder(shop, cacheOpts) || shopFolderName(shop?.displayName || shop?.name || shop?.shopName || shop?.envId || 'shop');
}

function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// ---------- 自家产品 / 仓库已有货物目录与严格守门 ----------

function productTokens(text) {
  return significantTokens(text).filter(tok => !GENERIC_TOKENS.has(tok) && tok.length >= 2);
}

function extractParentheticalHints(text) {
  const hints = [];
  const re = /[（(]([^）)]+)[）)]/g;
  let match;
  while ((match = re.exec(String(text ?? '')))) {
    for (const part of match[1].split(/[-_/、,，\s]+/)) {
      const clean = part.trim();
      if (clean.length >= 2 && !/^\d+(?:inch|cm|mm|oz|g|ml)?$/i.test(clean)) hints.push(clean);
    }
  }
  return [...new Set(hints)];
}

export async function loadOwnCatalog({ shop, productSheetPath, cacheDir } = {}) {
  const explicitSheetPath = productSheetPath ?? runtimeConfig.productSheetPath;
  const resolvedSource = explicitSheetPath
    ? { source: 'explicit', path: explicitSheetPath }
    : resolveProductSheetSource();

  let sheet;
  let sheetWarning = null;
  try {
    sheet = await loadProductSheet(explicitSheetPath);
  } catch (error) {
    sheet = null;
    sheetWarning = error instanceof Error ? error.message : String(error);
  }

  let cachedShop = null;
  try {
    const dir = cacheDir ?? runtimeConfig.cacheDir;
    const found = findCachedShop({
      ...(dir ? { dir } : {}),
      envId: shop?.envId,
      shopName: shop?.name || shop?.shopName,
    });
    cachedShop = found?.shop || null;
  } catch {
    cachedShop = null;
  }

  const items = [];
  const byRow = new Map();

  if (sheet && !sheet.missing) {
    for (const row of sheet.rows || []) {
      const skuText = String(row.warehouseSku || '').trim();
      const salesName = String(row.salesName || '').trim();
      if (!skuText && !salesName) continue;
      // 只有填写了仓库 SKU（或有效编码）的行才算仓库已有货物
      if (!skuText) continue;

      const aliases = salesNameAliases(salesName);
      const skuHints = extractParentheticalHints(skuText);
      const specs = Object.fromEntries(
        Object.entries(row.values || {}).filter(([k]) => !/销售产品名|sales\s*name|仓库\s*SKU|warehouse\s*sku/i.test(k)),
      );
      const entry = {
        id: `sheet-${row.rowNumber}`,
        source: 'product-sheet',
        inWarehouse: true,
        inShop: false,
        rowNumber: row.rowNumber,
        salesName: salesName || skuText.split(/\r?\n/)[0].trim(),
        aliases,
        skuHints,
        warehouseSku: skuText,
        warehouseCodes: row.warehouseCodes || [],
        primaryCode: (row.warehouseCodes && row.warehouseCodes[0]) || skuText.split(/\r?\n/)[0].trim(),
        specs,
        costs: extractProductCosts(specs),
        shopOrderCount: 0,
        shopSkus: [],
      };
      items.push(entry);
      byRow.set(row.rowNumber, entry);
    }
  }

  // 关联本店已导入 Etsy 订单，标记哪些仓库货物本店已在售；若未导入产品表，则以本店在售 SKU 作为自家产品兜底。
  const shopUnmapped = new Map();
  for (const order of cachedShop?.orders || []) {
    for (const orderItem of order.items || []) {
      const queries = [orderItem.sku, orderItem.title].filter(Boolean);
      const matched = sheet && !sheet.missing ? findSheetMatches(sheet, queries, { limit: 1, minScore: 20 }) : [];
      if (matched.length && byRow.has(matched[0].row.rowNumber)) {
        const target = byRow.get(matched[0].row.rowNumber);
        target.inShop = true;
        target.shopOrderCount += Math.max(1, Number(orderItem.quantity) || 1);
        if (orderItem.sku && !target.shopSkus.includes(orderItem.sku)) target.shopSkus.push(orderItem.sku);
      } else if ((!sheet || sheet.missing) && orderItem.sku && orderItem.title) {
        const key = compactKey(orderItem.sku);
        if (!key) continue;
        if (!shopUnmapped.has(key)) {
          shopUnmapped.set(key, {
            id: `shop-${key}`,
            source: 'shop-orders',
            inWarehouse: false,
            inShop: true,
            rowNumber: null,
            salesName: String(orderItem.title).trim(),
            aliases: [String(orderItem.title).trim()],
            skuHints: [],
            warehouseSku: String(orderItem.sku).trim(),
            warehouseCodes: [String(orderItem.sku).trim()],
            primaryCode: String(orderItem.sku).trim(),
            specs: {},
            costs: { plain: null, custom: null },
            shopOrderCount: 0,
            shopSkus: [String(orderItem.sku).trim()],
          });
        }
        shopUnmapped.get(key).shopOrderCount += Math.max(1, Number(orderItem.quantity) || 1);
      }
    }
  }

  for (const entry of shopUnmapped.values()) items.push(entry);

  const warnings = [];
  if (sheetWarning) warnings.push(`产品表读取失败：${sheetWarning}`);
  if (!sheet || sheet.missing) {
    warnings.push(items.length
      ? '尚未导入产品万能理解表，当前仅按本店已售 SKU 作为自家产品范围；建议在设置中导入产品表以核对全部仓库已有货物。'
      : '尚未导入产品万能理解表且未找到本店已有商品，无法推荐新品；请先在设置中导入产品表。');
  }

  return {
    source: sheet && !sheet.missing ? resolvedSource.source : (items.length ? 'shop-orders' : 'none'),
    sheetPath: sheet && !sheet.missing ? sheet.path : null,
    sheetName: sheet && !sheet.missing ? sheet.sheetName : null,
    totalProducts: items.length,
    warehouseCount: items.filter(i => i.inWarehouse).length,
    shopMatchedCount: items.filter(i => i.inShop).length,
    items,
    warnings,
  };
}

function scoreProductMatch(trendItem, ownProduct) {
  const haystackText = [trendItem.title, ...(trendItem.tags || []), trendItem.query].filter(Boolean).join(' ');
  const haystackNorm = normalizeLookup(haystackText);
  const haystackKey = compactKey(haystackText);
  const haystackTokens = new Set(productTokens(haystackText));

  if (!haystackNorm) return { score: 0, matchedBy: null };

  // 1) SKU 编码精确命中
  for (const code of [...(ownProduct.warehouseCodes || []), ...(ownProduct.shopSkus || [])]) {
    const key = compactKey(code);
    if (key.length >= 4 && haystackKey.includes(key)) {
      return { score: 100, matchedBy: `SKU ${code}` };
    }
  }

  let bestScore = 0;
  let matchedBy = null;

  // 2) 产品别名完整短语命中（英文 >= 4 字符或中文 >= 2 字符，排除泛词）
  const phrases = [...(ownProduct.aliases || []), ...(ownProduct.skuHints || [])];
  for (const phrase of phrases) {
    const norm = normalizeLookup(phrase);
    if (!norm || GENERIC_TOKENS.has(norm)) continue;
    const isCjk = /[一-鿿]/.test(norm);
    const minLen = isCjk ? 2 : 4;
    if (norm.length < minLen) continue;
    const phraseCompact = compactKey(norm);

    if (haystackNorm.includes(norm) || (phraseCompact.length >= 6 && haystackKey.includes(phraseCompact))) {
      const score = 60 + Math.min(30, norm.length);
      if (score > bestScore) {
        bestScore = score;
        matchedBy = phrase;
      }
      continue;
    }

    // 3) 多核心词共同命中（至少 2 个非泛化实词匹配，防止只因 "board"/"cover" 误匹配）
    const tokens = productTokens(phrase);
    if (tokens.length >= 2) {
      let hits = 0;
      for (const tok of tokens) {
        if (haystackTokens.has(tok) || (tok.length >= 4 && haystackKey.includes(tok))) hits += 1;
      }
      if (hits >= 2) {
        const score = 25 + hits * 12;
        if (score > bestScore) {
          bestScore = score;
          matchedBy = phrase;
        }
      }
    }
  }

  return { score: bestScore, matchedBy };
}

export function matchTrendToOwnCatalog(trendItem, catalog, { limit = 3 } = {}) {
  const candidates = [];
  for (const product of catalog?.items || []) {
    const { score, matchedBy } = scoreProductMatch(trendItem, product);
    if (score >= 35) {
      candidates.push({
        id: product.id,
        salesName: product.salesName,
        warehouseSku: product.warehouseSku,
        primaryCode: product.primaryCode,
        warehouseCodes: product.warehouseCodes,
        inWarehouse: product.inWarehouse,
        inShop: product.inShop,
        shopOrderCount: product.shopOrderCount,
        specs: product.specs,
        score,
        matchedBy,
      });
    }
  }
  candidates.sort((a, b) => Number(b.inShop) - Number(a.inShop) || b.score - a.score);
  return candidates.slice(0, limit);
}

export function resolveOwnProductForDesign(catalog, { warehouseSku, productName } = {}) {
  const skuQuery = normalizeLookup(warehouseSku);
  const skuKey = compactKey(warehouseSku);
  const nameQuery = normalizeLookup(productName);
  if (!skuQuery && !nameQuery) {
    throw new Error('只能基于自家产品/仓库已有货物出新品设计方案，请指定自家仓库 SKU 或产品名');
  }

  for (const item of catalog?.items || []) {
    if (skuKey) {
      if (compactKey(item.warehouseSku) === skuKey || compactKey(item.primaryCode) === skuKey) return item;
      if ((item.warehouseCodes || []).some(c => compactKey(c) === skuKey)) return item;
      if ((item.shopSkus || []).some(c => compactKey(c) === skuKey)) return item;
      if (item.id === String(warehouseSku).trim()) return item;
    }
  }
  for (const item of catalog?.items || []) {
    if (nameQuery) {
      if (normalizeLookup(item.salesName) === nameQuery) return item;
      if ((item.aliases || []).some(a => normalizeLookup(a) === nameQuery)) return item;
    }
    if (skuQuery && normalizeLookup(item.warehouseSku).includes(skuQuery) && skuQuery.length >= 4) {
      return item;
    }
  }

  throw new Error(
    `只能基于自家产品/仓库已有货物出新品设计方案；未在自家产品表或本店已有货物中找到「${warehouseSku || productName}」`,
  );
}

// ---------- 竞品趋势采集 + 仅推荐自家货物分析 ----------

export async function captureShopTrendSnapshot({ shop, query, date, maxItems = DEFAULT_MAX_ITEMS, observedItems, signal }) {
  const dataDir = resolveMeishuDataDir();
  const key = shopIdentityKey(shop);

  let snapshot;
  if (Array.isArray(observedItems) && observedItems.length) {
    snapshot = {
      id: `snap_${randomUUID().slice(0, 8)}`,
      date: normalizeDateKey(date, nowDate),
      capturedAt: nowDate().toISOString(),
      query: String(query || '').trim() || 'manual-observation',
      sourceType: 'manual',
      sourceUrl: null,
      items: observedItems,
    };
  } else {
    snapshot = await fetchPublicEtsySnapshot(query, {
      envId: resolveShopEnvId(shop),
      date: date || salesDate(nowDate().getTime()),
      maxItems,
      signal,
      fetcher: runtimeConfig.fetcher,
      ads: runtimeConfig.ads,
      rateLimit: runtimeConfig.rateLimit,
      now: nowDate,
    });
  }

  if (!snapshot.items.length) throw Error('没有读到有效商品，已保留原趋势。请核对关键词或 Etsy 页面后重新生成。');
  const saved = recordSnapshot(dataDir, key, snapshot, { now: nowDate });
  const analysis = await analyzeShopTrends({ shop, query: saved.snapshot.query });
  return {
    snapshot: saved.snapshot,
    totalSnapshots: saved.totalSnapshots,
    analysis,
    warning: saved.warning,
  };
}

function actionAdviceFor(trend, ownProducts) {
  const primary = ownProducts[0];
  const label = primary ? `${primary.salesName}（${primary.primaryCode}）` : '自家对应货物';
  if (trend === 'potential') {
    return `优先跟进：使用仓库已有货物 ${label} 出原创差异化新品设计`;
  }
  if (trend === 'stable') {
    return `稳健优化：基于 ${label} 做节日/场景款延展或视觉升级`;
  }
  return `谨慎投入：该方向竞品已显乏力，${label} 避免照搬同质款式，建议切新场景或改版`;
}

function salesCachePath(shop) {
  return path.join(resolveMeishuDataDir(), safeShopKey(shopIdentityKey(shop)), 'weekly-sales.json');
}

function shopMerchant(shop) {
  return String(shop?.name || shop?.shopName || '').trim().toLowerCase();
}

function cachedWeeklySales(shop) {
  try {
    const saved = JSON.parse(fs.readFileSync(salesCachePath(shop), 'utf8'));
    if (saved.merchant !== shopMerchant(shop) || !saved.merchant || saved.sales?.days?.length !== 7 ||
        !Array.isArray(saved.sales.products) || !Array.isArray(saved.sales.listings)) return null;
    return { ...saved.sales, stale: saved.sales.days.at(-1).date !== salesDate(nowDate().getTime()) };
  } catch { return null; }
}

async function syncWeeklySales(shop) {
  const merchant = shopMerchant(shop);
  if (!merchant) throw Error('缺少当前店铺名，无法核对店小秘店铺');
  const sales = await (runtimeConfig.salesReader || readDxmWeeklySales)({
    dxm: { cdpPort: runtimeConfig.cdpPort ?? dedicatedPort, startUrl: 'https://www.dianxiaomi.com/web/order/paid' },
    envId: resolveShopEnvId(shop),
  }, merchant, nowDate());
  writeJsonAtomic(salesCachePath(shop), { merchant, sales });
}

function weeklyAdvice(sales, recommendations) {
  if (!sales || sales.stale) return [];
  if (!sales.units) return ['这 7 天没有可统计的成交。先检查在售状态和库存，再选择一款有潜力的商品测试主图。'];
  const actions = [];
  const top = sales.products[0];
  const share = p => Math.round(p.units * 100 / sales.units);
  actions.push(`${top.key} 售出 ${top.units} 件，占本店销量 ${share(top)}%（${top.orders} 单）。优先核对这款的库存和交期，保留现有畅销款的主图。`);
  const week = recommendations.filter(r => r.latestDate >= sales.days[0].date && r.latestDate <= sales.days[6].date);
  // 以本店实际销售 SKU 或商品标题的核心词关联，同一个监控关键词不能当作同款的证据。
  for (const [index, product] of sales.products.entries()) {
    const words = new Set(productTokens(product.title).filter(w => !/^(?:\d+|handle|handles|steel|stainless|tool|tools|with|and|bulk)$/.test(w)));
    const matches = week.filter(r => {
      if (r.ownProducts.some(p => p.primaryCode === product.key)) return true;
      const tokens = new Set(productTokens(/^Listing #?\d+$/i.test(r.title) ? r.query || '' : r.title));
      return [...words].filter(w => tokens.has(w)).length >= 2;
    });
    if (!matches.length) {
      if (week.length && index < 2) {
        actions.push(`${product.key} 售出 ${product.units} 件，尚无对应竞品。单独采集这个品类，确认需求后再设计新品。`);
      }
      if (actions.length === 3) break;
      continue;
    }
    const potential = matches.filter(r => r.trend === 'potential').length;
    const fading = matches.filter(r => r.trend === 'fading').length;
    const multi = matches.filter(r => r.daysObserved > 1).length;
    const fact = `${product.key} 近 7 天 ${product.units} 件，相关竞品 ${matches.length} 款，其中潜力 ${potential} 款、乏力 ${fading} 款。`;
    if (!multi) actions.push(fact + '目前只有单日观测，明天重新生成同主题趋势，复核排名和加购后再扩款。');
    else if (potential > fading) actions.push(fact + '用这个品类做一版不同使用场景的新品草稿，先测试一款，下周对比成交件数。');
    else if (fading > potential) actions.push(fact + '暂缓扩款，先调整低销量链接的首图，下一周复查件数。');
    else actions.push(fact + '先测试一张突出定制细节的副图，一周后按同一 SKU 比较销量。');
    if (actions.length === 3) break;
  }
  if (actions.length === 1) actions.push(`本周还没有能与已售商品对应的竞品数据。用 ${top.key} 的品类词重新生成趋势，再评估是否扩款。`);
  return actions;
}

export async function analyzeShopTrends({ shop, query, days = 7, trendFilter = 'all', includeExcluded = true, ownCatalog } = {}) {
  const dataDir = resolveMeishuDataDir();
  const key = shopIdentityKey(shop);
  const [catalog, listed] = await Promise.all([
    ownCatalog || loadOwnCatalog({ shop }),
    Promise.resolve(listSnapshots(dataDir, key, { query, days })),
  ]);

  const sales = cachedWeeklySales(shop);
  const own = new Set(sales?.listings.map(p => p.key));
  const period = salesWindow(nowDate());
  const snapshots = listed.snapshots.filter(s => days !== 7 ||
    (s.date >= salesDate(period.start) && s.date <= salesDate(period.end)));
  const merchant = shopMerchant(shop);
  for (const s of snapshots) for (const item of s.items) {
    if (merchant && item.shopName?.trim().toLowerCase() === merchant) own.add(item.listingId);
  }
  const raw = analyzeTrends(snapshots.map(s => ({ ...s, items: s.items.filter(i => !own.has(i.listingId)) })));
  const warnings = [...catalog.warnings, ...(listed.warning ? [listed.warning] : []), ...raw.warnings];

  const recommendations = [];
  const excludedUnowned = [];

  for (const item of raw.items) {
    const ownProducts = matchTrendToOwnCatalog(item, catalog);
    if (ownProducts.length > 0) {
      recommendations.push({
        ...item,
        ownedMatch: true,
        recommendable: true,
        ownProducts,
        advice: actionAdviceFor(item.trend, ownProducts),
      });
    } else {
      excludedUnowned.push({
        listingId: item.listingId,
        title: item.title,
        url: item.url,
        shopName: item.shopName,
        price: item.price,
        currency: item.currency,
        trend: item.trend,
        trendLabel: item.trendLabel,
        daysObserved: item.daysObserved,
        ownedMatch: false,
        recommendable: false,
        excludeReason: '仓库/产品表暂无对应已有货物，不予推荐',
      });
    }
  }

  const filterKey = ['potential', 'stable', 'fading'].includes(trendFilter) ? trendFilter : 'all';
  const filteredRecommendations = filterKey === 'all'
    ? recommendations
    : recommendations.filter(r => r.trend === filterKey);

  const summary = {
    totalObserved: raw.summary.total,
    matchedOwnCount: recommendations.length,
    excludedUnownedCount: excludedUnowned.length,
    potential: recommendations.filter(r => r.trend === 'potential').length,
    stable: recommendations.filter(r => r.trend === 'stable').length,
    fading: recommendations.filter(r => r.trend === 'fading').length,
    allPotential: raw.summary.potential,
    allStable: raw.summary.stable,
    allFading: raw.summary.fading,
    daysCovered: raw.summary.daysCovered,
    dates: raw.summary.dates,
    singleDayOnly: raw.summary.singleDayOnly,
    trendFilter: filterKey,
  };

  // 所有已监控的主题列表（供面板下拉筛选）
  const allSnapshots = listSnapshots(dataDir, key).snapshots;
  const latestQuery = allSnapshots.findLast(s => s.query && s.query !== 'manual-observation')?.query || '';
  const queryMap = new Map();
  for (const s of allSnapshots) {
    const q = s.query;
    if (!queryMap.has(q)) queryMap.set(q, new Set());
    queryMap.get(q).add(s.date);
  }
  const queries = [...queryMap.entries()].map(([q, dateSet]) => ({
    query: q,
    days: dateSet.size,
    latestDate: [...dateSet].sort().at(-1) || null,
  }));

  return {
    catalog: {
      source: catalog.source,
      sheetPath: catalog.sheetPath,
      totalProducts: catalog.totalProducts,
      warehouseCount: catalog.warehouseCount,
      shopMatchedCount: catalog.shopMatchedCount,
    },
    summary,
    sales,
    nextSteps: weeklyAdvice(sales, recommendations),
    latestQuery,
    queries,
    recommendations: filteredRecommendations,
    ...(includeExcluded ? { excludedUnowned } : {}),
    warnings,
    updatedAt: listed.updatedAt,
  };
}

// ---------- 新品设计方案生成、持久化与工作区 Markdown 导出 ----------

function designStorePath(baseDir, shopKey) {
  return path.join(path.resolve(baseDir), safeShopKey(shopKey), 'designs.json');
}

function readDesignStore(baseDir, shopKey) {
  const file = designStorePath(baseDir, shopKey);
  if (!fs.existsSync(file)) return { version: DESIGNS_VERSION, updatedAt: null, designs: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version !== DESIGNS_VERSION || !Array.isArray(parsed.designs)) {
      throw new Error('设计方案文件结构无效');
    }
    return parsed;
  } catch {
    const backup = `${file}.corrupt-${Date.now()}.json`;
    try { fs.renameSync(file, backup); } catch { /* 忽略备份失败 */ }
    return { version: DESIGNS_VERSION, updatedAt: null, designs: [] };
  }
}

function safeFileSlug(text) {
  const cleaned = String(text ?? '')
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'design';
}

function cleanText(value, maxLen = 2000) {
  return String(value ?? '').trim().slice(0, maxLen);
}

function cleanStringList(value, maxItems = 20) {
  if (Array.isArray(value)) return value.map(v => cleanText(v, 160)).filter(Boolean).slice(0, maxItems);
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim();
    const parts = raw.includes('\n')
      ? raw.split(/\r?\n/)
      : raw.split(/\s+\/\s+|[,，、;；]/);
    return parts.map(v => cleanText(v, 160)).filter(Boolean).slice(0, maxItems);
  }
  return [];
}

function cleanTagList(value, maxItems = 20) {
  if (Array.isArray(value)) return value.map(v => cleanText(v, 120)).filter(Boolean).slice(0, maxItems);
  if (typeof value === 'string' && value.trim()) {
    const raw = value.trim();
    const parts = raw.includes('\n')
      ? raw.split(/\r?\n/)
      : raw.split(/\s*\/\s*|[,，;；]/);
    return parts.map(v => cleanText(v, 120)).filter(Boolean).slice(0, maxItems);
  }
  return [];
}

function escapeMdCell(value) {
  return String(value ?? '')
    .replace(/\r?\n+/g, ' / ')
    .replace(/\|/g, '\\|')
    .trim() || '—';
}

function formatCostPair(row) {
  const isLegacy = Boolean(row?.legacy);
  const plain = row?.costPlain !== null && row?.costPlain !== undefined ? formatPriceNumber(row.costPlain) : '';
  const custom = row?.costCustom !== null && row?.costCustom !== undefined
    ? formatPriceNumber(row.costCustom)
    : (isLegacy ? '' : '待补');
  if (!plain && !custom) return '—';
  return `${plain || '—'} / ${custom || '—'}`;
}

function formatPricePair(plainVal, customVal) {
  const plain = plainVal !== null && plainVal !== undefined ? formatPriceNumber(plainVal) : '';
  const custom = customVal !== null && customVal !== undefined ? formatPriceNumber(customVal) : '';
  if (!plain && !custom) return '—';
  return `${plain || '—'} / ${custom || '—'}`;
}

export function normalizePlanSheetRows(plan) {
  if (Array.isArray(plan?.rows) && plan.rows.length > 0) {
    const fallbackTheme = cleanText(plan?.theme, 120);
    return plan.rows.map(row => {
      const pricing = calculateDesignRowPricing({
        costPlain: row?.costPlain,
        costCustom: row?.costCustom,
        doubleSidedCost: row?.doubleSidedCost,
        doubleSided: row?.doubleSided,
      });
      return {
        theme: cleanText(row?.theme, 120) || fallbackTheme,
        scenario: cleanText(row?.scenario, 300),
        warehouseSkus: Array.isArray(row?.warehouseSkus)
          ? row.warehouseSkus.map(s => cleanText(s, 80)).filter(Boolean)
          : (plan?.ownProduct?.primaryCode ? [plan.ownProduct.primaryCode] : []),
        ...pricing,
        customCostPending: pricing.costCustom === null,
        variantDesign: cleanText(row?.variantDesign, 240),
        textTemplates: cleanStringList(row?.textTemplates, 20),
        bgPrompts: cleanStringList(row?.bgPrompts, 20),
        tags: cleanTagList(row?.tags, 20),
        legacy: false,
      };
    });
  }

  // 兼容旧草稿（如 SHOP01「家庭披萨夜」）：保留已有的 TAG 等结构化字段，缺失字段留空，绝不伪造价格或堆长段文字。
  const legacyTags = cleanTagList(plan?.copywriting?.tags, 20);
  return [
    {
      theme: cleanText(plan?.theme, 120),
      scenario: cleanText(plan?.scenario, 300),
      warehouseSkus: plan?.ownProduct?.primaryCode ? [plan.ownProduct.primaryCode] : [],
      costPlain: null,
      costCustom: null,
      price70Plain: null,
      price70Custom: null,
      price75Plain: null,
      price75Custom: null,
      doubleSided: '',
      customCostPending: false,
      variantDesign: '',
      textTemplates: [],
      bgPrompts: [],
      tags: legacyTags,
      legacy: true,
    },
  ];
}

export function formatDesignTableMarkdown(plan) {
  const rows = normalizePlanSheetRows(plan);
  const lines = [
    '| 主题 | 细分场景 | 成本价格(不定制/定制) | 70%off标价(不定制/定制) | 75%off标价(不定制/定制) | 双面雕刻 | 变体设计 | 文字模板 | 背景提示词 | TAG |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    lines.push(
      `| ${[
        escapeMdCell(row.theme),
        escapeMdCell(row.scenario),
        escapeMdCell(formatCostPair(row)),
        escapeMdCell(formatPricePair(row.price70Plain, row.price70Custom)),
        escapeMdCell(formatPricePair(row.price75Plain, row.price75Custom)),
        escapeMdCell(row.doubleSided),
        escapeMdCell(row.variantDesign),
        escapeMdCell((row.textTemplates || []).join(' / ')),
        escapeMdCell((row.bgPrompts || []).join('、')),
        escapeMdCell((row.tags || []).join(' / ')),
      ].join(' | ')} |`,
    );
  }
  return lines.join('\n');
}

export function formatDesignMarkdown(plan) {
  const ownName = String(plan?.ownProduct?.salesName || '').split(/\r?\n/)[0].trim();
  const ownSku = String(plan?.ownProduct?.primaryCode || plan?.ownProduct?.warehouseSku || '').replace(/\r?\n/g, ' / ');
  const lines = [
    `# ${plan.title}`,
    '',
    `- 方案编号：\`${plan.id}\` ｜ 店铺：${plan.shopDisplayName || plan.shopName} ｜ 状态：${DESIGN_STATUS_LABELS[plan.status] || plan.status} ｜ 自家产品：${ownName || '—'}（\`${ownSku || '—'}\`）`,
    '',
    formatDesignTableMarkdown(plan),
  ];

  if (Array.isArray(plan.mockups) && plan.mockups.length) {
    lines.push('', '## 效果图记录', '');
    for (const mk of plan.mockups) {
      if (mk.mode === 'ai-image') {
        const refSku = mk.referenceImage?.sku || '—';
        const revPart = mk.revision
          ? `｜局部重绘自 v${mk.revision.baseVersion}（重绘 ${(mk.revision.regeneratedSlotKeys || []).length} 张，意见：${mk.revision.feedback || '—'}）`
          : '';
        const header = `- **v${mk.version}**（${mk.createdAt || '—'}）｜AI 生图（${mk.channelLabel || mk.channel || 'codex-cli'}）${revPart}｜参考实物：\`${refSku}\`｜目录：\`${mk.workspaceDirRel || mk.workspaceRelPath || '—'}\``;
        lines.push(header);
        for (const item of mk.items || []) {
          const tag = item.source === 'shop-listing'
            ? (item.listingId ? `店铺实拍 #${item.listingId}` : '店铺实拍')
            : (item.allowText ? 'AI · 含文字' : 'AI · 无文字');
          if (item.status === 'failed') {
            lines.push(`  - ${item.slotLabel || item.template || '—'}（${tag}）｜失败：${item.error || '未知原因'}`);
          } else if (item.keptPreviousOnFailure) {
            const prevVer = item.reusedFromVersion || mk.revision?.baseVersion || '旧';
            lines.push(`  - ${item.slotLabel || item.template || '—'}（${tag}）｜重绘失败（已保留 v${prevVer} 旧图：${item.regenError || '未知原因'}）｜本地文件：\`${item.workspaceRelPath || '—'}\``);
          } else {
            const origin = item.regenerated
              ? '｜本次重绘'
              : (item.reusedFromVersion ? `｜沿用 v${item.reusedFromVersion}` : '');
            const warn = item.textWarning ? `｜提示：${item.textWarning}` : '';
            lines.push(`  - ${item.slotLabel || item.template || '—'}（${tag}）${origin}｜本地文件：\`${item.workspaceRelPath || '—'}\`${warn}`);
          }
        }
      } else {
        const header = `- **v${mk.version}**（${mk.createdAt || '—'}）｜Canva 设计：\`${mk.canvaDesignName || '—'}\`${mk.canvaDesignUrl ? `（${mk.canvaDesignUrl}）` : ''}`;
        lines.push(header);
        for (const item of mk.items || []) {
          lines.push(`  - SKU \`${item.sku}\`｜模板「${item.template || '—'}」${item.examplePage ? `第 ${item.examplePage} 页` : ''}｜刻字：\`${item.text || '—'}\`｜本地文件：\`${item.workspaceRelPath || '—'}\``);
        }
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

function writeDesignMarkdownToWorkspace(shop, plan) {
  const root = resolveWorkspaceDir();
  const folder = resolveShopFolder(shop);
  const subDir = path.join(folder, '新品设计');
  fs.mkdirSync(path.join(root, subDir), { recursive: true });
  const dirReal = workspacePath(root, subDir);
  const datePrefix = formatLocalDate(new Date(plan.createdAt));
  const fileName = plan.fileName || `${datePrefix}-${safeFileSlug(plan.title)}-${plan.id.slice(-6)}.md`;
  const targetRel = path.join(subDir, fileName);
  const targetFull = path.join(dirReal, fileName);
  const tmp = `${targetFull}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, formatDesignMarkdown(plan), 'utf8');
    fs.renameSync(tmp, targetFull);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  // 验证写出的文件仍在工作区内
  const verified = workspacePath(root, targetRel);
  return {
    fileName,
    workspaceRelPath: targetRel.replaceAll('\\', '/'),
    absolutePath: verified,
  };
}

function resolveThemeLabel(themeInput, themesConfig) {
  const raw = cleanText(themeInput, 120);
  if (!raw) return '';
  const norm = normalizeLookup(raw);
  for (const t of themesConfig?.themes || []) {
    if (
      normalizeLookup(t.id) === norm
      || normalizeLookup(t.nameEn) === norm
      || normalizeLookup(t.nameZh) === norm
      || normalizeLookup(t.label) === norm
    ) {
      return t.label;
    }
  }
  return raw;
}

function resolveOwnProductsForRow(catalog, skuInputs, fallbackOwn) {
  const list = Array.isArray(skuInputs)
    ? skuInputs.map(s => cleanText(s, 80)).filter(Boolean)
    : (typeof skuInputs === 'string' && skuInputs.trim()
      ? skuInputs.split(/[,，、+/\n]/).map(s => cleanText(s, 80)).filter(Boolean)
      : []);
  if (!list.length) return [fallbackOwn];
  const resolved = [];
  for (const sku of list) {
    // 允许多子件属于同一主商品（如 TKCOOK-PC 归属 TKCOOK），也允许不同自家产品组合相加
    let hit = null;
    try {
      hit = resolveOwnProductForDesign(catalog, { warehouseSku: sku });
    } catch {
      // 子 SKU（如 TKCOOK-PC）若其前缀匹配主商品（如 TKCOOK），归属该主商品；否则仍严格拒绝非自家货
      const prefix = sku.split('-')[0];
      if (prefix && prefix !== sku) {
        hit = resolveOwnProductForDesign(catalog, { warehouseSku: prefix });
      } else {
        throw new Error(`只能基于自家产品/仓库已有货物出新品设计方案；未在自家产品表或本店已有货物中找到「${sku}」`);
      }
    }
    resolved.push({ sku, product: hit });
  }
  return resolved;
}

export async function saveDesignPlan({ shop, input, event }) {
  const themesConfig = loadDesignThemes();
  const catalog = await loadOwnCatalog({ shop });

  // 严格守门：先校验主产品（或组合首件）确属自家产品表 / 仓库已有货物
  const topSkuList = Array.isArray(input?.warehouseSkus)
    ? input.warehouseSkus.map(s => cleanText(s, 80)).filter(Boolean)
    : [];
  const primarySkuInput = cleanText(input?.warehouseSku, 120) || topSkuList[0] || cleanText(input?.rows?.[0]?.warehouseSkus?.[0], 120);
  const matchedOwn = resolveOwnProductForDesign(catalog, {
    warehouseSku: primarySkuInput,
    productName: input?.productName,
  });

  const planTheme = resolveThemeLabel(input?.theme || input?.rows?.[0]?.theme, themesConfig);
  const rawRows = Array.isArray(input?.rows) && input.rows.length > 0
    ? input.rows
    : [
        {
          theme: planTheme,
          scenario: cleanText(input?.scenario, 300),
          warehouseSkus: topSkuList.length ? topSkuList : [matchedOwn.primaryCode],
          costPlain: input?.costPlain,
          costCustom: input?.costCustom,
          doubleSidedCost: input?.doubleSidedCost,
          doubleSided: input?.doubleSided,
          variantDesign: input?.variantDesign,
          textTemplates: input?.textTemplates,
          bgPrompts: input?.bgPrompts,
          tags: input?.tags ?? input?.copywriting?.tags,
        },
      ];

  const allOwnCodes = new Set(matchedOwn.warehouseCodes || []);
  if (matchedOwn.primaryCode) allOwnCodes.add(matchedOwn.primaryCode);

  const normalizedRows = rawRows.map((row) => {
    const rowTheme = resolveThemeLabel(row?.theme || planTheme, themesConfig);
    const rowSkuInputs = row?.warehouseSkus ?? row?.skus ?? (row?.warehouseSku ? [row.warehouseSku] : topSkuList);
    const resolvedEntries = resolveOwnProductsForRow(catalog, rowSkuInputs, matchedOwn);
    const rowProducts = resolvedEntries.map(e => (e?.product ? e.product : e));
    const rowSkus = resolvedEntries.map(e => (e?.sku ? e.sku : e.primaryCode)).filter(Boolean);
    for (const code of rowSkus) allOwnCodes.add(code);

    // 成本优先使用显式传入值；未传时从自家产品表取值，多件组合按各件相加；无定制成本留空不编造。
    const sheetCosts = sumProductCosts(rowProducts);
    const hasExplicitPlain = row?.costPlain !== undefined && row?.costPlain !== null && String(row.costPlain).trim() !== '';
    const hasExplicitCustom = row?.costCustom !== undefined && row?.costCustom !== null && String(row.costCustom).trim() !== '';
    const costPlainInput = hasExplicitPlain ? row.costPlain : sheetCosts.plain;
    const costCustomInput = hasExplicitCustom ? row.costCustom : sheetCosts.custom;

    const pricing = calculateDesignRowPricing({
      costPlain: costPlainInput,
      costCustom: costCustomInput,
      doubleSidedCost: row?.doubleSidedCost,
      doubleSided: row?.doubleSided,
    });

    return {
      theme: rowTheme,
      scenario: cleanText(row?.scenario, 300),
      warehouseSkus: rowSkus.length ? rowSkus : [matchedOwn.primaryCode],
      ...pricing,
      customCostPending: pricing.costCustom === null,
      variantDesign: cleanText(row?.variantDesign, 240),
      textTemplates: cleanStringList(row?.textTemplates, 20),
      bgPrompts: cleanStringList(row?.bgPrompts, 20),
      tags: cleanTagList(row?.tags, 20),
      legacy: false,
    };
  });

  const firstRow = normalizedRows[0];
  const inferredTitle = [planTheme || firstRow.theme, firstRow.scenario].filter(Boolean).join('｜')
    || `${matchedOwn.salesName.split(/\r?\n/)[0]} 新品设计`;
  const title = cleanText(input?.title, 120) || cleanText(inferredTitle, 120);
  if (!title) throw new Error('请填写新品设计方案标题');

  const hasSheetContent = normalizedRows.some(r => r.theme || r.scenario || r.variantDesign || r.textTemplates.length || r.bgPrompts.length || r.tags.length || r.costPlain !== null);
  const rawPositioning = cleanText(input?.positioning, 1000);
  if (!hasSheetContent && !rawPositioning) {
    throw new Error('请至少填写主题、细分场景或设计表字段');
  }

  // 如果指定了参考竞品 listingId，尝试从本店多日快照里回填已核实的竞品趋势信息
  let trendRef = null;
  if (input?.trendListingId) {
    const { snapshots } = listSnapshots(resolveMeishuDataDir(), shopIdentityKey(shop));
    const report = analyzeTrends(snapshots);
    const found = report.items.find(i => i.listingId === String(input.trendListingId).trim());
    if (found) {
      trendRef = {
        listingId: found.listingId,
        title: found.title,
        url: found.url,
        trend: found.trend,
        trendLabel: found.trendLabel,
        latestDate: found.latestDate,
      };
    }
  } else if (input?.trendRef && typeof input.trendRef === 'object' && input.trendRef.title) {
    const trendKey = TREND_LABELS[input.trendRef.trend] ? input.trendRef.trend : 'stable';
    trendRef = {
      listingId: cleanText(input.trendRef.listingId, 60) || null,
      title: cleanText(input.trendRef.title, 200),
      url: cleanText(input.trendRef.url, 300) || null,
      trend: trendKey,
      trendLabel: TREND_LABELS[trendKey],
      latestDate: cleanText(input.trendRef.latestDate, 20) || null,
    };
  }

  const status = DESIGN_STATUSES.has(input?.status) ? input.status : 'draft';
  const nowIso = nowDate().toISOString();
  const id = `des_${randomUUID().slice(0, 8)}`;

  // 为 Canva 效果图自动识别保留精简的子 SKU 与刻字示例提示（不在界面或文档中渲染长段）
  const skuBrief = [...allOwnCodes].filter(Boolean).join(' / ');
  const compactPositioning = rawPositioning || [firstRow.scenario, skuBrief].filter(Boolean).join(' | ');
  const firstTemplate = firstRow.textTemplates[0] || '';

  const plan = {
    id,
    shopEnvId: shop?.envId || null,
    shopName: shop?.name || shop?.shopName || '',
    shopDisplayName: shop?.displayName || shop?.name || shop?.shopName || '',
    title,
    theme: planTheme || firstRow.theme,
    rows: normalizedRows,
    status,
    statusLabel: DESIGN_STATUS_LABELS[status],
    createdAt: nowIso,
    updatedAt: nowIso,
    ownProduct: {
      id: matchedOwn.id,
      salesName: matchedOwn.salesName,
      warehouseSku: matchedOwn.warehouseSku,
      primaryCode: matchedOwn.primaryCode,
      warehouseCodes: [...allOwnCodes],
      inWarehouse: matchedOwn.inWarehouse,
      inShop: matchedOwn.inShop,
      rowNumber: matchedOwn.rowNumber,
      specs: matchedOwn.specs,
      costs: matchedOwn.costs || { plain: null, custom: null },
    },
    trendRef,
    positioning: compactPositioning,
    visualSpec: {
      style: cleanText(input?.visualSpec?.style ?? input?.style, 240),
      colorPalette: cleanText(input?.visualSpec?.colorPalette ?? input?.colorPalette, 240),
      typography: cleanText(input?.visualSpec?.typography ?? input?.typography, 240),
      motif: cleanText(input?.visualSpec?.motif ?? input?.motif ?? firstRow.bgPrompts.join('、'), 300),
      layout: cleanText(input?.visualSpec?.layout ?? input?.layout, 300),
      personalization: cleanText(input?.visualSpec?.personalization ?? input?.personalization ?? firstTemplate, 300),
    },
    copywriting: {
      titleEn: cleanText(input?.copywriting?.titleEn ?? input?.titleEn, 200),
      titleZh: cleanText(input?.copywriting?.titleZh ?? input?.titleZh, 200),
      tags: firstRow.tags.length ? firstRow.tags : cleanTagList(input?.copywriting?.tags ?? input?.tags, 20),
      bulletPoints: cleanStringList(input?.copywriting?.bulletPoints ?? input?.bulletPoints, 8),
    },
    differentiation: cleanText(input?.differentiation, 1000),
    notes: cleanText(input?.notes, 1000),
    fileName: null,
    workspaceRelPath: null,
    mockups: [],
  };

  const fileMeta = writeDesignMarkdownToWorkspace(shop, plan);
  plan.fileName = fileMeta.fileName;
  plan.workspaceRelPath = fileMeta.workspaceRelPath;

  const dataDir = resolveMeishuDataDir();
  const key = shopIdentityKey(shop);
  const store = readDesignStore(dataDir, key);
  const nextDesigns = [plan, ...store.designs];
  writeJsonAtomic(designStorePath(dataDir, key), {
    version: DESIGNS_VERSION,
    updatedAt: nowIso,
    designs: nextDesigns,
  });

  event?.({ type: 'workspace-changed', path: fileMeta.absolutePath });
  return { plan, filePath: fileMeta.absolutePath };
}

export function listDesignPlans({ shop, status = 'all' } = {}) {
  const store = readDesignStore(resolveMeishuDataDir(), shopIdentityKey(shop));
  const list = DESIGN_STATUSES.has(status)
    ? store.designs.filter(d => d.status === status)
    : store.designs;
  return { designs: list, total: store.designs.length, updatedAt: store.updatedAt };
}

export function updateDesignPlanStatus({ shop, designId, status, notes, event } = {}) {
  const id = String(designId ?? '').trim();
  if (!id) throw new Error('缺少设计方案 ID');
  const dataDir = resolveMeishuDataDir();
  const key = shopIdentityKey(shop);
  const store = readDesignStore(dataDir, key);
  const idx = store.designs.findIndex(d => d.id === id);
  if (idx < 0) throw new Error(`找不到设计方案：${id}`);

  const current = store.designs[idx];
  const nextStatus = status !== undefined ? status : current.status;
  if (!DESIGN_STATUSES.has(nextStatus)) throw new Error(`无效的方案状态：${nextStatus}`);

  const updated = {
    ...current,
    status: nextStatus,
    statusLabel: DESIGN_STATUS_LABELS[nextStatus],
    ...(notes !== undefined && { notes: cleanText(notes, 1000) }),
    updatedAt: nowDate().toISOString(),
  };

  const fileMeta = writeDesignMarkdownToWorkspace(shop, updated);
  updated.fileName = fileMeta.fileName;
  updated.workspaceRelPath = fileMeta.workspaceRelPath;

  const nextDesigns = [...store.designs];
  nextDesigns[idx] = updated;
  writeJsonAtomic(designStorePath(dataDir, key), {
    version: DESIGNS_VERSION,
    updatedAt: updated.updatedAt,
    designs: nextDesigns,
  });
  event?.({ type: 'workspace-changed', path: fileMeta.absolutePath });
  return updated;
}

export function deleteDesignPlan({ shop, designId, event } = {}) {
  const id = String(designId ?? '').trim();
  if (!id) throw new Error('缺少设计方案 ID');
  const dataDir = resolveMeishuDataDir();
  const key = shopIdentityKey(shop);
  const runningJob = getRunningMockupJobByKey(key, id);
  if (runningJob) {
    const err = new Error('该设计方案正在后台生成效果图，请等待完成后再删除。');
    err.code = 'MOCKUP_JOB_IN_PROGRESS';
    err.job = serializeMockupJob(runningJob);
    throw err;
  }
  const store = readDesignStore(dataDir, key);
  const target = store.designs.find(d => d.id === id);
  if (!target) throw new Error(`找不到设计方案：${id}`);

  const nextDesigns = store.designs.filter(d => d.id !== id);
  writeJsonAtomic(designStorePath(dataDir, key), {
    version: DESIGNS_VERSION,
    updatedAt: nowDate().toISOString(),
    designs: nextDesigns,
  });
  mockupJobs.delete(mockupJobKey(key, id));

  if (target.workspaceRelPath) {
    try {
      const full = workspacePath(resolveWorkspaceDir(), target.workspaceRelPath);
      fs.rmSync(full, { force: true });
      event?.({ type: 'workspace-changed', path: full });
    } catch {
      // 文件已被手动移除或路径变更时不影响删除索引
    }
  }
  return { ok: true, deletedId: id };
}

// ---------- Canva 效果图准备、确认门禁、后台生图任务与缩略图读取 ----------

const AI_SLOT_BY_KEY = new Map(AI_MOCKUP_SLOTS.map(s => [s.slotKey, s]));

function mockupJobKey(shopKey, designId) {
  return `${shopKey}::${String(designId ?? '').trim()}`;
}

function serializeMockupJob(job) {
  if (!job) return null;
  const progressBySlot = {};
  for (const [k, v] of Object.entries(job.progressBySlot || {})) {
    progressBySlot[k] = { ...v };
  }
  return {
    jobId: job.jobId,
    designId: job.designId,
    shopKey: job.shopKey,
    sessionId: job.sessionId || null,
    kind: job.kind,
    status: job.status,
    seq: job.seq,
    baseVersion: job.baseVersion ?? null,
    targetVersion: job.targetVersion ?? null,
    slotKeys: [...(job.slotKeys || [])],
    feedback: job.feedback || '',
    progressBySlot,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt || null,
    resultVersion: job.resultVersion ?? null,
    partialFailure: Boolean(job.partialFailure),
    error: job.error || '',
    code: job.code || null,
    failedItems: Array.isArray(job.failedItems) ? job.failedItems.map(item => ({ ...item })) : [],
    failedBySlot: { ...(job.failedBySlot || {}) },
    keptPrevious: Boolean(job.keptPrevious),
  };
}

function pruneFinishedMockupJobs() {
  const now = Date.now();
  const finishedKeys = [];
  for (const [key, job] of mockupJobs.entries()) {
    if (job.status === 'running') continue;
    if (job.finishedAtMs && now - job.finishedAtMs > MOCKUP_JOB_FINISHED_TTL_MS) {
      mockupJobs.delete(key);
    } else {
      finishedKeys.push([key, job.finishedAtMs || 0]);
    }
  }
  if (finishedKeys.length > MOCKUP_JOB_FINISHED_MAX) {
    finishedKeys.sort((a, b) => a[1] - b[1]);
    for (const [key] of finishedKeys.slice(0, finishedKeys.length - MOCKUP_JOB_FINISHED_MAX)) {
      mockupJobs.delete(key);
    }
  }
}

function getRunningMockupJobByKey(shopKey, designId) {
  const job = mockupJobs.get(mockupJobKey(shopKey, designId));
  return job && job.status === 'running' ? job : null;
}

export function listShopMockupJobs({ shop } = {}) {
  pruneFinishedMockupJobs();
  const key = shopIdentityKey(shop);
  const byDesign = {};
  for (const job of mockupJobs.values()) {
    if (job.shopKey !== key) continue;
    byDesign[job.designId] = serializeMockupJob(job);
  }
  return byDesign;
}

export function getDesignMockupJob({ shop, designId } = {}) {
  pruneFinishedMockupJobs();
  const key = shopIdentityKey(shop);
  const job = mockupJobs.get(mockupJobKey(key, designId));
  return serializeMockupJob(job);
}

function notifyShopMeishuSessions(shop, originSessionId, data, unread) {
  if (typeof ipcBridge.notify !== 'function') return;
  const targetIds = new Set();
  if (originSessionId) targetIds.add(originSessionId);
  if (typeof ipcBridge.sessions === 'function') {
    const key = shopIdentityKey(shop);
    try {
      for (const s of ipcBridge.sessions() || []) {
        if (s?.id && s?.shop && shopIdentityKey(s.shop) === key) {
          targetIds.add(s.id);
        }
      }
    } catch {
      // 忽略会话列表枚举异常，仍保留 originSessionId 推送
    }
  }
  for (const sid of targetIds) {
    ipcBridge.notify(sid, data, unread);
  }
}

function createMockupJobInProgressError(existingJob) {
  const snapshot = serializeMockupJob(existingJob);
  const label = existingJob?.kind === 'slots' ? '按意见重绘所选图' : '生成整套效果图';
  const err = new Error(`该设计方案正在后台${label}（目标 v${existingJob?.targetVersion ?? '?'}），请等待当前任务完成，勿重复发起。`);
  err.code = 'MOCKUP_JOB_IN_PROGRESS';
  err.job = snapshot;
  return err;
}

function initJobProgressMap(slotKeys) {
  const map = {};
  for (const slotKey of slotKeys) {
    const meta = AI_SLOT_BY_KEY.get(slotKey);
    map[slotKey] = {
      stage: 'queued',
      slotKey,
      slotLabel: meta?.slotLabel || slotKey,
    };
  }
  return map;
}

function cleanListingIdStr(raw) {
  const s = String(raw ?? '').trim();
  if (/^\d+$/.test(s)) return s;
  const m = s.match(/\/listing\/(\d+)/);
  return m ? m[1] : '';
}

function sanitizePersistedRefPhoto(raw, { isReal = false } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const listingId = cleanListingIdStr(raw.listingId || raw.listingUrl) || null;
  const sourceChannel = String(raw.sourceChannel || (raw.source === 'user-upload' ? 'user-upload' : 'ads')).trim() || 'ads';
  const source = sourceChannel === 'user-upload' ? 'user-upload' : (raw.source || 'shop-listing');
  const workspaceRelPath = String(raw.workspaceRelPath || '').trim() || null;
  const url = String(raw.url || '').trim();
  if (!workspaceRelPath && !url) return null;
  const imagePosition = Number(raw.imagePosition ?? raw.position) || null;
  const sourceLabel = cleanText(
    raw.sourceLabel
      || (sourceChannel === 'user-upload'
        ? (isReal ? '用户上传本地实拍图' : '用户上传本地参考图')
        : `${listingId ? `店铺 Listing #${listingId}` : '店铺 Listing'}${imagePosition ? ` · 图 #${imagePosition}` : ''}`),
    120,
  );
  return {
    ...(raw.sku ? { sku: cleanText(raw.sku, 80) } : {}),
    source,
    sourceChannel,
    sourceLabel,
    listingId,
    listingTitle: cleanText(raw.listingTitle || '', 180),
    listingUrl: listingId ? `https://www.etsy.com/listing/${listingId}` : null,
    imagePosition,
    alt: cleanText(raw.alt || '', 200),
    url,
    workspaceRelPath,
    fileName: cleanText(raw.fileName || '', 120) || null,
    title: cleanText(raw.title || raw.listingTitle || '', 180),
  };
}

function buildPersistedMockupRefsFromPrepared(prepared, prevRefs = null) {
  if (!prepared || typeof prepared !== 'object') return prevRefs || null;
  const listingId = cleanListingIdStr(prepared.sourceListing?.listingId || prepared.referenceImage?.listingId || prevRefs?.listingId) || null;
  const listingTitle = cleanText(prepared.sourceListing?.title || prepared.referenceImage?.listingTitle || prevRefs?.listingTitle || '', 180);
  const sourceChannel = String(
    prepared.sourceListing?.sourceChannel
      || prepared.referenceImage?.sourceChannel
      || prevRefs?.sourceChannel
      || 'ads',
  ).trim();
  const refPhoto = prepared.referenceImage
    ? sanitizePersistedRefPhoto(prepared.referenceImage, { isReal: false })
    : null;
  const realPhotos = (Array.isArray(prepared.realPhotos) ? prepared.realPhotos : [])
    .map(rp => sanitizePersistedRefPhoto(rp, { isReal: true }))
    .filter(Boolean)
    .slice(0, REAL_PHOTO_MAX_COUNT);
  return {
    updatedAt: nowDate().toISOString(),
    listingId,
    listingTitle,
    listingUrl: listingId ? `https://www.etsy.com/listing/${listingId}` : null,
    sourceChannel,
    referenceCustomized: Boolean(prevRefs?.referenceCustomized || refPhoto?.source === 'user-upload' || refPhoto),
    referenceImage: refPhoto,
    realPhotosCustomized: Boolean(prevRefs?.realPhotosCustomized || realPhotos.some(r => r.source === 'user-upload')),
    realPhotos,
  };
}

function saveUploadedMockupRefImage({ shop, plan, role = 'reference', name = '', dataUrl = '' }) {
  const decoded = decodeImageDataUrl(dataUrl);
  if (!decoded?.buffer?.length) {
    throw new Error('请上传有效的 PNG / JPG / WebP 图片文件');
  }
  if (decoded.buffer.length > MOCKUP_READ_MAX_BYTES) {
    throw new Error(`上传图片体积过大（最大 ${Math.round(MOCKUP_READ_MAX_BYTES / 1024 / 1024)}MB）`);
  }
  const fmt = detectImageBufferFormat(decoded.buffer);
  if (!fmt) {
    throw new Error('无法识别图片格式，请上传 PNG / JPG / WebP 格式图片');
  }
  const workspaceDir = resolveWorkspaceDir();
  const shopFolder = resolveShopFolder(shop);
  const relDir = `${shopFolder}/新品设计/参考图`;
  const absDir = path.join(workspaceDir, shopFolder, '新品设计', '参考图');
  fs.mkdirSync(absDir, { recursive: true });
  const roleSlug = role === 'real' ? 'real' : 'ref';
  const fileName = `${plan.id}-${roleSlug}-${randomUUID().slice(0, 8)}${fmt.ext}`;
  const absPath = path.join(absDir, fileName);
  const tmpPath = `${absPath}.${randomUUID().slice(0, 6)}.tmp`;
  try {
    fs.writeFileSync(tmpPath, decoded.buffer);
    fs.renameSync(tmpPath, absPath);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
  const workspaceRelPath = `${relDir}/${fileName}`;
  return {
    workspaceRelPath,
    fileName: cleanText(name || fileName, 120) || fileName,
    mimeType: fmt.mimeType,
    bytes: decoded.buffer.length,
  };
}

function persistGeneratedMockupToPlan({ shop, designId, generated, prepared = null, event }) {
  const { dataDir, key, store, idx, plan: latestPlan } = findShopDesignPlan(shop, designId);
  const existingMockups = Array.isArray(latestPlan.mockups) ? latestPlan.mockups : [];
  const nextMockupRefs = prepared
    ? buildPersistedMockupRefsFromPrepared(prepared, latestPlan.mockupRefs)
    : latestPlan.mockupRefs;
  const updated = {
    ...latestPlan,
    ...(nextMockupRefs ? { mockupRefs: nextMockupRefs } : {}),
    mockups: [generated.mockup, ...existingMockups],
    updatedAt: nowDate().toISOString(),
  };

  const mdMeta = writeDesignMarkdownToWorkspace(shop, updated);
  updated.fileName = mdMeta.fileName;
  updated.workspaceRelPath = mdMeta.workspaceRelPath;

  const nextDesigns = [...store.designs];
  nextDesigns[idx] = updated;
  writeJsonAtomic(designStorePath(dataDir, key), {
    version: DESIGNS_VERSION,
    updatedAt: updated.updatedAt,
    designs: nextDesigns,
  });

  for (const filePath of generated.files || []) {
    event?.({ type: 'workspace-changed', path: filePath });
  }
  event?.({ type: 'workspace-changed', path: mdMeta.absolutePath });

  const hydrated = hydrateDesignForView(updated);
  const captures = (generated.captures || []).map(cap => {
    const img = cap.workspaceRelPath
      ? readWorkspaceImageDataUrl(cap.workspaceRelPath, { maxBytes: MOCKUP_PREVIEW_MAX_BYTES })
      : null;
    return {
      ...cap,
      ...(img ? { dataUrl: img.dataUrl } : {}),
    };
  });

  return {
    ok: true,
    plan: hydrated,
    mockup: hydrated.mockups[0],
    files: generated.files,
    captures,
    partialFailure: Boolean(generated.partialFailure),
  };
}

function prunePendingPreparations() {
  const now = Date.now();
  for (const [token, entry] of pendingMockupPreparations.entries()) {
    if (now - entry.createdAt > MOCKUP_PREP_TTL_MS) pendingMockupPreparations.delete(token);
  }
  while (pendingMockupPreparations.size > MOCKUP_PREP_MAX) {
    const oldest = pendingMockupPreparations.keys().next().value;
    if (!oldest) break;
    pendingMockupPreparations.delete(oldest);
  }
}

function readWorkspaceImageDataUrl(relPath, { maxBytes = MOCKUP_PREVIEW_MAX_BYTES } = {}) {
  const cleaned = String(relPath ?? '').trim();
  if (!cleaned) return null;
  const ext = path.extname(cleaned).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) return null;
  try {
    const full = workspacePath(resolveWorkspaceDir(), cleaned);
    if (!fs.existsSync(full)) return null;
    const stat = fs.statSync(full);
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) return null;
    const buf = fs.readFileSync(full);
    return {
      dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
      mimeType,
      bytes: buf.length,
    };
  } catch {
    return null;
  }
}

function workspaceFileExists(relPath) {
  const cleaned = String(relPath ?? '').trim();
  if (!cleaned) return false;
  try {
    const full = workspacePath(resolveWorkspaceDir(), cleaned);
    return fs.existsSync(full) && fs.statSync(full).isFile();
  } catch {
    return false;
  }
}

function hydrateDesignForView(plan) {
  const rows = normalizePlanSheetRows(plan);
  const theme = cleanText(plan?.theme, 120) || rows[0]?.theme || '';
  const rawMockups = Array.isArray(plan?.mockups) ? plan.mockups : [];
  if (!rawMockups.length) return { ...plan, theme, rows, mockups: [] };
  const mockups = rawMockups.map((mk, mkIdx) => {
    const hydrateImages = mkIdx === 0;
    const items = (mk.items || []).map(item => {
      const rel = item.workspaceRelPath || '';
      if (hydrateImages) {
        const img = readWorkspaceImageDataUrl(rel, { maxBytes: MOCKUP_PREVIEW_MAX_BYTES });
        return {
          ...item,
          fileExists: Boolean(img) || workspaceFileExists(rel),
          ...(img ? { previewDataUrl: img.dataUrl } : {}),
        };
      }
      return {
        ...item,
        fileExists: workspaceFileExists(rel),
      };
    });
    const latestThumb = hydrateImages
      ? (items.find(i => i.previewDataUrl)?.previewDataUrl || null)
      : null;
    return {
      ...mk,
      items,
      ...(latestThumb ? { previewDataUrl: latestThumb } : {}),
    };
  });
  return { ...plan, theme, rows, mockups };
}

export function readDesignMockupImage({ relPath } = {}) {
  const cleaned = String(relPath ?? '').trim();
  if (!cleaned) throw new Error('缺少效果图路径');
  const ext = path.extname(cleaned).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) throw new Error('仅支持读取 JPG/PNG/WebP 效果图文件');
  const full = workspacePath(resolveWorkspaceDir(), cleaned);
  if (!fs.existsSync(full)) throw new Error(`找不到效果图文件：${cleaned}`);
  const stat = fs.statSync(full);
  if (!stat.isFile()) throw new Error('目标路径不是图片文件');
  if (stat.size <= 0 || stat.size > MOCKUP_READ_MAX_BYTES) {
    throw new Error('效果图文件过大或为空，无法在面板预览');
  }
  const buf = fs.readFileSync(full);
  return {
    ok: true,
    relPath: cleaned.replaceAll('\\', '/'),
    mimeType,
    bytes: buf.length,
    dataUrl: `data:${mimeType};base64,${buf.toString('base64')}`,
  };
}

function findShopDesignPlan(shop, designId) {
  const id = String(designId ?? '').trim();
  if (!id) throw new Error('缺少设计方案 ID');
  const dataDir = resolveMeishuDataDir();
  const key = shopIdentityKey(shop);
  const store = readDesignStore(dataDir, key);
  const idx = store.designs.findIndex(d => d.id === id);
  if (idx < 0) throw new Error(`找不到设计方案：${id}`);
  return { dataDir, key, store, idx, plan: store.designs[idx] };
}

function nextMockupVersion(plan) {
  const existing = Array.isArray(plan?.mockups) ? plan.mockups : [];
  return existing.reduce((max, m) => Math.max(max, Number(m?.version) || 0), 0) + 1;
}

function applyPreparedOverrides(prepared, overrides) {
  if (!overrides || typeof overrides !== 'object') return prepared;
  const globalText = String(overrides.engravingText ?? overrides.text ?? '').trim();
  const itemOverrides = Array.isArray(overrides.itemOverrides)
    ? overrides.itemOverrides
    : (Array.isArray(overrides.items) ? overrides.items : []);
  if (!globalText && !itemOverrides.length) return prepared;

  const matchedItems = (prepared.matchedItems || []).map(item => {
    const hit = itemOverrides.find(o => o && normalizeSkuKey(o.sku) === normalizeSkuKey(item.sku));
    const nextText = String(hit?.text ?? globalText ?? item.text ?? '').trim() || item.text;
    return {
      ...item,
      text: nextText,
      ...(hit?.font ? { font: String(hit.font).trim() } : {}),
      ...(hit?.design ? { design: String(hit.design).trim() } : {}),
    };
  });
  return { ...prepared, matchedItems };
}

function normalizeMockupOverrides(raw) {
  if (!raw || typeof raw !== 'object') return {};
  const itemOverrides = Array.isArray(raw.itemOverrides)
    ? raw.itemOverrides
    : (Array.isArray(raw.items) ? raw.items : undefined);
  return {
    ...raw,
    ...(itemOverrides ? { itemOverrides } : {}),
  };
}

export function confirmDesignSkuMatch({
  shop,
  sku,
  candidate = null,
  designId = null,
} = {}) {
  const cleanSku = String(sku ?? candidate?.sku ?? '').trim();
  if (!cleanSku) throw new Error('缺少需要记住的仓库 SKU');
  const rawUrl = candidate?.templateUrl || candidate?.url
    || (candidate?.canvaDesignId ? `https://www.canva.com/design/${String(candidate.canvaDesignId).trim()}/edit` : '')
    || (candidate?.designId ? `https://www.canva.com/design/${String(candidate.designId).trim()}/edit` : '');
  const templateUrl = canonicalCanvaEditUrl(rawUrl);
  if (!templateUrl) throw new Error('无效的 Canva 设计链接，无法保存对应关系');
  const canvaDesignId = extractCanvaDesignId(templateUrl);
  const template = String(candidate?.template || candidate?.name || canvaDesignId).trim();
  const skuMapPath = resolveSkuMapPath(shop);
  const saved = saveRememberedSkuMatch(skuMapPath, {
    sku: cleanSku,
    designId: canvaDesignId,
    template,
    templateUrl,
    kind: candidate?.kind,
    examplePage: candidate?.examplePage,
    fontPage: candidate?.fontPage,
    designPage: candidate?.designPage,
    pieces: candidate?.pieces,
    canvaFont: candidate?.canvaFont,
    canvaDesign: candidate?.canvaDesign,
    font: candidate?.font,
    design: candidate?.design,
    sourceOrderId: candidate?.sourceOrderId || candidate?.matchedOrderId || null,
    visualScore: candidate?.visualScore ?? null,
    thumbnailUrl: candidate?.thumbnailUrl || null,
  }, { now: nowDate });
  if (!saved) throw new Error('保存 SKU 与 Canva 设计对应关系失败');

  // 清除该店铺（或该方案）旧的准备令牌，确保下次准备立即命中已记住的设计。
  const key = shopIdentityKey(shop);
  for (const [token, entry] of pendingMockupPreparations.entries()) {
    if (entry.shopKey === key && (!designId || entry.designId === designId)) {
      pendingMockupPreparations.delete(token);
    }
  }
  return {
    ok: true,
    saved,
    skuMapPath,
    message: `已记住 SKU「${saved.sku}」对应 Canva 设计「${saved.template}」（下次将直接复用，且绝不修改原设计）。`,
  };
}

export function forgetDesignSkuMatch({ shop, sku, designId = null } = {}) {
  const cleanSku = String(sku ?? '').trim();
  if (!cleanSku) throw new Error('缺少要重置的仓库 SKU');
  const skuMapPath = resolveSkuMapPath(shop);
  const removed = forgetRememberedSkuMatch(skuMapPath, cleanSku, { now: nowDate });
  const key = shopIdentityKey(shop);
  for (const [token, entry] of pendingMockupPreparations.entries()) {
    if (entry.shopKey === key && (!designId || entry.designId === designId)) {
      pendingMockupPreparations.delete(token);
    }
  }
  return {
    ok: true,
    removed,
    message: removed ? `已清除 SKU「${cleanSku}」的记住设计，可重新对照挑选。` : `SKU「${cleanSku}」暂无已记住的对应设计。`,
  };
}

export function listRememberedDesignSkuMatches({ shop } = {}) {
  return loadRememberedSkuMatches(resolveSkuMapPath(shop));
}

function clearPendingPreparationsForPlan(shopKey, designId) {
  for (const [token, entry] of pendingMockupPreparations.entries()) {
    if (entry.shopKey === shopKey && (!designId || entry.designId === designId)) {
      pendingMockupPreparations.delete(token);
    }
  }
}

export async function updateDesignPlanMockupRefs({
  shop,
  designId,
  patch = {},
  signal,
} = {}) {
  const { dataDir, key, store, idx, plan } = findShopDesignPlan(shop, designId);
  const runningJob = getRunningMockupJobByKey(key, plan.id);
  if (runningJob) {
    throw createMockupJobInProgressError(runningJob);
  }

  const action = String(patch?.action || '').trim();
  const prev = plan.mockupRefs && typeof plan.mockupRefs === 'object'
    ? { ...plan.mockupRefs }
    : {};

  // 初始化当前实拍图基线（当用户首次编辑/删除其中一张实拍图时，保留另一张现有实拍图）
  const baseRealList = () => {
    if (prev.realPhotosCustomized === true && Array.isArray(prev.realPhotos)) {
      return prev.realPhotos.map(rp => sanitizePersistedRefPhoto(rp, { isReal: true })).filter(Boolean);
    }
    if (Array.isArray(patch?.currentRealPhotos)) {
      return patch.currentRealPhotos.map(rp => sanitizePersistedRefPhoto(rp, { isReal: true })).filter(Boolean);
    }
    return Array.isArray(prev.realPhotos)
      ? prev.realPhotos.map(rp => sanitizePersistedRefPhoto(rp, { isReal: true })).filter(Boolean)
      : [];
  };

  let nextRefs = prev;
  if (action === 'autoMatch') {
    nextRefs = null;
  } else if (action === 'selectListing') {
    const lid = cleanListingIdStr(patch?.listingId);
    if (!lid) throw new Error('请选择有效的店铺 Listing 号');
    nextRefs = {
      updatedAt: nowDate().toISOString(),
      listingId: lid,
      listingTitle: cleanText(patch?.listingTitle || '', 180),
      listingUrl: `https://www.etsy.com/listing/${lid}`,
      sourceChannel: String(patch?.sourceChannel || prev.sourceChannel || 'ads').trim(),
      referenceCustomized: false,
      referenceImage: null,
      realPhotosCustomized: false,
      realPhotos: [],
    };
  } else if (action === 'setReferenceFromGallery') {
    const photo = sanitizePersistedRefPhoto(patch?.photo || patch, { isReal: false });
    if (!photo) throw new Error('缺少有效的图册参考图信息');
    nextRefs = {
      ...prev,
      updatedAt: nowDate().toISOString(),
      listingId: photo.listingId || prev.listingId || null,
      listingTitle: photo.listingTitle || prev.listingTitle || '',
      listingUrl: (photo.listingId || prev.listingId)
        ? `https://www.etsy.com/listing/${photo.listingId || prev.listingId}`
        : null,
      sourceChannel: photo.sourceChannel || prev.sourceChannel || 'ads',
      referenceCustomized: true,
      referenceImage: {
        ...photo,
        sku: plan.ownProduct?.primaryCode || plan.ownProduct?.warehouseSku || photo.sku || '',
      },
    };
  } else if (action === 'uploadReference') {
    const saved = saveUploadedMockupRefImage({
      shop,
      plan,
      role: 'reference',
      name: patch?.name || '',
      dataUrl: patch?.dataUrl || '',
    });
    nextRefs = {
      ...prev,
      updatedAt: nowDate().toISOString(),
      referenceCustomized: true,
      referenceImage: {
        sku: plan.ownProduct?.primaryCode || plan.ownProduct?.warehouseSku || '',
        source: 'user-upload',
        sourceChannel: 'user-upload',
        sourceLabel: '用户上传本地参考图',
        listingId: null,
        listingTitle: '',
        listingUrl: null,
        imagePosition: null,
        alt: '',
        url: '',
        workspaceRelPath: saved.workspaceRelPath,
        fileName: saved.fileName,
        title: saved.fileName || '本地上传参考图',
      },
    };
  } else if (action === 'deleteReference') {
    nextRefs = {
      ...prev,
      updatedAt: nowDate().toISOString(),
      referenceCustomized: true,
      referenceImage: null,
    };
  } else if (action === 'setRealPhotoFromGallery') {
    const photo = sanitizePersistedRefPhoto(patch?.photo || patch, { isReal: true });
    if (!photo) throw new Error('缺少有效的图册实拍图信息');
    const list = baseRealList();
    const idxNum = Number(patch?.index);
    if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum < list.length) {
      list[idxNum] = photo;
    } else if (list.length < REAL_PHOTO_MAX_COUNT) {
      list.push(photo);
    } else {
      list[REAL_PHOTO_MAX_COUNT - 1] = photo;
    }
    nextRefs = {
      ...prev,
      updatedAt: nowDate().toISOString(),
      listingId: photo.listingId || prev.listingId || null,
      listingTitle: photo.listingTitle || prev.listingTitle || '',
      listingUrl: (photo.listingId || prev.listingId)
        ? `https://www.etsy.com/listing/${photo.listingId || prev.listingId}`
        : null,
      realPhotosCustomized: true,
      realPhotos: list.slice(0, REAL_PHOTO_MAX_COUNT),
    };
  } else if (action === 'uploadRealPhoto') {
    const saved = saveUploadedMockupRefImage({
      shop,
      plan,
      role: 'real',
      name: patch?.name || '',
      dataUrl: patch?.dataUrl || '',
    });
    const uploadedEntry = {
      source: 'user-upload',
      sourceChannel: 'user-upload',
      sourceLabel: '用户上传本地实拍图',
      listingId: null,
      listingTitle: '',
      listingUrl: null,
      imagePosition: null,
      alt: saved.fileName || '本地实拍图',
      url: '',
      workspaceRelPath: saved.workspaceRelPath,
      fileName: saved.fileName,
      title: saved.fileName || '本地实拍图',
    };
    const list = baseRealList();
    const idxNum = Number(patch?.index);
    if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum < list.length) {
      list[idxNum] = uploadedEntry;
    } else if (list.length < REAL_PHOTO_MAX_COUNT) {
      list.push(uploadedEntry);
    } else {
      list[REAL_PHOTO_MAX_COUNT - 1] = uploadedEntry;
    }
    nextRefs = {
      ...prev,
      updatedAt: nowDate().toISOString(),
      realPhotosCustomized: true,
      realPhotos: list.slice(0, REAL_PHOTO_MAX_COUNT),
    };
  } else if (action === 'deleteRealPhoto') {
    const list = baseRealList();
    const idxNum = Number(patch?.index);
    if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum < list.length) {
      list.splice(idxNum, 1);
    }
    nextRefs = {
      ...prev,
      updatedAt: nowDate().toISOString(),
      realPhotosCustomized: true,
      realPhotos: list.slice(0, REAL_PHOTO_MAX_COUNT),
    };
  } else {
    throw new Error(`不支持的参考图操作：${action || '空'}`);
  }

  const updated = {
    ...plan,
    updatedAt: nowDate().toISOString(),
  };
  if (nextRefs) updated.mockupRefs = nextRefs;
  else delete updated.mockupRefs;

  const nextDesigns = [...store.designs];
  nextDesigns[idx] = updated;
  writeJsonAtomic(designStorePath(dataDir, key), {
    version: DESIGNS_VERSION,
    updatedAt: updated.updatedAt,
    designs: nextDesigns,
  });

  clearPendingPreparationsForPlan(key, plan.id);

  const prepared = await prepareDesignPlanMockup({
    shop,
    designId: plan.id,
    overrides: action === 'autoMatch' ? { autoMatch: true } : {},
    signal,
  });
  return {
    ...prepared,
    savedRefs: updated.mockupRefs || null,
  };
}

export async function prepareDesignPlanMockup({
  shop,
  designId,
  overrides = {},
  signal,
} = {}) {
  const { key, plan } = findShopDesignPlan(shop, designId);
  const runningJob = getRunningMockupJobByKey(key, plan.id);
  if (runningJob) {
    throw createMockupJobInProgressError(runningJob);
  }
  const normalizedOverrides = normalizeMockupOverrides(overrides);
  const evidenceCtx = loadShopEvidenceContext(shop);
  const workspaceDir = resolveWorkspaceDir();
  const prepared = await prepareDesignAiMockup({
    plan,
    overrides: normalizedOverrides,
    workspaceDir,
    envId: evidenceCtx.envId,
    cachedShop: evidenceCtx.cachedShop,
    listingGalleries: evidenceCtx.listingGalleries,
    shopName: evidenceCtx.shopName,
    displayName: evidenceCtx.displayName,
    ...(runtimeConfig.cdpPort !== undefined ? { cdpPort: runtimeConfig.cdpPort } : {}),
    signal,
    io: resolveAiImageIo(),
  });

  const shopFolder = resolveShopFolder(shop);
  const targetDirRel = `${shopFolder}/新品设计`;
  const nextVersion = nextMockupVersion(plan);

  if (prepared.ok && prepared.stage === 'awaiting_confirmation') {
    prunePendingPreparations();
    const confirmationToken = `mkprep_${randomUUID().slice(0, 10)}`;
    pendingMockupPreparations.set(confirmationToken, {
      token: confirmationToken,
      shopKey: key,
      designId: plan.id,
      prepared,
      createdAt: Date.now(),
    });
    return {
      ...prepared,
      confirmationToken,
      targetDirRel,
      nextVersion,
    };
  }

  return {
    ...prepared,
    targetDirRel,
    nextVersion,
  };
}

function registerAndLaunchMockupJob({
  shop,
  shopKey,
  designId,
  sessionId = null,
  kind,
  baseVersion = null,
  targetVersion,
  slotKeys,
  feedback = '',
  onProgress = null,
  runner,
}) {
  pruneFinishedMockupJobs();
  const existing = getRunningMockupJobByKey(shopKey, designId);
  if (existing) {
    throw createMockupJobInProgressError(existing);
  }

  const startedAt = nowDate().toISOString();
  const job = {
    jobId: `mkjob_${randomUUID().slice(0, 10)}`,
    designId,
    shopKey,
    sessionId: sessionId || null,
    kind,
    status: 'running',
    seq: 1,
    baseVersion: baseVersion ?? null,
    targetVersion,
    slotKeys: [...slotKeys],
    feedback: feedback || '',
    progressBySlot: initJobProgressMap(slotKeys),
    startedAt,
    updatedAt: startedAt,
    finishedAt: null,
    finishedAtMs: null,
    resultVersion: null,
    partialFailure: false,
    error: '',
    code: null,
    failedItems: [],
    failedBySlot: {},
    keptPrevious: false,
    done: null,
  };

  const mapKey = mockupJobKey(shopKey, designId);
  mockupJobs.set(mapKey, job);

  const emitProgress = (info) => {
    if (!info || typeof info !== 'object') return;
    if (info.slotKey) {
      job.progressBySlot[info.slotKey] = {
        stage: info.stage || 'queued',
        slotKey: info.slotKey,
        slotLabel: info.slotLabel || AI_SLOT_BY_KEY.get(info.slotKey)?.slotLabel || info.slotKey,
        ...(info.error ? { error: info.error } : {}),
      };
    }
    job.seq += 1;
    job.updatedAt = nowDate().toISOString();
    const snapshot = serializeMockupJob(job);
    try { onProgress?.(info, snapshot); } catch { /* 忽略外部回调异常 */ }
    notifyShopMeishuSessions(shop, sessionId, {
      kind: 'mockup-slot-progress',
      designId,
      jobId: job.jobId,
      jobKind: job.kind,
      ...info,
      job: snapshot,
    }, 0);
  };

  notifyShopMeishuSessions(shop, sessionId, {
    kind: 'mockup-job-started',
    designId,
    jobId: job.jobId,
    jobKind: job.kind,
    job: serializeMockupJob(job),
  }, 0);

  job.done = (async () => {
    try {
      const result = await runner({ emitProgress, job });
      job.status = 'done';
      job.seq += 1;
      const doneIso = nowDate().toISOString();
      job.updatedAt = doneIso;
      job.finishedAt = doneIso;
      job.finishedAtMs = Date.now();
      job.resultVersion = result?.mockup?.version ?? targetVersion;
      job.partialFailure = Boolean(result?.partialFailure);
      job.failedItems = Array.isArray(result?.mockup?.failedItems) ? result.mockup.failedItems : [];
      const failedBySlot = {};
      for (const f of job.failedItems) {
        if (f?.slotKey) failedBySlot[f.slotKey] = f.error;
      }
      job.failedBySlot = failedBySlot;

      notifyShopMeishuSessions(shop, sessionId, {
        kind: 'mockup-saved',
        designId,
        version: job.resultVersion,
        jobId: job.jobId,
        jobKind: job.kind,
        partialFailure: job.partialFailure,
        job: serializeMockupJob(job),
      }, 0);
      return { ok: true, result };
    } catch (error) {
      job.status = 'failed';
      job.seq += 1;
      const failIso = nowDate().toISOString();
      job.updatedAt = failIso;
      job.finishedAt = failIso;
      job.finishedAtMs = Date.now();
      job.error = error?.message || String(error);
      job.code = error?.code || null;
      job.failedItems = Array.isArray(error?.failedItems) ? error.failedItems : [];
      const failedBySlot = {};
      for (const f of job.failedItems) {
        if (f?.slotKey) failedBySlot[f.slotKey] = f.error;
      }
      job.failedBySlot = failedBySlot;
      job.keptPrevious = Boolean(error?.keptPrevious);

      notifyShopMeishuSessions(shop, sessionId, {
        kind: 'mockup-job-failed',
        designId,
        jobId: job.jobId,
        jobKind: job.kind,
        code: job.code,
        error: job.error,
        failedItems: job.failedItems,
        keptPrevious: job.keptPrevious,
        job: serializeMockupJob(job),
      }, 0);
      return { ok: false, error };
    }
  })();

  return job;
}

export function startFullDesignMockupJob({
  shop,
  designId,
  confirm = false,
  confirmationToken = null,
  overrides = {},
  sessionId = null,
  signal,
  event,
  onProgress = null,
} = {}) {
  // 严格确认门禁：confirm !== true 时绝不触发 AI 生图。
  if (confirm !== true) {
    const err = new Error('生成 AI 效果图前必须先经用户明确确认，确认后再传 confirm: true');
    err.code = 'CONFIRMATION_REQUIRED';
    throw err;
  }

  const { key, plan } = findShopDesignPlan(shop, designId);
  const normalizedOverrides = normalizeMockupOverrides(overrides);
  const needsFreshLookup = Boolean(
    normalizedOverrides.referenceImageUrl
    || normalizedOverrides.referenceImage
    || normalizedOverrides.listingId
    || normalizedOverrides.skus,
  );

  let prepared = null;
  const token = String(confirmationToken ?? '').trim();
  if (token && !needsFreshLookup) {
    prunePendingPreparations();
    const cached = pendingMockupPreparations.get(token);
    if (cached && cached.shopKey === key && cached.designId === plan.id && cached.prepared?.mode === 'ai-image') {
      prepared = cached.prepared;
    }
  }

  const version = nextMockupVersion(plan);
  const workspaceDir = resolveWorkspaceDir();
  const shopFolder = resolveShopFolder(shop);
  const allSlotKeys = AI_MOCKUP_SLOTS.map(s => s.slotKey);

  const job = registerAndLaunchMockupJob({
    shop,
    shopKey: key,
    designId: plan.id,
    sessionId,
    kind: 'full',
    baseVersion: null,
    targetVersion: version,
    slotKeys: allSlotKeys,
    feedback: '',
    onProgress,
    runner: async ({ emitProgress }) => {
      const aiIo = resolveAiImageIo();
      const { plan: latestPlan } = findShopDesignPlan(shop, plan.id);
      let resolvedPrepared = prepared;
      if (!resolvedPrepared) {
        const evidenceCtx = loadShopEvidenceContext(shop);
        resolvedPrepared = await prepareDesignAiMockup({
          plan: latestPlan,
          overrides: normalizedOverrides,
          workspaceDir,
          envId: evidenceCtx.envId,
          cachedShop: evidenceCtx.cachedShop,
          listingGalleries: evidenceCtx.listingGalleries,
          shopName: evidenceCtx.shopName,
          displayName: evidenceCtx.displayName,
          ...(runtimeConfig.cdpPort !== undefined ? { cdpPort: runtimeConfig.cdpPort } : {}),
          signal,
          io: aiIo,
        });
        if (!resolvedPrepared.ok) {
          const err = new Error(resolvedPrepared.message || 'AI 生图准备未就绪');
          err.code = resolvedPrepared.code || 'AI_CHANNEL_UNAVAILABLE';
          throw err;
        }
      }

      const generated = await generateDesignAiMockup({
        plan: latestPlan,
        prepared: resolvedPrepared,
        confirm: true,
        version,
        overrides: normalizedOverrides,
        workspaceDir,
        shopFolder,
        now: nowDate,
        signal,
        io: aiIo,
        onProgress: emitProgress,
      });

      if (token) pendingMockupPreparations.delete(token);
      return persistGeneratedMockupToPlan({ shop, designId: plan.id, generated, prepared: resolvedPrepared, event });
    },
  });

  return {
    job: serializeMockupJob(job),
    done: job.done,
  };
}

export async function generateDesignPlanMockup(options = {}) {
  const { done } = startFullDesignMockupJob(options);
  const outcome = await done;
  if (!outcome.ok) throw outcome.error;
  return outcome.result;
}

export function startSlotRegenDesignMockupJob({
  shop,
  designId,
  slotKeys = [],
  feedback = '',
  confirm = false,
  baseVersion = null,
  overrides = {},
  sessionId = null,
  signal,
  event,
  onProgress = null,
} = {}) {
  if (confirm !== true) {
    const err = new Error('重新生成 AI 效果图前必须先经用户明确确认，确认后再传 confirm: true');
    err.code = 'CONFIRMATION_REQUIRED';
    throw err;
  }

  const { key, plan } = findShopDesignPlan(shop, designId);
  const existingMockups = Array.isArray(plan.mockups) ? plan.mockups : [];
  const baseMockup = baseVersion != null
    ? existingMockups.find(m => Number(m?.version) === Number(baseVersion))
    : existingMockups[0];
  if (!baseMockup || baseMockup.mode !== 'ai-image') {
    const err = new Error('当前方案没有可局部重生成的 AI 效果图记录，请先生成整套效果图。');
    err.code = 'INVALID_BASE_MOCKUP';
    throw err;
  }

  const rawKeys = Array.isArray(slotKeys) ? slotKeys : [slotKeys];
  const uniqueKeys = [...new Set(rawKeys.map(k => String(k ?? '').trim()).filter(Boolean))];
  if (!uniqueKeys.length) {
    const err = new Error('请至少选择一张不满意的 AI 效果图。');
    err.code = 'INVALID_SLOTS';
    throw err;
  }
  const invalidKeys = uniqueKeys.filter(k => !AI_SLOT_BY_KEY.has(k));
  if (invalidKeys.length) {
    const err = new Error(`只能选择 AI 生成的效果图（店铺实拍图不支持 AI 重新生成）：${invalidKeys.join('、')}`);
    err.code = 'INVALID_SLOTS';
    throw err;
  }
  const cleanedFeedback = cleanText(feedback, 600);
  if (!cleanedFeedback) {
    const err = new Error('请填写修改意见后再重新生成所选图。');
    err.code = 'FEEDBACK_REQUIRED';
    throw err;
  }

  const normalizedOverrides = normalizeMockupOverrides(overrides);
  const version = nextMockupVersion(plan);
  const workspaceDir = resolveWorkspaceDir();
  const shopFolder = resolveShopFolder(shop);

  const job = registerAndLaunchMockupJob({
    shop,
    shopKey: key,
    designId: plan.id,
    sessionId,
    kind: 'slots',
    baseVersion: baseMockup.version,
    targetVersion: version,
    slotKeys: uniqueKeys,
    feedback: cleanedFeedback,
    onProgress,
    runner: async ({ emitProgress }) => {
      const { plan: latestPlan } = findShopDesignPlan(shop, plan.id);
      const evidenceCtx = loadShopEvidenceContext(shop);
      const generated = await regenerateDesignAiMockupSlots({
        plan: latestPlan,
        baseMockup,
        slotKeys: uniqueKeys,
        feedback: cleanedFeedback,
        confirm: true,
        version,
        overrides: normalizedOverrides,
        workspaceDir,
        shopFolder,
        envId: evidenceCtx.envId,
        cachedShop: evidenceCtx.cachedShop,
        listingGalleries: evidenceCtx.listingGalleries,
        shopName: evidenceCtx.shopName,
        displayName: evidenceCtx.displayName,
        ...(runtimeConfig.cdpPort !== undefined ? { cdpPort: runtimeConfig.cdpPort } : {}),
        now: nowDate,
        signal,
        io: resolveAiImageIo(),
        onProgress: emitProgress,
      });

      return persistGeneratedMockupToPlan({ shop, designId: plan.id, generated, event });
    },
  });

  return {
    job: serializeMockupJob(job),
    done: job.done,
  };
}

export async function regenerateDesignPlanMockupSlots(options = {}) {
  const { done } = startSlotRegenDesignMockupJob(options);
  const outcome = await done;
  if (!outcome.ok) throw outcome.error;
  return outcome.result;
}

export async function buildMeishuOverview({ shop, query, days = 7, trendFilter = 'all' } = {}) {
  const catalog = await loadOwnCatalog({ shop });
  const trends = await analyzeShopTrends({ shop, query, days, trendFilter, includeExcluded: true, ownCatalog: catalog });
  const designs = listDesignPlans({ shop });
  const themes = loadDesignThemes();
  return {
    shop: {
      envId: shop?.envId || null,
      name: shop?.name || shop?.shopName || '',
      displayName: shop?.displayName || shop?.name || shop?.shopName || '',
      folder: resolveShopFolder(shop),
    },
    catalog: {
      source: catalog.source,
      sheetPath: catalog.sheetPath,
      totalProducts: catalog.totalProducts,
      warehouseCount: catalog.warehouseCount,
      shopMatchedCount: catalog.shopMatchedCount,
      items: catalog.items.map(i => ({
        id: i.id,
        salesName: i.salesName,
        warehouseSku: i.warehouseSku,
        primaryCode: i.primaryCode,
        inWarehouse: i.inWarehouse,
        inShop: i.inShop,
        shopOrderCount: i.shopOrderCount,
        specs: i.specs,
        costs: i.costs || { plain: null, custom: null },
      })),
      warnings: catalog.warnings,
    },
    themes,
    trends,
    designs: designs.designs.map(hydrateDesignForView),
    mockupJobs: listShopMockupJobs({ shop }),
    updatedAt: nowDate().toISOString(),
  };
}

function notifySession(sessionId, data, unread) {
  if (sessionId && typeof ipcBridge.notify === 'function') {
    ipcBridge.notify(sessionId, data, unread);
  }
}

// ---------- 模型工具（全部使用 meishu_ 前缀） ----------

export const tools = [
  {
    name: 'meishu_list_themes',
    description: `读取用户思维导图主题与细分场景配置（meishu-themes.json）及词表 TAG，并按当前日期列出临近节日建议（不强制）。出新品设计方案前先调用本工具选主题与细分场景。\n${MEISHU_DESIGN_OUTPUT_RULE}`,
    inputSchema: {
      type: 'object',
      properties: {
        theme: { type: 'string', description: '可选：按主题名/ID 筛选（如 Housewarming、Wedding、Birthday、Holiday Gifts、Style）' },
      },
    },
    async run({ args }) {
      const config = loadDesignThemes();
      const q = normalizeLookup(args?.theme);
      const themes = q
        ? config.themes.filter(t =>
            normalizeLookup(t.id).includes(q)
            || normalizeLookup(t.nameEn).includes(q)
            || normalizeLookup(t.nameZh).includes(q)
            || normalizeLookup(t.label).includes(q),
          )
        : config.themes;
      const summary = {
        asOf: config.asOf,
        upcomingHolidays: config.upcomingHolidays.slice(0, 3),
        themes,
        commonTags: config.commonTags,
        outputRule: MEISHU_DESIGN_OUTPUT_RULE,
      };
      return { data: summary, summary };
    },
  },
  {
    name: 'meishu_list_own_catalog',
    description: '读取自家产品万能理解表与本店已有货物目录（含解析出的产品成本，仅限自家产品/仓库已有货物）。在推荐趋势或出新品设计前必须先调用确认自家已有货物与成本；无定制成本时留空标「待补」，不要编造。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：按销售产品名或仓库 SKU 关键词筛选' },
        limit: { type: 'number', description: '最多返回条数，默认 30' },
      },
    },
    async run({ shop, args }) {
      const catalog = await loadOwnCatalog({ shop });
      const q = normalizeLookup(args?.query);
      const limit = Math.max(1, Math.min(100, Number(args?.limit) || 30));
      const matched = q
        ? catalog.items.filter(item =>
            normalizeLookup(item.salesName).includes(q)
            || normalizeLookup(item.warehouseSku).includes(q)
            || item.warehouseCodes.some(c => normalizeLookup(c).includes(q)),
          )
        : catalog.items;
      const slice = matched.slice(0, limit).map(i => ({
        salesName: i.salesName,
        warehouseSku: i.warehouseSku,
        primaryCode: i.primaryCode,
        inWarehouse: i.inWarehouse,
        inShop: i.inShop,
        shopOrderCount: i.shopOrderCount,
        costs: i.costs || { plain: null, custom: null },
        specs: i.specs,
      }));
      const summary = {
        source: catalog.source,
        totalProducts: catalog.totalProducts,
        warehouseCount: catalog.warehouseCount,
        shopMatchedCount: catalog.shopMatchedCount,
        returned: slice.length,
        items: slice,
        warnings: catalog.warnings,
      };
      return { data: summary, summary };
    },
  },
  {
    name: 'meishu_capture_trend_snapshot',
    description: '通过本店已打开的 AdsPower 浏览器 Etsy 标签页同源只读采集公开页（搜索关键词、公开店铺页或公开商品页）的竞品快照并按日保存，用于多日趋势对比。不开新标签、不导航当前页、限频、遇验证码立即停止。也可传入 observedItems 补录公开观测数据。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词（如 personalized cutting board）或 Etsy 公开链接' },
        date: { type: 'string', description: '可选：快照日期 YYYY-MM-DD，默认当天' },
        maxItems: { type: 'number', description: '最多采集条数，默认 24，上限 48' },
        observedItems: {
          type: 'array',
          description: '可选：离线或手动观测到的竞品条目数组，直接记入当日快照',
          items: { type: 'object' },
        },
      },
      required: ['query'],
    },
    async run({ sessionId, shop, args, signal }) {
      try {
        const result = await captureShopTrendSnapshot({
          shop,
          query: args?.query,
          date: args?.date,
          maxItems: args?.maxItems,
          observedItems: args?.observedItems,
          signal,
        });
        notifySession(sessionId, { kind: 'trends-updated', query: result.snapshot.query });
        const summary = {
          ok: true,
          date: result.snapshot.date,
          query: result.snapshot.query,
          sourceType: result.snapshot.sourceType,
          capturedCount: result.snapshot.items.length,
          totalSnapshots: result.totalSnapshots,
          daysCovered: result.analysis.summary.daysCovered,
          matchedOwnCount: result.analysis.summary.matchedOwnCount,
          excludedUnownedCount: result.analysis.summary.excludedUnownedCount,
          trendCounts: {
            potential: result.analysis.summary.potential,
            stable: result.analysis.summary.stable,
            fading: result.analysis.summary.fading,
          },
          warnings: result.analysis.warnings,
        };
        return { data: summary, summary };
      } catch (error) {
        if (error?.code === 'ETSY_CAPTCHA') {
          notifySession(sessionId, { kind: 'captcha', message: error.message, url: error.url });
          const stopped = { ok: false, captcha: true, url: error.url, message: error.message };
          return { data: stopped, summary: stopped };
        }
        if (error?.code === 'ADS_ENV_UNAVAILABLE') {
          const unavailable = { ok: false, captcha: false, adsEnvUnavailable: true, message: error.message };
          return { data: unavailable, summary: unavailable };
        }
        throw error;
      }
    },
  },
  {
    name: 'meishu_analyze_trends',
    description: '基于已保存的多日快照分析竞品趋势（潜力/稳定/乏力），并严格按自家产品表与仓库已有货物过滤：只推荐自家已有货物对应的方向，其余竞品仅列为排除项不予推荐。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：指定监控关键词筛选' },
        days: { type: 'number', description: '分析最近多少天，默认 7' },
        refreshSales: { type: 'boolean', description: '从本店店小秘只读同步过去 7 天销量及热销排行，并结合竞品趋势生成建议' },
        trendFilter: { type: 'string', enum: ['all', 'potential', 'stable', 'fading'], description: '按趋势筛选' },
        includeExcluded: { type: 'boolean', description: '是否附带未匹配自家货物而被排除的列表，默认 true' },
      },
    },
    async run({ sessionId, shop, args }) {
      if (args?.refreshSales === true) await syncWeeklySales(shop);
      const result = await analyzeShopTrends({
        shop,
        query: args?.query,
        days: args?.days ?? 7,
        trendFilter: args?.trendFilter ?? 'all',
        includeExcluded: args?.includeExcluded !== false,
      });
      notifySession(sessionId, { kind: 'trends-updated' });
      return { data: result, summary: result };
    },
  },
  {
    name: 'meishu_save_design_plan',
    description: `按「店铺设计表」格式保存新品设计方案到本店设计库与工作区 Markdown 文档。强制校验 warehouseSku/warehouseSkus 确属自家产品表或仓库已有货物。可单行或同主题多行（rows）；成本从产品表读取并自动累加组合成本，定制成本没有就留空（标「待补」），70%off/75%off 标价按公式自动计算。\n${MEISHU_DESIGN_OUTPUT_RULE}`,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '可选：方案标题（省略时自动用 主题｜细分场景 生成）' },
        theme: { type: 'string', description: '导图主题（如 Housewarming 乔迁新居、Holiday Gifts 节日送礼 等）' },
        warehouseSku: { type: 'string', description: '必填（或填 warehouseSkus）：自家产品表中的仓库 SKU 或编码' },
        warehouseSkus: { type: 'array', items: { type: 'string' }, description: '可选：多件组合的自家仓库 SKU 列表，成本自动按各件相加' },
        productName: { type: 'string', description: '可选：自家销售产品名（辅助匹配）' },
        scenario: { type: 'string', description: '单行方案：细分场景（导图场景 + 产品组合，如「派对聚餐3件套」披萨刀 + 开瓶器 + 冰淇淋勺）' },
        costPlain: { type: 'number', description: '可选：不定制成本（省略时自动从产品表读取/相加）' },
        costCustom: { type: 'number', description: '可选：定制成本（无明确数据请省略或传 null，自动标「待补」，不要编造）' },
        doubleSided: { type: 'string', description: '可选：双面雕刻（如 "13.5/45"）' },
        doubleSidedCost: { type: 'number', description: '可选：双面雕刻成本数值，自动按 70%off 算出 "成本/标价"' },
        variantDesign: { type: 'string', description: '变体设计（如 自定义文字＋祝福文字模板）' },
        textTemplates: { type: 'array', items: { type: 'string' }, description: '文字模板（从思维导图对应场景的关键词里选）' },
        bgPrompts: { type: 'array', items: { type: 'string' }, description: '背景提示词（从思维导图对应场景的元素里选）' },
        tags: { type: 'array', items: { type: 'string' }, description: '英文 TAG 列表（参考导图关键词与词表，展示时用 " / " 分隔）' },
        rows: {
          type: 'array',
          description: '可选：同一主题下的多行设计表记录；每行包含 scenario、warehouseSkus、costPlain、costCustom、doubleSided、doubleSidedCost、variantDesign、textTemplates、bgPrompts、tags',
          items: {
            type: 'object',
            properties: {
              theme: { type: 'string' },
              scenario: { type: 'string' },
              warehouseSkus: { type: 'array', items: { type: 'string' } },
              costPlain: { type: 'number' },
              costCustom: { type: 'number' },
              doubleSided: { type: 'string' },
              doubleSidedCost: { type: 'number' },
              variantDesign: { type: 'string' },
              textTemplates: { type: 'array', items: { type: 'string' } },
              bgPrompts: { type: 'array', items: { type: 'string' } },
              tags: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        trendListingId: { type: 'string', description: '可选：参考竞品的 listingId' },
        status: { type: 'string', enum: ['draft', 'approved', 'archived'] },
      },
      required: ['warehouseSku'],
    },
    async run({ sessionId, shop, args, event }) {
      const { plan } = await saveDesignPlan({ shop, input: args, event });
      const total = listDesignPlans({ shop }).total;
      notifySession(sessionId, { kind: 'design-saved', designId: plan.id }, 1);
      const tableMarkdown = formatDesignTableMarkdown(plan);
      const summary = {
        ok: true,
        id: plan.id,
        title: plan.title,
        theme: plan.theme,
        status: plan.status,
        ownProduct: {
          salesName: plan.ownProduct.salesName,
          warehouseSku: plan.ownProduct.warehouseSku,
          primaryCode: plan.ownProduct.primaryCode,
        },
        rows: plan.rows,
        tableMarkdown,
        workspaceRelPath: plan.workspaceRelPath,
        totalDesigns: total,
        replyRule: '请直接向用户输出 tableMarkdown 这张设计表内容，再加一句简短结论，不要输出长段解释、依据或打样重点。',
      };
      return { data: plan, summary };
    },
  },
  {
    name: 'meishu_list_designs',
    description: '列出本店已保存的新品设计方案（店铺设计表格式，支持按草稿/已采纳/已归档筛选）。',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['all', 'draft', 'approved', 'archived'] },
      },
    },
    async run({ shop, args }) {
      const listed = listDesignPlans({ shop, status: args?.status ?? 'all' });
      const summary = {
        total: listed.total,
        designs: listed.designs.map(d => {
          const rows = normalizePlanSheetRows(d);
          return {
            id: d.id,
            title: d.title,
            theme: d.theme || rows[0]?.theme || '',
            status: d.status,
            statusLabel: d.statusLabel,
            ownProduct: `${d.ownProduct.salesName} (${d.ownProduct.primaryCode})`,
            rowCount: rows.length,
            rows,
            tableMarkdown: formatDesignTableMarkdown(d),
            workspaceRelPath: d.workspaceRelPath,
            mockupCount: Array.isArray(d.mockups) ? d.mockups.length : 0,
            latestMockupVersion: d.mockups?.[0]?.version ?? null,
            updatedAt: d.updatedAt,
          };
        }),
      };
      return { data: listed, summary };
    },
  },
  {
    name: 'meishu_update_design_status',
    description: '更新已保存新品设计方案的状态（draft / approved / archived）或备注。',
    inputSchema: {
      type: 'object',
      properties: {
        designId: { type: 'string', description: '设计方案 ID' },
        status: { type: 'string', enum: ['draft', 'approved', 'archived'] },
        notes: { type: 'string', description: '可选：补充或修改备注' },
      },
      required: ['designId'],
    },
    async run({ sessionId, shop, args, event }) {
      const updated = updateDesignPlanStatus({
        shop,
        designId: args?.designId,
        status: args?.status,
        notes: args?.notes,
        event,
      });
      notifySession(sessionId, { kind: 'design-updated', designId: updated.id });
      const summary = {
        ok: true,
        id: updated.id,
        title: updated.title,
        status: updated.status,
        statusLabel: updated.statusLabel,
        workspaceRelPath: updated.workspaceRelPath,
      };
      return { data: updated, summary };
    },
  },
  {
    name: 'meishu_prepare_mockup',
    description: '【只读准备】为已保存的新品设计方案检查本机 AI 生图通道（Codex CLI image_generation），从该店铺 ADS 环境（优先已开标签，后台只读；未开时提示并可用专用浏览器公开页兜底）匹配对应 Etsy Listing，取同一 Listing 的实物照作为参考图与实拍图（绝不用店小秘 SKU 图），并列出即将生成的 7 类 AI 图。若找不到或匹配不唯一，会返回候选 Listing 列表让用户选择或自行上传参考图。',
    inputSchema: {
      type: 'object',
      properties: {
        designId: { type: 'string', description: '必填：已保存的设计方案 ID' },
        listingId: { type: 'string', description: '可选：用户选定的店铺 Etsy Listing 号' },
        skus: { type: 'array', items: { type: 'string' }, description: '可选：限定参考商品的仓库 SKU 列表' },
        engravingText: { type: 'string', description: '可选：模板图/定制步骤图里使用的示例定制文案' },
        referenceImageUrl: { type: 'string', description: '可选：显式指定可信来源的商品实物参考图 URL' },
      },
      required: ['designId'],
    },
    async run({ shop, args, signal, event }) {
      const prepared = await prepareDesignPlanMockup({
        shop,
        designId: args?.designId,
        overrides: {
          listingId: args?.listingId,
          skus: args?.skus,
          engravingText: args?.engravingText,
          referenceImageUrl: args?.referenceImageUrl,
        },
        signal,
      });

      const images = [];
      if (prepared.ok) {
        const refUrl = validModelImageDataUrl(prepared.referenceImage?.dataUrl);
        if (refUrl) {
          emitChatScreenshot(event, {
            title: `商品参考实物图 · ${prepared.referenceImage.sku}（${prepared.referenceImage.sourceLabel || '实物图'}）`,
            url: prepared.referenceImage.listingUrl || prepared.referenceImage.url || '',
            dataUrl: refUrl,
          });
          images.push(refUrl);
        }
        for (const rp of (prepared.realPhotos || []).slice(0, 2)) {
          const url = validModelImageDataUrl(rp.dataUrl);
          if (!url) continue;
          emitChatScreenshot(event, {
            title: `店铺实拍图 · ${rp.listingId ? `Listing #${rp.listingId}` : rp.slotLabel}`,
            url: rp.listingUrl || rp.url || '',
            dataUrl: url,
          });
          images.push(url);
        }
      }

      const summary = {
        ok: prepared.ok,
        mode: 'ai-image',
        code: prepared.code || null,
        channelUnavailable: Boolean(prepared.channelUnavailable),
        noReferenceImage: Boolean(prepared.noReferenceImage),
        channel: prepared.channel || null,
        channelLabel: prepared.channelLabel || null,
        stage: prepared.stage || null,
        designId: prepared.designId,
        designTitle: prepared.designTitle,
        confirmationToken: prepared.confirmationToken || null,
        targetDirRel: prepared.targetDirRel,
        nextVersion: prepared.nextVersion,
        skus: prepared.skus || [],
        sampleText: prepared.sampleText || '',
        sourceListing: prepared.sourceListing || null,
        matchStatus: prepared.matchStatus || null,
        matchReason: prepared.matchReason || null,
        adsAvailable: prepared.adsAvailable ?? null,
        adsNotice: prepared.adsNotice || null,
        candidateListings: (prepared.candidateListings || []).slice(0, 8),
        referenceImage: prepared.referenceImage
          ? {
              sku: prepared.referenceImage.sku,
              source: prepared.referenceImage.source,
              sourceChannel: prepared.referenceImage.sourceChannel || null,
              sourceLabel: prepared.referenceImage.sourceLabel,
              listingId: prepared.referenceImage.listingId || null,
              imagePosition: prepared.referenceImage.imagePosition ?? null,
              matchType: prepared.referenceImage.matchType,
              title: prepared.referenceImage.title,
              url: prepared.referenceImage.url || '',
              hasImage: Boolean(prepared.referenceImage.dataUrl),
            }
          : null,
        plannedSlots: prepared.plannedSlots || [],
        realPhotos: (prepared.realPhotos || []).map(({ dataUrl: _drop, ...rest }) => rest),
        realPhotosWarning: prepared.realPhotosWarning || null,
        confirmationChecklist: prepared.confirmationChecklist || [],
        message: prepared.message,
      };
      return { data: summary, summary, ...(images.length ? { images } : {}) };
    },
  },
  {
    name: 'meishu_confirm_sku_match',
    description: '【确认并记住 SKU 对应设计】当用户从 meishu_prepare_mockup 提供的 Canva 候选设计里明确确认某个仓库 SKU 对应哪个 Canva 设计后，调用本工具记住对应关系（持久化落盘，下次直接复用）。绝不修改或删除原 Canva 设计；记住后请再调用 meishu_prepare_mockup 给用户确认刻字文案后再生成效果图。',
    inputSchema: {
      type: 'object',
      properties: {
        sku: { type: 'string', description: '必填：仓库 SKU（如 TKLYPCER）' },
        template: { type: 'string', description: 'Canva 设计/模板名称（如 4272146243）' },
        templateUrl: { type: 'string', description: 'Canva 设计链接（https://www.canva.com/design/.../edit）' },
        canvaDesignId: { type: 'string', description: 'Canva 设计 ID（如 DAG...），与 templateUrl 二选一' },
        kind: { type: 'string', enum: ['order-design', 'template'], description: '历史订单设计填 order-design，模板填 template' },
        examplePage: { type: 'number', description: '可选：样例页码，默认 1' },
        fontPage: { type: 'number', description: '可选：模板字体表页码' },
        designPage: { type: 'number', description: '可选：模板图案表页码' },
        sourceOrderId: { type: 'string', description: '可选：命中的历史订单号' },
        visualScore: { type: 'number', description: '可选：视觉对照得分' },
        designId: { type: 'string', description: '可选：关联的新品设计方案 ID' },
      },
      required: ['sku'],
    },
    async run({ sessionId, shop, args }) {
      const result = confirmDesignSkuMatch({
        shop,
        sku: args?.sku,
        designId: args?.designId || null,
        candidate: {
          template: args?.template,
          templateUrl: args?.templateUrl,
          canvaDesignId: args?.canvaDesignId,
          kind: args?.kind,
          examplePage: args?.examplePage,
          fontPage: args?.fontPage,
          designPage: args?.designPage,
          sourceOrderId: args?.sourceOrderId,
          visualScore: args?.visualScore,
        },
      });
      notifySession(sessionId, { kind: 'sku-match-saved', sku: result.saved.sku, designId: args?.designId || null }, 0);
      return { data: result, summary: result };
    },
  },
  {
    name: 'meishu_generate_mockup',
    description: '【需用户确认】经用户明确同意后，通过本机 Codex CLI 按商品现有实物图生成整套效果图（主图/细节特写图/模板图/定制步骤图/规格图/场景图/送礼图，除模板图和定制步骤图外其余 5 张严禁文字并自动做无字核验），并附 1-2 张店铺现有 Etsy Listing 实拍图，保存到 <工作区>/<店铺>/新品设计/ 并挂载到设计方案卡。严禁在用户明确同意前调用（confirm 必须为 true）；不操作 Canva，保留历史版本。',
    inputSchema: {
      type: 'object',
      properties: {
        designId: { type: 'string', description: '必填：设计方案 ID' },
        confirm: { type: 'boolean', description: '必填：仅在用户明确同意本次 AI 生图清单后传 true' },
        confirmationToken: { type: 'string', description: '可选：meishu_prepare_mockup 返回的确认令牌' },
        engravingText: { type: 'string', description: '可选：模板图与定制步骤图里使用的示例定制文案' },
        skus: { type: 'array', items: { type: 'string' } },
        referenceImageUrl: { type: 'string', description: '可选：显式指定商品实物参考图 URL' },
      },
      required: ['designId', 'confirm'],
    },
    async run({ sessionId, shop, args, signal, event }) {
      try {
        const result = await generateDesignPlanMockup({
          shop,
          designId: args?.designId,
          confirm: args?.confirm === true,
          confirmationToken: args?.confirmationToken,
          overrides: {
            skus: args?.skus,
            engravingText: args?.engravingText,
            referenceImageUrl: args?.referenceImageUrl,
          },
          sessionId,
          signal,
          event,
        });

        const images = [];
        for (const cap of result.captures || []) {
          const url = validModelImageDataUrl(cap.dataUrl);
          if (!url) continue;
          emitChatScreenshot(event, {
            title: cap.title || `效果图 v${result.mockup.version}`,
            url: cap.url || '',
            dataUrl: url,
          });
          images.push(url);
        }

        notifySession(sessionId, {
          kind: 'mockup-saved',
          designId: result.plan.id,
          version: result.mockup.version,
        }, 1);

        const mk = result.mockup;
        const failedPart = mk.failedItems?.length
          ? `；失败 ${mk.failedItems.length} 张（${mk.failedItems.map(f => `${f.slotLabel}：${f.error}`).join('、')}）`
          : '';
        const summary = {
          ok: true,
          mode: 'ai-image',
          channel: mk.channel,
          channelLabel: mk.channelLabel,
          designId: result.plan.id,
          designTitle: result.plan.title,
          version: mk.version,
          workspaceDirRel: mk.workspaceDirRel,
          workspaceRelPath: mk.workspaceRelPath,
          summary: mk.summary,
          failedItems: mk.failedItems || [],
          realPhotosWarning: mk.realPhotosWarning || null,
          items: (mk.items || []).map(({ previewDataUrl: _drop, ...rest }) => rest),
          message: `已生成并保存 AI 效果图 v${mk.version}（AI 成功 ${mk.summary?.aiSucceeded ?? 0}/${mk.summary?.aiTotal ?? 7} 张，店铺实拍图 ${mk.summary?.realPhotoCount ?? 0} 张${failedPart}），右侧方案卡已更新缩略图。`,
        };
        return { data: summary, summary, ...(images.length ? { images } : {}) };
      } catch (error) {
        if (
          error?.code === 'CONFIRMATION_REQUIRED'
          || error?.code === 'MOCKUP_JOB_IN_PROGRESS'
          || error?.code === 'AI_CHANNEL_UNAVAILABLE'
          || error?.code === 'NO_REFERENCE_IMAGE'
          || error?.code === 'AI_GENERATION_FAILED'
        ) {
          const stopped = {
            ok: false,
            code: error.code,
            inProgress: error.code === 'MOCKUP_JOB_IN_PROGRESS',
            ...(error.job ? { job: error.job } : {}),
            channelUnavailable: error.code === 'AI_CHANNEL_UNAVAILABLE',
            noReferenceImage: error.code === 'NO_REFERENCE_IMAGE',
            failedItems: error.failedItems || [],
            message: error.message,
          };
          return { data: stopped, summary: stopped };
        }
        throw error;
      }
    },
  },
];

function validModelImageDataUrl(raw) {
  const s = String(raw ?? '').trim();
  return /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/i.test(s) ? s : null;
}

function emitChatScreenshot(event, { title, url, dataUrl }) {
  if (typeof event !== 'function' || !dataUrl) return;
  const callId = `meishu-img-${randomUUID().slice(0, 8)}`;
  event({ type: 'tool-call', callId, name: 'browser_screenshot', args: { browser: 'canva', title } });
  event({
    type: 'tool-result',
    callId,
    name: 'browser_screenshot',
    ok: true,
    data: { kind: 'screenshot', browser: 'canva', title, url: url || '', dataUrl },
  });
}

// ---------- 右侧面板 IPC（registerIpc） ----------

export function registerIpc({ handle, notify, sessions }) {
  ipcBridge = { notify, sessions };

  handle('overview', async ({ session, shop, payload }) => {
    if (session?.roleUnread > 0) notify(session.id, { kind: 'read' }, 0);
    return buildMeishuOverview({
      shop,
      query: payload?.query,
      days: payload?.days ?? 7,
      trendFilter: payload?.trendFilter ?? 'all',
    });
  });

  handle('syncSales', async ({ shop, payload }) => {
    await syncWeeklySales(shop);
    return buildMeishuOverview({ shop, query: payload?.query, trendFilter: payload?.trendFilter });
  });

  handle('capture', async ({ session, shop, payload }) => {
    try {
      const captured = await captureShopTrendSnapshot({
        shop,
        query: payload?.query,
        date: payload?.date,
        maxItems: payload?.maxItems,
        observedItems: payload?.observedItems,
      });
      notify(session.id, { kind: 'trends-updated', query: captured.snapshot.query }, 0);
      const overview = await buildMeishuOverview({
        shop,
        query: payload?.keepAllQueries ? undefined : captured.snapshot.query,
        days: payload?.days ?? 7,
        trendFilter: payload?.trendFilter ?? 'all',
      });
      return { ok: true, captcha: false, snapshot: captured.snapshot, overview };
    } catch (error) {
      if (error?.code === 'ETSY_CAPTCHA') {
        notify(session.id, { kind: 'captcha', message: error.message, url: error.url });
        return { ok: false, captcha: true, url: error.url, message: error.message };
      }
      throw error;
    }
  });

  handle('analyze', async ({ shop, payload }) => {
    return analyzeShopTrends({
      shop,
      query: payload?.query,
      days: payload?.days ?? 7,
      trendFilter: payload?.trendFilter ?? 'all',
      includeExcluded: true,
    });
  });

  handle('saveDesign', async ({ session, shop, payload }) => {
    const { plan } = await saveDesignPlan({ shop, input: payload });
    notify(session.id, { kind: 'design-saved', designId: plan.id }, 0);
    const overview = await buildMeishuOverview({ shop });
    return { ok: true, plan, overview };
  });

  handle('updateDesignStatus', async ({ session, shop, payload }) => {
    const plan = updateDesignPlanStatus({
      shop,
      designId: payload?.designId,
      status: payload?.status,
      notes: payload?.notes,
    });
    notify(session.id, { kind: 'design-updated', designId: plan.id }, 0);
    if (payload?.reviewOnly) return {ok:true,plan};
    const overview = await buildMeishuOverview({ shop });
    return { ok: true, plan, overview };
  });

  handle('deleteDesign', async ({ session, shop, payload }) => {
    const removed = deleteDesignPlan({ shop, designId: payload?.designId });
    notify(session.id, { kind: 'design-deleted', designId: removed.deletedId }, 0);
    const overview = await buildMeishuOverview({ shop });
    return { ok: true, deletedId: removed.deletedId, overview };
  });

  handle('prepareMockup', async ({ session, shop, payload }) => {
    try {
      const prepared = await prepareDesignPlanMockup({
        shop,
        designId: payload?.designId,
        overrides: payload?.overrides || {},
      });
      return {
        ...prepared,
        sessionId: session?.id || null,
      };
    } catch (error) {
      if (error?.code === 'ETSY_CAPTCHA') {
        notify(session.id, { kind: 'captcha', message: error.message, url: error.url });
        return {
          ok: false,
          mode: 'ai-image',
          captcha: true,
          code: 'ETSY_CAPTCHA',
          message: error.message,
        };
      }
      if (
        error?.code === 'MOCKUP_JOB_IN_PROGRESS'
        || error?.code === 'AI_CHANNEL_UNAVAILABLE'
        || error?.code === 'NO_REFERENCE_IMAGE'
      ) {
        return {
          ok: false,
          mode: 'ai-image',
          code: error.code,
          inProgress: error.code === 'MOCKUP_JOB_IN_PROGRESS',
          ...(error.job ? { job: error.job } : {}),
          channelUnavailable: error.code === 'AI_CHANNEL_UNAVAILABLE',
          noReferenceImage: error.code === 'NO_REFERENCE_IMAGE',
          message: error.message,
        };
      }
      throw error;
    }
  });

  handle('updateMockupRefs', async ({ session, shop, payload }) => {
    try {
      const prepared = await updateDesignPlanMockupRefs({
        shop,
        designId: payload?.designId,
        patch: payload || {},
      });
      notify(session.id, { kind: 'design-updated', designId: payload?.designId }, 0);
      return {
        ...prepared,
        sessionId: session?.id || null,
      };
    } catch (error) {
      if (error?.code === 'ETSY_CAPTCHA') {
        notify(session.id, { kind: 'captcha', message: error.message, url: error.url });
        return {
          ok: false,
          mode: 'ai-image',
          captcha: true,
          code: 'ETSY_CAPTCHA',
          message: error.message,
        };
      }
      if (
        error?.code === 'MOCKUP_JOB_IN_PROGRESS'
        || error?.code === 'AI_CHANNEL_UNAVAILABLE'
        || error?.code === 'NO_REFERENCE_IMAGE'
      ) {
        return {
          ok: false,
          mode: 'ai-image',
          code: error.code,
          inProgress: error.code === 'MOCKUP_JOB_IN_PROGRESS',
          ...(error.job ? { job: error.job } : {}),
          channelUnavailable: error.code === 'AI_CHANNEL_UNAVAILABLE',
          noReferenceImage: error.code === 'NO_REFERENCE_IMAGE',
          message: error.message,
        };
      }
      throw error;
    }
  });

  handle('mockupJobs', async ({ shop }) => {
    return {
      ok: true,
      jobs: listShopMockupJobs({ shop }),
    };
  });

  handle('confirmSkuMatch', async ({ session, shop, payload }) => {
    const result = confirmDesignSkuMatch({
      shop,
      sku: payload?.sku,
      designId: payload?.designId || null,
      candidate: payload?.candidate || payload,
    });
    notify(session.id, { kind: 'sku-match-saved', sku: result.saved.sku, designId: payload?.designId || null }, 0);
    return result;
  });

  handle('forgetSkuMatch', async ({ session, shop, payload }) => {
    const result = forgetDesignSkuMatch({
      shop,
      sku: payload?.sku,
      designId: payload?.designId || null,
    });
    notify(session.id, { kind: 'sku-match-forgotten', sku: payload?.sku, designId: payload?.designId || null }, 0);
    return result;
  });

  handle('generateMockup', async ({ session, shop, payload }) => {
    try {
      const started = startFullDesignMockupJob({
        shop,
        designId: payload?.designId,
        confirm: payload?.confirm === true,
        confirmationToken: payload?.confirmationToken,
        overrides: payload?.overrides || {},
        sessionId: session?.id || null,
      });
      if (payload?.background === true) {
        return {
          ok: true,
          started: true,
          job: started.job,
        };
      }
      const outcome = await started.done;
      if (!outcome.ok) throw outcome.error;
      const generated = outcome.result;
      const overview = await buildMeishuOverview({ shop });
      return {
        ok: true,
        plan: generated.plan,
        mockup: generated.mockup,
        partialFailure: Boolean(generated.partialFailure),
        job: getDesignMockupJob({ shop, designId: generated.plan.id }),
        overview,
      };
    } catch (error) {
      if (
        error?.code === 'CONFIRMATION_REQUIRED'
        || error?.code === 'MOCKUP_JOB_IN_PROGRESS'
        || error?.code === 'AI_CHANNEL_UNAVAILABLE'
        || error?.code === 'NO_REFERENCE_IMAGE'
        || error?.code === 'AI_GENERATION_FAILED'
      ) {
        return {
          ok: false,
          mode: 'ai-image',
          code: error.code,
          inProgress: error.code === 'MOCKUP_JOB_IN_PROGRESS',
          ...(error.job ? { job: error.job } : {}),
          channelUnavailable: error.code === 'AI_CHANNEL_UNAVAILABLE',
          noReferenceImage: error.code === 'NO_REFERENCE_IMAGE',
          failedItems: error.failedItems || [],
          message: error.message,
        };
      }
      throw error;
    }
  });

  handle('regenerateMockupSlots', async ({ session, shop, payload }) => {
    try {
      const started = startSlotRegenDesignMockupJob({
        shop,
        designId: payload?.designId,
        slotKeys: payload?.slotKeys || [],
        feedback: payload?.feedback || '',
        confirm: payload?.confirm === true,
        baseVersion: payload?.baseVersion ?? null,
        overrides: payload?.overrides || {},
        sessionId: session?.id || null,
      });
      if (payload?.background === true) {
        return {
          ok: true,
          started: true,
          job: started.job,
        };
      }
      const outcome = await started.done;
      if (!outcome.ok) throw outcome.error;
      const generated = outcome.result;
      const overview = await buildMeishuOverview({ shop });
      return {
        ok: true,
        plan: generated.plan,
        mockup: generated.mockup,
        partialFailure: Boolean(generated.partialFailure),
        job: getDesignMockupJob({ shop, designId: generated.plan.id }),
        overview,
      };
    } catch (error) {
      if (
        error?.code === 'CONFIRMATION_REQUIRED'
        || error?.code === 'MOCKUP_JOB_IN_PROGRESS'
        || error?.code === 'INVALID_BASE_MOCKUP'
        || error?.code === 'INVALID_SLOTS'
        || error?.code === 'FEEDBACK_REQUIRED'
        || error?.code === 'AI_CHANNEL_UNAVAILABLE'
        || error?.code === 'NO_REFERENCE_IMAGE'
        || error?.code === 'AI_GENERATION_FAILED'
      ) {
        return {
          ok: false,
          mode: 'ai-image',
          code: error.code,
          inProgress: error.code === 'MOCKUP_JOB_IN_PROGRESS',
          ...(error.job ? { job: error.job } : {}),
          channelUnavailable: error.code === 'AI_CHANNEL_UNAVAILABLE',
          noReferenceImage: error.code === 'NO_REFERENCE_IMAGE',
          failedItems: error.failedItems || [],
          keptPrevious: Boolean(error.keptPrevious),
          message: error.message,
        };
      }
      throw error;
    }
  });

  handle('readMockupImage', async ({ payload }) => {
    return readDesignMockupImage({ relPath: payload?.relPath });
  });
}
