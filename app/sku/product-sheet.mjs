// 产品万能理解表（xlsx）只读解析。
// 只读 xlsx 里必要的 XML 条目（workbook / sharedStrings / Sheet1），图片等媒体一律不读。
// 来源顺序：设置里导入的文件 > 环境变量 ORDER_PRODUCT_SHEET_PATH；都没有时返回 missing 占位表，审核流程不报错。
// 解析结果按「路径 + mtime + 大小」缓存；文件更新后自动重新解析。
import { statSync } from 'node:fs';
import { readZipEntries } from './zip-reader.mjs';
import { compactKey, normalizeLookup, significantTokens } from './text.mjs';

export const DEFAULT_PRODUCT_SHEET_PATH = '';

const SHEET_CACHE = new Map();

// 主进程启动/导入成功后把 userData 里已导入的产品表设为当前来源；null 表示没导入过。
let activeSheetPath = null;

export function setProductSheetPath(filePath) {
  const value = String(filePath ?? '').trim();
  activeSheetPath = value || null;
  return activeSheetPath;
}

export function getProductSheetPath() {
  return activeSheetPath;
}

// 当前实际会读取的产品表来源：imported（设置里导入的）> default（环境变量或内置默认路径）> none。
export function resolveProductSheetSource() {
  const fallback = String(process.env.ORDER_PRODUCT_SHEET_PATH || DEFAULT_PRODUCT_SHEET_PATH).trim();
  for (const [source, filePath] of [['imported', activeSheetPath], ['default', fallback]]) {
    if (!filePath) continue;
    try {
      if (statSync(filePath).isFile()) return { source, path: filePath };
    } catch {
      // 文件不存在或不可读：继续看下一个来源。
    }
  }
  return { source: 'none', path: null };
}

// 没有任何产品表时的占位 sheet：查不了表，但审核流程照常跑，相关行按 uncertain 处理。
export function missingProductSheet() {
  return {
    missing: true,
    path: null,
    mtimeMs: null,
    size: 0,
    sheetName: null,
    sheetPath: null,
    dimension: null,
    headers: [],
    columns: null,
    rows: [],
    dataRowCount: 0,
    sharedStringCount: 0,
    bySalesName: new Map(),
    parsedAt: new Date().toISOString(),
  };
}

export { normalizeLookup };

// 解析 XML 文本与 Excel 的 _xNNNN_ 转义。
export function decodeXmlText(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&')
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function columnIndex(ref) {
  const letters = /^[A-Z]+/i.exec(String(ref || ''))?.[0];
  if (!letters) return -1;
  let index = 0;
  for (const ch of letters.toUpperCase()) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function columnLetter(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

// sharedStrings.xml：一个 <si> 里可能有多段 <t>（富文本），拼起来。
export function parseSharedStrings(xml) {
  const strings = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let match;
  while ((match = siRe.exec(String(xml || '')))) {
    let value = '';
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let textMatch;
    while ((textMatch = tRe.exec(match[1]))) value += decodeXmlText(textMatch[1]);
    strings.push(value);
  }
  return strings;
}

function parseCell(attrs, inner, sharedStrings) {
  const ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1] || '';
  const type = /\bt="([^"]+)"/i.exec(attrs)?.[1] || '';
  let value = '';
  if (type === 'inlineStr') {
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let textMatch;
    while ((textMatch = tRe.exec(inner))) value += decodeXmlText(textMatch[1]);
  } else {
    const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/i.exec(inner)?.[1];
    if (raw !== undefined) {
      if (type === 's') value = sharedStrings[Number(raw)] ?? '';
      else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
      else value = decodeXmlText(raw);
    }
  }
  return { ref, column: columnIndex(ref), value };
}

// 解析 Sheet1 的工作表 XML：返回 [{ rowNumber, cells: { A: '...', B: '...' } }]。
export function parseWorksheetRows(xml, sharedStrings) {
  const rows = [];
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(String(xml || '')))) {
    const rowNumber = Number(/\br="(\d+)"/i.exec(rowMatch[1])?.[1] || rows.length + 1);
    const cells = {};
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowMatch[2]))) {
      const parsed = parseCell(cellMatch[1], cellMatch[2] || '', sharedStrings);
      if (parsed.column >= 0 && parsed.value !== '') {
        cells[columnLetter(parsed.column)] = parsed.value;
      }
    }
    rows.push({ rowNumber, cells });
  }
  return rows;
}

