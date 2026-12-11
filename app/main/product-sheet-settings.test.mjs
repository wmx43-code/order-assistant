// 产品表导入设置：导入/重新上传、校验失败不覆盖、来源顺序、无产品表时的审核行为。
// 运行：node --test app/main
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clearProductSheetCache, loadProductSheet, resolveProductSheetSource, setProductSheetPath } from '../sku/product-sheet.mjs';
import { PRODUCT_SHEET_FILE, PRODUCT_SHEET_META_FILE, openProductSheetSettings } from './product-sheet-settings.mjs';
import { createReviewWorkflow } from '../tools/review-tools.mjs';

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'product-sheet-settings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  t.after(() => { setProductSheetPath(null); clearProductSheetCache(); });
  return dir;
}

// 让默认路径指向可控文件，避免测试受本机环境变量里的真实产品表影响。
function setDefaultPath(t, value) {
  const previous = process.env.ORDER_PRODUCT_SHEET_PATH;
  process.env.ORDER_PRODUCT_SHEET_PATH = value;
  t.after(() => {
    if (previous === undefined) delete process.env.ORDER_PRODUCT_SHEET_PATH;
    else process.env.ORDER_PRODUCT_SHEET_PATH = previous;
  });
}

// 极简 ZIP（stored，不压缩）：只够 product-sheet 的只读解析用。
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  const names = Object.keys(entries);
  let offset = 0;
  for (const name of names) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(entries[name]) ? entries[name] : Buffer.from(entries[name], 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 文件名
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function xmlEscape(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// 生成一个可被 product-sheet.mjs 读通的最小 xlsx（Sheet1，B 列销售产品名、D 列仓库 SKU）。
function writeXlsx(file, { salesHeader = '销售产品名', skuHeader = '仓库SKU', salesName = '菜板', warehouseSku = 'CT-J-12' } = {}) {
  const workbook = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';
  const rels = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
    + '</Relationships>';
  const cell = (ref, text) => `<c r="${ref}" t="inlineStr"><is><t>${xmlEscape(text)}</t></is></c>`;
  const worksheet = '<?xml version="1.0" encoding="UTF-8"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
    + `<row r="1">${cell('A1', '序号')}${cell('B1', salesHeader)}${cell('C1', '备注')}${cell('D1', skuHeader)}</row>`
    + `<row r="2">${cell('A2', '1')}${cell('B2', salesName)}${cell('D2', warehouseSku)}</row>`
    + '</sheetData></worksheet>';
  writeFileSync(file, buildZip({
    'xl/workbook.xml': workbook,
    'xl/_rels/workbook.xml.rels': rels,
    'xl/worksheets/sheet1.xml': worksheet,
  }));
  return file;
}

test('导入成功后 status、持久化文件和审核流程都用导入的表', async t => {
  const dir = tempDir(t);
  setDefaultPath(t, path.join(dir, 'default-missing.xlsx'));
  const settings = openProductSheetSettings(path.join(dir, 'userData'));
  assert.equal(settings.status().source, 'none');
  assert.equal(resolveProductSheetSource().source, 'none');

  const source = writeXlsx(path.join(dir, '产品表模板.xlsx'));
  const status = await settings.import(source);
  const importedPath = path.join(dir, 'userData', PRODUCT_SHEET_FILE);

  assert.equal(status.source, 'imported');
  assert.equal(status.path, importedPath);
  assert.equal(status.sourceName, '产品表模板.xlsx');
  assert.equal(status.rows, 1);
  assert.ok(status.size > 0);
  assert.ok(status.importedAt);
  assert.ok(existsSync(importedPath));

  const meta = JSON.parse(readFileSync(path.join(dir, 'userData', PRODUCT_SHEET_META_FILE), 'utf8'));
  assert.equal(meta.sourceName, '产品表模板.xlsx');
  assert.equal(meta.rows, 1);
  assert.equal(meta.sheetName, 'Sheet1');
  assert.equal(meta.size, status.size);
  assert.ok(meta.importedAt);

  const sheet = await loadProductSheet();
  assert.equal(sheet.path, importedPath);
  assert.equal(sheet.rows[0].salesName, '菜板');
  assert.equal(sheet.rows[0].warehouseSku, 'CT-J-12');
});

test('校验失败时保留原来的文件和元信息', async t => {
  const dir = tempDir(t);
  setDefaultPath(t, path.join(dir, 'default-missing.xlsx'));
  const settings = openProductSheetSettings(path.join(dir, 'userData'));
  await settings.import(writeXlsx(path.join(dir, 'good.xlsx')));
  const beforeBytes = readFileSync(settings.file);
  const beforeStatus = settings.status();

  const missingSkuColumn = writeXlsx(path.join(dir, 'bad-columns.xlsx'), { skuHeader: '别的列' });
  await assert.rejects(settings.import(missingSkuColumn), /产品表校验失败.*仓库SKU/);
  await assert.rejects(settings.import(path.join(dir, 'notes.txt')), /只支持 \.xlsx/);
  await assert.rejects(settings.import(path.join(dir, 'missing.xlsx')), /找不到要导入的产品表/);
  const junk = path.join(dir, 'junk.xlsx');
  writeFileSync(junk, 'not a zip');
  await assert.rejects(settings.import(junk), /产品表校验失败/);

  assert.deepEqual(readFileSync(settings.file), beforeBytes);
  assert.deepEqual(settings.status(), beforeStatus);
  const sheet = await loadProductSheet();
  assert.equal(sheet.path, beforeStatus.path);
  assert.equal(sheet.rows[0].salesName, '菜板');
});

test('重新上传后替换成新文件，后续读取拿到新表', async t => {
  const dir = tempDir(t);
  setDefaultPath(t, path.join(dir, 'default-missing.xlsx'));
  const settings = openProductSheetSettings(path.join(dir, 'userData'));
  await settings.import(writeXlsx(path.join(dir, 'first.xlsx'), { salesName: '菜板', warehouseSku: 'CT-J-12' }));
  const first = await loadProductSheet();
  assert.equal(first.rows[0].salesName, '菜板');

  const status = await settings.import(writeXlsx(path.join(dir, 'second.xlsx'), { salesName: '切割板', warehouseSku: 'CB-9' }));
  assert.equal(status.sourceName, 'second.xlsx');
  assert.equal(status.rows, 1);
  const second = await loadProductSheet();
  assert.notEqual(second, first);
  assert.equal(second.path, settings.file);
  assert.equal(second.rows[0].salesName, '切割板');
  assert.equal(second.rows[0].warehouseSku, 'CB-9');
});

test('来源顺序：已导入 > 默认路径 > 无', async t => {
  const dir = tempDir(t);
  const fallback = writeXlsx(path.join(dir, 'fallback.xlsx'), { salesName: '默认菜板', warehouseSku: 'DF-1' });
  setDefaultPath(t, fallback);
  const settings = openProductSheetSettings(path.join(dir, 'userData'));

  assert.equal(settings.status().source, 'default');
  assert.equal(settings.status().path, fallback);
  let sheet = await loadProductSheet();
  assert.equal(sheet.path, fallback);
  assert.equal(sheet.rows[0].salesName, '默认菜板');

  await settings.import(writeXlsx(path.join(dir, 'imported.xlsx'), { salesName: '导入菜板', warehouseSku: 'IM-1' }));
  assert.equal(settings.status().source, 'imported');
  assert.equal(resolveProductSheetSource().source, 'imported');
  sheet = await loadProductSheet();
  assert.equal(sheet.path, settings.file);
  assert.equal(sheet.rows[0].salesName, '导入菜板');
});

test('没有产品表时审核流程不报错，需要查表的行按 uncertain 挂起', async t => {
  const dir = tempDir(t);
  setDefaultPath(t, path.join(dir, 'default-missing.xlsx'));
  openProductSheetSettings(path.join(dir, 'userData'));

  const pkg = { packageId: '2', packageNumber: 'P', orderId: 'O' };
  const row = {
    rowId: '5', platformSku: 'TKBGiftB-MBL', title: 'Gift Box', attributes: [], quantity: 1,
    currentSku: 'WEIRD-1234', currentQuantity: 1, unitPrice: 3, unitWeight: 5,
    declFields: { nameEn: 'Gift Box', nameCh: '礼盒' },
  };
  const detail = { ...pkg, shopId: '3', country: 'US', rows: [row] };
  const api = {
    listPendingReview: async () => ({ shop: 'unit-store', shopId: '3', packages: [pkg] }),
    getReviewDetail: async () => structuredClone(detail),
    searchInventory: async () => [],
    pairSku: async () => [],
    repairSku: async () => [],
    saveDeclaration: async () => [],
    audit: async () => {},
  };
  const flow = createReviewWorkflow({ makeApi: () => api });
  const card = await flow.reviewShop({ shop: 'unit-store', dryRun: true });
  const line = card.packages[0].lines[0];
  assert.equal(line.verdict, 'uncertain');
  assert.match(line.reason, /未导入产品表/);
  assert.deepEqual(line.picks, []);
});
