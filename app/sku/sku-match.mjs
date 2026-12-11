// SKU 匹配规则：把店小秘订单行匹配到库存商品。
// 规则与边界见 docs/review-rules.md。本模块只做纯逻辑，不碰浏览器。
import { findSheetMatches, loadProductSheet } from './product-sheet.mjs';
import { compactKey, normalizeText, positiveInteger, significantTokens } from './text.mjs';

export const SEARCH_TYPE = Object.freeze({
  sku: '商品SKU',
  code: '商品编码',
  name: '商品名称',
  identifier: '识别码',
});

const MAX_SEARCH_CALLS = 14;

// ---------- 件数与平台 SKU ----------

// 件数证据：Npcs / N piece(s) / set of N / N 件套（件装/件）/ N 张（片/只/枚）。
// 同一段文字里出现多个不同件数时 ambiguous=true，调用方应挂起而不是猜。
const CN_NUMBER_CHARS = '零一二两三四五六七八九十百';
const CN_DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const EN_NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  twenty: 20, thirty: 30, fifty: 50,
};
const EN_NUMBER_PATTERN = Object.keys(EN_NUMBER_WORDS).join('|');
const CN_NUMBER_TOKEN = `(?:\\d{1,3}|[${CN_NUMBER_CHARS}]+)`;
const CN_PIECE_UNIT = '(?:件套|件装|件组|件|张|片|只|枚)';
// 件数区间的分隔符：连字符/波浪线/斜杠，或两侧带空格的 to。
// 例：20-500 Pcs、20–500 pcs、20/50/100 Pcs、20 to 500 pieces、20-500张。
const COUNT_RANGE_SEP = '(?:\\s*[-–—~～/,]\\s*|\\s+to\\s+)';
const CN_COUNT_RANGE_SEP = '(?:\\s*[-–—~～/、,，]\\s*)';
const PCS_RE = /(\d{1,3})[\s-]*(?:pcs|pc)\b/gi;
const PCS_RANGE_RE = new RegExp(`(\\d{1,3}(?:${COUNT_RANGE_SEP}\\d{1,3})+)\\s*(?:pcs|pc)\\b`, 'gi');
const EN_PIECE_RE = new RegExp(`\\b(${EN_NUMBER_PATTERN}|\\d{1,3})[\\s-]*(?:piece|pieces)\\b`, 'gi');
const EN_SHEET_RE = new RegExp(`\\b(${EN_NUMBER_PATTERN}|\\d{1,3})[\\s-]*(?:sheet|sheets)\\b`, 'gi');
const EN_SET_OF_RE = new RegExp(`\\b(?:set|pack|lot)\\s+of\\s+(${EN_NUMBER_PATTERN}|\\d{1,3})\\b`, 'gi');
const EN_PACK_RE = new RegExp(`\\b(${EN_NUMBER_PATTERN}|\\d{1,3})[\\s-]*packs?\\b`, 'gi');
const EN_RANGE_RE = new RegExp(`(\\d{1,3}(?:${COUNT_RANGE_SEP}\\d{1,3})+)\\s*(?:sheets?|pieces?)\\b`, 'gi');
const CN_RANGE_RE = new RegExp(`(${CN_NUMBER_TOKEN}(?:${CN_COUNT_RANGE_SEP}${CN_NUMBER_TOKEN})+)\\s*${CN_PIECE_UNIT}`, 'g');
const CN_SINGLE_RE = new RegExp(`(${CN_NUMBER_TOKEN})\\s*${CN_PIECE_UNIT}`, 'g');

function parseCnNumber(token) {
  const text = String(token ?? '').trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) return Number(text);
  if (!new RegExp(`^[${CN_NUMBER_CHARS}]+$`).test(text)) return null;
  if (text === '十') return 10;
  if (text === '百') return 100;
  const hundred = text.indexOf('百');
  if (hundred >= 0) {
    const head = text.slice(0, hundred);
    const rest = text.slice(hundred + 1);
    const hundreds = head ? CN_DIGITS[head] : 1;
    if (hundreds == null) return null;
    if (!rest) return hundreds * 100;
    const tail = parseCnNumber(rest);
    return tail == null ? null : hundreds * 100 + tail;
  }
  const ten = text.indexOf('十');
  if (ten >= 0) {
    const head = text.slice(0, ten);
    const rest = text.slice(ten + 1);
    const tens = head ? CN_DIGITS[head] : 1;
    if (tens == null) return null;
    const ones = rest ? CN_DIGITS[rest] : 0;
    if (ones == null) return null;
    return tens * 10 + ones;
  }
  return text.length === 1 ? CN_DIGITS[text] ?? null : null;
}

function parseCountToken(token) {
  const text = String(token ?? '').trim().toLowerCase();
  if (/^\d+$/.test(text)) return Number(text);
  return EN_NUMBER_WORDS[text] ?? parseCnNumber(text);
}

// 把区间正则命中的片段替换成等长空格，避免尾部的 500 Pcs 又被单值规则收一次。
function maskMatches(text, regex) {
  const matches = [...text.matchAll(regex)];
  if (!matches.length) return { masked: text, matches };
  let masked = '';
  let last = 0;
  for (const match of matches) {
    masked += text.slice(last, match.index) + ' '.repeat(match[0].length);
    last = match.index + match[0].length;
  }
  return { masked: masked + text.slice(last), matches };
}

// 拆分区间/列表写法里的每个件数：20-500、20/50/100、20、50、100。
function rangeNumbers(sequence) {
  return String(sequence ?? '')
    .split(/\s*(?:[-–—~～/,、，]|to)\s*/i)
    .map(part => parseCountToken(part))
    .filter(number => Number.isInteger(number) && number > 0);
}

// 只有真正的两端区间（连字符/波浪线/to）才记录 range；斜杠逗号列表不算。
function hyphenRange(sequence) {
  const match = /(\d{1,3})\s*(?:[-–—~～]|to)\s*(\d{1,3})/i.exec(String(sequence ?? ''));
  if (!match) return null;
  const low = Number(match[1]);
  const high = Number(match[2]);
  return low > 0 && high > low ? [low, high] : null;
}

export function pieceEvidence(value) {
  const text = normalizeText(value);
  const ranges = [];
  const pcsCounts = [];

  // 先整体识别区间/列表：20-500 Pcs 不能只取末尾的 500。
  const pcsBlock = maskMatches(text, PCS_RANGE_RE);
  for (const match of pcsBlock.matches) {
    for (const number of rangeNumbers(match[1])) pcsCounts.push(number);
    const range = hyphenRange(match[1]);
    if (range) ranges.push(range);
  }
  for (const match of pcsBlock.masked.matchAll(PCS_RE)) {
    const number = Number(match[1]);
    if (number > 0) pcsCounts.push(number);
  }
  if (pcsCounts.length) {
    const counts = [...new Set(pcsCounts)];
    return {
      pieces: pcsCounts[pcsCounts.length - 1],
      hasPcsSuffix: true,
      counts,
      ambiguous: counts.length > 1,
      ranges,
    };
  }

  const counts = [];
  const add = number => {
    if (Number.isInteger(number) && number > 0 && number <= 1000 && !counts.includes(number)) counts.push(number);
  };

  const enBlock = maskMatches(pcsBlock.masked, EN_RANGE_RE);
  for (const match of enBlock.matches) {
    for (const number of rangeNumbers(match[1])) add(number);
    const range = hyphenRange(match[1]);
    if (range) ranges.push(range);
  }
  const cnBlock = maskMatches(enBlock.masked, CN_RANGE_RE);
  for (const match of cnBlock.matches) {
    for (const number of rangeNumbers(match[1])) add(number);
    const range = hyphenRange(match[1]);
    if (range) ranges.push(range);
  }

  const rest = cnBlock.masked;
  for (const match of rest.matchAll(EN_PIECE_RE)) add(parseCountToken(match[1]));
  for (const match of rest.matchAll(EN_SHEET_RE)) add(parseCountToken(match[1]));
  for (const match of rest.matchAll(EN_SET_OF_RE)) add(parseCountToken(match[1]));
  for (const match of rest.matchAll(EN_PACK_RE)) add(parseCountToken(match[1]));
  for (const match of rest.matchAll(CN_SINGLE_RE)) add(parseCnNumber(match[1]));

  return {
    pieces: counts.length ? counts[counts.length - 1] : 1,
    hasPcsSuffix: false,
    counts,
    ambiguous: counts.length > 1,
    ranges,
  };
}

// 库存 SKU/名称里的一组件数：优先 Npcs，其次件套/张/片等；没有证据就是单件。
export function parsePieceInfo(value) {
  const source = typeof value === 'string'
    ? value
    : [value?.sku, value?.name, value?.note].filter(Boolean).join(' ');
  const evidence = pieceEvidence(source);
  return { pieces: evidence.pieces, hasPcsSuffix: evidence.hasPcsSuffix };
}

