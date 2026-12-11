import sharp from 'sharp';
import { crystalFinishes } from '../sku/crystal-finishes.mjs';

const maxPixels = 50_000_000;
export const crystalArtworkDpi = 300;

function pngResolution(png) {
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    if (type === 'IDAT' || offset + 12 + length > png.length) break;
    if (type === 'pHYs' && length === 9 && png[offset + 16] === 1) {
      const x = png.readUInt32BE(offset + 8), y = png.readUInt32BE(offset + 12);
      if (x && y) return { xres: x / 1000, yres: y / 1000 };
    }
    offset += 12 + length;
  }
  return {};
}

async function readTransparentPng(bytes) {
  const pipeline = sharp(bytes, { limitInputPixels: maxPixels });
  const info = await pipeline.metadata();
  if (info.format !== 'png' || !info.hasAlpha) throw Error('水晶标必须使用带 Alpha 通道的透明 PNG');
  const { data } = await pipeline.toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let transparent = false, visible = false;
  for (let i = 3; i < data.length && !(transparent && visible); i += 4) {
    transparent ||= data[i] === 0;
    visible ||= data[i] > 20;
  }
  if (!transparent || !visible) throw Error('水晶标生产稿必须同时包含透明背景和可见内容');
  return { data, width: info.width, height: info.height };
}

export async function transparentPngToTiff(png) {
  const { data, width, height } = await readTransparentPng(png);
  return sharp(data, { raw: { width, height, channels: 4 } })
    .tiff({ compression: 'lzw', ...pngResolution(png) }).toBuffer();
}

export async function crystalArtworkFiles(orderId, entries, dpi = crystalArtworkDpi) {
  if (!/^\d{5,30}$/.test(orderId)) throw Error('订单号无效');
  const colors = new Map();
  for (const { finish, png } of entries) {
    if (!Object.hasOwn(crystalFinishes, finish)) throw Error('请先确认水晶标镀色或字色');
    if (!colors.has(finish)) colors.set(finish, []);
    colors.get(finish).push(png);
  }
  const files = [];
  const spacing = Math.max(1, Math.round(dpi / 25.4 * 2));
  for (const [finish, parts] of colors) {
    let used = 0;
    const rasters = [];
    for (const png of parts) {
      const raster = await readTransparentPng(png);
      used += raster.width * raster.height;
      if (used > maxPixels) throw Error('同色水晶标生产稿超出可处理的像素数');
      rasters.push(raster);
    }
    const width = Math.max(...rasters.map(part => part.width));
    const height = rasters.reduce((sum, part) => sum + part.height, spacing * (rasters.length - 1));
    if (width * height > maxPixels) throw Error('同色水晶标排版超出可处理的像素数');
    const data = Buffer.alloc(width * height * 4);
    let top = 0;
    for (const part of rasters) {
      const left = Math.floor((width - part.width) / 2);
      for (let row = 0; row < part.height; row++) {
        const start = row * part.width * 4;
        part.data.copy(data, ((top + row) * width + left) * 4, start, start + part.width * 4);
      }
      top += part.height + spacing;
    }
    const png = await sharp(data, { raw: { width, height, channels: 4 } }).withMetadata({ density: dpi }).png().toBuffer();
    const base = `${orderId} (${finish})`;
    files.push({ name: `${base}.png`, bytes: png }, { name: `${base}.tif`, bytes: await transparentPngToTiff(png) });
  }
  return files;
}
