// 报关计算按收件国家选择美国、欧盟或其他国家的整单金额与重量。
// 物品总数量按订单行数量累加（12pcs×1 记 1 件，不按实物件数）。
// 默认单件金额向上取到 0.1 USD，重量向上取到整克；申报行按仓库 SKU 分行。
import { normalizeText, positiveInteger } from './text.mjs';
import { parsePieceInfo } from './sku-match.mjs';

const US_COUNTRY_KEYS = new Set(['us', 'usa', 'united states', 'united states of america', 'america', '美国', '美國']);

// 欧盟 27 个成员国的 ISO 3166-1 双字母、三字母代码。
const EU_COUNTRY_CODES = [
  ['AT', 'AUT'], ['BE', 'BEL'], ['BG', 'BGR'], ['HR', 'HRV'], ['CY', 'CYP'], ['CZ', 'CZE'],
  ['DK', 'DNK'], ['EE', 'EST'], ['FI', 'FIN'], ['FR', 'FRA'], ['DE', 'DEU'], ['GR', 'GRC'],
  ['HU', 'HUN'], ['IE', 'IRL'], ['IT', 'ITA'], ['LV', 'LVA'], ['LT', 'LTU'], ['LU', 'LUX'],
  ['MT', 'MLT'], ['NL', 'NLD'], ['PL', 'POL'], ['PT', 'PRT'], ['RO', 'ROU'], ['SK', 'SVK'],
  ['SI', 'SVN'], ['ES', 'ESP'], ['SE', 'SWE'],
];
const countryNames = ['en', 'zh-Hans', 'zh-Hant'].map(locale => new Intl.DisplayNames(locale, { type: 'region' }));
const euNameAliases = {
  CZ: ['Czech Republic', '捷克共和国', '捷克共和國'],
  GR: ['EL'], // 欧盟系统使用的希腊代码。
  NL: ['Holland'],
};
const EU_COUNTRY_KEYS = new Set(EU_COUNTRY_CODES.flatMap(([iso2, iso3]) => {
  const names = [...countryNames.map(display => display.of(iso2)), ...(euNameAliases[iso2] ?? [])];
  return [iso2, iso3, ...names, ...names.flatMap(name => [`${name} (${iso2})`, `${iso2} - ${name}`])];
}).map(normalizeCountryKey));

function normalizeCountryKey(value) {
  return normalizeText(value).replace(/[.。]/g, '').replace(/\s*([()-])\s*/g, '$1').trim();
}

function countryValue(country) {
  if (!country || typeof country !== 'object') return country;
  return [country.code, country.countryCode, country.iso, country.iso2, country.name, country.countryName]
    .find(value => normalizeText(value));
}

export const DEFAULT_DECLARE_SETTINGS = Object.freeze({
  us: Object.freeze({ valueUsd: 1, weightG: 20 }),
  eu: Object.freeze({ valueUsd: 1.5, weightG: 20 }),
  other: Object.freeze({ valueUsd: 1.5, weightG: 20 }),
  valueStepUsd: 0.1,
  weightStepG: 1,
});

function positiveNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(`${label}必须是正数`);
  return value;
}

