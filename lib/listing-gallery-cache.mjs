import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { defaultCacheDir } from '../app/shops/cache.mjs';

function galleryFile(envId, shopName, listingId) {
  if (!envId || !shopName?.trim() || !/^\d+$/.test(listingId)) throw Error('商品图册缺少店铺或商品编号');
  const shop = createHash('sha256').update(JSON.stringify([envId, shopName.trim().toLowerCase()])).digest('hex');
  return path.join(defaultCacheDir(), 'listing-galleries', shop, `${listingId}.json`);
}

function validGallery(gallery) {
  return typeof gallery?.title === 'string' && typeof gallery.description === 'string'
    && gallery.description.trim() && Array.isArray(gallery.assets) && gallery.assets.length > 0
    && Array.isArray(gallery.images) && gallery.images.length === gallery.assets.length
    && gallery.images.every((image, i) => Number.isSafeInteger(image?.position) && image.position > 0
      && typeof image.alt === 'string' && gallery.assets[i]?.[0] === image.position
      && typeof gallery.assets[i]?.[1] === 'string')
    && typeof gallery.dataUrl === 'string' && /^data:image\/jpeg;base64,\/9j\//.test(gallery.dataUrl);
}

export async function readListingGallery(envId, shopName, listingId) {
  const file = galleryFile(envId, shopName, listingId);
  let record;
  try {
    record = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
  return record?.version === 1 && record.envId === envId && record.shopName === shopName.trim().toLowerCase()
    && record.listingId === listingId && validGallery(record.gallery) ? record.gallery : null;
}

export async function saveListingGallery(envId, shopName, listingId, gallery) {
  if (!validGallery(gallery)) throw Error('Etsy 商品图册缺少图片或资源清单，无法缓存');
  const file = galleryFile(envId, shopName, listingId);
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const record = { version: 1, envId, shopName: shopName.trim().toLowerCase(), listingId, gallery };
    await writeFile(temp, JSON.stringify(record), { mode: 0o600 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}
