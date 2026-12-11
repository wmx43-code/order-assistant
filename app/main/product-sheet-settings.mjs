// 产品表导入设置：用户导入/重新上传的 xlsx 复制到 userData/product-sheet.xlsx，
// 元信息（原文件名、导入时间、大小、产品行数）写到 userData/product-sheet.json。
// 导入前先用 loadProductSheet 解析校验；校验失败时原来的文件保持不动。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { artworkRulesFilename, setArtworkRulesFile } from '../sku/artwork-categories.mjs';
import {
  DEFAULT_PRODUCT_SHEET_PATH,
  clearProductSheetCache,
  loadProductSheet,
  resolveProductSheetSource,
  setProductSheetPath,
} from '../sku/product-sheet.mjs';

export const PRODUCT_SHEET_FILE = 'product-sheet.xlsx';
export const PRODUCT_SHEET_META_FILE = 'product-sheet.json';

const SALES_HEADER_RE = /销售产品名|sales\s*name/i;
const SKU_HEADER_RE = /仓库\s*SKU|warehouse\s*sku/i;

// 导入校验：能解析出第一个工作表，并且有「销售产品名」「仓库SKU」两列和非空数据行。
export function validateProductSheet(sheet) {
  if (!sheet || !Array.isArray(sheet.headers) || !Array.isArray(sheet.rows)) {
    throw new Error('产品表无法解析');
  }
  if (!sheet.headers.some(header => SALES_HEADER_RE.test(String(header.title ?? '')))) {
    throw new Error('产品表缺少「销售产品名」列');
  }
  if (!sheet.headers.some(header => SKU_HEADER_RE.test(String(header.title ?? '')))) {
    throw new Error('产品表缺少「仓库SKU」列');
  }
  if (!(sheet.dataRowCount > 0)) throw new Error('产品表没有产品数据行');
  return sheet;
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function readMeta(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function fileSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return null;
  }
}

// status() 返回当前实际在用的来源：imported（设置里导入的）/ default（环境变量或内置默认路径）/ none。
export function openProductSheetSettings(dir, { onProgress = () => {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, PRODUCT_SHEET_FILE);
  const metaFile = path.join(dir, PRODUCT_SHEET_META_FILE);
  setArtworkRulesFile(path.join(dir, artworkRulesFilename));
  let meta = fs.existsSync(file) ? readMeta(metaFile) : null;
  // 启动时恢复上次导入的产品表；没有就回退到默认路径。
  setProductSheetPath(fs.existsSync(file) ? file : null);

  let queue = Promise.resolve();

  function status() {
    const source = resolveProductSheetSource();
    if (source.source === 'imported') {
      return {
        source: 'imported',
        path: source.path,
        sourceName: meta?.sourceName ?? path.basename(source.path),
        importedAt: meta?.importedAt ?? null,
        size: meta?.size ?? fileSize(source.path),
        rows: meta?.rows ?? null,
        sheetName: meta?.sheetName ?? null,
        defaultPath: DEFAULT_PRODUCT_SHEET_PATH,
      };
    }
    if (source.source === 'default') {
      return {
        source: 'default',
        path: source.path,
        sourceName: path.basename(source.path),
        importedAt: null,
        size: fileSize(source.path),
        rows: null,
        sheetName: null,
        defaultPath: DEFAULT_PRODUCT_SHEET_PATH,
      };
    }
    return {
      source: 'none',
      path: null,
      sourceName: null,
      importedAt: null,
      size: null,
      rows: null,
      sheetName: null,
      defaultPath: DEFAULT_PRODUCT_SHEET_PATH,
    };
  }

  async function doImport(sourcePath) {
    const source = String(sourcePath ?? '').trim();
    if (!source) throw new Error('请选择要导入的 .xlsx 产品表');
    if (!/\.xlsx$/i.test(source)) throw new Error('产品表只支持 .xlsx 文件');
    let sourceStat;
    try {
      sourceStat = await fs.promises.stat(source);
    } catch {
      throw new Error(`找不到要导入的产品表：${source}`);
    }
    if (!sourceStat.isFile()) throw new Error(`产品表路径不是文件：${source}`);

    onProgress({ stage: 'validating', sourceName: path.basename(source), size: sourceStat.size });
    let sheet;
    try {
      sheet = validateProductSheet(await loadProductSheet(source));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`产品表校验失败：${message}；原来的产品表未改动`);
    }

    // 先复制到同目录临时文件，再原子替换；校验失败不会走到这里。
    onProgress({ stage: 'copying', sourceName: path.basename(source), rows: sheet.dataRowCount });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.promises.copyFile(source, tmp);
      await fs.promises.rename(tmp, file);
    } finally {
      await fs.promises.rm(tmp, { force: true });
    }
    const stat = await fs.promises.stat(file);
    meta = {
      sourceName: path.basename(source),
      importedAt: new Date().toISOString(),
      size: stat.size,
      rows: sheet.dataRowCount,
      sheetName: sheet.sheetName,
    };
    writeJsonAtomic(metaFile, meta);
    setProductSheetPath(file);
    clearProductSheetCache();
    onProgress({ stage: 'done', rows: meta.rows, size: meta.size });
    return status();
  }

  return {
    dir,
    file,
    metaFile,
    status,
    // 串行执行，连续点击重新上传时不会互相覆盖。
    import(sourcePath) {
      const run = queue.then(() => doImport(sourcePath), () => doImport(sourcePath));
      queue = run.catch(() => {});
      return run;
    },
  };
}
