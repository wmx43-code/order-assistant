// 报关设置的本地持久化：保存在 userData/declare-settings.json。
// 默认值与 app/sku/declare.mjs 的 DEFAULT_DECLARE_SETTINGS 一致；读取时缺失字段补默认值，
// 文件损坏或取值无效时整体回退默认值（不阻止应用启动）。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeDeclareSettings } from '../sku/declare.mjs';

export const DECLARE_SETTINGS_FILE = 'declare-settings.json';

function defaults() {
  return normalizeDeclareSettings({});
}

function writeJson(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readDeclareSettings(file) {
  if (!fs.existsSync(file)) return defaults();
  try {
    return normalizeDeclareSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    console.warn(`报关设置文件无效，已改用默认值：${error.message}`);
    return defaults();
  }
}

// get() 返回当前持久化设置；set(部分字段) 与当前值合并后校验、写盘；reset() 删除文件并恢复默认值。
export function openDeclareSettings(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, DECLARE_SETTINGS_FILE);
  let current = readDeclareSettings(file);
  return {
    file,
    get: () => structuredClone(current),
    set(input) {
      const next = normalizeDeclareSettings(input, current);
      writeJson(file, next);
      current = next;
      return structuredClone(current);
    },
    reset() {
      current = defaults();
      fs.rmSync(file, { force: true });
      return structuredClone(current);
    },
  };
}
