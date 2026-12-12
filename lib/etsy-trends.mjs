// Etsy 公开页面只读趋势抓取、多日快照存储与竞品趋势分析（潜力 / 稳定 / 乏力）。
// 硬性安全边界：
// 1. 仅允许访问 Etsy 公开只读页（/search、/shop/<name>、/listing/<id>）；绝不下单、收藏、发消息或访问私有后台页。
// 2. 通过本店已打开的 AdsPower 环境内 etsy.com 标签页发同源只读 GET，不开新标签、不导航当前页、不前置窗口、不自动启动环境。
// 3. 请求之间强制限频（默认 >= 2500ms），遵守 AbortSignal。
// 4. 检测到验证码 / 人机验证 / 429 立即停止并返回 ETSY_CAPTCHA，绝不重试或绕过。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { discoverEnvs } from './ads.mjs';
import { withBidi } from './bidi.mjs';
import { cdpEval, cdpPages } from './cdp.mjs';
import { matchingTab } from './page-url.mjs';

export const SNAPSHOT_STORE_VERSION = 1;
export const DEFAULT_MIN_INTERVAL_MS = 2500;
export const DEFAULT_FETCH_TIMEOUT_MS = 15000;
export const DEFAULT_MAX_ITEMS = 24;
export const MAX_ITEMS_LIMIT = 48;
export const MAX_SNAPSHOTS_PER_SHOP = 500;
export const ADS_ENV_MISSING_MESSAGE = '请先在 AdsPower 打开本店环境';
export const CAPTCHA_RETRY_HINT = '请在该店铺的 AdsPower 浏览器里完成验证后再试';

export const TREND_LABELS = Object.freeze({
  potential: '潜力',
  stable: '稳定',
  fading: '乏力',
});

const PUBLIC_PATH_RE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:search\/?$|shop\/[a-z0-9_-]+(?:\/items)?\/?$|listing\/\d+(?:\/[^?#]*)?$)/i;
const FORBIDDEN_PATH_RE = /\/(?:your|cart|checkout|conversations|messages|signin|register|people|api\/v3|oauth|billing|account)\b/i;

const CAPTCHA_PATTERNS = [
  { re: /geo\.captcha-delivery\.com|captcha-delivery\.com/i, reason: 'DataDome 人机验证页' },
  { re: /\bdatadome\b/i, reason: 'DataDome 风控验证' },
  { re: /please\s+verify\s+you\s+are\s+a\s+human/i, reason: '人机身份验证提示' },
  { re: /access\s+to\s+this\s+page\s+has\s+been\s+denied/i, reason: '页面访问被风控拦截' },
  { re: /enter\s+the\s+characters\s+you\s+see\s+below/i, reason: '图形验证码提示' },
  { re: /just\s+a\s+moment\.\.\.|cf-challenge|challenge-platform/i, reason: '浏览器安全质询页' },
  { re: /g-recaptcha|h-captcha|turnstile/i, reason: '第三方验证码组件' },
];

export function formatLocalDate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) throw new Error('日期无效');
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function normalizeDateKey(input, now = () => new Date()) {
  if (input === undefined || input === null || String(input).trim() === '') {
    return formatLocalDate(now());
  }
  const text = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const parsed = new Date(`${text}T00:00:00Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(text)) return text;
  }
  throw new Error(`快照日期格式无效（应为 YYYY-MM-DD）：${text}`);
}

export function daysBetween(dateA, dateB) {
  const a = Date.parse(`${dateA}T00:00:00Z`);
  const b = Date.parse(`${dateB}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000);
}

// 验证并构造只读 Etsy 公开页 URL：既接受搜索关键词，也接受公开搜索/店铺/商品链接。
export function buildPublicEtsyUrl(queryOrUrl) {
  const raw = String(queryOrUrl ?? '').trim();
  if (!raw) throw new Error('请输入搜索关键词或 Etsy 公开页链接');
  if (raw.length > 300) throw new Error('搜索关键词或链接过长（最多 300 字符）');

  if (/^https?:\/\//i.test(raw)) {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error('链接格式无效');
    }
    if (parsed.protocol !== 'https:') throw new Error('仅支持 HTTPS 的 Etsy 公开页');
    if (!/^(?:www\.)?etsy\.com$/i.test(parsed.hostname)) {
      throw new Error('仅允许访问 etsy.com 公开页面');
    }
    if (FORBIDDEN_PATH_RE.test(parsed.pathname) || !PUBLIC_PATH_RE.test(parsed.pathname)) {
      throw new Error('仅允许只读访问 Etsy 公开搜索页、公开店铺页或商品页');
    }
    parsed.hash = '';
    const sourceType = /\/shop\//i.test(parsed.pathname)
      ? 'shop'
      : /\/listing\//i.test(parsed.pathname)
        ? 'listing'
        : 'search';
    const queryLabel = sourceType === 'search'
      ? (parsed.searchParams.get('q') || raw).trim()
      : sourceType === 'shop'
        ? `shop:${(parsed.pathname.match(/\/shop\/([a-z0-9_-]+)/i) || [])[1] || raw}`
        : `listing:${(parsed.pathname.match(/\/listing\/(\d+)/i) || [])[1] || raw}`;
    return { url: parsed.href, sourceType, query: queryLabel };
  }

  // 保存快照时公开商品链接会被归一化为 listing:编号，重采时仍需访问商品页。
  const listing = /^listing:(\d+)$/i.exec(raw);
  if (listing) return { url: `https://www.etsy.com/listing/${listing[1]}`, sourceType: 'listing', query: `listing:${listing[1]}` };

  // 允许简写 "shop:ShopName"
  const shopShorthand = /^shop:([a-z0-9_-]{2,50})$/i.exec(raw);
  if (shopShorthand) {
    const name = shopShorthand[1];
    return {
      url: `https://www.etsy.com/shop/${encodeURIComponent(name)}`,
      sourceType: 'shop',
      query: `shop:${name}`,
    };
  }

  const url = new URL('https://www.etsy.com/search');
  url.searchParams.set('q', raw);
  return { url: url.href, sourceType: 'search', query: raw };
}