export function parsePieces(value) {
  return parsePieceInfo(value).pieces;
}

// 平台 SKU 里的 -12pcs 表示「一组 12 件」。
export function platformPieces(platformSku) {
  return parsePieces(String(platformSku ?? ''));
}

// 从变体属性里提取套装件数证据（跳过定制/字体/备注等非规格属性）。
const PACK_KEY_RE = /\b(?:pack|pcs|pieces?|sheets?|set\s*size|pack\s*size|bundle)\b|套装|每组|件数|张数/i;
const VARIATION_PACK_SKIP_RE = /custom|定制|链接|link|url|personal|备注|note|留言|message|font|字体|字體|字色|your\s*text|engraving|design|monogram|initials/i;

function variationPieceEvidence(attributes) {
  const counts = [];
  const ranges = [];
  const add = number => {
    if (Number.isInteger(number) && number > 0 && number <= 1000 && !counts.includes(number)) counts.push(number);
  };
  for (const entry of normalizeAttributes(attributes)) {
    if (VARIATION_PACK_SKIP_RE.test(entry.key)) continue;
    const ev = pieceEvidence(entry.value);
    if (ev.counts.length) {
      for (const n of ev.counts) add(n);
      for (const r of ev.ranges) ranges.push(r);
      continue;
    }
    if (PACK_KEY_RE.test(entry.key)) {
      const bare = positiveInteger(entry.value);
      if (bare) add(bare);
    }
  }
  return {
    pieces: counts.length === 1 && !ranges.length ? counts[0] : null,
    counts,
    ranges,
    ambiguous: counts.length > 1 || ranges.length > 0,
  };
}

function rangeContains(ranges, count) {
  return ranges.some(([low, high]) => count >= low && count <= high);
}

// 解析订单行需要多少件、一组几件，以及按规则 A（Etsy 数量 E vs 店小秘数量 D）的目标规格与组数。
// 优先级：显式购买件数 > 平台 SKU 的 Npcs > 变体套装件数 > 标题件数证据 > 单件 listing（按 E vs D 判定）。
// 变体/平台 SKU/标题之间的件数对不上时给出 conflict，调用方必须挂起。
export function resolveRequestedPieces(line = {}) {
  const rawQty = positiveInteger(line?.quantity) ?? positiveInteger(line?.etsyQuantity);
  const rawDxm = line?.dxmQuantity !== undefined && line?.dxmQuantity !== null
    ? line.dxmQuantity
    : line?.customsQuantity;
  const hasExplicitDxm = rawDxm !== undefined && rawDxm !== null;
  const dxmQuantity = hasExplicitDxm ? positiveInteger(rawDxm) : (rawQty ?? 1);
  const quantity = rawQty ?? dxmQuantity ?? 1;

  if (hasExplicitDxm && !dxmQuantity) {
    return {
      requested: quantity,
      quantity,
      dxmQuantity: null,
      packPieces: null,
      targetPieces: null,
      targetQuantity: null,
      mode: 'mismatch',
      source: 'quantity',
      titleCounts: [],
      conflict: '店小秘当前数量不是正整数，无法确定配对规则',
    };
  }

  for (const key of ['purchaseCount', '购买件数', 'pieces', 'totalPieces', 'pieceCount']) {
    const value = positiveInteger(line?.[key]);
    if (!value) continue;
    const packPieces = value % dxmQuantity === 0 ? value / dxmQuantity : null;
    const mode = packPieces == null
      ? 'mismatch'
      : packPieces === 1 && dxmQuantity === quantity
        ? 'single'
        : dxmQuantity === 1 && value > 1
          ? 'bundle'
          : 'pack';
    return {
      requested: value,
      quantity,
      dxmQuantity,
      packPieces,
      targetPieces: packPieces,
      targetQuantity: packPieces != null ? dxmQuantity : null,
      mode,
      source: 'explicit',
      titleCounts: [],
      conflict: packPieces ? '' : `购买件数 ${value} 不能按店小秘数量 ${dxmQuantity} 平均分组`,
    };
  }

  const platform = pieceEvidence(line?.platformSku);
  const variation = variationPieceEvidence(line?.attributes);
  const title = pieceEvidence(line?.title);

  if (platform.hasPcsSuffix) {
    if (platform.ambiguous) {
      return {
        requested: quantity,
        quantity,
        dxmQuantity,
        packPieces: null,
        targetPieces: null,
        targetQuantity: null,
        mode: 'pack',
        source: 'quantity',
        titleCounts: title.counts,
        conflict: platform.ranges.length
          ? `平台 SKU 的件数是区间 ${platform.ranges.map(([low, high]) => `${low}–${high}`).join('/')}，无法确定一组几件`
          : `平台 SKU 里有多个件数证据（${platform.counts.join('/')} 件），无法确定一组几件`,
      };
    }
    const conflicts = [];
    if (variation.ambiguous) {
      conflicts.push(`变体里有多个件数证据（${variation.counts.join('/')} 件）`);
    } else if (variation.pieces != null && variation.pieces !== platform.pieces) {
      conflicts.push(`平台 SKU 是 ${platform.pieces} 件/组，变体是 ${variation.pieces} 件/组`);
    }
    if (title.counts.length && !title.counts.includes(platform.pieces) && !rangeContains(title.ranges, platform.pieces)) {
      conflicts.push(`平台 SKU 是 ${platform.pieces} 件/组，标题的件数证据是 ${title.counts.join('/')} 件`);
    }
    return {
      requested: platform.pieces * dxmQuantity,
      quantity,
      dxmQuantity,
      packPieces: platform.pieces,
      targetPieces: platform.pieces,
      targetQuantity: dxmQuantity,
      mode: 'pack',
      source: 'platform',
      titleCounts: title.counts,
      conflict: conflicts.join('；'),
    };
  }

  if (variation.counts.length) {
    if (variation.ambiguous) {
      return {
        requested: quantity,
        quantity,
        dxmQuantity,
        packPieces: null,
        targetPieces: null,
        targetQuantity: null,
        mode: 'pack',
        source: 'quantity',
        titleCounts: title.counts,
        conflict: variation.ranges.length
          ? `变体的件数是区间 ${variation.ranges.map(([low, high]) => `${low}–${high}`).join('/')}，无法确定一组几件`
          : `变体里有多个件数证据（${variation.counts.join('/')} 件），无法确定一组几件`,
      };
    }
    const conflict = title.counts.length && !title.counts.includes(variation.pieces) && !rangeContains(title.ranges, variation.pieces)
      ? `变体是 ${variation.pieces} 件/组，标题的件数证据是 ${title.counts.join('/')} 件`
      : '';
    return {
      requested: variation.pieces * dxmQuantity,
      quantity,
      dxmQuantity,
      packPieces: variation.pieces,
      targetPieces: variation.pieces,
      targetQuantity: dxmQuantity,
      mode: 'pack',
      source: 'variation',
      titleCounts: title.counts,
      conflict,
    };
  }

  if (title.ambiguous) {
    const conflict = title.ranges.length
      ? `标题件数是区间 ${title.ranges.map(([low, high]) => `${low}–${high}`).join('/')}，无法确定一组几件`
      : `标题里有多个件数证据（${title.counts.join('/')} 件），无法确定一组几件`;
    return {
      requested: quantity,
      quantity,
      dxmQuantity,
      packPieces: null,
      targetPieces: null,
      targetQuantity: null,
      mode: 'single',
      source: 'quantity',
      titleCounts: title.counts,
      conflict,
    };
  }

  if (title.counts.length === 1) {
    return {
      requested: title.counts[0] * dxmQuantity,
      quantity,
      dxmQuantity,
      packPieces: title.counts[0],
      targetPieces: title.counts[0],
      targetQuantity: dxmQuantity,
      mode: 'pack',
      source: 'title',
      titleCounts: title.counts,
      conflict: '',
    };
  }

  // 规则 A：单件 listing（变体、平台 SKU、标题均未写明套装件数）按 E vs D 决定配单件还是配套装。
  if (dxmQuantity === quantity) {
    return {
      requested: quantity,
      quantity,
      dxmQuantity,
      packPieces: null,
      targetPieces: 1,
      targetQuantity: quantity,
      mode: 'single',
      source: 'quantity',
      titleCounts: [],
      conflict: '',
    };
  }

  if (dxmQuantity === 1 && quantity > 1) {
    return {
      requested: quantity,
      quantity,
      dxmQuantity,
      packPieces: null,
      targetPieces: quantity,
      targetQuantity: 1,
      mode: 'bundle',
      source: 'quantity',
      titleCounts: [],
      conflict: '',
    };
  }

  return {
    requested: quantity,
    quantity,
    dxmQuantity,
    packPieces: null,
    targetPieces: null,
    targetQuantity: null,
    mode: 'mismatch',
    source: 'quantity',
    titleCounts: [],
    conflict: '',
    mismatchReason: `Etsy 购买数量为 ${quantity}，店小秘当前数量为 ${dxmQuantity}，两者既不相等也不满足店小秘数量为 1 的套装条件，已挂起请人工核实选择`,
  };
}

