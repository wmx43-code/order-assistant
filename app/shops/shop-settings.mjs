import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { parseChartNumbers } from '../../lib/listing-artwork.mjs';
import { defaultCacheDir } from './cache.mjs';

function envHash(envId) {
  if (typeof envId !== 'string' || !envId.trim() || envId !== envId.trim()) throw Error('需要有效的店铺 envId');
  // envId 由 ADS 提供，以哈希作为文件名也能区分 Windows 下仅大小写不同的 ID。
  return createHash('sha256').update(envId).digest('hex');
}

function settingsFile(envId) {
  return path.join(defaultCacheDir(), 'settings', `${envHash(envId)}.json`);
}

function projectName(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw Error('Canva 项目名称必须是文本');
  return value.trim() || null;
}

function projectList(value) {
  if (value === null) return [];
  if (typeof value === 'string') {
    return [...new Set(value.split(/\r?\n/).map(line => line.trim()).filter(Boolean))];
  }
  if (!Array.isArray(value)) throw Error('Canva 项目名称必须是文本或列表');
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') throw Error('Canva 项目名称必须是文本');
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

export function shopCanvaProjectNames(settings) {
  if (!settings || typeof settings !== 'object') return [];
  if (Array.isArray(settings.canvaProjects) && settings.canvaProjects.length) {
    return projectList(settings.canvaProjects);
  }
  if (typeof settings.canvaProject === 'string' && settings.canvaProject.trim()) {
    return projectList(settings.canvaProject);
  }
  return [];
}

export const numberedEngravingRule = '编号列表 1.X 表示字体 Font X；2.Y 表示图案 Design Y；3. 后面是刻字文字';
const defaultEngravingSemantics = `${numberedEngravingRule}\nF数字=字体，D数字=图案`;

function engravingRules(value) {
  if (typeof value !== 'string') throw Error('刻字语义配置必须是文本');
  return value.replace(/\r\n/g, '\n').trim();
}

export function readShopSettings(envId) {
  const file = settingsFile(envId);
  const defaults = { canvaProject: null, canvaProjects: [], engravingSemantics: '' };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    let projects = defaults.canvaProjects;
    if (Object.hasOwn(saved, 'canvaProjects')) {
      projects = projectList(saved.canvaProjects);
    } else if (Object.hasOwn(saved, 'canvaProject')) {
      projects = projectList(saved.canvaProject);
    }
    return {
      canvaProject: projects[0] ?? null,
      canvaProjects: projects,
      engravingSemantics: Object.hasOwn(saved, 'engravingSemantics') ? engravingRules(saved.engravingSemantics) : defaults.engravingSemantics,
    };
  } catch (error) {
    if (error.code === 'ENOENT') return defaults;
    throw new Error(`读取店铺设置失败：${error.message}`, { cause: error });
  }
}

export function writeShopSettings(envId, patch) {
  const file = settingsFile(envId);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('店铺设置无效');
  const settings = readShopSettings(envId);
  const hasProjects = Object.hasOwn(patch, 'canvaProjects');
  const hasProject = Object.hasOwn(patch, 'canvaProject');
  const hasSemantics = Object.hasOwn(patch, 'engravingSemantics');
  if (!hasProjects && !hasProject && !hasSemantics) return settings;
  if (hasProjects) {
    settings.canvaProjects = projectList(patch.canvaProjects);
    settings.canvaProject = settings.canvaProjects[0] ?? null;
  } else if (hasProject) {
    const single = projectName(patch.canvaProject);
    settings.canvaProjects = single ? projectList(single) : [];
    settings.canvaProject = settings.canvaProjects[0] ?? null;
  }
  if (hasSemantics) settings.engravingSemantics = engravingRules(patch.engravingSemantics);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(settings), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
  return settings;
}

function comparableRule(rule) {
  return rule.normalize('NFKC').toLowerCase().trim().replace(/\s*([,:;=])\s*/gu, '$1').replace(/\s+/gu, ' ').replace(/[。.]$/u, '');
}