export function isPublicEtsyUrl(url) {
  try {
    buildPublicEtsyUrl(url);
    return /^https:\/\//i.test(String(url ?? '').trim());
  } catch {
    return false;
  }
}

export function detectCaptchaPage({ status = 200, html = '', title = '', url = '' } = {}) {
  let urlPath = '';
  if (url) {
    try {
      const parsed = new URL(url);
      urlPath = `${parsed.hostname}${parsed.pathname}`;
    } catch { /* ignore */ }
  }
  const sample = `${urlPath}\n${title}\n${String(html || '').slice(0, 40000)}`;
  for (const { re, reason } of CAPTCHA_PATTERNS) {
    if (re.test(sample)) return { detected: true, reason };
  }
  if (status === 429) return { detected: true, reason: 'HTTP 429 请求过于频繁' };
  if (status === 403 && !/data-listing-id=|application\/ld\+json/i.test(sample)) {
    return { detected: true, reason: 'HTTP 403 访问受限或触发人机验证' };
  }
  return { detected: false, reason: null };
}

export function createCaptchaError(url, reason) {
  const err = new Error(`遇到 Etsy 验证码或风控验证（${reason || '需要人工确认'}），已停止读取，${CAPTCHA_RETRY_HINT}。`);
  err.code = 'ETSY_CAPTCHA';
  err.captcha = true;
  err.url = url;
  err.reason = reason || '人机验证';
  return err;
}

export function createAdsEnvError(reason = 'env_unavailable') {
  const err = new Error(ADS_ENV_MISSING_MESSAGE);
  err.code = 'ADS_ENV_UNAVAILABLE';
  err.adsEnvUnavailable = true;
  err.reason = reason;
  return err;
}

// 简单串行限频器：保证两次 Etsy 公开页请求之间至少间隔 minIntervalMs。
export function createRateLimiter({
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  now = () => Date.now(),
  sleep = (ms, signal) => delay(ms, undefined, signal ? { signal } : undefined),
} = {}) {
  let lastAt = 0;
  let chain = Promise.resolve();

  return function schedule(fn, signal) {
    const task = chain.catch(() => {}).then(async () => {
      signal?.throwIfAborted();
      if (lastAt > 0 && minIntervalMs > 0) {
        const waitMs = minIntervalMs - (now() - lastAt);
        if (waitMs > 0) await sleep(waitMs, signal);
      }
      signal?.throwIfAborted();
      lastAt = now();
      return fn();
    });
    chain = task.catch(() => {});
    return task;
  };
}

