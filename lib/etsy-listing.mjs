// Etsy 商品图册：已打开的商品页 → 本地缓存 → ADS 后台补读 → 店小秘商品参考图。
// 安全边界：
// 1. 仅只读访问公开商品页 /listing/<id> 与公开图片 CDN；绝不读 cookie、不切前台、不操作用户当前标签。
// 2. 检测到验证码/人机验证立即停止，不重试或绕过。
// 3. 只有 Etsy 缓存/ADS 与店小秘商品图都拿不到时才报错。
import { setTimeout as delay } from 'node:timers/promises';
import { discoverEnvs } from './ads.mjs';
import { withBidi } from './bidi.mjs';
import { cdpEval, cdpPages, closeCreatedTarget, createBackgroundPage } from './cdp.mjs';
import { decodeEntities } from './dxm.mjs';
import { readListingGallery, saveListingGallery } from './listing-gallery-cache.mjs';
import { matchingTab } from './page-url.mjs';

const ETSY_WWW_TAB_RE = /^https:\/\/www\.etsy\.com\//i;
const ETSY_ROOT_TAB_RE = /^https:\/\/etsy\.com\//i;
const MAX_FALLBACK_IMAGE_BYTES = 10 * 1024 * 1024;
const DATA_IMAGE_RE = /^data:(image\/(?:jpeg|jpg|png|webp));base64,[A-Za-z0-9+/=]+$/i;
const PRIVATE_HOST_RE = /^(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[?::1\]?|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|.*\.local)$/i;

export function selectEtsyTab(tabs, targetUrl, { requireWs = false } = {}) {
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

export function normalizeExternalImageUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = decodeEntities(raw.trim());
  if (!trimmed) return null;
  if (DATA_IMAGE_RE.test(trimmed)) return trimmed;
  const candidate = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  let parsed;
  try { parsed = new URL(candidate); } catch { return null; }
  if (!['https:', 'http:'].includes(parsed.protocol)) return null;
  if (PRIVATE_HOST_RE.test(parsed.hostname)) return null;
  return parsed.href;
}

export function upgradeEtsyImageUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return url; }
  if (parsed.origin !== 'https://i.etsystatic.com') return url;
  const upgradedPath = parsed.pathname.replace(/\/il_(\d+)x(\d+)\./, (full, w) => (
    Number(w) > 0 && Number(w) <= 300 ? '/il_570xN.' : full
  ));
  if (upgradedPath === parsed.pathname) return url;
  parsed.pathname = upgradedPath;
  return parsed.href;
}

