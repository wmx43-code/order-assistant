import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { defaultCacheDir } from './cache.mjs';

function settingsFile(envId) {
  if (typeof envId !== 'string' || !envId.trim() || envId !== envId.trim()) throw Error('需要有效的店铺 envId');
  // envId 由 ADS 提供，以哈希作为文件名也能区分 Windows 下仅大小写不同的 ID。
  const key = createHash('sha256').update(envId).digest('hex');
  return path.join(defaultCacheDir(), 'settings', `${key}.json`);
}

function projectName(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw Error('Canva 项目名称必须是文本');
  return value.trim() || null;
}

export const numberedEngravingRule = '编号列表 1.X 表示字体 Font X；2.Y 表示图案 Design Y；3. 后面是刻字文字';
const defaultEngravingSemantics = `${numberedEngravingRule}\nF数字=字体，D数字=图案`;

function engravingRules(value) {
  if (typeof value !== 'string') throw Error('刻字语义配置必须是文本');
  return value.replace(/\r\n/g, '\n').trim();
}

export function readShopSettings(envId) {
  const file = settingsFile(envId);
  const defaults = { canvaProject: null, engravingSemantics: '' };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      canvaProject: Object.hasOwn(saved, 'canvaProject') ? projectName(saved.canvaProject) : defaults.canvaProject,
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
  if (!Object.hasOwn(patch, 'canvaProject') && !Object.hasOwn(patch, 'engravingSemantics')) return settings;
  if (Object.hasOwn(patch, 'canvaProject')) settings.canvaProject = projectName(patch.canvaProject);
  if (Object.hasOwn(patch, 'engravingSemantics')) settings.engravingSemantics = engravingRules(patch.engravingSemantics);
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
