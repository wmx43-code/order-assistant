// 文本归一化与分词：SKU 匹配、产品表查找共用。
// 归一化只做兼容大小写/全半角/多余空白的处理，不去掉有意义的符号。

export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// 只保留字母、数字、汉字，用来做 SKU/名称的「主干包含」判断。
// 例：TKBGiftB-MBL-12pcs 与 tkbgiftb_mbl 的 compactKey 前缀一致。
export function compactKey(value) {
  return normalizeText(value).replace(/[^a-z0-9一-鿿]+/g, '');
}

// 与 product-sheet 里 bySalesName 的键保持一致。
export function normalizeLookup(text) {
  return normalizeText(text);
}

export function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

// 标题里的营销词不算商品名，参与名称匹配时会干扰。
const STOPWORDS = new Set([
  'a', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'best', 'big', 'birthday',
  'by', 'can', 'christmas', 'color', 'colour', 'custom', 'customised', 'customized',
  'cute', 'dad', 'decor', 'decoration', 'design', 'engraved', 'engraving', 'for',
  'free', 'from', 'funny', 'gift', 'gifts', 'good', 'hand', 'handmade', 'has',
  'have', 'high', 'his', 'her', 'home', 'in', 'inch', 'inches', 'is', 'item',
  'items', 'large', 'made', 'mini', 'mom', 'more', 'mother', 'name', 'names',
  'new', 'not', 'of', 'on', 'only', 'or', 'order', 'our', 'pack', 'perfect',
  'personalised', 'personalization', 'personalized', 'piece', 'pieces', 'premium',
  'print', 'printed', 'quality', 'set', 'ship', 'shipping', 'size', 'small',
  'special', 'that', 'the', 'they', 'this', 'to', 'unique', 'use', 'using',
  'wedding', 'will', 'with', 'you', 'your', 'anniversary', 'father',
]);

// 从标题/产品名里取有意义的词。拉丁词按长度过滤；汉字串整体保留。
export function significantTokens(text, { minLatin = 3, minCjk = 2 } = {}) {
  const raw = normalizeText(text)
    .split(/[^a-z0-9一-鿿]+/)
    .filter(Boolean);
  const tokens = new Set();
  for (const token of raw) {
    if (/^[a-z0-9]+$/.test(token)) {
      if (token.length >= minLatin && !STOPWORDS.has(token)) tokens.add(token);
    } else if (/[一-鿿]/.test(token)) {
      if (token.length >= minCjk && !STOPWORDS.has(token)) tokens.add(token);
    } else if (token.length >= 2 && /\d/.test(token) && !STOPWORDS.has(token)) {
      tokens.add(token);
    }
  }
  return [...tokens];
}