// 在 AdsPower 的 Etsy 标签页内执行：同源只读 GET /listing/<id>（若已在目标商品页则直接读 DOM），
// 不修改当前页、不导航、不读 cookie，把商品图和字体/图案表拼成可缓存图册 JPEG。
export async function readEtsyListingPage(id, shopName) {
  if (!['https://www.etsy.com', 'https://etsy.com'].includes(location.origin)) {
    throw Error('Etsy 标签已切换，请重试');
  }
  const challengeHost = /(?:^|\.)captcha-delivery\.com$/i;
  const challengePage = (page) => Boolean(page.querySelector('iframe[src*="captcha-delivery.com"]')) ||
    /please\s+verify\s+you\s+are\s+a\s+human|access\s+to\s+this\s+page\s+has\s+been\s+denied/i.test((page.body?.textContent || '').slice(0, 40000));
  const listingIdOf = (pathname) => pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)(?:\/|$)/i)?.[1];
  let doc = document;
  if (listingIdOf(location.pathname) !== id) {
    const response = await fetch(`/listing/${id}`, {
      method: 'GET',
      mode: 'same-origin',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(12000),
    });
    const responseUrl = new URL(response.url || location.href);
    doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (response.status === 429 || challengeHost.test(responseUrl.hostname) || challengePage(doc)) {
      throw Error('遇到 Etsy 人机验证或访问受限，已停止读取');
    }
    if (!response.ok || responseUrl.origin !== location.origin || listingIdOf(responseUrl.pathname) !== id) {
      throw Error(`无法核实 Etsy 商品页（HTTP ${response.status}）`);
    }
  } else {
    if (doc.readyState === 'loading') {
      await new Promise((resolve) => doc.addEventListener('DOMContentLoaded', resolve, { once: true }));
    }
    if (challengePage(doc)) throw Error('遇到 Etsy 人机验证或访问受限，已停止读取');
  }
  const expectedShop = String(shopName || '').trim().toLowerCase();
  const links = [...doc.querySelectorAll('a[href]')];
  const shopLink = !expectedShop || links.some((a) => {
    try {
      const m = new URL(a.getAttribute('href'), location.origin).pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?shop\/([^/?#]+)\/?$/i);
      return m && m[1].toLowerCase() === expectedShop;
    } catch {
      return false;
    }
  });
  const description = doc.querySelector('[data-product-details-description-text-content]')?.textContent?.trim()
    || doc.querySelector('[data-id="description-text"]')?.textContent?.trim()
    || '';
  if (!shopLink || !description) {
    throw Error('无法核实商品店铺和描述，请在 ADS 查看商品页及登录状态');
  }
  const gallery = new Map();
  for (const image of doc.querySelectorAll('img[data-index][data-src-zoom-image]')) {
    const position = Number(image.dataset.index) + 1;
    const url = image.getAttribute('src') || image.getAttribute('data-src-zoom-image');
    if (!Number.isInteger(position) || position < 1 || gallery.has(position) || !url) continue;
    const u = new URL(url, location.origin);
    const original = new URL(image.getAttribute('data-src-zoom-image'), location.origin);
    if (u.origin === 'https://i.etsystatic.com' && original.origin === u.origin) {
      gallery.set(position, { position, url: u.href, alt: image.alt || '', asset: original.pathname });
    }
  }
  const images = [...gallery.values()].sort((a, b) => a.position - b.position);
  if (!images.length) throw Error('商品详情页没有可读的图片');
  const charts = images.filter((i) => /\b(?:font|design)\s+(?:options?|choices?|chart)|typefaces|字体选项|图案选项/i.test(i.alt));
  const cell = 220, width = 1100, large = 550, caption = 35;
  const sheet = document.createElement('canvas');
  sheet.width = width;
  sheet.height = Math.ceil(images.length / 5) * (cell + caption) + Math.ceil(charts.length / 2) * (large + caption);
  const ctx = sheet.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, sheet.width, sheet.height);
  const bitmaps = await Promise.all(images.map(async (i) => {
    const r = await fetch(i.url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw Error(`商品图册第 ${i.position} 项读取失败`);
    return createImageBitmap(await r.blob());
  }));
  function draw(i, x, y, size) {
    const source = bitmaps[images.indexOf(i)];
    const scale = Math.min(size / source.width, size / source.height);
    ctx.drawImage(source, x + (size - source.width * scale) / 2, y + (size - source.height * scale) / 2, source.width * scale, source.height * scale);
    ctx.fillStyle = '#202020';
    ctx.font = '19px sans-serif';
    ctx.fillText(`图册 ${i.position}`, x + 8, y + size + 23);
  }
  images.forEach((i, n) => draw(i, (n % 5) * cell, Math.floor(n / 5) * (cell + caption), cell));
  const y = Math.ceil(images.length / 5) * (cell + caption);
  charts.forEach((i, n) => draw(i, (n % 2) * large, y + Math.floor(n / 2) * (large + caption), large));
  bitmaps.forEach((b) => b.close());
  return {
    title: doc.title || '',
    description,
    assets: images.map((i) => [i.position, i.asset]),
    images: images.map(({ position, alt }) => ({ position, alt })),
    dataUrl: sheet.toDataURL('image/jpeg', 0.88),
  };
}

export async function fetchListingGalleryViaAds(envId, listingId, shopName, { signal, existingOnly = false, deps = {} } = {}) {
  signal?.throwIfAborted();
  if (!/^\d+$/.test(String(listingId || ''))) throw Error('Etsy 商品编号无效');
  const wantedEnvId = String(envId || '').trim();
  if (!wantedEnvId) throw Error('缺少店铺 ADS 环境编号');

  const discoverFn = deps.discoverEnvs || discoverEnvs;
  const cdpPagesFn = deps.cdpPages || cdpPages;
  const cdpEvalFn = deps.cdpEval || cdpEval;
  const createBgFn = deps.createBackgroundPage || createBackgroundPage;
  const closeTargetFn = deps.closeCreatedTarget || closeCreatedTarget;
  const withBidiFn = deps.withBidi || withBidi;
  const sleepFn = deps.sleep || ((ms, sig) => delay(ms, undefined, sig ? { signal: sig } : undefined));

  const envs = await discoverFn();
  signal?.throwIfAborted();
  const env = (Array.isArray(envs) ? envs : []).find((e) => e?.envId === wantedEnvId);
  if (!env || (!env.cdpPort && !env.bidiPort)) {
    throw Error('该店铺的 ADS 环境未打开');
  }

  const url = `https://www.etsy.com/listing/${listingId}`;
  const expression = `(${readEtsyListingPage})(${JSON.stringify(listingId)},${JSON.stringify(shopName || '')}).then(JSON.stringify)`;

  if (env.kernel === 'chromium' || (!env.kernel && env.cdpPort)) {
    const tabs = await cdpPagesFn(env.cdpPort);
    signal?.throwIfAborted();
    let tab = existingOnly ? matchingTab(tabs.filter(t => t.ws), url) : selectEtsyTab(tabs, url, { requireWs: true });
    if (!tab && existingOnly) return null;
    let createdTab = null;
    if (!tab) {
      createdTab = await createBgFn(env.cdpPort, url);
      tab = createdTab;
    }
    try {
      const raw = await cdpEvalFn(tab.ws, expression, 22000, true);
      return JSON.parse(raw);
    } finally {
      if (createdTab?.id) {
        await closeTargetFn(env.cdpPort, createdTab.id).catch(() => {});
      }
    }
  }

  if (env.kernel === 'flower' || (!env.kernel && env.bidiPort)) {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        return await withBidiFn(env.bidiPort, async (s) => {
          const tabs = await s.tabs();
          let tab = existingOnly ? matchingTab(tabs, url) : selectEtsyTab(tabs, url);
          if (!tab && existingOnly) return null;
          let createdTab = null;
          if (!tab) {
            createdTab = await s.createPage(url);
            tab = createdTab;
          }
          try {
            const raw = await s.evaluate(tab.id, expression, undefined, true);
            return JSON.parse(raw);
          } finally {
            if (createdTab?.id) {
              await s.send('browsingContext.close', { context: createdTab.id }).catch(() => {});
            }
          }
        }, { timeoutMs: 22000 });
      } catch (error) {
        signal?.throwIfAborted();
        if (attempt >= 3 || !String(error?.message || '').includes('Maximum number of active sessions')) {
          throw error;
        }
        await sleepFn(350 * (attempt + 1), signal);
      }
    }
  }

  throw Error('该店铺的 ADS 浏览器内核不受支持');
}