function resolveTarget(target) {
  const clean = String(target || '').replace(/\\/g, '/');
  if (clean.startsWith('/')) return clean.slice(1);
  if (clean.startsWith('xl/')) return clean;
  return `xl/${clean}`;
}

// 读 workbook.xml + rels，找到第一个工作表的实际 XML 路径和名字。
function locateFirstSheet(workbookXml, relsXml) {
  const sheetMatch = /<sheet\b([^>]*)\/?>/.exec(String(workbookXml || ''));
  if (!sheetMatch) return { name: 'Sheet1', path: 'xl/worksheets/sheet1.xml' };
  const attrs = sheetMatch[1];
  const name = decodeXmlText(/\bname="([^"]*)"/.exec(attrs)?.[1] || 'Sheet1');
  const relId = /\br:id="([^"]+)"/i.exec(attrs)?.[1];
  let path = 'xl/worksheets/sheet1.xml';
  if (relId && relsXml) {
    const relRe = /<Relationship\b([^>]*)\/?>/g;
    let relMatch;
    while ((relMatch = relRe.exec(relsXml))) {
      const relAttrs = relMatch[1];
      if (/\bId="([^"]+)"/i.exec(relAttrs)?.[1] === relId) {
        const target = /\bTarget="([^"]+)"/i.exec(relAttrs)?.[1];
        if (target) path = resolveTarget(target);
        break;
      }
    }
  }
  return { name, path };
}

function headerTitle(cells, index) {
  return cells[columnLetter(index)] ?? '';
}

function buildSheet({ path, stat, workbookXml, relsXml, sharedStringsXml, worksheetXml }) {
  const sheetInfo = locateFirstSheet(workbookXml, relsXml);
  const sharedStrings = parseSharedStrings(sharedStringsXml);
  const rawRows = parseWorksheetRows(worksheetXml, sharedStrings);
  const headerRow = rawRows.find(row => row.rowNumber === 1) || rawRows[0] || { cells: {} };

  const maxHeaderIndex = Object.keys(headerRow.cells).reduce((max, letter) => Math.max(max, columnIndex(letter)), 3);
  const headers = [];
  for (let index = 0; index <= maxHeaderIndex; index++) {
    const column = columnLetter(index);
    headers.push({ column, index, title: headerRow.cells[column] ?? '' });
  }

  // B 列销售产品名、D 列仓库 SKU 是用户确认过的位置；表头文字可作为更稳的兜底。
  let salesNameIndex = 1;
  let warehouseSkuIndex = 3;
  for (const header of headers) {
    if (/销售产品名|sales\s*name/i.test(header.title)) salesNameIndex = header.index;
    if (/仓库\s*SKU|warehouse\s*sku/i.test(header.title)) warehouseSkuIndex = header.index;
  }

  const dataRows = rawRows
    .filter(row => row.rowNumber > 1)
    .map(row => {
      const values = {};
      for (const header of headers) {
        const value = row.cells[header.column];
        if (value !== undefined && value !== '') values[header.title || header.column] = value;
      }
      const salesName = row.cells[columnLetter(salesNameIndex)] ?? '';
      const warehouseSku = row.cells[columnLetter(warehouseSkuIndex)] ?? '';
      return {
        rowNumber: row.rowNumber,
        cells: row.cells,
        values,
        salesName,
        warehouseSku,
        warehouseCodes: warehouseSkuCodes(warehouseSku),
      };
    });

  // 一行可能写了好几个别名（换行、斜杠、顿号），每个别名都能查到这一行。
  const bySalesName = new Map();
  for (const row of dataRows) {
    const keys = new Set([
      normalizeLookup(row.salesName),
      ...salesNameAliases(row.salesName).map(normalizeLookup),
    ]);
    for (const key of keys) {
      if (!key) continue;
      if (!bySalesName.has(key)) bySalesName.set(key, []);
      const list = bySalesName.get(key);
      if (!list.includes(row)) list.push(row);
    }
  }

  const dimension = /<dimension\b[^>]*\bref="([^"]*)"/i.exec(worksheetXml)?.[1] || null;
  return {
    path,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    sheetName: sheetInfo.name,
    sheetPath: sheetInfo.path,
    dimension,
    headers,
    columns: {
      salesName: columnLetter(salesNameIndex),
      warehouseSku: columnLetter(warehouseSkuIndex),
    },
    rows: dataRows,
    dataRowCount: dataRows.length,
    sharedStringCount: sharedStrings.length,
    bySalesName,
    parsedAt: new Date().toISOString(),
  };
}