export function requestedPieces(line = {}) {
  return resolveRequestedPieces(line).requested;
}

// 从平台 SKU 推商品主干：TKHNpatula_4wbox -> tkhnpatula；TKBGiftB-MBL-12pcs -> tkbgiftb-mbl。
export function platformStem(platformSku) {
  let text = normalizeText(platformSku);
  if (!text) return '';
  text = text.split('_')[0];
  text = text.replace(/[-_\s]*\d{1,3}[-_\s]*pcs$/i, '');
  text = text.replace(/[（(][^)）]*[)）]\s*$/u, '');
  return text.replace(/[-_\s]+$/g, '');
}

// ---------- 属性与变体 ----------

const COLOR_KEY_RE = /colou?r|颜色|顏色|色号|色彩/i;
const SIZE_KEY_RE = /size|尺码|尺寸|码数|尺碼|规格|型号/i;
const IGNORE_KEY_RE = /custom|定制|链接|link|url|personal|备注|note|留言|message/i;
// Font Color / 字体颜色是定制排版属性，不是商品颜色，不参与库存变体判断。
const FONT_COLOR_KEY_RE = /font\s*colou?r|text\s*colou?r|letter(?:ing)?\s*colou?r|print\s*colou?r|ink\s*colou?r|vinyl\s*colou?r|engraving\s*colou?r|字体颜色|字體顏色|字色|文字颜色|刻字颜色/i;
const PERSONALIZATION_KEY_RE = /personal|custom|your\s*text|engraving|monogram|定制|个性化|刻字/i;
const NOTE_KEY_RE = /备注|留言|note|message|remark|comment/i;
const MULTI_COLOR_PLACEHOLDER_RE = /\b(?:mix(?:ed)?(?:\s*colou?rs?)?|assorted(?:\s*colou?rs?)?|multi(?:ple)?(?:\s*colou?rs?)?|various(?:\s*colou?rs?)?|see\s+(?:personalization|note|message|below)|custom\s*mix)\b|混色|多色|混合颜色|备注颜色|自选颜色/i;
// 盖子、吸管是配件；订单没提到就不拿它们当同一商品。
const ACCESSORY_TOKEN_RE = /\blids?\b|\bstraws?\b|盖子|杯盖|吸管/i;

const COLOR_ALIASES = {
  white: ['white', '白'],
  black: ['black', '黑'],
  red: ['red', '红'],
  pink: ['pink', '粉'],
  green: ['green', '绿'],
  blue: ['blue', '蓝'],
  yellow: ['yellow', '黄'],
  purple: ['purple', '紫'],
  orange: ['orange', '橙', '橘'],
  gray: ['gray', 'grey', '灰'],
  brown: ['brown', '棕', '褐'],
  gold: ['gold', '金'],
  silver: ['silver', '银'],
  beige: ['beige', '米色', '杏色'],
  navy: ['navy', '藏青', '深蓝'],
  clear: ['clear', 'transparent', '透明'],
  multicolor: ['multicolor', 'multi-color', 'multi color', 'rainbow', '彩色', '彩虹'],
};

const SIZE_IGNORE_RE = /^(one size|free size|均码|通用|标准|default|n\/a|none|无|不选)$/i;
const SIZE_LETTER_RE = /^(xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl)$/i;
const SIZE_NUMBER_RE = /^(\d+(?:\.\d+)?)\s*(inch|in|cm|mm|ft)?$/i;

export function normalizeAttributes(attributes) {
  const entries = [];
  const push = (name, value) => {
    const text = String(value ?? '').trim();
    if (!text) return;
    entries.push({ name: String(name ?? '').trim(), key: normalizeText(name), value: text });
  };
  const pushText = text => {
    for (const part of String(text ?? '').split(/[;\n]+/)) {
      const value = part.trim();
      if (!value) continue;
      const match = /^([^:：]+)[:：]([\s\S]*)$/.exec(value);
      if (match) push(match[1], match[2]);
      else push('', value);
    }
  };

  if (!attributes) return entries;
  if (typeof attributes === 'string') {
    pushText(attributes);
    return entries;
  }
  if (Array.isArray(attributes)) {
    for (const item of attributes) {
      if (typeof item === 'string') pushText(item);
      else if (item && typeof item === 'object') {
        push(item.name ?? item.key ?? item.label ?? '', item.value ?? item.text ?? '');
      }
    }
    return entries;
  }
  if (typeof attributes === 'object') {
    for (const [name, value] of Object.entries(attributes)) {
      if (Array.isArray(value)) value.forEach(item => push(name, item));
      else push(name, value);
    }
  }
  return entries;
}

function splitValues(value) {
  return String(value ?? '')
    .split(/[,，/、;；]+/)
    .map(item => item.trim())
    .filter(Boolean);
}

const escapeCache = new Map();
function escapeRegExp(text) {
  let value = escapeCache.get(text);
  if (!value) {
    value = String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    escapeCache.set(text, value);
  }
  return value;
}

const aliasRegexCache = new Map();
function aliasRegex(alias) {
  let regex = aliasRegexCache.get(alias);
  if (!regex) {
    const escaped = escapeRegExp(alias).replace(/\s+/g, '\\s*');
    regex = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    aliasRegexCache.set(alias, regex);
  }
  return regex;
}

function matchesAlias(normalizedText, alias) {
  if (!alias) return false;
  if (/[一-鿿]/.test(alias)) return normalizedText.includes(alias);
  return aliasRegex(alias).test(normalizedText);
}

function canonicalColor(value) {
  const normalized = normalizeText(value);
  if (!normalized) return null;
  for (const [canonical, aliases] of Object.entries(COLOR_ALIASES)) {
    if (aliases.some(alias => matchesAlias(normalized, alias))) return canonical;
  }
  return null;
}

function detectColors(normalizedText) {
  const found = new Set();
  for (const [canonical, aliases] of Object.entries(COLOR_ALIASES)) {
    if (aliases.some(alias => matchesAlias(normalizedText, alias))) found.add(canonical);
  }
  return found;
}

// 从 SKU 尾段取颜色代码：TKSSCUP350-W-4pcs -> { prefix: 'tksscup350', code: 'w' }。
// 只认 1-3 个字母的缩写或英文颜色词，避免把数字、件数当成颜色代码。
function skuColorCode(sku) {
  const text = normalizeText(sku)
    .replace(/[-_\s]*\d{1,3}[-_\s]*(?:pcs|pc)$/i, '')
    .replace(/[（(][^)）]*[)）]\s*$/u, '')
    .replace(/[-_\s]+$/g, '');
  if (!text) return null;
  const parts = text.split(/[-_\s]+/).filter(Boolean);
  if (parts.length < 2) return null;
  const code = parts[parts.length - 1];
  if (!/^[a-z]{1,3}$/.test(code) && !Object.values(COLOR_ALIASES).some(list => list.includes(code))) return null;
  const prefix = compactKey(parts.slice(0, -1).join('-'));
  return prefix ? { prefix, code } : null;
}

// 通用缩写只在库存名称和产品表都没给出含义时兜底。
const GENERIC_COLOR_CODES = Object.freeze({
  w: 'white', b: 'black', p: 'pink', y: 'yellow', g: 'green', s: 'silver',
  r: 'red', o: 'orange', n: 'navy', pu: 'purple', pb: 'blue', bl: 'blue',
  bu: 'blue', gr: 'gray', gy: 'gray', br: 'brown', gd: 'gold', bg: 'beige',
  cl: 'clear', tr: 'clear',
});

// 从库存里同系列的单件 SKU 学「后缀代码 -> 颜色」：
// TKSSCUP350-W + 名称「白色」-> tksscup350|w = white，组合商品 TKSSCUP350-W-4pcs 因此可判为白色。
export function learnColorCodes(items = []) {
  const learned = new Map();
  for (const item of items) {
    if (!item) continue;
    const sku = String(item.sku ?? '').trim();
    if (!sku || /pcs/i.test(sku)) continue; // 只用单件 SKU 的名称，包装商品的名称不可靠
    const text = [item.name, item.note].filter(Boolean).join(' ');
    if (!text || ACCESSORY_TOKEN_RE.test(normalizeText(`${sku} ${text}`))) continue;
    const colors = detectColors(normalizeText(text));
    if (colors.size !== 1) continue;
    const parsed = skuColorCode(sku);
    if (!parsed) continue;
    learned.set(`${parsed.prefix}|${parsed.code}`, [...colors][0]);
  }
  return learned;
}