function regionSettings(input, base, key, label) {
  const raw = input[key] === undefined ? base : input[key];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}必须是对象`);
  const valueUsd = raw.valueUsd === undefined ? base.valueUsd : raw.valueUsd;
  const weightG = raw.weightG === undefined ? base.weightG : raw.weightG;
  return {
    valueUsd: positiveNumber(valueUsd, `${label}金额`),
    weightG: positiveNumber(weightG, `${label}重量`),
  };
}

// 旧设置缺少 eu 时沿用原 other。已有设置上的部分编辑以当前欧盟组为底。
export function normalizeDeclareSettings(input, base) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('报关设置必须是对象');
  const defaults = base ?? DEFAULT_DECLARE_SETTINGS;
  const other = regionSettings(input, defaults.other, 'other', '其他国家');
  const euBase = base?.eu ?? (input.eu === undefined ? other : DEFAULT_DECLARE_SETTINGS.eu);
  return {
    us: regionSettings(input, defaults.us, 'us', '美国'),
    eu: regionSettings(input, euBase, 'eu', '欧盟'),
    other,
    valueStepUsd: positiveNumber(
      input.valueStepUsd === undefined ? defaults.valueStepUsd : input.valueStepUsd,
      '金额步长',
    ),
    weightStepG: positiveNumber(
      input.weightStepG === undefined ? defaults.weightStepG : input.weightStepG,
      '重量步长',
    ),
  };
}

function copyDeclareSettings({ us, eu, other, valueStepUsd, weightStepG }) {
  return { us: { ...us }, eu: { ...eu }, other: { ...other }, valueStepUsd, weightStepG };
}

// 当前生效设置：主进程启动时从设置文件加载，保存设置后更新；审核流程调用 declareFor 时默认使用它。
let activeDeclareSettings = copyDeclareSettings(DEFAULT_DECLARE_SETTINGS);

export function getDeclareSettings() {
  return copyDeclareSettings(activeDeclareSettings);
}

export function setDeclareSettings(input) {
  activeDeclareSettings = input == null
    ? copyDeclareSettings(DEFAULT_DECLARE_SETTINGS)
    : normalizeDeclareSettings(input);
  return getDeclareSettings();
}

// 向上取到 step 的整数倍（例如金额 0.1 USD、重量 1 g），并消除浮点噪声。
function ceilToStep(value, step) {
  const units = Math.max(1, Math.ceil(value / step - 1e-9));
  return Math.round(units * step * 1e6) / 1e6;
}

export function countryRegion(country) {
  const normalized = normalizeCountryKey(countryValue(country));
  if (!normalized) throw new Error('declareFor 缺少收件国家（country）');
  if (US_COUNTRY_KEYS.has(normalized)) return 'us';
  if (/\bunited states\b/.test(normalized) || /\busa\b/.test(normalized)) return 'us';
  if (EU_COUNTRY_KEYS.has(normalized)) return 'eu';
  return 'international';
}

function normalizeLines(lines) {
  if (!Array.isArray(lines) || !lines.length) {
    throw new Error('declareFor 需要至少一个订单行（lines）');
  }
  return lines.map((line, index) => {
    const quantity = positiveInteger(line?.quantity);
    if (!quantity) throw new Error(`declareFor 第 ${index + 1} 行的 quantity 必须是正整数`);

    const rawPicks = Array.isArray(line?.picks)
      ? line.picks
      : Array.isArray(line?.pairedSkus)
        ? line.pairedSkus
        : line?.sku
          ? [{ sku: line.sku, quantity: 1 }]
          : [];

    const picks = [];
    for (const raw of rawPicks) {
      if (!raw) continue;
      if (typeof raw === 'string') {
        const sku = raw.trim();
        if (sku) picks.push({ sku, quantity: 1 });
        continue;
      }
      const sku = String(raw.sku ?? raw.code ?? '').trim();
      if (!sku) continue;
      const pickQuantity = positiveInteger(raw.quantity ?? raw.qty ?? raw.count ?? 1);
      if (!pickQuantity) throw new Error(`declareFor 第 ${index + 1} 行 SKU ${sku} 的数量必须是正整数`);
      picks.push({ sku, quantity: pickQuantity, pieces: positiveInteger(raw.pieces) });
    }

    return {
      lineId: line?.lineId ?? line?.id ?? null,
      quantity,
      picks,
    };
  });
}

// 最大余数法：把该行的申报件数按比例分下去，分到 0 的由调用方决定怎么显示。
// 权重由 declareFor 算成「该 SKU 贡献的实物件数」= 库存组数 × 每组件数。
export function allocateQuantities(total, weights) {
  if (!Array.isArray(weights) || !weights.length) return [];
  const safe = weights.map(weight => positiveInteger(weight) ?? 0);
  const sum = safe.reduce((value, weight) => value + weight, 0);
  if (!sum) return safe.map(() => 0);

  const exact = safe.map(weight => (total * weight) / sum);
  const result = exact.map(value => Math.floor(value));
  const remainder = total - result.reduce((value, count) => value + count, 0);
  const order = exact
    .map((value, index) => ({
      index,
      fraction: value - Math.floor(value),
      weight: safe[index],
    }))
    .sort((a, b) => b.fraction - a.fraction || b.weight - a.weight || a.index - b.index);
  for (let index = 0; index < remainder; index++) result[order[index].index] += 1;
  return result;
}

export function declareFor({ country, lines, settings } = {}) {
  const config = settings === undefined ? activeDeclareSettings : normalizeDeclareSettings(settings);
  const region = countryRegion(country);
  const normalized = normalizeLines(lines);
  const totalQuantity = normalized.reduce((sum, line) => sum + line.quantity, 0);
  const group = config[region === 'international' ? 'other' : region];
  const unitValueUsd = ceilToStep(group.valueUsd / totalQuantity, config.valueStepUsd);
  const unitWeightG = ceilToStep(group.weightG / totalQuantity, config.weightStepG);
  const valueUsd = quantity => Math.round(unitValueUsd * quantity * 1e6) / 1e6;
  const weightG = quantity => Math.round(unitWeightG * quantity * 1e6) / 1e6;

  const rows = [];
  const unallocated = [];
  const warnings = [];

  for (const line of normalized) {
    const label = line.lineId ?? '未命名行';
    if (!line.picks.length) {
      warnings.push(`${label} 没有配对仓库 SKU，按订单行数量直接申报`);
      rows.push({
        lineId: line.lineId,
        sku: null,
        quantity: line.quantity,
        unitValueUsd,
        unitWeightG,
        valueUsd: valueUsd(line.quantity),
        weightG: weightG(line.quantity),
      });
      continue;
    }

    // 一个订单行用多个 SKU 凑数时，按每个 SKU 实际贡献的实物件数分摊申报件数。
    const piecesPerPick = line.picks.map(pick => pick.pieces ?? parsePieceInfo(pick.sku).pieces);
    const allocations = allocateQuantities(
      line.quantity,
      line.picks.map((pick, index) => pick.quantity * piecesPerPick[index]),
    );
    line.picks.forEach((pick, index) => {
      const allocated = allocations[index] ?? 0;
      if (!allocated) {
        unallocated.push({
          lineId: line.lineId,
          sku: pick.sku,
          quantity: pick.quantity,
          reason: `该行 ${line.quantity} 件申报已分给其他 SKU`,
        });
        return;
      }
      const pieces = piecesPerPick[index];
      rows.push({
        lineId: line.lineId,
        sku: pick.sku,
        quantity: allocated,
        packs: pick.quantity,
        piecesPerPack: pieces,
        unitValueUsd,
        unitWeightG,
        valueUsd: valueUsd(allocated),
        weightG: weightG(allocated),
      });
    });
  }

  return {
    country: countryValue(country),
    region,
    totalValueUsd: group.valueUsd,
    totalWeightG: group.weightG,
    totalQuantity,
    unitValueUsd,
    unitWeightG,
    settings: copyDeclareSettings(config),
    rows,
    unallocated,
    warnings,
  };
}
