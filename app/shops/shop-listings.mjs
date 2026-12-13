import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { defaultCacheDir, entryDisplayName, findCachedShop } from './cache.mjs';
import { readListingExamples, readListingExampleImages } from './shop-settings.mjs';
import { readShopCanvaProject } from '../../lib/shop-canva-project.mjs';
import { readDxmShopListings } from '../../lib/dxm-shop.mjs';
import { dedicatedPort } from '../../lib/dedicated-port.mjs';
import { cdpAlive } from '../../lib/cdp.mjs';
import { etsyListingId } from '../../lib/order-artwork.mjs';

const DEFAULT_DXM_CFG = { dxm: { get cdpPort() { return dedicatedPort; } } };

function envHash(envId) {
  return createHash('sha256').update(String(envId)).digest('hex');
}

function catalogFile(envId) {
  return path.join(defaultCacheDir(), 'listing-catalog', `${envHash(envId)}.json`);
}

function thumbFile(listingId) {
  return path.join(defaultCacheDir(), 'listing-thumbs', `${listingId}.jpg`);
}

function readCatalogCache(envId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(catalogFile(envId), 'utf8'));
    if (!parsed || !Array.isArray(parsed.listings)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCatalogCache(envId, listings) {
  const file = catalogFile(envId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = { version: 1, refreshedAt: new Date().toISOString(), listings };
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return payload;
}

function readThumbDataUrl(listingId) {
  if (!/^\d{5,30}$/.test(String(listingId || ''))) return null;
  try {
    const buf = fs.readFileSync(thumbFile(listingId));
    if (!buf.length) return null;
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function ensureThumbCached(listingId, imageUrl) {
  if (!/^\d{5,30}$/.test(String(listingId || ''))) return null;
  const existing = readThumbDataUrl(listingId);
  if (existing) return existing;
  if (typeof imageUrl !== 'string' || !/^https?:\/\//i.test(imageUrl)) return null;
  try {
    const response = await fetch(imageUrl, { signal: AbortSignal.timeout(6000) });
    if (!response.ok) return null;
    const raw = Buffer.from(await response.arrayBuffer());
    if (!raw.length || raw.length > 10 * 1024 * 1024) return null;
    const jpeg = await sharp(raw)
      .rotate()
      .resize({ width: 160, height: 160, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    const target = thumbFile(listingId);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, jpeg, { mode: 0o600 });
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch {
    return null;
  }
}

function upsertListing(map, { listingId, title = '', skus = [], imageUrl = '', orderCount = 0 } = {}) {
  const id = String(listingId || '').trim();
  if (!/^\d{5,30}$/.test(id)) return;
  let entry = map.get(id);
  if (!entry) {
    entry = { listingId: id, title: '', skus: new Set(), imageUrl: '', orderCount: 0 };
    map.set(id, entry);
  }
  if (!entry.title && title) entry.title = String(title).trim();
  if (!entry.imageUrl && imageUrl) entry.imageUrl = String(imageUrl).trim();
  for (const sku of skus) {
    const clean = String(sku || '').trim();
    if (clean) entry.skus.add(clean);
  }
  if (Number.isFinite(orderCount) && orderCount > entry.orderCount) {
    entry.orderCount = orderCount;
  }
}

function extractListingIdFromOrderItem(item) {
  if (!item || typeof item !== 'object') return null;
  if (/^\d{5,30}$/.test(String(item.listingId || ''))) return String(item.listingId);
  return etsyListingId(item.url, item.listingUrl, item.productUrl, item.href);
}

export async function listShopListings(envId, { refresh = false, cfg = DEFAULT_DXM_CFG, deps = {} } = {}) {
  if (typeof envId !== 'string' || !envId.trim()) throw Error('需要有效的店铺 envId');
  const cached = findCachedShop({ envId }).shop;
  const shopName = cached?.shopName || '';
  const displayName = entryDisplayName(cached) || shopName || envId;
  const byId = new Map();
  let refreshedAt = null;
  let warning = '';

  // 1. Saved listing-catalog cache (instant offline reads)
  const cachedCatalog = readCatalogCache(envId);
  if (cachedCatalog) {
    refreshedAt = cachedCatalog.refreshedAt || null;
    for (const item of cachedCatalog.listings) upsertListing(byId, item);
  }

  // 2. Local shops-cache.json orders (if they include listing URLs/IDs)
  const localOrders = Array.isArray(cached?.orders) ? cached.orders : [];
  const orderCounts = new Map();
  for (const order of localOrders) {
    const items = Array.isArray(order?.items) ? order.items : [];
    const seenInOrder = new Set();
    for (const item of items) {
      const id = extractListingIdFromOrderItem(item);
      if (!id) continue;
      if (!seenInOrder.has(id)) {
        seenInOrder.add(id);
        orderCounts.set(id, (orderCounts.get(id) || 0) + 1);
      }
      upsertListing(byId, {
        listingId: id,
        title: item.name || item.title || '',
        skus: item.sku ? [item.sku] : [],
        imageUrl: item.image || item.img || '',
        orderCount: orderCounts.get(id) || 0,
      });
    }
  }

  // 3. Local canva-project manifest (if any)
  if (shopName) {
    const manifest = await readShopCanvaProject(defaultCacheDir(), shopName).catch(() => null);
    for (const product of (manifest?.products || [])) {
      for (const id of (product.listingIds || [])) {
        upsertListing(byId, {
          listingId: id,
          skus: product.sku ? [product.sku] : [],
        });
      }
    }
  }

  // 4. Refresh on request or if no local catalog exists and the dedicated browser is running.
  const isAlive = deps.cdpAlive || cdpAlive;
  const readDxm = deps.readDxmShopListings || readDxmShopListings;
  const shouldFetchLive = Boolean(shopName) && (refresh || (!cachedCatalog && await isAlive(cfg?.dxm?.cdpPort || dedicatedPort).catch(() => false)));
  if (shouldFetchLive) {
    try {
      const live = await readDxm(cfg, shopName, { envId });
      const liveListings = Array.isArray(live?.listings) ? live.listings : [];
      const saved = writeCatalogCache(envId, liveListings);
      refreshedAt = saved.refreshedAt;
      for (const item of liveListings) upsertListing(byId, item);
    } catch (error) {
      warning = `未能从店小秘实时刷新 Listing：${error.message}`;
    }
  } else if (refresh && !shopName) {
    warning = '尚未找到该店铺的名称缓存，请先在左侧刷新店铺后再试。';
  }

  // 5. Merge configured examples (including manually added Listing IDs)
  const examplesMap = readListingExamples(envId);
  const examplesByListing = new Map();
  for (const record of Object.values(examplesMap)) {
    upsertListing(byId, {
      listingId: record.listingId,
      title: record.title,
      skus: record.sku ? [record.sku] : [],
    });
    const list = examplesByListing.get(record.listingId) || [];
    const loaded = readListingExampleImages(envId, record.listingId, record.sku, { exact: true });
    list.push({
      key: record.key,
      listingId: record.listingId,
      sku: record.sku,
      title: record.title,
      canvaProject: record.canvaProject,
      canvaPages: record.canvaPages || null,
      canvaNumbers: record.canvaNumbers || '',
      note: record.note,
      hasEffect: Boolean(loaded?.effectDataUrl),
      hasEngraving: Boolean(loaded?.engravingDataUrl),
      effectPreview: loaded?.effectDataUrl || null,
      engravingPreview: loaded?.engravingDataUrl || null,
      updatedAt: record.updatedAt,
    });
    examplesByListing.set(record.listingId, list);
  }

  // Cache thumbnails lazily (bounded concurrency) when refreshing
  const entries = [...byId.values()];
  if (shouldFetchLive && !warning && entries.length) {
    const toFetch = entries.filter(e => e.imageUrl && !readThumbDataUrl(e.listingId)).slice(0, 24);
    for (let i = 0; i < toFetch.length; i += 4) {
      await Promise.allSettled(toFetch.slice(i, i + 4).map(e => ensureThumbCached(e.listingId, e.imageUrl)));
    }
  }

  const listings = entries.map(entry => {
    const examples = (examplesByListing.get(entry.listingId) || []).sort((a, b) => {
      if (!a.sku && b.sku) return -1;
      if (a.sku && !b.sku) return 1;
      return String(a.sku || '').localeCompare(String(b.sku || ''));
    });
    const configured = examples.some(e => e.hasEffect || e.hasEngraving || e.canvaProject || e.canvaPages || e.note);
    return {
      listingId: entry.listingId,
      title: entry.title,
      skus: [...entry.skus].sort((a, b) => a.localeCompare(b)),
      orderCount: entry.orderCount,
      thumbDataUrl: readThumbDataUrl(entry.listingId),
      configured,
      examples,
    };
  }).sort((a, b) => {
    if (a.configured !== b.configured) return a.configured ? -1 : 1;
    if (b.orderCount !== a.orderCount) return b.orderCount - a.orderCount;
    return a.listingId.localeCompare(b.listingId);
  });

  return { shopName, displayName, listings, refreshedAt, warning: warning || null };
}
