// 物流设置的本地持久化：userData/logistics-settings.json。
// 规则按收件国家两位代码对应店小秘物流方式全名。没保存过不创建文件；
// 文件损坏或取值无效时整体回退为空规则（不阻止应用启动）。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const LOGISTICS_SETTINGS_FILE = 'logistics-settings.json';
export const DEFAULT_LOGISTICS_METHOD = '燕文（新系统）-燕文专线追踪-普货';
const MAX_RULES = 80;
const MAX_METHOD = 200;

function defaults() {
  return { defaultMethod: DEFAULT_LOGISTICS_METHOD, defaultAuthId: '', rules: [] };
}

function cleanAuthId(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (!/^[1-9]\d*$/.test(text)) throw Error('物流方式标识无效');
  return text;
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

export function normalizeLogisticsSettings(input, current = defaults()) {
  if (input == null || typeof input !== 'object' || Array.isArray(input)) throw Error('物流设置必须是对象');
  const base = current && typeof current === 'object' ? current : defaults();
  const defaultMethod = String(Object.hasOwn(input, 'defaultMethod') ? input.defaultMethod : base.defaultMethod ?? '').trim();
  if (!defaultMethod) throw Error('默认物流方式不能为空');
  if (defaultMethod.length > MAX_METHOD) throw Error('物流方式名称过长');
  const defaultAuthId = cleanAuthId(Object.hasOwn(input, 'defaultAuthId') ? input.defaultAuthId : base.defaultAuthId);
  const source = Object.hasOwn(input, 'rules') ? input.rules : base.rules;
  if (!Array.isArray(source)) throw Error('物流规则必须是列表');
  if (source.length > MAX_RULES) throw Error(`物流规则不能超过 ${MAX_RULES} 条`);
  const rules = [];
  const seen = new Set();
  for (const row of source) {
    if (row == null || typeof row !== 'object' || Array.isArray(row)) throw Error('物流规则必须是对象');
    const country = String(row.country ?? '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) throw Error('国家必须是两位代码');
    if (seen.has(country)) throw Error(`${country} 的物流方式重复`);
    seen.add(country);
    const method = String(row.method ?? '').trim();
    if (!method) throw Error('物流方式不能为空');
    if (method.length > MAX_METHOD) throw Error('物流方式名称过长');
    const authId = cleanAuthId(row.authId);
    rules.push(authId ? { country, method, authId } : { country, method });
  }
  return { defaultMethod, defaultAuthId, rules };
}

function readLogisticsSettings(file) {
  if (!fs.existsSync(file)) return defaults();
  try {
    return normalizeLogisticsSettings(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch (error) {
    console.warn(`物流设置文件无效，已改用默认值：${error.message}`);
    return defaults();
  }
}

let active = defaults();

function remember(value) {
  active = structuredClone(value);
  return structuredClone(active);
}

export function getActiveLogisticsSettings() {
  return structuredClone(active);
}

export function setActiveLogisticsSettings(value) {
  return remember(value == null ? defaults() : normalizeLogisticsSettings(value));
}

// get() 返回当前持久化设置；set(部分字段) 与当前值合并后校验、写盘；reset() 删除文件并恢复空规则。
// 打开、保存和恢复都会更新申请运单号时读到的那份设置。
export function openLogisticsSettings(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, LOGISTICS_SETTINGS_FILE);
  let current = readLogisticsSettings(file);
  remember(current);
  return {
    file,
    get: () => structuredClone(current),
    set(input) {
      const next = normalizeLogisticsSettings(input, current);
      writeJson(file, next);
      current = next;
      return remember(current);
    },
    reset() {
      current = defaults();
      fs.rmSync(file, { force: true });
      return remember(current);
    },
  };
}

function stableId(value, label) {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw Error(label);
    return String(value);
  }
  const text = String(value ?? '').trim();
  if (!/^[1-9]\d*$/.test(text)) throw Error(label);
  return text;
}

function idText(value) {
  try {
    return stableId(value, '');
  } catch {
    return '';
  }
}

export function packageKey(pkg) {
  const raw = pkg?.idStr != null && String(pkg.idStr).trim() !== '' ? pkg.idStr : pkg?.id;
  return stableId(raw, '包裹标识缺失或失去精度');
}

export function packageCountry(pkg) {
  const raw = pkg?.dxmPackageAddr?.country || pkg?.addr?.countryCode || '';
  const country = String(raw).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) throw Error('无法识别收件国家');
  return country;
}

function providerId(row) {
  const raw = row?.idStr != null && String(row.idStr).trim() !== '' ? row.idStr : row?.id;
  return idText(raw);
}

function providerRows(data) {
  let list = data;
  if (data && !Array.isArray(data) && typeof data === 'object') list = data.list || data.apAuthList;
  if (!Array.isArray(list)) throw Error('店小秘没有返回物流方式列表');
  return list.map(row => ({
    row,
    providerName: String(row?.providerName ?? '').trim(),
    displayName: String(row?.displayName ?? '').trim(),
  }));
}

export function matchProvider(data, method, authId = '') {
  const want = String(method ?? '').trim();
  const rows = providerRows(data);
  const savedId = cleanAuthId(authId);
  if (savedId) {
    const byId = rows.filter(row => providerId(row.row) === savedId);
    if (byId.length === 1) {
      return matchedProvider(savedId, byId[0]);
    }
  }
  const hits = rows.filter(row => row.providerName === want || row.displayName === want);
  const available = [];
  for (const row of rows) {
    for (const name of [row.providerName, row.displayName]) {
      if (name && !available.includes(name)) available.push(name);
    }
  }
  const shown = available.length ? `可选：${available.slice(0, 8).join('、')}` : '店小秘没有可选物流方式';
  if (hits.length !== 1) {
    throw Error(hits.length
      ? `物流方式「${want}」匹配到多个，已停止申请运单号。${shown}`
      : `物流方式「${want}」在店小秘中不存在，已停止申请运单号。${shown}`);
  }
  const chosen = hits[0];
  const rawId = chosen.row?.idStr != null && String(chosen.row.idStr).trim() !== '' ? chosen.row.idStr : chosen.row?.id;
  return matchedProvider(stableId(rawId, '物流方式标识缺失或失去精度'), chosen);
}

function matchedProvider(authId, { row, providerName, displayName }) {
  return { authId, providerName, displayName, agentName: String(row?.agentName ?? '').trim() };
}

function packageLogistics(data, { packageId, orderId }) {
  const pkg = data?.parentOrder ?? data;
  if (!pkg || typeof pkg !== 'object' || !Object.hasOwn(pkg, 'agentProviderName')) {
    throw Error('店小秘没有返回包裹物流信息');
  }
  if (packageKey(pkg) !== packageId || (orderId && String(pkg.orderId) !== orderId)) {
    throw Error('店小秘返回的物流详情与当前包裹不一致');
  }
  if (pkg.orderState !== 'approved') throw Error('店小秘包裹已离开待处理状态');
  return {
    authId: idText(pkg.authIdStr || pkg.authId),
    name: String(pkg.agentProviderName ?? '').trim(),
  };
}

function sameLogistics(current, provider) {
  if (current.authId !== provider.authId || !current.name) return false;
  const names = [provider.providerName, provider.displayName].filter(Boolean);
  if (provider.agentName) {
    // The detail endpoint may prepend the carrier, with ASCII or full-width parentheses.
    names.push(...names.map(name => `${provider.agentName}-${name}`));
  }
  const normalize = name => name.replaceAll('（', '(').replaceAll('）', ')');
  return names.some(name => normalize(name) === normalize(current.name));
}

// request(operation, fields): providers 查可选物流，read 读包裹，set 仅在非 dryRun 且需要变更时调用。
// set 使用 saveType 0，只改物流方式，不代替随后的申请运单号。
export async function applyCountryLogistics({ packages, settings, dryRun = false, request, signal }) {
  const normalized = normalizeLogisticsSettings(settings || {});
  const rules = new Map(normalized.rules.map(rule => [rule.country, rule]));
  const writes = [];
  const rows = [];
  for (const pkg of packages || []) {
    signal?.throwIfAborted();
    const packageId = packageKey(pkg);
    const orderId = String(pkg?.orderId ?? '');
    const country = packageCountry(pkg);
    const rule = rules.get(country);
    const method = rule?.method || normalized.defaultMethod;
    if (!method) throw Error(`未设置 ${country} 的物流方式，已停止申请运单号`);
    const matched = matchProvider(await request('providers', {
      packageId,
      orderState: 'approved',
      platform: String(pkg?.platform || 'etsy'),
      isSort: '0',
    }), method, rule?.authId || (!rule ? normalized.defaultAuthId : ''));
    const target = matched.providerName || matched.displayName;
    const identity = { packageId, orderId };
    const read = async () => packageLogistics(await request('read', identity), identity);
    const current = await read();
    const previous = current.name;
    const already = sameLogistics(current, matched);
    let readback = previous;
    let changed = false;
    if (!already && !dryRun) {
      const fields = { packageIds: packageId, authId: matched.authId, orderState: 'approved', saveType: '0', isAll: '0' };
      signal?.throwIfAborted();
      try {
        await request('set', fields);
      } catch (error) {
        signal?.throwIfAborted();
        throw Error(`包裹 ${packageId} 保存物流失败：${error.message}`, { cause: error });
      }
      writes.push(fields);
      const again = await read();
      readback = again.name;
      if (!sameLogistics(again, matched)) {
        throw Error(`包裹 ${packageId} 物流方式回读不一致：期望「${target}」，店小秘为「${readback || '空'}」（渠道标识 ${again.authId || '空'}，期望 ${matched.authId}）`);
      }
      changed = true;
    }
    rows.push({
      packageId,
      orderId,
      country,
      method: target,
      authId: matched.authId,
      previous,
      readback,
      changed,
      planned: !already && !!dryRun,
    });
  }
  return { dryRun: !!dryRun, writes, planned: rows.some(row => row.planned), packages: rows };
}

export function describeLogistics(packages, settings) {
  const normalized = normalizeLogisticsSettings(settings || {});
  const rules = new Map(normalized.rules.map(rule => [rule.country, rule.method]));
  return (packages || []).map(pkg => {
    const country = packageCountry(pkg);
    return `${country} ${rules.get(country) || normalized.defaultMethod}`;
  }).join('；');
}

export function logisticsSummary(result) {
  return (result?.packages || []).map(row => {
    if (row.planned) return `${row.country} 将设为「${row.method}」（演练：未写入，当前为「${row.previous || '空'}」）`;
    if (row.changed) return `${row.country} 已保存，回读为「${row.readback}」`;
    return `${row.country} 「${row.readback}」（店小秘回读一致）`;
  }).join('；');
}