// 产品表 H 列也常写代码和颜色：TKSSCUP500-W 白色、TKSHOTCUP-W (白色)。
function learnColorCodesFromSheetRows(rows = []) {
  const learned = new Map();
  for (const row of rows) {
    for (const line of String(row?.cells?.H ?? '').split(/\r?\n/)) {
      const match = /^([A-Za-z][A-Za-z0-9._/+-]*)\s*(.*)$/.exec(line.trim());
      if (!match) continue;
      const colors = detectColors(normalizeText(match[2]));
      if (colors.size !== 1) continue;
      const parsed = skuColorCode(match[1]);
      if (!parsed) continue;
      const key = `${parsed.prefix}|${parsed.code}`;
      if (!learned.has(key)) learned.set(key, [...colors][0]);
    }
  }
  return learned;
}

function buildColorLexicon(items, sheetRows) {
  const learned = learnColorCodes(items);
  for (const [key, color] of learnColorCodesFromSheetRows(sheetRows)) {
    if (!learned.has(key)) learned.set(key, color);
  }
  return learned;
}

// 候选 SKU 的颜色：先查学到的同系列代码含义，再退回通用缩写。
function colorCodeMeaning(sku, colorLexicon) {
  const parsed = skuColorCode(sku);
  if (!parsed) return null;
  const learned = colorLexicon?.get(`${parsed.prefix}|${parsed.code}`);
  if (learned) return learned;
  return /^[a-z]{1,3}$/.test(parsed.code) ? GENERIC_COLOR_CODES[parsed.code] ?? null : null;
}

function looksLikeSize(value) {
  const normalized = normalizeText(value);
  return SIZE_IGNORE_RE.test(normalized)
    || SIZE_LETTER_RE.test(normalized.replace(/\s+/g, ''))
    || SIZE_NUMBER_RE.test(normalized);
}

// 判断一个属性值是否纯属套装件数（如 12pcs、4 pieces、Set of 4、4件装），避免被当成物理尺寸要求。
function isPurePackValue(value) {
  const text = normalizeText(value);
  if (!text) return false;
  const ev = pieceEvidence(text);
  if (!ev.counts.length) return false;
  const stripped = text
    .replace(PCS_RANGE_RE, ' ')
    .replace(PCS_RE, ' ')
    .replace(EN_RANGE_RE, ' ')
    .replace(CN_RANGE_RE, ' ')
    .replace(EN_PIECE_RE, ' ')
    .replace(EN_SHEET_RE, ' ')
    .replace(EN_SET_OF_RE, ' ')
    .replace(EN_PACK_RE, ' ')
    .replace(CN_SINGLE_RE, ' ')
    .replace(/\b(?:pack|packs|set|bundle|lot|of|per)\b|套装|每组|盒装|袋装/gi, ' ')
    .replace(/[^a-z0-9一-鿿]+/g, '');
  return stripped.length === 0;
}

export function variantRequirements(attributes) {
  const requirements = [];
  for (const entry of normalizeAttributes(attributes)) {
    if (IGNORE_KEY_RE.test(entry.key)) continue;
    if (FONT_COLOR_KEY_RE.test(entry.key)) continue;
    if (COLOR_KEY_RE.test(entry.key) || (!entry.key && canonicalColor(entry.value))) {
      if (MULTI_COLOR_PLACEHOLDER_RE.test(entry.value) && !detectColors(normalizeText(entry.value)).size) {
        continue;
      }
      const values = splitValues(entry.value).map(raw => ({ raw, canonical: canonicalColor(raw) }));
      if (values.length) requirements.push({ type: 'color', values, multi: values.length > 1 });
      continue;
    }
    if (PACK_KEY_RE.test(entry.key) && (isPurePackValue(entry.value) || positiveInteger(entry.value))) {
      continue;
    }
    if (SIZE_KEY_RE.test(entry.key) || (!entry.key && looksLikeSize(entry.value))) {
      const values = splitValues(entry.value)
        .filter(raw => !isPurePackValue(raw))
        .map(raw => ({ raw }));
      if (values.length) requirements.push({ type: 'size', values, multi: values.length > 1 });
    }
  }
  return requirements;
}

// ---------- 规则 B：多颜色识别与单色数量解析 ----------

const CONCRETE_COLOR_ALIASES = Object.fromEntries(
  Object.entries(COLOR_ALIASES).filter(([name]) => name !== 'multicolor'),
);
const EN_SHADE_PREFIX = '(?:(?:light|dark|baby|hot|rose|sky|mint|pale|bright|matte|metallic|pastel|deep|soft|dusty|forest|sage|royal|coral|cream|ivory|lavender|lilac)\\s+)?';
const EN_COLOR_WORD = Object.values(CONCRETE_COLOR_ALIASES)
  .flat()
  .filter(alias => /^[a-z -]+$/i.test(alias))
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join('|');
const EN_COLOR_EXPR = `(?:${EN_SHADE_PREFIX}(?:${EN_COLOR_WORD}))`;
const CN_COLOR_EXACT_EXPR = '(?:米白|浅蓝|深蓝|藏青|米色|杏色|透明|(?:浅|深|米|亮|暗|薰衣草|天)?(?:白|黑|红|粉|绿|蓝|黄|紫|橙|橘|灰|棕|褐|金|银)色)';
const CN_COLOR_SHORT_EXPR = '(?:米白|浅蓝|深蓝|藏青|米色|杏色|透明|(?:浅|深|米|亮|暗|薰衣草|天)?(?:白|黑|红|粉|绿|蓝|黄|紫|橙|橘|灰|棕|褐|金|银)色?)';

const EN_FONT_NOUN = '(?:font|text|lettering|letters?|writing|ink|print(?:ing)?|engraving|vinyl|monogram|script|words?)';
const CN_FONT_NOUN = '(?:字体|字體|文字|刻字|印字|字母|字)';

const STRIP_FONT_COLOR_PATTERNS = [
  new RegExp(`\\b${EN_FONT_NOUN}\\s*(?:colou?r)?\\s*(?:is|in|:|=|-)?\\s*${EN_COLOR_EXPR}\\b`, 'gi'),
  new RegExp(`\\b${EN_COLOR_EXPR}\\s+${EN_FONT_NOUN}\\b`, 'gi'),
  new RegExp(`${CN_FONT_NOUN}\\s*(?:颜色|顏色)?\\s*(?:[:：=为是用]?\\s*)${CN_COLOR_SHORT_EXPR}`, 'g'),
  new RegExp(`${CN_COLOR_SHORT_EXPR}\\s*${CN_FONT_NOUN}`, 'g'),
  /\b(?:font|design|style|option|pattern|logo|template)\s*#?\s*\d+\b/gi,
];

function stripNonCupColorPhrases(text) {
  let cleaned = normalizeText(text);
  for (const regex of STRIP_FONT_COLOR_PATTERNS) {
    cleaned = cleaned.replace(regex, ' ');
  }
  return cleaned;
}

function concreteCanonicalColor(text) {
  const normalized = normalizeText(text);
  if (!normalized) return null;
  for (const [canonical, aliases] of Object.entries(CONCRETE_COLOR_ALIASES)) {
    if (aliases.some(alias => matchesAlias(normalized, alias))) return canonical;
  }
  return null;
}

// 自由文本（个性化文字、买家备注）里的杯子颜色识别：英文按词边界，中文要求带「色」或紧跟数量/杯字，避免误伤「明白」「金额」等词。
const CN_FREE_EXACT_RE = new RegExp(CN_COLOR_EXACT_EXPR, 'g');
const CN_FREE_CONTEXT_RE = new RegExp(`(?:(?:\\d{1,3}|[一二两三四五六七八九十]+)\\s*(?:个|只|件|支|把|张|份|组|杯)?\\s*(?:[x×*]\\s*)?(${CN_COLOR_SHORT_EXPR})|(${CN_COLOR_SHORT_EXPR})(?:杯|款|\\s*(?:[:：=x×*]\\s*)?(?:\\d{1,3}|[一二两三四五六七八九十]+)\\s*(?:个|只|件|支|把|张|份|组)?))`, 'g');

function detectFreeTextColors(cleanedText) {
  const found = new Set();
  for (const [canonical, aliases] of Object.entries(CONCRETE_COLOR_ALIASES)) {
    if (aliases.some(alias => /^[a-z -]+$/i.test(alias) && matchesAlias(cleanedText, alias))) {
      found.add(canonical);
    }
  }
  for (const match of cleanedText.matchAll(CN_FREE_EXACT_RE)) {
    const c = concreteCanonicalColor(match[0]);
    if (c) found.add(c);
  }
  for (const match of cleanedText.matchAll(CN_FREE_CONTEXT_RE)) {
    const c = concreteCanonicalColor(match[1] || match[2]);
    if (c) found.add(c);
  }
  return found;
}