export async function fetchDxmFallbackGallery({
  listingId,
  imageUrl,
  title = '',
  reason = '',
  signal,
  fetchImpl = fetch,
} = {}) {
  signal?.throwIfAborted();
  const normalized = normalizeExternalImageUrl(imageUrl);
  if (!normalized) throw Error('店小秘订单缺少可用的商品图片链接');

  const cleanTitle = String(title || `商品 ${listingId || ''}`).trim() || '店小秘商品图';
  if (DATA_IMAGE_RE.test(normalized)) {
    return {
      title: cleanTitle,
      description: '',
      assets: [],
      images: [{ position: 1, alt: cleanTitle }],
      dataUrl: normalized,
      source: 'dxm',
      fallbackReason: String(reason || '').trim() || '未读取到 Etsy 商品图册',
    };
  }

  const upgraded = upgradeEtsyImageUrl(normalized);
  const candidates = upgraded !== normalized ? [upgraded, normalized] : [normalized];
  let lastError = '无法下载店小秘商品图';

  for (const candidate of candidates) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(10000);
    const reqSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await fetchImpl(candidate, {
        method: 'GET',
        credentials: 'omit',
        redirect: 'follow',
        signal: reqSignal,
      });
      if (!response?.ok) {
        lastError = `图片响应 HTTP ${response?.status ?? '异常'}`;
        continue;
      }
      const contentType = String(response.headers?.get?.('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/')) {
        lastError = `返回内容不是图片（${contentType || '未知'}）`;
        continue;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_FALLBACK_IMAGE_BYTES) {
        lastError = !bytes.length ? '图片内容为空' : '图片体积过大';
        continue;
      }
      return {
        title: cleanTitle,
        description: '',
        assets: [],
        images: [{ position: 1, alt: cleanTitle }],
        dataUrl: `data:${contentType};base64,${bytes.toString('base64')}`,
        source: 'dxm',
        fallbackReason: String(reason || '').trim() || '未读取到 Etsy 商品图册',
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error?.message || lastError;
    }
  }
  throw Error(lastError);
}