export function rememberEngravingRule(envId, expected, proposal) {
  const { rule, replace = [] } = proposal;
  const text = typeof rule === 'string' ? rule.trim() : '';
  if (!text || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text) || !Array.isArray(replace)) return;
  const current = readShopSettings(envId).engravingSemantics;
  if (current !== expected) throw Error('刻字语义配置在核对期间已更新，请重新提交这条纠正');
  const lines = current ? current.split('\n') : [];
  if (replace.some(entry => typeof entry !== 'string' || !entry.trim() || !lines.some(line => line.trim() === entry.trim()))) return;
  const key = comparableRule(text);
  const same = lines.find(line => comparableRule(line) === key);
  const updated = same?.trim() ?? text;
  const matches = line => comparableRule(line) === key || replace.some(entry => entry.trim() === line.trim());
  const first = lines.findIndex(matches);
  const next = first === -1 ? [...lines, updated] : lines.flatMap((line, index) => index === first ? [updated] : matches(line) ? [] : [line]);
  const engravingSemantics = next.join('\n');
  if (engravingSemantics === current) return;
  writeShopSettings(envId, { engravingSemantics });
  return updated;
}

const MAX_EXAMPLE_IMAGE_BYTES = 20 * 1024 * 1024;
const EXAMPLE_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

function examplesManifestFile(envId) {
  return path.join(defaultCacheDir(), 'listing-examples', `${envHash(envId)}.json`);
}

function examplesImageDir(envId) {
  return path.join(defaultCacheDir(), 'listing-examples', envHash(envId));
}