function decodeHtml(text) {
  return String(text ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html) {
  return decodeHtml(String(html ?? '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '));
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const cleaned = String(value).replace(/[,$\s+]/g, '');
  const match = /-?\d+(?:\.\d+)?/.exec(cleaned);
  if (!match) return null;
  const num = Number(match[0]);
  return Number.isFinite(num) ? num : null;
}

function toNonNegInt(value) {
  const num = toFiniteNumber(value);
  if (num === null || num < 0) return null;
  return Math.round(num);
}

function extractListingIdFromUrl(url) {
  const match = /\/listing\/(\d{5,})/i.exec(String(url ?? ''));
  return match ? match[1] : null;
}

export function normalizeTrendItem(raw, fallbackRank = null) {
  if (!raw || typeof raw !== 'object') return null;
  const url = typeof raw.url === 'string' && raw.url.trim()
    ? raw.url.trim()
    : (raw.listingId ? `https://www.etsy.com/listing/${encodeURIComponent(String(raw.listingId))}` : '');
  const listingId = String(raw.listingId || extractListingIdFromUrl(url) || '').trim();
  const title = decodeHtml(raw.title || raw.name || '');
  if (!listingId && !title) return null;
  const stableId = listingId || `item_${createHash('sha1').update(`${raw.shopName || ''}|${title.toLowerCase()}`).digest('hex').slice(0, 10)}`;

  const badges = Array.isArray(raw.badges)
    ? [...new Set(raw.badges.map(b => String(b || '').trim()).filter(Boolean))]
    : [];
  const tags = Array.isArray(raw.tags)
    ? [...new Set(raw.tags.map(t => String(t || '').trim()).filter(Boolean))].slice(0, 20)
    : [];

  return {
    listingId: stableId,
    title: title || `Listing #${stableId}`,
    url: url && /^https?:\/\//i.test(url) ? url : `https://www.etsy.com/listing/${stableId}`,
    shopName: decodeHtml(raw.shopName || raw.seller || '') || null,
    price: toFiniteNumber(raw.price),
    currency: String(raw.currency || 'USD').trim().toUpperCase() || 'USD',
    reviews: toNonNegInt(raw.reviews ?? raw.reviewCount),
    rating: toFiniteNumber(raw.rating),
    favorites: toNonNegInt(raw.favorites ?? raw.admirers),
    inCarts: toNonNegInt(raw.inCarts),
    recentSales: toNonNegInt(raw.recentSales),
    rank: toNonNegInt(raw.rank) ?? fallbackRank,
    badges,
    tags,
    image: typeof raw.image === 'string' && /^https?:\/\//i.test(raw.image.trim()) ? raw.image.trim() : null,
  };
}

function mergeParsedItem(existing, incoming) {
  if (!existing) return incoming;
  return {
    listingId: existing.listingId,
    title: existing.title.length >= incoming.title.length ? existing.title : incoming.title,
    url: existing.url || incoming.url,
    shopName: existing.shopName || incoming.shopName,
    price: existing.price ?? incoming.price,
    currency: existing.currency || incoming.currency,
    reviews: existing.reviews ?? incoming.reviews,
    rating: existing.rating ?? incoming.rating,
    favorites: existing.favorites ?? incoming.favorites,
    inCarts: existing.inCarts ?? incoming.inCarts,
    recentSales: existing.recentSales ?? incoming.recentSales,
    rank: existing.rank ?? incoming.rank,
    badges: [...new Set([...(existing.badges || []), ...(incoming.badges || [])])],
    tags: [...new Set([...(existing.tags || []), ...(incoming.tags || [])])].slice(0, 20),
    image: existing.image || incoming.image,
  };
}

function collectJsonLdProducts(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJsonLdProducts(item, out);
    return;
  }
  const type = Array.isArray(node['@type']) ? node['@type'].join(',') : String(node['@type'] || '');
  if (/ItemList/i.test(type) && Array.isArray(node.itemListElement)) {
    for (const [idx, entry] of node.itemListElement.entries()) {
      const target = entry?.item || entry;
      if (target && typeof target === 'object') {
        const position = toNonNegInt(entry?.position) ?? idx + 1;
        collectJsonLdProducts({ ...target, _rank: position }, out);
      }
    }
    return;
  }
  if (/Product/i.test(type)) {
    const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
    const agg = node.aggregateRating;
    const image = Array.isArray(node.image) ? node.image[0] : (typeof node.image === 'object' ? node.image?.url : node.image);
    const item = normalizeTrendItem({
      listingId: extractListingIdFromUrl(node.url || offers?.url),
      title: node.name,
      url: node.url || offers?.url,
      shopName: node.brand?.name || offers?.seller?.name || node.seller?.name,
      price: offers?.price ?? offers?.lowPrice,
      currency: offers?.priceCurrency || 'USD',
      reviews: agg?.reviewCount ?? agg?.ratingCount,
      rating: agg?.ratingValue,
      rank: node._rank ?? null,
      image,
    });
    if (item) out.push(item);
    return;
  }
  if (Array.isArray(node['@graph'])) collectJsonLdProducts(node['@graph'], out);
}