export async function resolveListingGallery({
  envId,
  listingId,
  shopName,
  fallbackImage = '',
  fallbackTitle = '',
  allowMissing = false,
  signal,
  deps = {},
} = {}) {
  signal?.throwIfAborted();
  if (!/^\d+$/.test(String(listingId || ''))) throw Error('Etsy 商品编号无效');

  const readCacheFn = deps.readListingGallery || readListingGallery;
  const saveCacheFn = deps.saveListingGallery || saveListingGallery;
  const fetchAdsFn = deps.fetchListingGalleryViaAds
    || ((eId, lId, sName, opts) => fetchListingGalleryViaAds(eId, lId, sName, { ...opts, deps }));
  const fetchDxmFn = deps.fetchDxmFallbackGallery
    || ((opts) => fetchDxmFallbackGallery({ ...opts, fetchImpl: deps.fetch || fetch }));

  let adsReason = '';
  const cacheable = Boolean(envId && shopName?.trim());
  async function readAds(existingOnly) {
    let listing;
    try {
      listing = await fetchAdsFn(envId, listingId, shopName, { signal, existingOnly });
    } catch (error) {
      signal?.throwIfAborted();
      adsReason = error?.message || 'ADS 读取失败';
    }
    signal?.throwIfAborted();
    if (!listing) return null;
    if (cacheable) await saveCacheFn(envId, shopName, listingId, listing).catch(() => {});
    return { ...listing, source: 'ads' };
  }

  const live = await readAds(true);
  if (live) return live;
  if (cacheable) {
    const cached = await readCacheFn(envId, shopName, listingId);
    if (cached) return { ...cached, source: 'cache' };
  }
  if (!/Etsy 人机验证或访问受限/.test(adsReason)) {
    const supplemented = await readAds(false);
    if (supplemented) return supplemented;
  }
  adsReason ||= 'ADS 未返回商品图册';

  // 店小秘单张商品图只作为人工核对的参考图。
  let dxmReason = '';
  try {
    return await fetchDxmFn({
      listingId,
      imageUrl: fallbackImage,
      title: fallbackTitle,
      reason: adsReason,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    dxmReason = error?.message || '店小秘商品图读取失败';
  }

  if (allowMissing) return null;
  throw Error(`本地没有商品 ${listingId} 的 Etsy 图册（${adsReason}），且无法使用店小秘商品图（${dxmReason}）`);
}