export function normalizeListingId(value) {
  const text = String(value ?? '').trim();
  const fromUrl = /\/listing\/(\d{5,30})(?:\/|\?|#|$)/i.exec(text)?.[1];
  const digits = fromUrl || text.replace(/^#/, '');
  if (!/^\d{5,30}$/.test(digits)) throw Error('需要有效的 Etsy Listing ID（5-30 位数字或商品链接）');
  return digits;
}

function normalizeExampleSku(sku) {
  if (sku === null || sku === undefined) return null;
  const text = String(sku).trim();
  if (!text) return null;
  return text.slice(0, 80);
}

export function listingExampleKey(listingId, sku = null) {
  const id = normalizeListingId(listingId);
  const cleanSku = normalizeExampleSku(sku);
  return cleanSku ? `${id}::${cleanSku.toUpperCase()}` : id;
}

function safeImageFilename(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const base = path.basename(name.trim());
  if (base !== name.trim() || !/^[a-z0-9._-]+$/i.test(base)) return null;
  return base;
}

function normalizeCanvaPages(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const examplePage = Number(raw.examplePage);
  const fontPage = Number(raw.fontPage);
  const designPage = Number(raw.designPage);
  if (
    Number.isSafeInteger(examplePage) && examplePage > 0 && examplePage <= 500 &&
    Number.isSafeInteger(fontPage) && fontPage > 0 && fontPage <= 500 &&
    Number.isSafeInteger(designPage) && designPage > 0 && designPage <= 500
  ) {
    return { examplePage, fontPage, designPage };
  }
  return null;
}

function normalizeExampleRecord(key, raw) {
  if (!raw || typeof raw !== 'object') return null;
  let listingId;
  try { listingId = normalizeListingId(raw.listingId || key.split('::')[0]); } catch { return null; }
  const sku = normalizeExampleSku(raw.sku ?? (key.includes('::') ? key.split('::').slice(1).join('::') : null));
  const canonicalKey = listingExampleKey(listingId, sku);
  return {
    key: canonicalKey,
    listingId,
    sku,
    title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 240) : '',
    effectImage: safeImageFilename(raw.effectImage),
    engravingImage: safeImageFilename(raw.engravingImage),
    canvaProject: typeof raw.canvaProject === 'string' && raw.canvaProject.trim() ? raw.canvaProject.trim() : null,
    canvaPages: normalizeCanvaPages(raw.canvaPages),
    canvaNumbers: typeof raw.canvaNumbers === 'string' ? raw.canvaNumbers : '',
    note: typeof raw.note === 'string' ? raw.note.replace(/\r\n/g, '\n').trim().slice(0, 500) : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

function writeListingExamplesManifest(envId, examples) {
  const file = examplesManifestFile(envId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ version: 1, examples }, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function removeExampleImageFile(envId, filename) {
  const safe = safeImageFilename(filename);
  if (!safe) return;
  try { fs.rmSync(path.join(examplesImageDir(envId), safe), { force: true }); } catch {}
}

function readExampleImageDataUrl(envId, filename) {
  const safe = safeImageFilename(filename);
  if (!safe) return null;
  try {
    const buf = fs.readFileSync(path.join(examplesImageDir(envId), safe));
    if (!buf.length) return null;
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export function readListingExamples(envId) {
  const file = examplesManifestFile(envId);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rawMap = parsed?.examples && typeof parsed.examples === 'object' ? parsed.examples : {};
    const out = {};
    for (const [key, raw] of Object.entries(rawMap)) {
      const rec = normalizeExampleRecord(key, raw);
      if (rec) out[rec.key] = rec;
    }
    return out;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`读取 Listing 范例配置失败：${error.message}`, { cause: error });
  }
}

export function findListingExample(envId, listingId, sku = null) {
  if (!envId || !listingId) return null;
  let id;
  try { id = normalizeListingId(listingId); } catch { return null; }
  const examples = readListingExamples(envId);
  const cleanSku = normalizeExampleSku(sku);
  if (cleanSku) {
    const exact = examples[listingExampleKey(id, cleanSku)];
    if (exact) return exact;
  }
  return examples[id] || null;
}

export function readListingExampleImages(envId, listingId, sku = null, { exact = false } = {}) {
  if (!envId || !listingId) return null;
  let id;
  try { id = normalizeListingId(listingId); } catch { return null; }
  const examples = readListingExamples(envId);
  const config = exact
    ? (examples[listingExampleKey(id, sku)] || null)
    : findListingExample(envId, id, sku);
  if (!config) return null;
  const effectDataUrl = readExampleImageDataUrl(envId, config.effectImage);
  const engravingDataUrl = readExampleImageDataUrl(envId, config.engravingImage);
  return { config, effectDataUrl, engravingDataUrl };
}

export function saveListingExample(envId, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('Listing 范例参数无效');
  const listingId = normalizeListingId(patch.listingId);
  const sku = normalizeExampleSku(patch.sku);
  const key = listingExampleKey(listingId, sku);
  const examples = readListingExamples(envId);
  const current = examples[key] || {
    key,
    listingId,
    sku,
    title: '',
    effectImage: null,
    engravingImage: null,
    canvaProject: null,
    canvaPages: null,
    note: '',
    updatedAt: null,
  };
  if (patch.remove === true) {
    if (current.effectImage) removeExampleImageFile(envId, current.effectImage);
    if (current.engravingImage) removeExampleImageFile(envId, current.engravingImage);
    delete examples[key];
    writeListingExamplesManifest(envId, examples);
    return { removed: true, key, config: null, effectDataUrl: null, engravingDataUrl: null };
  }
  const next = { ...current };
  if (Object.hasOwn(patch, 'title') && typeof patch.title === 'string') {
    next.title = patch.title.trim().slice(0, 240);
  }
  if (Object.hasOwn(patch, 'canvaProject')) {
    const prevProject = next.canvaProject;
    next.canvaProject = projectName(patch.canvaProject);
    if (prevProject !== next.canvaProject && !Object.hasOwn(patch, 'canvaPages')) {
      next.canvaPages = null;
    }
  }
  if (Object.hasOwn(patch, 'canvaPages')) {
    if (patch.canvaPages === null || patch.canvaPages === undefined) {
      next.canvaPages = null;
    } else {
      const normalizedPages = normalizeCanvaPages(patch.canvaPages);
      if (!normalizedPages) throw Error('Canva 页码配置需要有效的正整数（样例页、字体表页、图案表页）');
      next.canvaPages = normalizedPages;
    }
  }
  if (next.canvaProject !== current.canvaProject || JSON.stringify(next.canvaPages) !== JSON.stringify(current.canvaPages)) {
    next.canvaNumbers = '';
  }
  if (Object.hasOwn(patch, 'canvaNumbers')) {
    parseChartNumbers(patch.canvaNumbers);
    next.canvaNumbers = patch.canvaNumbers.trim();
    if (next.canvaNumbers && (!next.canvaPages || !next.canvaProject)) throw Error('固定编号前请先选择 Canva 项目并填写三页页码');
  }
  if (Object.hasOwn(patch, 'note')) {
    if (typeof patch.note !== 'string') throw Error('排版说明必须是文本');
    next.note = patch.note.replace(/\r\n/g, '\n').trim().slice(0, 500);
  }
  if (patch.clearEffect) {
    if (next.effectImage) removeExampleImageFile(envId, next.effectImage);
    next.effectImage = null;
  }
  if (patch.clearEngraving) {
    if (next.engravingImage) removeExampleImageFile(envId, next.engravingImage);
    next.engravingImage = null;
  }
  const isEmpty = !next.effectImage && !next.engravingImage && !next.canvaProject && !next.canvaPages && !next.note;
  if (isEmpty) {
    delete examples[key];
    writeListingExamplesManifest(envId, examples);
    return { removed: true, key, config: null, effectDataUrl: null, engravingDataUrl: null };
  }
  next.updatedAt = new Date().toISOString();
  examples[key] = next;
  writeListingExamplesManifest(envId, examples);
  return {
    removed: false,
    key,
    config: next,
    effectDataUrl: readExampleImageDataUrl(envId, next.effectImage),
    engravingDataUrl: readExampleImageDataUrl(envId, next.engravingImage),
  };
}

export async function saveListingExampleImage(envId, { listingId, sku = null, kind = 'effect', filePath, title } = {}) {
  if (!['effect', 'engraving'].includes(kind)) throw Error('范例图片类型必须是 effect 或 engraving');
  if (typeof filePath !== 'string' || !filePath.trim()) throw Error('请选择范例图片文件');
  const ext = path.extname(filePath).toLowerCase();
  if (!EXAMPLE_IMAGE_EXTS.has(ext)) throw Error('仅支持 JPG、PNG、WEBP 格式的图片');
  let stat;
  try { stat = fs.statSync(filePath); } catch { throw Error('找不到所选图片文件'); }
  if (!stat.isFile() || !stat.size) throw Error('所选图片文件无效或为空');
  if (stat.size > MAX_EXAMPLE_IMAGE_BYTES) throw Error('范例图片不能超过 20 MB');

  const id = normalizeListingId(listingId);
  const cleanSku = normalizeExampleSku(sku);
  const key = listingExampleKey(id, cleanSku);
  const normalized = await sharp(filePath)
    .rotate()
    .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 90 })
    .toBuffer();

  const imgDir = examplesImageDir(envId);
  fs.mkdirSync(imgDir, { recursive: true });
  const slug = `${id}${cleanSku ? `-${createHash('sha1').update(cleanSku.toUpperCase()).digest('hex').slice(0, 6)}` : ''}`;
  const filename = `${slug}-${kind}-${randomUUID().slice(0, 8)}.jpg`;
  const target = path.join(imgDir, filename);
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, normalized, { mode: 0o600 });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }

  const examples = readListingExamples(envId);
  const current = examples[key] || {
    key,
    listingId: id,
    sku: cleanSku,
    title: '',
    effectImage: null,
    engravingImage: null,
    canvaProject: null,
    canvaPages: null,
    note: '',
    updatedAt: null,
  };
  const field = kind === 'effect' ? 'effectImage' : 'engravingImage';
  const previousFile = current[field];
  const next = {
    ...current,
    ...(typeof title === 'string' && title.trim() && !current.title ? { title: title.trim().slice(0, 240) } : {}),
    [field]: filename,
    updatedAt: new Date().toISOString(),
  };
  examples[key] = next;
  writeListingExamplesManifest(envId, examples);
  if (previousFile && previousFile !== filename) removeExampleImageFile(envId, previousFile);

  return {
    key,
    config: next,
    effectDataUrl: readExampleImageDataUrl(envId, next.effectImage),
    engravingDataUrl: readExampleImageDataUrl(envId, next.engravingImage),
  };
}
