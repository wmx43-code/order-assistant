import { readFile } from 'node:fs/promises';
import { artworkItems } from '../../lib/order-artwork.mjs';
import { loadProductSheet, normalizeLookup, salesNameAliases } from './product-sheet.mjs';
import { crystalNeedsFinish, normalizeCrystalFinish, requestedCrystalFinish } from './crystal-finishes.mjs';
import defaultRulesData from './artwork-category-rules.json' with { type: 'json' };

export const artworkCategories = Object.freeze({ engraving: '雕刻', 'crystal-label': '水晶标' });
export const artworkRulesFilename = 'artwork-category-rules.json';
let userRulesFile;

export function setArtworkRulesFile(file) {
  userRulesFile = file;
}

function validateRulesData(data) {
  const { rules } = data ?? {};
  if (!Array.isArray(rules)) throw Error('rules 必须是数组');
  for (const rule of rules) {
    if (!rule || !Object.hasOwn(artworkCategories, rule.category) ||
        (rule.skuPrefix != null && !/^[\w./+-]{2,}$/u.test(rule.skuPrefix)) ||
        (rule.productKeyword != null && (typeof rule.productKeyword !== 'string' || rule.productKeyword.trim().length < 2)) ||
        (!rule.skuPrefix && !rule.productKeyword) ||
        ['productSku', 'productName'].some(key => rule[key] != null && typeof rule[key] !== 'string')) {
      throw Error('每条规则需有有效的 category，以及 SKU 前缀或产品表关键词');
    }
  }
  return rules;
}

function parseRules(json) {
  return validateRulesData(JSON.parse(json));
}