function extractSignalsFromBlock(text) {
  const badges = [];
  if (/\bBestseller\b/i.test(text)) badges.push('Bestseller');
  if (/\bPopular\s+now\b/i.test(text)) badges.push('Popular now');
  if (/\bEtsy'?s\s+Pick\b/i.test(text)) badges.push("Etsy's Pick");
  if (/\bStar\s+Seller\b/i.test(text)) badges.push('Star Seller');

  let inCarts = null;
  const cartMatch = /(\d+)\+?\s+(?:people\s+have\s+this\s+in\s+their\s+carts?|in\s+carts?)/i.exec(text)
    || /\bin\s+(\d+)\+?\s+carts?\b/i.exec(text);
  if (cartMatch) inCarts = Number(cartMatch[1]);

  let recentSales = null;
  const salesMatch = /(\d+)\+?\s+(?:bought|sold)\s+in\s+(?:the\s+)?(?:past|last)\s+24\s*hours?/i.exec(text);
  if (salesMatch) recentSales = Number(salesMatch[1]);

  let favorites = null;
  const favMatch = /([\d,]+)\s+(?:favorites?|admirers?)/i.exec(text);
  if (favMatch) favorites = toNonNegInt(favMatch[1]);

  let reviews = null;
  const revMatch = /([\d,]+)\s+reviews?\b/i.exec(text) || /\(([\d,]+)\)/.exec(text);
  if (revMatch) reviews = toNonNegInt(revMatch[1]);

  let price = null;
  const priceMatch = /\$\s*([\d,]+(?:\.\d{1,2})?)/.exec(text) || /USD\s*([\d,]+(?:\.\d{1,2})?)/i.exec(text);
  if (priceMatch) price = toFiniteNumber(priceMatch[1]);

  return { badges, inCarts, recentSales, favorites, reviews, price };
}

// 解析 Etsy 公开搜索页 / 店铺页 / 商品页 HTML，合并 JSON-LD 与卡片 DOM 信号。
export function parseEtsyPublicHtml(html, { url = '', maxItems = DEFAULT_MAX_ITEMS } = {}) {
  const source = String(html ?? '');
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  const pageTitle = titleMatch ? decodeHtml(titleMatch[1]) : '';
  const limit = Math.max(1, Math.min(MAX_ITEMS_LIMIT, Number(maxItems) || DEFAULT_MAX_ITEMS));

  const byId = new Map();
  const order = [];
  const upsert = (item) => {
    if (!item) return;
    if (!byId.has(item.listingId)) order.push(item.listingId);
    byId.set(item.listingId, mergeParsedItem(byId.get(item.listingId), item));
  };

  // 1) JSON-LD 结构化数据
  const ldRe = /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRe.exec(source))) {
    try {
      const parsed = JSON.parse(ldMatch[1].trim());
      const items = [];
      collectJsonLdProducts(parsed, items);
      for (const item of items) upsert(item);
    } catch {
      // 跳过格式异常的 JSON-LD 块
    }
  }

  // 2) HTML 卡片（data-listing-id 或 /listing/<id> 链接块）
  const cardRe = /<(?:div|li|article)\b[^>]*\bdata-listing-id=["'](\d{5,})["'][^>]*>[\s\S]*?(?=<(?:div|li|article)\b[^>]*\bdata-listing-id=["']\d{5,}["']|<\/ol>|<\/ul>|<footer\b|$)/gi;
  let cardMatch;
  let htmlRank = 0;
  while ((cardMatch = cardRe.exec(source))) {
    htmlRank += 1;
    const listingId = cardMatch[1];
    const block = cardMatch[0].slice(0, 6000);
    const text = stripTags(block);
    const signals = extractSignalsFromBlock(text);
    const hrefMatch = /href=["']([^"']*\/listing\/\d+[^"']*)["']/i.exec(block);
    const titleAttr = /<(?:h2|h3)\b[^>]*>([\s\S]*?)<\/(?:h2|h3)>/i.exec(block)
      || /\btitle=["']([^"']{4,240})["']/i.exec(block);
    const shopMatch = /(?:by|from)\s+([A-Za-z0-9][A-Za-z0-9 _-]{1,40})/i.exec(text)
      || /data-shop-name=["']([^"']+)["']/i.exec(block);
    const imgMatch = /<img\b[^>]*\bsrc=["'](https?:\/\/[^"']+)["']/i.exec(block);
    const rawUrl = hrefMatch ? new URL(hrefMatch[1], 'https://www.etsy.com').href.split('?')[0] : `https://www.etsy.com/listing/${listingId}`;

    const item = normalizeTrendItem({
      listingId,
      title: titleAttr ? stripTags(titleAttr[1]) : '',
      url: rawUrl,
      shopName: shopMatch ? shopMatch[1].trim() : null,
      price: signals.price,
      reviews: signals.reviews,
      favorites: signals.favorites,
      inCarts: signals.inCarts,
      recentSales: signals.recentSales,
      badges: signals.badges,
      rank: htmlRank,
      image: imgMatch ? imgMatch[1] : null,
    });
    upsert(item);
  }

  // 3) 单个商品页兜底：给 JSON-LD 解析出的单商品补充页面正文信号（如加购数、24h 销量、Bestseller 徽章）
  const singleListingId = extractListingIdFromUrl(url);
  if (singleListingId && byId.has(singleListingId)) {
    const pageSignals = extractSignalsFromBlock(stripTags(source.slice(0, 80000)));
    const existing = byId.get(singleListingId);
    byId.set(singleListingId, mergeParsedItem(existing, {
      ...existing,
      inCarts: existing.inCarts ?? pageSignals.inCarts,
      recentSales: existing.recentSales ?? pageSignals.recentSales,
      favorites: existing.favorites ?? pageSignals.favorites,
      badges: [...new Set([...(existing.badges || []), ...pageSignals.badges])],
    }));
  }

  const items = order.map((id, i) => {
    const item = byId.get(id);
    return item.rank ? item : { ...item, rank: i + 1 };
  }).slice(0, limit);

  return { pageTitle, items };
}

const defaultRateLimiter = createRateLimiter();

const ETSY_WWW_TAB_RE = /^https:\/\/www\.etsy\.com(?:\/|$)/i;
const ETSY_ROOT_TAB_RE = /^https:\/\/etsy\.com(?:\/|$)/i;

// 从已打开的标签页中选择 Etsy 页面（优先精确匹配和 www.etsy.com）；绝不新开标签、不导航、不前置。
export function selectEtsyTab(tabs, targetUrl = '', { requireWs = false } = {}) {
  const list = Array.isArray(tabs)
    ? tabs.filter(t => t && typeof t.url === 'string' && (!requireWs || Boolean(t.ws)))
    : [];
  if (!list.length) return null;
  if (targetUrl) {
    const exact = matchingTab(list, targetUrl);
    if (exact && (ETSY_WWW_TAB_RE.test(exact.url) || ETSY_ROOT_TAB_RE.test(exact.url))) {
      return exact;
    }
  }
  return list.find(t => ETSY_WWW_TAB_RE.test(t.url))
    || list.find(t => ETSY_ROOT_TAB_RE.test(t.url))
    || null;
}