// \u9500\u552e\u4ea7\u54c1\u540d\u5355\u5143\u683c\u91cc\u7684\u522b\u540d\uff1a\u6362\u884c\u3001\u659c\u6760\u3001\u987f\u53f7\u5206\u9694\u7684\u6bcf\u4e00\u6bb5\u90fd\u7b97\u3002
export function salesNameAliases(text) {
  const aliases = [];
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    aliases.push(line);
    if (/[/\u3001]/.test(line)) {
      for (const part of line.split(/[/\u3001]/)) {
        const value = part.trim();
        if (value) aliases.push(value);
      }
    }
  }
  return [...new Set(aliases)];
}

const SKU_TOKEN_RE = /[A-Za-z0-9][A-Za-z0-9._/+-]*/g;

// \u4ed3\u5e93 SKU \u5355\u5143\u683c\u5e38\u5e26\u4e2d\u6587\u8bf4\u660e\u3001\u6362\u884c\u6216\u53d8\u4f53\u5217\u8868\u3002\u8fd9\u91cc\u5c3d\u91cf\u53d6\u51fa\u53ef\u641c\u7d22\u7684 SKU \u7247\u6bb5\uff1a
// CT-J-12(cuttingboard-\u6989\u6728-12inch) -> CT-J-12
// \u94ed\u8c61  MX-STC550(\u5382\u5bb6-Spare Tire Cover-\u514b\u91cd) -> MX-STC550
// TKMK1002-3\uff0c5\uff0c6 -> TKMK1002-3\u3001TKMK1002
export function warehouseSkuCodes(text) {
  const codes = [];
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    const cleaned = line.replace(/^[\u00b7\u2022*+\-\s]+/, '');
    // \u62ec\u53f7\u91cc\u901a\u5e38\u662f\u4e2d\u6587\u8bf4\u660e\uff08\u5982 12inch \u5c3a\u5bf8\uff09\uff0c\u4f18\u5148\u53ea\u770b\u62ec\u53f7\u524d\u7684\u90e8\u5206\u3002
    const head = cleaned.split(/[\uff08(]/)[0].trim();
    const tokens = (head || cleaned).match(SKU_TOKEN_RE) || [];
    for (const token of tokens) {
      if (token.length < 3) continue;
      // SKU 片段一般带数字或连续大写字母；过滤掉 Spare/Tire/Cover 这类英文单词。
      if (!/\d/.test(token) && !/[A-Z]{2,}/.test(token)) continue;
      if (/^sku$/i.test(token)) continue;
      codes.push(token);
      const parts = token.split(/[-_/]/).filter(Boolean);
      if (parts.length >= 2) {
        let segments = parts.slice(0, -1);
        while (segments.length >= 1) {
          const prefix = segments.join('-');
          if (prefix.length >= 3) codes.push(prefix);
          if (segments.length === 1) break;
          segments = segments.slice(0, -1);
        }
      }
    }
  }
  return [...new Set(codes)];
}

