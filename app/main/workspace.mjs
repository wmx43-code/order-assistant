import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { shopFolderName } from '../shops/cache.mjs';

export const defaultWorkspace = path.join(os.homedir(), '订单助手工作区');

export function validatePath(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\x00-\x1f]/.test(raw) || /^(?:[\\/]{2}|[a-z]:(?![\\/]))/i.test(raw)) throw Error('请输入有效的本地路径');
  const parts = raw.replace(/^[a-z]:[\\/]/i, '').split(/[\\/]/);
  if (parts.some(p => p !== '.' && p !== '..' && (/[<>:"|?*]|[. ]$/.test(p) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p)))) throw Error('路径包含无效文件名');
}

export function ensureWorkspace(dir) {
  validatePath(dir);
  if (!path.isAbsolute(dir)) throw Error('工作区须为绝对路径');
  fs.mkdirSync(dir, { recursive: true });
  return fs.realpathSync.native(dir);
}

export function withinWorkspace(root, target) {
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

export function workspacePath(root, relative = '') {
  if (relative !== '') validatePath(relative);
  if (path.isAbsolute(relative) || /^[\\/]/.test(relative)) throw Error('请输入相对工作区路径');
  const target = path.resolve(root, relative);
  if (!withinWorkspace(root, target)) throw Error('路径超出工作区');
  const real = fs.realpathSync.native(target);
  if (!withinWorkspace(root, real)) throw Error('路径超出工作区');
  return real;
}

const INVALID_SEGMENT_CHARS = /[\x00-\x1f<>:"/\\|?*]+/g;
const RESERVED_SEGMENT_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

function cleanOrderItemLabel(value) {
  let text = String(value ?? '').normalize('NFKC').replace(INVALID_SEGMENT_CHARS, ' ').replace(/\s+/g, ' ').trim();
  text = text.replace(/[. ]+$/g, '');
  if (text.length > 36) text = text.slice(0, 36).replace(/[. ]+$/g, '');
  return text;
}

export function orderArtworkFolderName(orderId, items = []) {
  if (!/^\d{5,30}$/.test(String(orderId || ''))) throw Error('订单号无效');
  const id = String(orderId);
  const aggregated = [];
  const byKey = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const label = cleanOrderItemLabel(item?.warehouseName || item?.name || item?.sku || item?.title || '');
    if (!label) continue;
    const rawQty = Number(item?.quantity ?? item?.orderNum ?? 1);
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? Math.round(rawQty) : 1;
    const key = label.toLowerCase();
    const existing = byKey.get(key);
    if (existing) {
      existing.qty += qty;
    } else {
      const entry = { label, qty };
      byKey.set(key, entry);
      aggregated.push(entry);
    }
  }
  if (!aggregated.length) return id;
  let summary = aggregated.map(entry => `${entry.label}×${entry.qty}`).join('+');
  const maxSummary = 96 - id.length - 1;
  if (summary.length > maxSummary && maxSummary > 6) {
    summary = summary.slice(0, maxSummary).replace(/[+\s.]+$/g, '');
  }
  const combined = summary ? `${id}-${summary}` : id;
  if (RESERVED_SEGMENT_NAME.test(combined)) return id;
  return combined.replace(/[. ]+$/g, '') || id;
}

export async function orderArtworkPath(root, shopName, orderId, folderName = orderId, {engraving = false} = {}) {
  if (typeof shopName !== 'string' || !shopName.trim()) throw Error('缺少面板店铺名，无法确定保存目录');
  if (!/^\d{5,30}$/.test(orderId)) throw Error('订单号无效');
  const targetFolder = typeof folderName === 'string' && folderName.trim() ? folderName.trim() : orderId;
  if (targetFolder !== orderId) {
    if (!targetFolder.startsWith(orderId) || /[\\/]/.test(targetFolder)) throw Error('订单文件夹名无效');
    validatePath(targetFolder);
  }
  // 与店铺缓存的 folder 用同一套规则，保证作品和子会话保存到同一个店铺文件夹（如 SHOP01-Demo）。
  const shop = shopFolderName(shopName);
  let directory = workspacePath(root);
  let relative = '';
  for (const part of engraving ? [shop,'雕刻',targetFolder] : [shop,targetFolder]) {
    relative = path.join(relative, part);
    try { await fs.promises.mkdir(path.join(directory, part)); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    if ((await fs.promises.lstat(path.join(directory,part))).isSymbolicLink()) throw Error('订单目录不能使用链接');
    directory = workspacePath(root, relative);
  }
  return { directory, relative };
}

export async function listWorkspace(root, relative) {
  const folder = workspacePath(root, relative);
  const entries = await fs.promises.readdir(folder, { withFileTypes: true });
  const rows = [];
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isDirectory()) continue;
    try {
      const file = workspacePath(root, path.relative(root, path.join(folder, entry.name)));
      const stat = await fs.promises.stat(file);
      rows.push({ name: entry.name, isDir: stat.isDirectory(), size: stat.size, mtime: stat.mtimeMs });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return rows.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'zh-CN'));
}
