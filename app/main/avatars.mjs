// 管家头像：本地图片格式/大小校验、居中裁成 256 方图、存到 userData/avatars/<会话 ID>.png。
// 本模块不依赖 Electron，图片解码通过调用方注入 nativeImage，便于直接用 Node 测试。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const AVATAR_SIZE = 256;
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const MAX_AVATAR_SIDE = 8192;
export const AVATAR_EXTENSIONS = Object.freeze(['.png', '.jpg', '.jpeg']);
export const AVATAR_MIME = 'image/png';
const SESSION_ID = /^[\da-f-]{36}$/i;

export function avatarDir(userDataDir) {
  return path.join(userDataDir, 'avatars');
}

export function avatarFilePath(userDataDir, managerId) {
  if (typeof managerId !== 'string' || !SESSION_ID.test(managerId)) throw Error('管家 ID 无效');
  return path.join(avatarDir(userDataDir), `${managerId}.png`);
}

export function readAvatarDataUrl(userDataDir, managerId) {
  try {
    const data = fs.readFileSync(avatarFilePath(userDataDir, managerId));
    return data.length ? `data:${AVATAR_MIME};base64,${data.toString('base64')}` : null;
  } catch { return null; }
}

export function removeAvatarFile(userDataDir, managerId) {
  try { fs.rmSync(avatarFilePath(userDataDir, managerId), { force: true }); } catch {}
}

function limitText(bytes) {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${bytes} 字节`;
}

export function checkAvatarFile(filePath, { maxBytes = MAX_AVATAR_BYTES } = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw Error('请选择图片文件');
  if (!AVATAR_EXTENSIONS.includes(path.extname(filePath).toLowerCase())) throw Error('仅支持 PNG、JPEG 格式的图片');
  let stat;
  try { stat = fs.statSync(filePath); } catch { throw Error('找不到所选图片文件'); }
  if (!stat.isFile()) throw Error('请选择图片文件');
  if (!stat.size) throw Error('图片文件是空的，请重新选择');
  if (stat.size > maxBytes) throw Error(`图片不能超过 ${limitText(maxBytes)}`);
  return stat.size;
}

export function cropRect(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) throw Error('图片尺寸无效');
  const side = Math.min(width, height);
  return { x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side };
}

export function squareAvatarPng(nativeImage, buffer, { size = AVATAR_SIZE, maxSide = MAX_AVATAR_SIDE } = {}) {
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') throw Error('当前环境不支持图片处理');
  if (!buffer?.length) throw Error('图片文件是空的，请重新选择');
  const image = nativeImage.createFromBuffer(buffer);
  if (!image || image.isEmpty()) throw Error('无法识别的图片，仅支持 PNG、JPEG');
  const { width, height } = image.getSize();
  if (Math.max(width, height) > maxSide) throw Error(`图片尺寸过大，长边不能超过 ${maxSide} 像素`);
  if (typeof image.crop !== 'function') throw Error('当前环境不支持图片裁剪');
  const png = image.crop(cropRect(width, height)).resize({ width: size, height: size, quality: 'best' }).toPNG();
  if (!png?.length) throw Error('图片处理失败，请换一张图片');
  return png;
}

export function saveAvatarFromFile({ userDataDir, managerId, filePath, nativeImage, size = AVATAR_SIZE } = {}) {
  if (typeof userDataDir !== 'string' || !userDataDir.trim()) throw Error('缺少用户数据目录');
  const target = avatarFilePath(userDataDir, managerId);
  checkAvatarFile(filePath);
  const png = squareAvatarPng(nativeImage, fs.readFileSync(filePath), { size });
  fs.mkdirSync(avatarDir(userDataDir), { recursive: true });
  const tmp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, png, { mode: 0o600 });
    fs.renameSync(tmp, target);
  } finally { try { fs.rmSync(tmp, { force: true }); } catch {} }
  return { ok: true, avatar: `data:${AVATAR_MIME};base64,${png.toString('base64')}` };
}