// \u5728\u4ea7\u54c1\u8868\u91cc\u6309\u9500\u552e\u4ea7\u54c1\u540d/\u6807\u9898\u627e\u5bf9\u5e94\u7684\u4ed3\u5e93 SKU\u3002\u8fd4\u56de\u6309\u5206\u6570\u6392\u5e8f\u7684\u524d\u51e0\u6761\u3002
// \u8bc4\u5206\u504f\u5411\u300c\u6574\u884c\u76f8\u7b49 > \u522b\u540d\u4e92\u76f8\u5305\u542b > \u6807\u9898\u8bcd\u547d\u4e2d\u4e24\u4e2a\u4ee5\u4e0a\u300d\uff0c\u5355\u4e2a\u6cdb\u8bcd\u547d\u4e2d\u4e0d\u7b97\u3002
export function findSheetMatches(sheet, queries, { limit = 3, minScore = 10 } = {}) {
  const rows = Array.isArray(sheet?.rows) ? sheet.rows : [];
  const queryList = [...new Set(
    (Array.isArray(queries) ? queries : [queries])
      .map(value => normalizeLookup(value))
      .filter(Boolean),
  )];
  if (!rows.length || !queryList.length) return [];

  const scored = [];
  for (const row of rows) {
    const aliases = salesNameAliases(row.salesName);
    const codes = row.warehouseCodes ?? warehouseSkuCodes(row.warehouseSku);
    let score = 0;
    let matched = '';
    for (const query of queryList) {
      const queryTokens = significantTokens(query);
      const queryKey = compactKey(query);
      for (const alias of aliases) {
        const aliasNorm = normalizeLookup(alias);
        if (!aliasNorm) continue;
        if (aliasNorm === query) {
          if (100 + query.length > score) {
            score = 100 + query.length;
            matched = alias;
          }
          continue;
        }
        if (aliasNorm.includes(query) || query.includes(aliasNorm)) {
          const value = 40 + Math.min(aliasNorm.length, query.length);
          if (value > score) {
            score = value;
            matched = alias;
          }
          continue;
        }
        const aliasKey = compactKey(alias);
        let hits = 0;
        let longest = 0;
        for (const token of queryTokens) {
          if (aliasKey.includes(token)) {
            hits += 1;
            longest = Math.max(longest, token.length);
          }
        }
        if (hits) {
          const value = hits * 5 + (hits >= 2 ? 10 : 0) + (longest >= 6 ? 2 : 0);
          if (value > score) {
            score = value;
            matched = alias;
          }
        }
      }
      for (const code of codes) {
        const key = compactKey(code);
        if (!key || !queryKey) continue;
        if (key === queryKey || queryKey.includes(key)) {
          const value = key === queryKey ? 120 : 35;
          if (value > score) {
            score = value;
            matched = code;
          }
        }
      }
    }
    if (score >= minScore) scored.push({ row, score, matched, codes });
  }
  scored.sort((a, b) => b.score - a.score || a.row.rowNumber - b.row.rowNumber);
  return scored.slice(0, Math.max(1, limit));
}

// 读指定路径的产品表；显式路径不存在或解析失败时抛出带路径的错误。
async function loadSheetFile(filePath) {
  let stat;
  try {
    stat = await import('node:fs/promises').then(fs => fs.stat(filePath));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`读取产品表失败（${filePath}）：${reason}`);
  }
  if (!stat.isFile()) throw new Error(`产品表路径不是文件：${filePath}`);

  const cached = SHEET_CACHE.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.sheet;

  const entries = await readZipEntries(filePath, [
    'xl/workbook.xml',
    'xl/_rels/workbook.xml.rels',
    'xl/sharedStrings.xml',
    'xl/worksheets/sheet1.xml',
  ]);
  const workbookXml = entries.get('xl/workbook.xml')?.toString('utf8') || '';
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || '';
  const sheetInfo = locateFirstSheet(workbookXml, relsXml);

  // 第一个工作表理论上就是 sheet1.xml；如果 rels 指向别的路径，补读一次。
  let worksheetXml = entries.get('xl/worksheets/sheet1.xml')?.toString('utf8') || '';
  if (sheetInfo.path !== 'xl/worksheets/sheet1.xml') {
    const extra = await readZipEntries(filePath, [sheetInfo.path]);
    const xml = extra.get(sheetInfo.path);
    if (xml) worksheetXml = xml.toString('utf8');
  }
  if (!worksheetXml) throw new Error(`产品表里找不到工作表：${sheetInfo.name}（${sheetInfo.path}）`);

  const sheet = buildSheet({
    path: filePath,
    stat,
    workbookXml,
    relsXml,
    sharedStringsXml: entries.get('xl/sharedStrings.xml')?.toString('utf8') || '',
    worksheetXml,
  });
  SHEET_CACHE.clear();
  SHEET_CACHE.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, sheet });
  return sheet;
}

// 不传路径时按来源顺序找当前产品表；显式传路径时该路径必须可读（错误信息带路径）。
export async function loadProductSheet(sheetPath) {
  const explicit = String(sheetPath ?? '').trim();
  if (explicit) return loadSheetFile(explicit);
  const resolved = resolveProductSheetSource();
  return resolved.source === 'none' ? missingProductSheet() : loadSheetFile(resolved.path);
}

export function clearProductSheetCache() {
  SHEET_CACHE.clear();
}