const EN_QTY_WORD = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty';
const EN_PREFIX_COLOR_RE = new RegExp(
  `(?<![a-z0-9#.])(\\d{1,3}|${EN_QTY_WORD})[ \\t]*(?:(?:x|×|\\*|-)[ \\t]*)?(?:(?:cups?|pcs?|pieces?|items?|mugs?|tumblers?|boxes?|sets?)[ \\t]+(?:(?:in|of)[ \\t]+)?)?(${EN_COLOR_EXPR})(?:[ \\t]*(?:cups?|pcs?|pieces?|items?|mugs?|tumblers?|boxes?|sets?))?(?=$|[^a-z0-9])`,
  'gi',
);
const EN_SUFFIX_COLOR_RE = new RegExp(
  `(?<![a-z0-9])(${EN_COLOR_EXPR})(?:[ \\t]*(?:cups?|pcs?|pieces?|items?|mugs?|tumblers?|boxes?|sets?))?(?:[ \\t]*(?:[:=\\-x×*][ \\t]*|[ \\t]+)(?:[x×*][ \\t]*)?(\\d{1,3}|${EN_QTY_WORD})\\b|[ \\t]*\\([ \\t]*(\\d{1,3})[ \\t]*\\))(?!\\s*(?:ml|oz|cm|mm|inch|in|ft|g|kg)\\b)`,
  'gi',
);
const CN_PREFIX_COLOR_RE = new RegExp(
  `(?<![\\d.])(\\d{1,3}|[一二两三四五六七八九十]+)[ \\t]*(?:个|只|件|支|把|张|份|组|杯)?[ \\t]*(?:[x×*][ \\t]*)?(${CN_COLOR_SHORT_EXPR})(?:杯|款)?`,
  'g',
);
const CN_SUFFIX_COLOR_RE = new RegExp(
  `(${CN_COLOR_SHORT_EXPR})(?:杯|款)?[ \\t]*(?:(?:[:：=x×*][ \\t]*|[ \\t]+)(\\d{1,3}|[一二两三四五六七八九十]+)[ \\t]*(?:个|只|件|支|把|张|份|组)?|\\([ \\t]*(\\d{1,3})[ \\t]*\\)|（[ \\t]*(\\d{1,3})[ \\t]*）)(?!\\s*(?:ml|oz|cm|mm|g|kg|克|毫升|厘米))`,
  'g',
);
const ORDINAL_PREFIX_BEFORE_RE = /(?:cup|item|mug|box|set|no\.?|#|第)[ \t]*$/i;
const ITEM_LINE_ORDINAL_RE = /^\s*(?:(?:cup|item|mug|box|set|no\.?|第)\s*)?#?\d+\s*[.):：\-、]\s*/i;

function parseColorCountsFromText(rawText, targetTotal, { allowItemized = true } = {}) {
  const cleaned = stripNonCupColorPhrases(rawText);
  if (!cleaned) return { colors: new Set(), breakdown: null };
  const colors = detectFreeTextColors(cleaned);
  if (colors.size < 2 || !Number.isInteger(targetTotal) || targetTotal < 2) {
    return { colors, breakdown: null };
  }

  // 策略 1：显式数量+颜色或颜色+数量配对（如 2 white, 2 black / White: 2, Black: 2 / 2个白色，2个黑色）。
  const counts = new Map();
  let masked = cleaned;
  const record = (colorText, qtyText) => {
    const canonical = concreteCanonicalColor(colorText);
    const qty = parseCountToken(qtyText);
    if (!canonical || !Number.isInteger(qty) || qty < 1) return false;
    counts.set(canonical, (counts.get(canonical) || 0) + qty);
    return true;
  };
  const runMasked = (regex, extract) => {
    const matches = [...masked.matchAll(regex)];
    if (!matches.length) return;
    let next = '';
    let last = 0;
    for (const match of matches) {
      const before = masked.slice(Math.max(0, match.index - 12), match.index);
      const parsed = extract(match, before);
      if (parsed && record(parsed.color, parsed.qty)) {
        next += masked.slice(last, match.index) + ' '.repeat(match[0].length);
        last = match.index + match[0].length;
      }
    }
    masked = next + masked.slice(last);
  };

  runMasked(EN_PREFIX_COLOR_RE, (m, before) => (ORDINAL_PREFIX_BEFORE_RE.test(before) ? null : { qty: m[1], color: m[2] }));
  runMasked(CN_PREFIX_COLOR_RE, (m, before) => (ORDINAL_PREFIX_BEFORE_RE.test(before) ? null : { qty: m[1], color: m[2] }));
  runMasked(EN_SUFFIX_COLOR_RE, m => ({ color: m[1], qty: m[2] || m[3] }));
  runMasked(CN_SUFFIX_COLOR_RE, m => ({ color: m[1], qty: m[2] || m[3] || m[4] }));

  if (counts.size >= 2) {
    const sum = [...counts.values()].reduce((acc, n) => acc + n, 0);
    const allColorsAccounted = [...colors].every(c => counts.has(c));
    if (sum === targetTotal && allColorsAccounted) {
      return {
        colors,
        breakdown: [...counts.entries()].map(([color, quantity]) => ({ color, quantity })),
      };
    }
  }

  // 策略 2：逐行/逐项列出每件的颜色与定制文字（如 1. White - Sarah\n2. Black - Tom\n...），总项数正好等于 targetTotal。
  if (allowItemized) {
    const rawLines = String(rawText ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const segments = rawLines.length >= 2
      ? rawLines
      : String(rawText ?? '').split(/[;；]+/).map(s => s.trim()).filter(Boolean);
    if (segments.length === targetTotal) {
      const itemCounts = new Map();
      let valid = true;
      for (const seg of segments) {
        const strippedSeg = stripNonCupColorPhrases(seg.replace(ITEM_LINE_ORDINAL_RE, ''));
        const segColors = detectFreeTextColors(strippedSeg);
        if (segColors.size !== 1) {
          valid = false;
          break;
        }
        const [only] = segColors;
        itemCounts.set(only, (itemCounts.get(only) || 0) + 1);
      }
      if (valid && itemCounts.size >= 2) {
        return {
          colors,
          breakdown: [...itemCounts.entries()].map(([color, quantity]) => ({ color, quantity })),
        };
      }
    }
  }

  return { colors, breakdown: null };
}

function collectTextList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.flatMap(collectTextList);
  const text = String(value).trim();
  return text ? [text] : [];
}

function sameBreakdown(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  const mapA = new Map(a.map(item => [item.color, item.quantity]));
  return b.every(item => mapA.get(item.color) === item.quantity);
}

// 规则 B：从颜色变体、个性化文字、买家备注读取杯子颜色（忽略字体颜色）。
// 返回是否多颜色、是否读出每种颜色各几个（breakdown），以及读出的全部颜色列表。
export function analyzeOrderColors(line = {}, targetTotal = 1) {
  const variationTexts = [];
  const freeTexts = [];
  const seenFree = new Set();
  const addFree = text => {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) return;
    const key = normalizeText(trimmed);
    if (!key || seenFree.has(key)) return;
    seenFree.add(key);
    freeTexts.push(trimmed);
  };

  for (const entry of normalizeAttributes(line?.attributes)) {
    if (FONT_COLOR_KEY_RE.test(entry.key)) continue;
    if (COLOR_KEY_RE.test(entry.key) || (!entry.key && canonicalColor(entry.value))) {
      variationTexts.push(entry.value);
      continue;
    }
    if (PERSONALIZATION_KEY_RE.test(entry.key) || NOTE_KEY_RE.test(entry.key)) {
      addFree(entry.value);
    }
  }
  for (const field of ['personalization', 'buyerNote', 'note', 'buyerMessage']) {
    for (const text of collectTextList(line?.[field])) addFree(text);
  }

  const varColors = new Set();
  let varMultiHint = false;
  const breakdowns = [];

  for (const text of variationTexts) {
    if (MULTI_COLOR_PLACEHOLDER_RE.test(text)) varMultiHint = true;
    for (const part of String(text).split(/[,，/、;；&+]+|\band\b/i)) {
      const c = concreteCanonicalColor(part);
      if (c) varColors.add(c);
    }
    const parsed = parseColorCountsFromText(text, targetTotal, { allowItemized: false });
    if (parsed.breakdown) breakdowns.push(parsed.breakdown);
  }
  if (varColors.size >= 2) varMultiHint = true;

  const freeColors = new Set();
  let freeMultiHint = false;
  for (const text of freeTexts) {
    if (MULTI_COLOR_PLACEHOLDER_RE.test(stripNonCupColorPhrases(text))) freeMultiHint = true;
    const parsed = parseColorCountsFromText(text, targetTotal, { allowItemized: true });
    for (const c of parsed.colors) freeColors.add(c);
    if (parsed.breakdown) breakdowns.push(parsed.breakdown);
  }

  const allColors = new Set([...varColors, ...freeColors]);
  const multiColor = allColors.size >= 2 || varMultiHint || freeMultiHint;

  if (!multiColor) {
    return {
      multiColor: false,
      resolved: false,
      breakdown: null,
      colors: [...allColors],
      reason: '',
    };
  }

  let breakdown = null;
  let breakdownConflict = false;
  for (const candidate of breakdowns) {
    if (!breakdown) breakdown = candidate;
    else if (!sameBreakdown(breakdown, candidate)) breakdownConflict = true;
  }

  const breakdownCoversAll = Boolean(breakdown)
    && [...allColors].every(c => breakdown.some(item => item.color === c));

  if (breakdown && !breakdownConflict && breakdownCoversAll) {
    return {
      multiColor: true,
      resolved: true,
      breakdown,
      colors: [...allColors],
      reason: '',
    };
  }

  const colorList = allColors.size ? `（${[...allColors].join('/')}）` : '';
  return {
    multiColor: true,
    resolved: false,
    breakdown: null,
    colors: [...allColors],
    reason: breakdownConflict
      ? `订单多处给出的多种颜色数量不一致${colorList}，无法确定每种颜色各几个，不能配同色套装，已挂起请人工选择`
      : `订单要求多种颜色${colorList}，无法确定每种颜色各几个，不能配同色套装，已挂起请人工选择`,
  };
}