export async function loadArtworkCatalog() {
  const defaults = validateRulesData(defaultRulesData);
  let overrides = [];
  if (userRulesFile) {
    try { overrides = parseRules(await readFile(userRulesFile, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw Error(`生图类别设置 ${artworkRulesFilename} 无法读取：${error.message}`);
    }
  }
  try { return { sheet: await loadProductSheet(), defaults, overrides }; }
  catch { return { sheet: null, defaults, overrides }; }
}

const skuKey = value => String(value ?? '').trim().toLowerCase();
const matchesSku = (sku, prefix) => sku === prefix || ['-', '_', '/', '.'].some(sep => sku.startsWith(prefix + sep));

function productRows(sheet, item) {
  const skus = [item.sku, item.warehouseSku, item.etsySku].map(skuKey).filter(Boolean);
  const rows = sheet?.rows || [];
  const codes = rows.map(row => ({ row, codes: (row.warehouseCodes || []).map(skuKey) }));
  const exact = codes.filter(entry => entry.codes.some(code => skus.includes(code)));
  if (exact.length) return exact.map(entry => entry.row);
  const prefixes = codes.map(entry => ({ row: entry.row, length: Math.max(0, ...entry.codes
    .filter(code => code.length >= 3 && skus.some(sku => matchesSku(sku, code))).map(code => code.length)) }));
  const longest = Math.max(0, ...prefixes.map(entry => entry.length));
  if (longest) return prefixes.filter(entry => entry.length === longest).map(entry => entry.row);
  const name = normalizeLookup(item.title || '');
  return name ? rows.filter(row => salesNameAliases(row.salesName).some(alias => normalizeLookup(alias) === name)) : [];
}

function matchedRow(sheet, item) {
  const rows = productRows(sheet, item);
  return rows.length === 1 ? rows[0] : undefined;
}

function matchingRules(rules, item, row) {
  const sku = skuKey(item.sku);
  const name = normalizeLookup([row?.salesName, row?.cells?.C].filter(Boolean).join(' '));
  const matches = rules.filter(rule => (!rule.skuPrefix || matchesSku(sku, skuKey(rule.skuPrefix))) &&
    (!rule.productKeyword || name.includes(normalizeLookup(rule.productKeyword))));
  const longest = Math.max(0, ...matches.map(rule => rule.skuPrefix?.length || 0));
  return matches.filter(rule => (rule.skuPrefix?.length || 0) === longest);
}

const engraving = /(?:激光\s*)?(?:雕刻|刻字|镭雕)|\b(?:laser[-\s]+)?engrav(?:e|ed|ing)\b/iu;
const noCustomization = /(?:不(?:需要?|用)?|无需|无)(?:任何)?(?:定制|(?:激光\s*)?(?:雕刻|刻字|镭雕))|\b(?:no|without)\s+(?:laser\s+)?(?:engrav(?:e|ing)|customi[sz]ation|personali[sz]ation)\b/giu;
const processPatterns = [
  ['雕刻', engraving],
  ['水晶标', /水晶标|\bcrystal[\s-]*label\b/iu],
  ['UV 打印', /\buv\s*(?:print(?:ed|ing)?|打印|印刷)|紫外线打印/iu],
  ['喷墨打印', /喷墨\s*(?:打印|印刷)|\binkjet\s*print(?:ed|ing)?\b/iu],
  ['丝网印刷', /丝网?印刷|丝印|\bscreen\s*print(?:ed|ing)?\b/iu],
  ['印刷', /印刷|打印|\bprint(?:ed|ing)?\b/iu],
  ['烫金', /烫金/u],
  ['烫银', /烫银/u],
  ['烫箔', /烫箔|\b(?:foil|hot)\s*stamp(?:ed|ing)?\b/iu],
  ['热转印', /热转印|\bheat\s*transfer\b/iu],
  ['热升华', /热升华|\bsublimation\b/iu],
  ['冷转贴', /冷[转专]贴/iu],
  ['刺绣', /刺绣|\bembroider(?:y|ed)\b/iu],
  ['贴字母', /贴字母/u],
  ['压印', /压印|压纹|\b(?:emboss(?:ed|ing)?|deboss(?:ed|ing)?)\b/iu],
  ['无需定制', noCustomization],
];
const orderProcessLabel = /^(?:(?:订单|定制|个性化|制作|雕刻|刻字)?工艺(?:要求|选项)?|process(?:\s+(?:type|options?))?|(?:customi[sz]ation|personali[sz]ation)\s+(?:method|type|process)|(?:engraving|printing)\s+(?:method|options?))$/iu;
const tableProcessLabel = /^(?:(?:产品|定制|个性化|制作|生产)?工艺|(?:product |production |customi[sz]ation )?process\b)/iu;
const tableProcessNotes = /^(?:产品定制须知|订单信息组成属性|订单信息属性参数|审单下单文件注意事项|预览图\/下单文件格式)/u;
const unclearProcess = /待确认|待定|不确定|未知|未明确|未填写|\b(?:tbd|unknown|unspecified)\b/iu;

function readProcesses(values) {
  let text = values.join('\n').normalize('NFKC').replace(/https?:\/\/\S+/giu, '');
  const negative = text.replace(noCustomization, ' ');
  const names = [];
  if (negative !== text) names.push('无需定制');
  text = negative;
  for (const [name, pattern] of processPatterns) {
    if (name === '无需定制') continue;
    const all = new RegExp(pattern.source, `${pattern.flags}g`);
    const remainder = text.replace(all, ' ');
    if (remainder !== text) names.push(name);
    text = remainder;
  }
  return names;
}

function processOptions(value) {
  return readProcesses([value]).map(name => name === '雕刻' ? 'engraving' : name === '水晶标' ? 'crystal-label' : 'other');
}

function explicitProcesses(values) {
  const names = readProcesses(values);
  return { names, process: names.length === 1 && !values.some(value => unclearProcess.test(value)) ? names[0] : null };
}

export function shipmentProcessReview(packages, etsy, sheet) {
  return artworkItems(packages, etsy, { processOnly: true }).map(({ options, ...item }) => {
    const rows = productRows(sheet, item);
    const row = rows.length === 1 ? rows[0] : null;
    const fields = Object.entries(row?.values || {});
    const dedicated = fields.filter(([label, value]) => tableProcessLabel.test(label.trim()) && value?.trim()).map(([, value]) => value);
    const c = row?.cells?.C || '';
    const notes = fields.filter(([label]) => tableProcessNotes.test(label.trim())).map(([, value]) => value);
    const processValues = dedicated.length ? dedicated : [c];
    const direct = explicitProcesses(processValues);
    const table = direct.names.length || dedicated.length || unclearProcess.test(c) ? direct : explicitProcesses(notes);
    const tableEvidence = !sheet ? '当前产品表读取不到' : !rows.length ? '产品表未找到匹配商品' : !row ? `产品表匹配到 ${rows.length} 行，无法唯一定位` :
      `产品表「${row.salesName || item.sku}」${table.names.length ? `写有${table.names.join('、')}` : '没有明确工艺'}`;
    const orderValues = options.filter(({ key, value }) => orderProcessLabel.test(key) && value).map(({ value }) => value);
    const ads = explicitProcesses(orderValues);
    return {
      sku: item.sku, title: item.title, transactionId: item.transactionId,
      process: orderValues.length ? ads.process : table.process,
      evidence: orderValues.length ? `ADS 工艺填写「${orderValues.join(' / ').replace(/\s+/gu, ' ').slice(0, 160)}」；${tableEvidence}` : tableEvidence,
      conflict: ads.process && table.names.length && (table.names.length > 1 || table.names[0] !== ads.process)
        ? `${tableEvidence}，已按 ADS 订单的${ads.process}处理。` : '',
    };
  });
}

export function artworkProcessQuestion(orders) {
  const lines = [];
  let unknown = false;
  for (const order of orders) {
    for (const [index, item] of (order.artworkProcesses || []).entries()) {
      if (item.process === '雕刻') continue;
      const label = [item.title, item.sku].filter(Boolean).join(' · ');
      const detail = item.process ? `工艺是${item.process}，该单暂停出图，请指示如何处理。` : '工艺待确认，请告诉我用什么工艺。';
      lines.push(`#${order.orderId} 第 ${index + 1} 件${label ? ` ${label}` : ''}（${item.evidence}）。${detail}`);
      unknown ||= !item.process;
    }
  }
  if (unknown) lines.push('可回复「#订单号 第 N 件 用雕刻」或填写实际工艺。只有一件待确认时可直接回复工艺名称。');
  return lines.join('\n');
}

export function artworkProcessReply(orders, text) {
  const pending = orders.flatMap(order => (order.artworkProcesses || []).flatMap((item, index) =>
    !item.process ? [{ order, index }] : []));
  const changes = [];
  for (const line of text.normalize('NFKC').trim().split(/[\r\n;；]+/u).map(part => part.trim()).filter(Boolean)) {
    const closingQuote = { '「': '」', '『': '』', '“': '”', '"': '"' }[line[0]];
    const answer = closingQuote && line.endsWith(closingQuote) ? line.slice(1, -1).trim() : line;
    const match = /^(?:#?(\d{5,30})[\s，,:]+)?(?:第\s*(\d+)\s*件[\s，,:]*)?(?:这(?:一)?(?:件|单)\s*)?(?:(?:定制)?工艺\s*(?:为|是|用|[:：])?\s*)?(?:确认\s*)?(?:就?按|就?用|做|选|是)?\s*(.+?)[。.!！ ]*$/u.exec(answer);
    if (!match) return [];
    const [, orderId, number, value] = match;
    const candidates = pending.filter(({ order, index }) => (!orderId || order.orderId === orderId) && (!number || index + 1 === Number(number)));
    if (candidates.length !== 1 || changes.some(change => change.target === candidates[0])) return [];
    const choice = value.replace(/(?:工艺)?(?:[，,\s]*(?:继续)?出图|吧)?$/u, '').trim();
    const selected = processPatterns.find(([, pattern]) => new RegExp(`^(?:${pattern.source})$`, 'iu').test(choice));
    if (!selected) return [];
    changes.push({ target: candidates[0], process: selected[0] });
  }
  return changes;
}

export function classifyArtwork(item, { sheet, defaults = [], overrides = [] }) {
  let row = matchedRow(sheet, item);
  const custom = matchingRules(overrides, item, row);
  const rules = custom.length ? custom : matchingRules(defaults, item, row);
  if (rules.length === 1 && rules[0].productSku) row = matchedRow(sheet, { sku: rules[0].productSku }) || row;
  const explicit = [...new Set(Object.entries(item.customization?.attributes || {})
    .filter(([label]) => /^(?:工艺|定制工艺|process|customi[sz]ation (?:method|type)|personalization (?:method|type))$/i.test(label))
    .flatMap(([, value]) => processOptions(value)))];
  const values = row?.values || {};
  const table = [...new Set([row?.cells?.C, ...Object.entries(values)
    .filter(([header]) => /^(?:产品定制须知|订单信息组成属性|订单信息属性参数|审单下单文件注意事项|预览图\/下单文件格式|工艺|定制工艺)/u.test(header))
    .map(([, value]) => value)].flatMap(processOptions))];
  const configured = [...new Set(rules.map(rule => rule.category))];
  const options = explicit.length ? explicit.filter(category => (configured.length ? configured : table).includes(category)) : configured.length ? configured : table;
  const category = options.length === 1 && explicit.length <= 1 && Object.hasOwn(artworkCategories, options[0]) ? options[0] : null;
  const reason = category ? (explicit.length ? '订单工艺选项' : configured.length ? '类别规则' : '产品表')
    : !row && !rules.length ? '产品表没有唯一匹配项' : '配置或订单工艺无明确的唯一匹配项';
  return { category, reason, product: row ? { salesName: row.salesName, cells: row.cells, values } : null, productName: rules.length === 1 ? rules[0].productName : undefined };
}

export function classifiedShipmentArtwork(packages, order, catalog) {
  return artworkItems(packages, order, {
    includeCustomization: true,
    classifyItem(item) {
      const { reason, ...match } = classifyArtwork(item, catalog);
      return { ...match, categoryReason: reason };
    },
  });
}

function crystalNeedsFont(item) {
  return item.category === 'crystal-label' && !item.font && item.fontConflict?.length > 1;
}

function pendingArtworkSetup(orders) {
  return orders.flatMap(order => order.items.flatMap((item, index) =>
    !item.category || crystalNeedsFinish(item) || crystalNeedsFont(item) ? [{ order, item, index }] : []));
}

export function artworkSetupMessage(orders) {
  const pending = pendingArtworkSetup(orders);
  if (!pending.length) return '';
  const issuesByOrder = new Map();
  for (const { order, item, index } of pending) {
    const reasons = [];
    if (!item.category) reasons.push(`${item.categoryReason}，工艺待确认`);
    if (crystalNeedsFont(item)) reasons.push(`水晶标字体有冲突（${item.fontConflict.map(font => `F${font}`).join('、')}）`);
    if (crystalNeedsFinish(item)) reasons.push(item.finishConflict?.length
      ? `水晶标字色有冲突（${item.finishConflict.join('、')}）` : '水晶标镀色或字色待确认');
    if (!issuesByOrder.has(order.orderId)) issuesByOrder.set(order.orderId, new Map());
    const issues = issuesByOrder.get(order.orderId);
    const reason = reasons.join('，');
    if (!issues.has(reason)) issues.set(reason, []);
    issues.get(reason).push({ number: index + 1, label: item.sku || item.title });
  }
  const lines = [...issuesByOrder].map(([orderId, issues]) => {
    const details = [...issues].map(([reason, rows]) => {
      const numbers = rows.map(row => row.number).join('、');
      const label = rows.length === 1 && rows[0].label ? ` ${rows[0].label}` : '';
      return `第 ${numbers} 件${label}：${reason}`;
    });
    return `#${orderId} ${details.join('；')}。`;
  });
  const examples = [];
  if (pending.some(({ item }) => !item.category)) examples.push('「#订单号 第 N 件 雕刻」或「#订单号 第 N 件 水晶标 镀金」');
  if (pending.some(({ item }) => crystalNeedsFont(item) && crystalNeedsFinish(item))) examples.push('「#订单号 第 N 件 F7 / 白色」');
  if (pending.some(({ item }) => crystalNeedsFont(item) && !crystalNeedsFinish(item))) examples.push('「#订单号 第 N 件 F7」');
  if (pending.some(({ item }) => crystalNeedsFinish(item) && !crystalNeedsFont(item))) examples.push('「#订单号 第 N 件 镀金」');
  return `${lines.join('\n')}\n\n请逐行回复待确认的选项，例如${examples.join('、')}。只剩一件时，可以省略订单号和件数。`;
}

export function applyArtworkSetupReply(orders, text) {
  const pending = pendingArtworkSetup(orders);
  const changes = new Map();
  for (const line of text.trim().split(/[\r\n；;]+/u).filter(line=>line.trim())) {
    const match = /^(?:(?:#?(\d+)\s+)?第\s*(\d+)\s*件\s*)?(?:确认\s*)?([^。！!？?]+)[。！! ]*$/u.exec(line.trim());
    if (!match) return false;
    const [, orderId, index, raw] = match;
    const candidates = index ? pending.filter(entry => (!orderId || entry.order.orderId === orderId) && entry.index + 1 === Number(index)) : pending;
    if (candidates.length !== 1 || changes.has(candidates[0].item)) return false;
    const { item } = candidates[0];
    const [, label = '', selection = ''] = /^(雕刻(?:类)?|水晶标)?\s*(.*?)$/u.exec(raw.trim()) || [];
    const category = label === '水晶标' ? 'crystal-label' : label ? 'engraving' : item.category;
    if (!category || (item.category && item.category !== category)) return false;
    const fontChoice = /^(?:字体\s*)?f\s*([1-9]\d*)(?:\s*[/／]\s*(.+))?$/iu.exec(selection);
    const font = fontChoice ? Number(fontChoice[1]) : null;
    if (fontChoice && (!crystalNeedsFont(item) || !Number.isSafeInteger(font))) return false;
    const finishChoice = fontChoice ? fontChoice[2] || '' : selection;
    const crystalFinish = finishChoice ? normalizeCrystalFinish(finishChoice) : item.category ? item.crystalFinish : requestedCrystalFinish(item);
    if (finishChoice && (category !== 'crystal-label' || !crystalFinish || item.crystalFinish)) return false;
    changes.set(item, {
      category,
      ...(category === 'crystal-label' ? { crystalFinish } : {}),
      ...(font ? { font } : {}),
      categoryReason: item.categoryReason && item.category ? item.categoryReason : '人工确认',
    });
  }
  for (const [item, change] of changes) Object.assign(item, change);
  return changes.size > 0;
}