// 在 AdsPower 已打开的 Etsy 标签页内执行：发同源只读 GET，用 DOMParser 解析文档标题，不修改当前页、不导航、不开新标签。
async function readPublicEtsyPage(relativePath, timeoutMs) {
  const pathStr = String(relativePath || '');
  if (!pathStr.startsWith('/')) throw new Error('仅允许同源相对路径读取 Etsy 公开页');
  const target = new URL(pathStr, location.origin);
  if (target.origin !== location.origin) throw new Error('仅允许同源读取 Etsy 公开页');
  const allowed = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:search\/?$|shop\/[a-z0-9_-]+(?:\/items)?\/?$|listing\/\d+(?:\/[^?#]*)?$)/i;
  const forbidden = /\/(?:your|cart|checkout|conversations|messages|signin|register|people|api\/v3|oauth|billing|account)\b/i;
  if (forbidden.test(target.pathname) || !allowed.test(target.pathname)) {
    throw new Error('仅允许只读访问 Etsy 公开搜索页、公开店铺页或商品页');
  }
  const response = await fetch(target.pathname + target.search, {
    method: 'GET',
    mode: 'same-origin',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(Number(timeoutMs) || 15000),
  });
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const title = (doc.title || '').trim();
  return {
    status: response.status,
    ok: response.ok,
    finalUrl: response.url || target.href,
    title,
    html,
  };
}

function isBrowserUnavailableError(error) {
  const msg = String(error?.message || '');
  return /CDP \/json|CDP 无法连接标签页|CDP 标签页连接已关闭|BiDi 无法连接|BiDi 连接已关闭|ECONNREFUSED|fetch failed/i.test(msg);
}

function parseEvalPayload(raw, fallbackUrl) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('读取 Etsy 公开页失败：浏览器未返回页面内容');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('读取 Etsy 公开页失败：浏览器返回数据格式无效');
  }
  return {
    status: Number(parsed?.status) || 0,
    ok: Boolean(parsed?.ok),
    html: String(parsed?.html ?? ''),
    finalUrl: String(parsed?.finalUrl || fallbackUrl),
    title: String(parsed?.title ?? ''),
  };
}

async function fetchViaAdsEtsyTab(url, {
  envId,
  signal,
  rateLimit = defaultRateLimiter,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  ads = {},
} = {}) {
  signal?.throwIfAborted();
  const wantedEnvId = String(envId || '').trim();
  if (!wantedEnvId) throw createAdsEnvError('missing_env_id');

  const discoverFn = ads?.discoverEnvs || discoverEnvs;
  const cdpPagesFn = ads?.cdpPages || cdpPages;
  const cdpEvalFn = ads?.cdpEval || cdpEval;
  const withBidiFn = ads?.withBidi || withBidi;

  const envs = await discoverFn({ force: true });
  signal?.throwIfAborted();
  const env = (Array.isArray(envs) ? envs : []).find(e => e?.envId === wantedEnvId);
  if (!env || (!env.cdpPort && !env.bidiPort)) {
    throw createAdsEnvError('env_not_open');
  }

  const parsedUrl = new URL(url);
  const relativePath = `${parsedUrl.pathname}${parsedUrl.search}`;
  const fetchTimeout = Math.max(1000, Number(timeoutMs) || DEFAULT_FETCH_TIMEOUT_MS);
  const evalTimeout = fetchTimeout + 5000;
  const expression = `(${readPublicEtsyPage})(${JSON.stringify(relativePath)}, ${JSON.stringify(fetchTimeout)}).then(JSON.stringify)`;

  if (env.kernel === 'chromium' || (!env.kernel && env.cdpPort)) {
    let tabs;
    try {
      tabs = await cdpPagesFn(env.cdpPort);
    } catch (error) {
      if (isBrowserUnavailableError(error)) throw createAdsEnvError('env_unreachable');
      throw error;
    }
    const tab = selectEtsyTab(tabs, url, { requireWs: true });
    if (!tab) throw createAdsEnvError('no_etsy_tab');

    const raw = await rateLimit(async () => {
      try {
        return await cdpEvalFn(tab.ws, expression, evalTimeout, true);
      } catch (error) {
        if (isBrowserUnavailableError(error)) throw createAdsEnvError('env_unreachable');
        throw error;
      }
    }, signal);
    return parseEvalPayload(raw, url);
  }

  if (env.kernel === 'flower' || (!env.kernel && env.bidiPort)) {
    // 每次 session.new 都会换掉 browsing context id。只能用这一次 withBidi 里刚查到的 id，不能用 envTabs 留下的。
    const raw = await rateLimit(async () => {
      for (let attempt = 0; ; attempt += 1) {
        signal?.throwIfAborted();
        try {
          return await withBidiFn(env.bidiPort, async (s) => {
            const tab = selectEtsyTab(await s.tabs(), url);
            if (!tab) throw createAdsEnvError('no_etsy_tab');
            return s.evaluate(tab.id, expression, undefined, true);
          }, { timeoutMs: evalTimeout });
        } catch (error) {
          if (error?.code === 'ADS_ENV_UNAVAILABLE') throw error;
          if (isBrowserUnavailableError(error)) throw createAdsEnvError('env_unreachable');
          if (attempt >= 3 || !String(error?.message || '').includes('Maximum number of active sessions')) {
            throw error;
          }
          await delay(350 * (attempt + 1), undefined, signal ? { signal } : undefined);
        }
      }
    }, signal);
    return parseEvalPayload(raw, url);
  }

  throw createAdsEnvError('unsupported_kernel');
}