function colorValueMatches(normalizedText, value) {
  if (value.canonical) {
    const aliases = COLOR_ALIASES[value.canonical] || [];
    if (aliases.some(alias => matchesAlias(normalizedText, alias))) return true;
  }
  return matchesAlias(normalizedText, normalizeText(value.raw));
}

function sizeValueMatches(value, normalizedText) {
  const normalized = normalizeText(value);
  if (SIZE_IGNORE_RE.test(normalized)) return 'ignore';

  const numeric = SIZE_NUMBER_RE.exec(normalized);
  if (numeric) {
    const number = numeric[1];
    const unit = numeric[2] || '';
    const unitPattern = unit ? `\\s*${escapeRegExp(unit)}` : '';
    const tail = unit ? '(?=$|[^a-z0-9])' : '(?!\\s*pcs\\b)(?=$|[^a-z0-9])';
    const regex = new RegExp(`(?:^|[^a-z0-9.])${escapeRegExp(number)}${unitPattern}${tail}`, 'i');
    return regex.test(normalizedText) ? 'match' : 'nomatch';
  }

  const letters = SIZE_LETTER_RE.exec(normalized.replace(/\s+/g, ''));
  if (letters) {
    const regex = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(letters[1].toLowerCase())}(?:$|[^a-z0-9])`, 'i');
    return regex.test(normalizedText) ? 'match' : 'nomatch';
  }

  return 'unknown';
}

// 返回 { ok: true|false|'unknown', reason }。false 才表示确定不对。
// options.sku / options.colorLexicon 用于识别 SKU 里的颜色代码（如 -W = 白色）。
export function variantVerdict(requirements, text, { sku = '', colorLexicon } = {}) {
  if (!requirements?.length) return { ok: true, reason: '' };
  const normalized = normalizeText(text);
  const foundColors = detectColors(normalized);
  const codeColor = sku ? colorCodeMeaning(sku, colorLexicon) : null;
  if (codeColor) foundColors.add(codeColor);
  const colorMatches = value => colorValueMatches(normalized, value)
    || (value.canonical != null && value.canonical === codeColor);
  let unknown = false;

  for (const requirement of requirements) {
    if (requirement.type === 'color') {
      if (requirement.multi) {
        const anyMatch = requirement.values.some(colorMatches);
        if (!anyMatch && foundColors.size) {
          return {
            ok: false,
            reason: `颜色不符：订单是 ${requirement.values.map(value => value.raw).join('/')}，候选是 ${[...foundColors].join('/')}`,
          };
        }
        // 一个属性里写了多个颜色，可能是组合购买，也可能只是可选值列表，无法确定。
        unknown = true;
      } else {
        const value = requirement.values[0];
        if (!colorMatches(value)) {
          if (foundColors.size) {
            return {
              ok: false,
              reason: `颜色不符：订单要 ${value.raw}，候选是 ${[...foundColors].join('/')}`,
            };
          }
          unknown = true;
        }
      }
      continue;
    }

    if (requirement.type === 'size') {
      if (requirement.multi) {
        const results = requirement.values.map(value => sizeValueMatches(value.raw, normalized));
        if (!results.includes('match') && results.includes('nomatch')) {
          return {
            ok: false,
            reason: `尺寸不符：订单是 ${requirement.values.map(value => value.raw).join('/')}，候选里没有对应尺寸`,
          };
        }
        unknown = true;
      } else {
        const value = requirement.values[0];
        const result = sizeValueMatches(value.raw, normalized);
        if (result === 'nomatch') {
          return { ok: false, reason: `尺寸不符：订单要 ${value.raw}，候选里没有对应尺寸` };
        }
        if (result === 'unknown') unknown = true;
      }
    }
  }

  return unknown
    ? { ok: 'unknown', reason: '候选的 SKU/名称里缺少颜色或尺寸信息，无法确认变体' }
    : { ok: true, reason: '' };
}

// ---------- 搜索与候选 ----------

function normalizeCandidate(raw) {
  if (raw && typeof raw === 'object') {
    const sku = String(raw.sku ?? raw.SKU ?? raw.code ?? raw.id ?? '').trim();
    const name = String(raw.name ?? raw.productName ?? raw.title ?? '').trim();
    const note = String(raw.note ?? raw.stockText ?? '').trim();
    const isCombo = raw.isCombo === true
      || /[（(]\s*组合\s*[)）]|组合装/.test(`${sku} ${name} ${note}`);
    const explicitPieces = positiveInteger(raw.pieces) ?? positiveInteger(raw.pcs);
    const stockRaw = raw.stock ?? raw.stockQuantity;
    const stockValue = stockRaw === undefined || stockRaw === null || stockRaw === '' ? null : Number(stockRaw);
    const stock = Number.isInteger(stockValue) && stockValue >= 0 ? stockValue : null;
    return { sku, name, note, isCombo, explicitPieces, stock };
  }
  return { sku: String(raw ?? '').trim(), name: '', note: '', isCombo: false, explicitPieces: null, stock: null };
}

function normalizeSearchResult(result) {
  if (Array.isArray(result)) return result;
  if (result && Array.isArray(result.items)) return result.items;
  if (result && Array.isArray(result.candidates)) return result.candidates;
  if (result && Array.isArray(result.list)) return result.list;
  return [];
}

function mergeCandidates(list) {
  const map = new Map();
  for (const item of list) {
    const key = compactKey(item.sku);
    if (!key) continue;
    const previous = map.get(key);
    if (!previous) {
      map.set(key, item);
      continue;
    }
    map.set(key, {
      ...previous,
      name: previous.name || item.name,
      note: previous.note || item.note,
      isCombo: previous.isCombo || item.isCombo,
      explicitPieces: previous.explicitPieces ?? item.explicitPieces,
      stock: previous.stock ?? item.stock,
      source: previous.source === 'sheet' || item.source === 'sheet' ? 'sheet' : previous.source,
    });
  }
  return [...map.values()];
}

function titleOverlap(tokens, text) {
  const key = compactKey(text);
  let hits = 0;
  let longest = 0;
  for (const token of tokens) {
    if (key.includes(token)) {
      hits += 1;
      longest = Math.max(longest, token.length);
    }
  }
  return { hits, longest };
}

function evaluateCandidate(candidate, context) {
  const text = [candidate.sku, candidate.name, candidate.note].filter(Boolean).join(' ');
  const evidence = pieceEvidence(text);
  const info = candidate.explicitPieces
    ? {
      pieces: candidate.explicitPieces,
      hasPcsSuffix: /pcs/i.test(text),
      counts: [candidate.explicitPieces],
      ambiguous: false,
    }
    : evidence;
  const variant = variantVerdict(context.variantRequirements, text, { sku: candidate.sku, colorLexicon: context.colorLexicon });
  const overlap = titleOverlap(context.titleTokens, text);
  const stemMatch = Boolean(context.stemKey && compactKey(text).includes(context.stemKey));
  const titleMatch = overlap.hits >= 2 || (overlap.hits === 1 && overlap.longest >= 6);
  const fromSheet = candidate.source === 'sheet';
  // 订单没提盖子/吸管时，带这些配件的候选不是同一商品，不参与选品。
  const accessory = ACCESSORY_TOKEN_RE.test(normalizeText(text)) && !ACCESSORY_TOKEN_RE.test(context.orderText || '');
  return {
    sku: candidate.sku,
    name: candidate.name,
    note: candidate.note,
    isCombo: candidate.isCombo,
    stock: candidate.stock,
    source: candidate.source || 'inventory',
    pieces: info.pieces,
    hasPcsSuffix: info.hasPcsSuffix,
    pieceCounts: info.counts,
    piecesAmbiguous: info.ambiguous,
    variantOk: variant.ok,
    variantReason: variant.reason,
    stemMatch,
    titleHits: overlap.hits,
    relevant: !accessory && (stemMatch || fromSheet || titleMatch),
  };
}

function publicCandidate(candidate) {
  return {
    sku: candidate.sku,
    name: candidate.name,
    isCombo: candidate.isCombo,
    note: candidate.note,
    pieces: candidate.pieces,
    pieceCounts: candidate.pieceCounts || [candidate.pieces],
    piecesAmbiguous: candidate.piecesAmbiguous || undefined,
    stock: candidate.stock ?? null,
    source: candidate.source,
    variantOk: candidate.variantOk,
    variantReason: candidate.variantReason || undefined,
    stemMatch: candidate.stemMatch,
  };
}

function candidateRank(candidate) {
  if (candidate.targetPieces != null && candidate.pieces === candidate.targetPieces) return 3;
  if (candidate.packPieces != null && candidate.pieces === candidate.packPieces) return 2;
  if (candidate.pieces === candidate.requested) return 1;
  return 0;
}

function sortCandidates(candidates) {
  return [...candidates].sort((a, b) => {
    const rankDiff = candidateRank(b) - candidateRank(a);
    if (rankDiff) return rankDiff;
    const aVariant = a.variantOk === true ? 2 : a.variantOk === 'unknown' ? 1 : 0;
    const bVariant = b.variantOk === true ? 2 : b.variantOk === 'unknown' ? 1 : 0;
    if (aVariant !== bVariant) return bVariant - aVariant;
    if (Boolean(a.isCombo) !== Boolean(b.isCombo)) return Number(Boolean(a.isCombo)) - Number(Boolean(b.isCombo));
    if (a.stemMatch !== b.stemMatch) return Number(b.stemMatch) - Number(a.stemMatch);
    if (a.pieces !== b.pieces) return b.pieces - a.pieces;
    return compactKey(a.sku).localeCompare(compactKey(b.sku));
  });
}

function decorateCandidate(candidate, requested, packPieces, targetPieces = null) {
  return { ...candidate, requested, packPieces: packPieces ?? null, targetPieces: targetPieces ?? null };
}

function uncertainResult(requested, reason, candidates, extra = {}) {
  const packPieces = extra.packPieces ?? null;
  const targetPieces = extra.targetPieces ?? null;
  return {
    status: 'uncertain',
    picks: [],
    reason,
    candidates: sortCandidates(candidates.map(candidate => decorateCandidate(candidate, requested, packPieces, targetPieces))).map(publicCandidate),
    requestedPieces: requested,
    ...extra,
  };
}

function notFoundResult(requested, reason, candidates = [], extra = {}) {
  const packPieces = extra.packPieces ?? null;
  const targetPieces = extra.targetPieces ?? null;
  return {
    status: 'notfound',
    picks: [],
    reason,
    candidates: sortCandidates(candidates.map(candidate => decorateCandidate(candidate, requested, packPieces, targetPieces))).map(publicCandidate),
    requestedPieces: requested,
    ...extra,
  };
}

// ---------- 主函数 ----------

export async function matchSku(line = {}, options = {}) {
  const search = options?.search;
  if (typeof search !== 'function') throw new Error('matchSku 需要注入 search(keyword, type) 函数');
  const sheet = typeof options.sheet === 'string'
    ? await loadProductSheet(options.sheet)
    : options.sheet;

  const requestInfo = resolveRequestedPieces(line);
  const requested = requestInfo.requested;
  const colorAnalysis = analyzeOrderColors(line, requested);
  const infoExtra = {
    packPieces: requestInfo.packPieces ?? null,
    orderQuantity: requestInfo.quantity,
    dxmQuantity: requestInfo.dxmQuantity ?? null,
    pairingMode: requestInfo.mode,
    targetPieces: requestInfo.targetPieces ?? null,
    targetQuantity: requestInfo.targetQuantity ?? null,
    requestedSource: requestInfo.source,
    multiColor: Boolean(colorAnalysis.multiColor),
    colorBreakdown: colorAnalysis.breakdown || undefined,
  };
  const stem = platformStem(line?.platformSku);
  const stemKey = compactKey(stem).length >= 3 ? compactKey(stem) : '';
  const baseVariantReqs = variantRequirements(line?.attributes);
  // 若颜色变体为空/占位，但个性化或备注明确写出了唯一杯子颜色，补入单色变体要求。
  const hasColorReq = baseVariantReqs.some(req => req.type === 'color');
  const effectiveVariantReqs = !hasColorReq && !colorAnalysis.multiColor && colorAnalysis.colors.length === 1
    ? [...baseVariantReqs, { type: 'color', values: [{ raw: colorAnalysis.colors[0], canonical: colorAnalysis.colors[0] }], multi: false }]
    : baseVariantReqs;
  const context = {
    stemKey,
    titleTokens: significantTokens(line?.title || ''),
    variantRequirements: effectiveVariantReqs,
    orderText: normalizeText([
      line?.title,
      line?.productName,
      line?.platformSku,
      line?.personalization,
      line?.buyerNote,
      line?.note,
      ...normalizeAttributes(line?.attributes).map(entry => entry.value),
    ].filter(Boolean).join(' ')),
    colorLexicon: new Map(),
  };

  const collected = [];
  const searched = new Set();
  const errors = [];
  let calls = 0;

  const runSearch = async (keyword, type, source = 'inventory') => {
    const text = String(keyword ?? '').trim();
    if (!text || calls >= MAX_SEARCH_CALLS) return [];
    const key = `${type}:${normalizeText(text)}`;
    if (searched.has(key)) return [];
    searched.add(key);
    calls += 1;
    try {
      const result = normalizeSearchResult(await search(text, type));
      for (const raw of result) collected.push({ ...normalizeCandidate(raw), source });
      return result;
    } catch (error) {
      errors.push(`${type}(${text})：${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  };

  // 产品表 H 列的代码/颜色会在兜底查表后补进颜色词典。
  const sheetRows = [];
  const evaluate = () => {
    const merged = mergeCandidates(collected);
    context.colorLexicon = buildColorLexicon(merged, sheetRows);
    return merged.map(candidate => evaluateCandidate(candidate, context));
  };

  if (line?.platformSku) await runSearch(line.platformSku, SEARCH_TYPE.sku);
  if (stem) await runSearch(stem, SEARCH_TYPE.sku);
  let evaluated = evaluate();

  if (!evaluated.some(candidate => candidate.relevant)) {
    if (stem) {
      await runSearch(stem, SEARCH_TYPE.code);
      await runSearch(stem, SEARCH_TYPE.identifier);
    }
    evaluated = evaluate();
    if (!evaluated.some(candidate => candidate.relevant) && line?.title) {
      await runSearch(String(line.title).slice(0, 120), SEARCH_TYPE.name);
      evaluated = evaluate();
    }
  }

  // 库存搜索没找到同一商品时，查产品表：销售产品名 -> 仓库 SKU -> 再搜库存。
  let sheetMatches = [];
  if (!evaluated.some(candidate => candidate.relevant) && sheet) {
    sheetMatches = findSheetMatches(sheet, [line?.productName, line?.title].filter(Boolean), { limit: 2 });
    sheetRows.push(...sheetMatches.map(match => match.row));
    for (const match of sheetMatches) {
      for (const code of match.codes.slice(0, 4)) {
        const hits = await runSearch(code, SEARCH_TYPE.sku, 'sheet');
        if (!hits.length) await runSearch(code, SEARCH_TYPE.identifier, 'sheet');
      }
    }
    evaluated = evaluate();
  }

  const relevant = evaluated.filter(candidate => candidate.relevant && candidate.sku);
  // 把本次学到的「系列|代码 -> 颜色」交给 checkPairing，避免它按通用缩写误判已配对的 SKU。
  infoExtra.colorCodes = Object.fromEntries(context.colorLexicon);
  const sheetSummary = sheetMatches.length
    ? `产品表命中：${sheetMatches.map(match => `${match.matched}→${match.codes.slice(0, 3).join('/')}`).join('；')}`
    : '';
  // 没有产品表时，库存搜不到同一商品只能挂起，原因里写明未导入，避免误判成“产品表里也没有”。
  const sheetMissing = sheet?.missing === true;

  if (!relevant.length) {
    if (errors.length) {
      return uncertainResult(
        requested,
        `库存搜索失败：${errors.slice(0, 2).join('；')}${sheetSummary ? `；${sheetSummary}` : ''}${sheetMissing ? '；未导入产品表' : ''}`,
        evaluated,
        infoExtra,
      );
    }
    if (sheetMissing) {
      return uncertainResult(
        requested,
        '库存里没搜到同一商品，未导入产品表，无法按产品表核对；请在设置里导入产品表后重试，或手动选择',
        evaluated,
        infoExtra,
      );
    }
    return notFoundResult(
      requested,
      `库存里没搜到同一商品，产品表也没有可用匹配${sheetSummary ? `（${sheetSummary}）` : ''}`,
      evaluated,
      infoExtra,
    );
  }

  if (requestInfo.conflict) {
    return uncertainResult(
      requested,
      `件数证据冲突：${requestInfo.conflict}；已挂起，请确认一组到底几件`,
      relevant,
      { ...infoExtra, conflict: requestInfo.conflict },
    );
  }

  // 规则 B：一行要求多种杯子颜色时，不能配同色套装。
  // 能明确读出每种颜色各几个时，配各颜色的单件 SKU × 各自数量；读不出来或有颜色找不到唯一单件 SKU 时挂起。
  if (colorAnalysis.multiColor) {
    if (!colorAnalysis.resolved || !colorAnalysis.breakdown?.length) {
      return uncertainResult(requested, colorAnalysis.reason, relevant, infoExtra);
    }
    const nonColorReqs = baseVariantReqs.filter(req => req.type !== 'color');
    const multiPicks = [];
    const matchedCandidates = [];
    for (const { color, quantity: colorQty } of colorAnalysis.breakdown) {
      const perColorReqs = [
        ...nonColorReqs,
        { type: 'color', values: [{ raw: color, canonical: color }], multi: false },
      ];
      const matchesForColor = [];
      const insufficientColor = [];
      for (const candidate of relevant) {
        if (candidate.piecesAmbiguous || candidate.pieces !== 1) continue;
        const text = [candidate.sku, candidate.name, candidate.note].filter(Boolean).join(' ');
        const verdict = variantVerdict(perColorReqs, text, { sku: candidate.sku, colorLexicon: context.colorLexicon });
        if (verdict.ok !== true) continue;
        if (candidate.stock === 0 || (candidate.stock != null && candidate.stock < colorQty)) {
          insufficientColor.push({ ...candidate, pickQuantity: colorQty });
          continue;
        }
        matchesForColor.push(candidate);
      }
      const normals = matchesForColor.filter(c => !c.isCombo);
      const group = normals.length ? normals : matchesForColor;
      const plain = group.filter(c => !c.hasPcsSuffix);
      const preferredColor = plain.length ? plain : group;
      if (preferredColor.length !== 1) {
        const why = preferredColor.length > 1
          ? `颜色 ${color}（需要 ${colorQty} 件）有 ${preferredColor.length} 个吻合的单件候选，无法确定选哪个`
          : insufficientColor.length
            ? `颜色 ${color}（需要 ${colorQty} 件）单件库存不足（${insufficientColor.slice(0, 2).map(i => `${i.sku} 有 ${i.stock} 组`).join('；')}）`
            : `颜色 ${color}（需要 ${colorQty} 件）在库存里没有吻合的单件 SKU`;
        return uncertainResult(
          requested,
          `订单要求多种颜色，不能配同色套装；${why}，已挂起请人工选择`,
          relevant,
          infoExtra,
        );
      }
      multiPicks.push({ sku: preferredColor[0].sku, quantity: colorQty });
      matchedCandidates.push({ ...preferredColor[0], variantOk: true });
    }
    const summaryColors = colorAnalysis.breakdown.map(b => `${b.color}×${b.quantity}`).join('、');
    const summaryPicks = multiPicks.map(p => `${p.sku} × ${p.quantity} 组`).join('、');
    return {
      status: 'certain',
      picks: multiPicks,
      reason: `多种颜色（${summaryColors}），分别匹配单件 SKU：${summaryPicks}`,
      candidates: sortCandidates(matchedCandidates.map(c => decorateCandidate(c, requested, requestInfo.packPieces, 1))).map(publicCandidate),
      requestedPieces: requested,
      ...infoExtra,
      sheetMatches: sheetMatches.map(match => ({ rowNumber: match.row.rowNumber, matched: match.matched, codes: match.codes })),
    };
  }

  // 规则 A：单件 listing 的其他 D/E 组合（如 D=2、E=4）挂起，写清两边数量让用户选。
  if (requestInfo.mode === 'mismatch') {
    return uncertainResult(
      requested,
      requestInfo.mismatchReason || `Etsy 购买数量为 ${requestInfo.quantity}，店小秘当前数量为 ${requestInfo.dxmQuantity}，无法自动配对，已挂起请人工选择`,
      relevant,
      infoExtra,
    );
  }

  const rejected = relevant.filter(candidate => candidate.variantOk === false);
  const usable = relevant.filter(candidate => candidate.variantOk !== false && candidate.stock !== 0);
  if (!usable.length) {
    return uncertainResult(
      requested,
      rejected.length
        ? `候选的颜色/尺寸对不上（${rejected[0].variantReason || '变体不确定'}）`
        : '候选都没有可用库存（stock=0）',
      relevant,
      infoExtra,
    );
  }

  // 规则 A：按目标一组件数（targetPieces）和目标组数（targetQuantity = D）精确选品。
  // - 套装 listing（变体/平台SKU/标题写明套装）：targetPieces = packPieces，组数 = D。
  // - 单件 listing 且 D = E：targetPieces = 1（单件 SKU），组数 = E。
  // - 单件 listing 且 D = 1, E > 1：targetPieces = E（套装 SKU，缺省找已有组合），组数 = 1。
  const targetPieces = requestInfo.targetPieces;
  const targetQuantity = requestInfo.targetQuantity;
  const insufficient = [];
  const served = [];
  for (const candidate of usable) {
    if (candidate.piecesAmbiguous) continue;
    if (!Number.isInteger(candidate.pieces) || candidate.pieces < 1) continue;
    if (candidate.pieces !== targetPieces) continue;
    if (candidate.stock != null && candidate.stock < targetQuantity) {
      insufficient.push({ ...candidate, pickQuantity: targetQuantity });
      continue;
    }
    served.push({ ...candidate, quantity: targetQuantity });
  }

  if (!served.length) {
    const needed = requestInfo.mode === 'single'
      ? `单件 SKU × ${targetQuantity} 组（Etsy=${requestInfo.quantity}、店小秘=${requestInfo.dxmQuantity}）`
      : requestInfo.mode === 'bundle'
        ? `${targetPieces} 件装套装 × 1 组（Etsy=${requestInfo.quantity}、店小秘=1）`
        : `${targetPieces} 件/组 × ${targetQuantity} 组 = ${requested} 件`;
    const details = [];
    if (insufficient.length) {
      details.push(`库存不足（${insufficient.slice(0, 3).map(item => `${item.sku} 需要 ${item.pickQuantity} 组、有 ${item.stock} 组`).join('；')}）`);
    }
    if (rejected.length) details.push(`颜色/尺寸不符（${rejected[0].variantReason || '变体不确定'}）`);
    const ambiguous = relevant.filter(candidate => candidate.piecesAmbiguous);
    if (ambiguous.length) {
      details.push(`候选名称本身有多个件数（${ambiguous.slice(0, 2).map(item => (item.pieceCounts || []).join('/')).join('；')}）`);
    }
    return uncertainResult(
      requested,
      `订单需要 ${needed}，库存里没有件数、品类、变体都吻合的普通 SKU 或已有「(组合)」商品，已挂起${details.length ? `（${details.join('；')}）` : ''}`,
      relevant,
      infoExtra,
    );
  }

  const confirmed = served.filter(candidate => candidate.variantOk === true);
  if (!confirmed.length) {
    return uncertainResult(
      requested,
      served[0].variantReason || '候选的 SKU/名称里缺少颜色或尺寸信息，无法确认变体',
      relevant,
      infoExtra,
    );
  }

  // 普通 SKU 优先；只有普通 SKU 没有合适件数时，才接受已有的 (组合) 商品。
  const normals = confirmed.filter(candidate => !candidate.isCombo);
  const preferredGroup = normals.length ? normals : confirmed;
  let preferred = preferredGroup;
  if (targetPieces === 1) {
    const plain = preferredGroup.filter(candidate => !candidate.hasPcsSuffix);
    if (plain.length) preferred = plain;
  }
  if (preferred.length > 1) {
    return uncertainResult(
      requested,
      `库存里有 ${preferred.length} 个件数、品类、变体都吻合的候选，无法确定选哪个`,
      [...preferred, ...rejected],
      infoExtra,
    );
  }

  const winner = preferred[0];
  const quantityText = winner.quantity > 1 ? ` × ${winner.quantity} 组` : '';
  return {
    status: 'certain',
    picks: [{ sku: winner.sku, quantity: winner.quantity }],
    reason: `匹配到 ${winner.sku}（${winner.pieces} 件/组${quantityText}${winner.isCombo ? '，已有组合商品' : ''}）`,
    candidates: sortCandidates([decorateCandidate(winner, requested, requestInfo.packPieces, targetPieces)]).map(publicCandidate),
    requestedPieces: requested,
    ...infoExtra,
    sheetMatches: sheetMatches.map(match => ({ rowNumber: match.row.rowNumber, matched: match.matched, codes: match.codes })),
  };
}