// 只读抓取 Etsy 公开页：默认必须通过店铺 AdsPower 环境已打开的 Etsy 标签页同源读取（不再允许 Node 直连）。
// 测试可显式注入 fetcher。强制限频，遇验证码 / DataDome / 429 立即停止不重试。
export async function fetchPublicEtsySnapshot(queryOrUrl, {
  envId,
  date,
  maxItems = DEFAULT_MAX_ITEMS,
  signal,
  fetcher,
  ads,
  rateLimit = defaultRateLimiter,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
  now = () => new Date(),
} = {}) {
  const { url, sourceType, query } = buildPublicEtsyUrl(queryOrUrl);
  const dateKey = normalizeDateKey(date, now);
  signal?.throwIfAborted();

  let response;
  if (typeof fetcher === 'function') {
    response = await rateLimit(async () => {
      const res = await fetcher(url, {
        method: 'GET',
        redirect: 'follow',
        signal,
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
          'Cache-Control': 'no-cache',
        },
      });
      const html = await res.text();
      return { status: res.status, ok: res.ok, html, finalUrl: res.url || url, title: '' };
    }, signal);
  } else {
    response = await fetchViaAdsEtsyTab(url, { envId, signal, rateLimit, timeoutMs, ads });
  }

  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(response.html);
  const title = response.title || (titleMatch ? decodeHtml(titleMatch[1]) : '');
  const captcha = detectCaptchaPage({ status: response.status, html: response.html, title, url: response.finalUrl });
  if (captcha.detected) {
    throw createCaptchaError(response.finalUrl, captcha.reason);
  }
  if (!response.ok) {
    throw new Error(`读取 Etsy 公开页失败（HTTP ${response.status}）`);
  }

  const parsed = parseEtsyPublicHtml(response.html, { url: response.finalUrl, maxItems });
  return {
    id: `snap_${randomUUID().slice(0, 8)}`,
    date: dateKey,
    capturedAt: now().toISOString(),
    query,
    sourceType,
    sourceUrl: response.finalUrl,
    pageTitle: parsed.pageTitle || title,
    items: parsed.items,
  };
}

// ---------- 本地多日快照持久化 ----------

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

export function safeShopKey(shopKey) {
  const raw = String(shopKey ?? '').trim();
  if (!raw) throw new Error('缺少店铺标识');
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
  const hash = createHash('sha1').update(raw.toLowerCase()).digest('hex').slice(0, 6);
  return cleaned ? `${cleaned}-${hash}` : `shop-${hash}`;
}

export function snapshotStorePath(baseDir, shopKey) {
  return path.join(path.resolve(baseDir), safeShopKey(shopKey), 'snapshots.json');
}

export function readSnapshotStore(baseDir, shopKey) {
  const file = snapshotStorePath(baseDir, shopKey);
  if (!fs.existsSync(file)) {
    return { version: SNAPSHOT_STORE_VERSION, updatedAt: null, snapshots: [], warning: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version !== SNAPSHOT_STORE_VERSION || !Array.isArray(parsed.snapshots)) {
      throw new Error('快照文件结构无效');
    }
    return { ...parsed, warning: null };
  } catch (error) {
    const backup = `${file}.corrupt-${Date.now()}.json`;
    try { fs.renameSync(file, backup); } catch { /* 忽略备份失败 */ }
    return {
      version: SNAPSHOT_STORE_VERSION,
      updatedAt: null,
      snapshots: [],
      warning: `竞品快照文件损坏（${error.message}），已备份后按空快照继续`,
    };
  }
}

export function recordSnapshot(baseDir, shopKey, snapshot, { now = () => new Date() } = {}) {
  const date = normalizeDateKey(snapshot?.date, now);
  const query = String(snapshot?.query ?? '').trim();
  if (!query) throw new Error('快照缺少监控关键词或来源（query）');
  const rawItems = Array.isArray(snapshot?.items) ? snapshot.items : [];
  const items = rawItems
    .map((item, idx) => normalizeTrendItem(item, idx + 1))
    .filter(Boolean)
    .slice(0, MAX_ITEMS_LIMIT);

  const entry = {
    id: snapshot.id || `snap_${randomUUID().slice(0, 8)}`,
    date,
    capturedAt: snapshot.capturedAt || now().toISOString(),
    query,
    sourceType: snapshot.sourceType || 'search',
    sourceUrl: snapshot.sourceUrl || null,
    pageTitle: snapshot.pageTitle || null,
    items,
  };

  const store = readSnapshotStore(baseDir, shopKey);
  const queryNorm = query.toLowerCase();
  const existingIdx = store.snapshots.findIndex(
    s => s.date === date && String(s.query || '').toLowerCase() === queryNorm,
  );
  const nextSnapshots = [...store.snapshots];
  if (existingIdx >= 0) nextSnapshots[existingIdx] = entry;
  else nextSnapshots.push(entry);

  nextSnapshots.sort((a, b) => a.date.localeCompare(b.date) || String(a.capturedAt).localeCompare(String(b.capturedAt)));
  const trimmed = nextSnapshots.slice(-MAX_SNAPSHOTS_PER_SHOP);
  const next = {
    version: SNAPSHOT_STORE_VERSION,
    updatedAt: now().toISOString(),
    snapshots: trimmed,
  };
  writeJsonAtomic(snapshotStorePath(baseDir, shopKey), next);
  return { snapshot: entry, totalSnapshots: trimmed.length, warning: store.warning };
}

export function listSnapshots(baseDir, shopKey, { query, days } = {}) {
  const store = readSnapshotStore(baseDir, shopKey);
  let rows = store.snapshots;
  if (query && String(query).trim()) {
    const q = String(query).trim().toLowerCase();
    rows = rows.filter(s => String(s.query || '').toLowerCase() === q || String(s.query || '').toLowerCase().includes(q));
  }
  if (Number.isFinite(days) && days > 0 && rows.length) {
    const latestDate = rows[rows.length - 1].date;
    rows = rows.filter(s => daysBetween(s.date, latestDate) < days);
  }
  return { snapshots: rows, updatedAt: store.updatedAt, warning: store.warning };
}

// ---------- 多日竞品趋势分类算法（潜力 / 稳定 / 乏力） ----------

function isPositiveBadge(b) {
  return /^(?:bestseller|popular now|etsy'?s pick)$/i.test(String(b || ''));
}

function classifySeries(points) {
  const first = points[0];
  const latest = points[points.length - 1];
  const daysObserved = points.length;
  const spanDays = Math.max(0, daysBetween(first.date, latest.date));
  const effectiveSpan = Math.max(1, spanDays);

  const reviewDelta = (first.reviews != null && latest.reviews != null) ? latest.reviews - first.reviews : null;
  const reviewsPerDay = reviewDelta != null ? Number((reviewDelta / effectiveSpan).toFixed(2)) : null;

  const favoriteDelta = (first.favorites != null && latest.favorites != null) ? latest.favorites - first.favorites : null;
  const favoritesPerDay = favoriteDelta != null ? Number((favoriteDelta / effectiveSpan).toFixed(2)) : null;

  const inCartsDelta = (first.inCarts != null && latest.inCarts != null) ? latest.inCarts - first.inCarts : null;
  const recentSalesDelta = (first.recentSales != null && latest.recentSales != null) ? latest.recentSales - first.recentSales : null;
  const rankDelta = (first.rank != null && latest.rank != null) ? first.rank - latest.rank : null;

  const firstBadges = new Set((first.badges || []).map(b => b.toLowerCase()));
  const latestBadges = new Set((latest.badges || []).map(b => b.toLowerCase()));
  const gainedBadges = (latest.badges || []).filter(b => isPositiveBadge(b) && !firstBadges.has(b.toLowerCase()));
  const lostBadges = (first.badges || []).filter(b => isPositiveBadge(b) && !latestBadges.has(b.toLowerCase()));

  // >= 3 天时计算后半段相对前半段的增速比（捕捉老爆款开始失速的「乏力」信号）
  let velocityRatio = null;
  if (points.length >= 3) {
    const midIdx = Math.floor((points.length - 1) / 2);
    const mid = points[midIdx];
    const span1 = Math.max(1, daysBetween(first.date, mid.date));
    const span2 = Math.max(1, daysBetween(mid.date, latest.date));
    if (first.reviews != null && mid.reviews != null && latest.reviews != null) {
      const rate1 = (mid.reviews - first.reviews) / span1;
      const rate2 = (latest.reviews - mid.reviews) / span2;
      if (rate1 > 0) velocityRatio = Number((rate2 / rate1).toFixed(2));
      else if (rate2 > 0) velocityRatio = 2;
    }
  }

  const reasons = [];
  let trend = 'stable';

  if (daysObserved < 2) {
    // 单日快照只能做初步基线判断，明确标记 single-day 待多日验证
    const highHeat = (latest.inCarts != null && latest.inCarts >= 15)
      || (latest.recentSales != null && latest.recentSales >= 5)
      || latestBadges.has('popular now');
    const matureBestseller = latestBadges.has('bestseller') && (latest.reviews ?? 0) >= 150;
    const cold = (latest.reviews ?? 0) >= 80 && (latest.inCarts ?? 0) === 0 && (latest.recentSales ?? 0) === 0 && !latestBadges.has('bestseller') && !latestBadges.has('popular now');

    if (highHeat && (latest.reviews ?? 0) < 400) {
      trend = 'potential';
      reasons.push('单日基线：实时加购/热销信号较强且评价基数尚未饱和（建议连续采集 3 天以上复核）');
    } else if (cold) {
      trend = 'fading';
      reasons.push('单日基线：历史评价较高但缺乏当前热销/加购信号（建议连续采集多日复核）');
    } else {
      trend = 'stable';
      reasons.push(matureBestseller
        ? '单日基线：成熟 Bestseller，需后续多日快照验证增速变化'
        : '单日基线：暂无明显异动，需后续多日快照对比趋势');
    }
  } else {
    // 多日快照评分：同时考察上升潜力信号与衰减乏力信号
    let potentialScore = 0;
    let fadingScore = 0;

    if (rankDelta != null) {
      if (rankDelta >= 3) {
        potentialScore += rankDelta >= 6 ? 3 : 2;
        reasons.push(`${spanDays} 天排名上升 ${rankDelta} 位（#${first.rank} → #${latest.rank}）`);
      } else if (rankDelta <= -3) {
        fadingScore += rankDelta <= -6 ? 3 : 2;
        reasons.push(`${spanDays} 天排名下滑 ${Math.abs(rankDelta)} 位（#${first.rank} → #${latest.rank}）`);
      } else {
        reasons.push(`排名保持稳定（#${first.rank} → #${latest.rank}）`);
      }
    }

    if (reviewsPerDay != null) {
      if (reviewsPerDay >= 1.5) {
        potentialScore += reviewsPerDay >= 3 ? 3 : 2;
        reasons.push(`日均新增评论 +${reviewsPerDay}（共 +${reviewDelta}）`);
      } else if (reviewsPerDay === 0 && spanDays >= 2 && (latest.reviews ?? 0) >= 50) {
        fadingScore += 2;
        reasons.push(`${spanDays} 天无新增评论（累计 ${latest.reviews}，增长停滞）`);
      } else if (reviewDelta > 0) {
        reasons.push(`评论温和增长 +${reviewDelta}（日均 +${reviewsPerDay}）`);
      }
    }

    if (velocityRatio != null) {
      if (velocityRatio >= 1.3 && (reviewsPerDay ?? 0) >= 0.8) {
        potentialScore += 2;
        reasons.push(`近期评论增速加快（后段/前段 ${velocityRatio}x）`);
      } else if (velocityRatio <= 0.55) {
        fadingScore += 3;
        reasons.push(`近期评论明显失速（后段/前段仅 ${velocityRatio}x）`);
      }
    }

    if (inCartsDelta != null) {
      if (inCartsDelta >= 5) {
        potentialScore += 2;
        reasons.push(`加购数增加 +${inCartsDelta}（现 ${latest.inCarts}+）`);
      } else if (inCartsDelta <= -5) {
        fadingScore += 2;
        reasons.push(`加购数回落 ${inCartsDelta}（现 ${latest.inCarts}）`);
      }
    }

    if (recentSalesDelta != null) {
      if (recentSalesDelta >= 3) {
        potentialScore += 2;
        reasons.push(`24 小时销量走高（${first.recentSales} → ${latest.recentSales}）`);
      } else if (recentSalesDelta <= -3) {
        fadingScore += 2;
        reasons.push(`24 小时销量回落（${first.recentSales} → ${latest.recentSales}）`);
      }
    }

    if (favoritesPerDay != null && favoritesPerDay >= 10) {
      potentialScore += 1;
      reasons.push(`日均新增收藏 +${favoritesPerDay}`);
    }

    if (gainedBadges.length) {
      potentialScore += 2;
      reasons.push(`新获得标签：${gainedBadges.join('、')}`);
    }
    if (lostBadges.length) {
      fadingScore += 3;
      reasons.push(`失去标签：${lostBadges.join('、')}`);
    }

    if (fadingScore >= 2 && fadingScore > potentialScore) {
      trend = 'fading';
    } else if (potentialScore >= 2 && potentialScore > fadingScore) {
      trend = 'potential';
    } else {
      trend = 'stable';
      if (!reasons.length) reasons.push(`${daysObserved} 日内各项指标表现平稳`);
    }
  }

  return {
    listingId: latest.listingId,
    title: latest.title,
    url: latest.url,
    shopName: latest.shopName,
    price: latest.price,
    currency: latest.currency,
    image: latest.image,
    badges: latest.badges || [],
    tags: latest.tags || [],
    query: latest.query,
    trend,
    trendLabel: TREND_LABELS[trend],
    confidence: daysObserved >= 2 ? 'multi-day' : 'single-day',
    daysObserved,
    spanDays,
    firstDate: first.date,
    latestDate: latest.date,
    metrics: {
      reviews: latest.reviews,
      reviewDelta,
      reviewsPerDay,
      favorites: latest.favorites,
      favoriteDelta,
      favoritesPerDay,
      inCarts: latest.inCarts,
      inCartsDelta,
      recentSales: latest.recentSales,
      recentSalesDelta,
      rank: latest.rank,
      rankDelta,
      velocityRatio,
    },
    reasons,
    history: points.map(p => ({
      date: p.date,
      rank: p.rank,
      reviews: p.reviews,
      favorites: p.favorites,
      inCarts: p.inCarts,
      recentSales: p.recentSales,
      price: p.price,
    })),
  };
}

const TREND_ORDER = { potential: 0, stable: 1, fading: 2 };

export function analyzeTrends(snapshots) {
  const list = Array.isArray(snapshots) ? snapshots : [];
  const dates = [...new Set(list.map(s => s.date).filter(Boolean))].sort();
  const warnings = [];

  if (!list.length) {
    return {
      summary: { total: 0, potential: 0, stable: 0, fading: 0, daysCovered: 0, dates: [], singleDayOnly: false },
      items: [],
      warnings: ['尚无竞品快照，请先采集至少 1 天公开页快照（连续多日可识别潜力与乏力趋势）。'],
    };
  }

  if (dates.length < 2) {
    warnings.push(`当前仅有 ${dates.length} 天快照（${dates[0]}），趋势结果为单日基线；连续采集多日后可精确计算增速与排名变化。`);
  }

  // 按 listingId 聚合每日观测（同一天多条取最新一条）
  const byListing = new Map();
  const ordered = [...list].sort((a, b) => a.date.localeCompare(b.date) || String(a.capturedAt || '').localeCompare(String(b.capturedAt || '')));
  for (const snap of ordered) {
    for (const raw of snap.items || []) {
      const item = normalizeTrendItem(raw);
      if (!item) continue;
      if (!byListing.has(item.listingId)) byListing.set(item.listingId, new Map());
      byListing.get(item.listingId).set(snap.date, { ...item, date: snap.date, query: snap.query });
    }
  }

  const analyzed = [];
  for (const dateMap of byListing.values()) {
    const points = [...dateMap.values()].sort((a, b) => a.date.localeCompare(b.date));
    analyzed.push(classifySeries(points));
  }

  analyzed.sort((a, b) =>
    TREND_ORDER[a.trend] - TREND_ORDER[b.trend]
    || (b.metrics.reviewsPerDay ?? -1) - (a.metrics.reviewsPerDay ?? -1)
    || (b.metrics.rankDelta ?? -999) - (a.metrics.rankDelta ?? -999)
    || (a.metrics.rank ?? 999) - (b.metrics.rank ?? 999),
  );

  const summary = {
    total: analyzed.length,
    potential: analyzed.filter(i => i.trend === 'potential').length,
    stable: analyzed.filter(i => i.trend === 'stable').length,
    fading: analyzed.filter(i => i.trend === 'fading').length,
    daysCovered: dates.length,
    dates,
    singleDayOnly: dates.length < 2,
  };

  return { summary, items: analyzed, warnings };
}
