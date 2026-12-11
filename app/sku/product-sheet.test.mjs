// 产品表读取测试：XML 解析的单元测试 + 真实 xlsx 读通。
// 运行：node --test app/sku
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PRODUCT_SHEET_PATH,
  clearProductSheetCache,
  findSheetMatches,
  loadProductSheet,
  normalizeLookup,
  parseSharedStrings,
  parseWorksheetRows,
  decodeXmlText,
  resolveProductSheetSource,
  salesNameAliases,
  setProductSheetPath,
  warehouseSkuCodes,
} from './product-sheet.mjs';
import { readZipEntries } from './zip-reader.mjs';

test('XML 文本解码和 sharedStrings 解析', () => {
  assert.equal(decodeXmlText('A &amp; B &lt;C&gt; &#65;'), 'A & B <C> A');
  const shared = parseSharedStrings(
    '<sst><si><t>第一段</t><r><t>第二段</t></r></si><si><t>Next</t></si></sst>',
  );
  assert.deepEqual(shared, ['第一段第二段', 'Next']);
});

test('工作表行解析：共享字符串、内联字符串、空单元格', () => {
  const rows = parseWorksheetRows(
    '<worksheet><sheetData>'
      + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
      + '<row r="2"><c r="A2" t="inlineStr"><is><t>产品</t></is></c><c r="B2" t="s"><v>2</v></c><c r="C2"/></row>'
      + '</sheetData></worksheet>',
    ['序号', '销售产品名', 'CT-J-12'],
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1].cells, { A: '产品', B: 'CT-J-12' });
});

test('销售产品名别名和仓库 SKU 片段', () => {
  assert.deepEqual(
    salesNameAliases('菜板\n\ncutting board '),
    ['菜板', 'cutting board'],
  );
  assert.deepEqual(
    salesNameAliases('BBQ Spatula or tool set /BBQ Grill Set/'),
    ['BBQ Spatula or tool set /BBQ Grill Set/', 'BBQ Spatula or tool set', 'BBQ Grill Set'],
  );
  assert.deepEqual(warehouseSkuCodes('CT-J-12(cuttingboard-榉木-12inch)'), ['CT-J-12', 'CT-J']);
  assert.deepEqual(warehouseSkuCodes('铭象  MX-STC550(厂家-Spare Tire Cover-克重)'), ['MX-STC550']);
  assert.ok(warehouseSkuCodes('TKMK1001-1B,C,D,E,G,H').includes('TKMK1001'));
  assert.deepEqual(warehouseSkuCodes('sku 入库错误，'), []);
});

test('在产品表里按销售产品名找仓库 SKU', () => {
  const sheet = {
    rows: [
      {
        rowNumber: 2,
        salesName: '菜板\n\ncutting board',
        warehouseSku: 'CT-J-12(cuttingboard-榉木-12inch)',
        warehouseCodes: ['CT-J-12', 'CT-J'],
      },
      {
        rowNumber: 3,
        salesName: 'BBQ Spatula or tool set /BBQ Grill Set/',
        warehouseSku: 'TKGSBBQ3',
        warehouseCodes: ['TKGSBBQ3'],
      },
      {
        rowNumber: 4,
        salesName: '刺绣T恤\n\nEmbroidered Tshirt',
        warehouseSku: 'NY-T280(纽衣-T恤a款式)',
        warehouseCodes: ['NY-T280', 'NY'],
      },
    ],
  };
  const cutting = findSheetMatches(sheet, ['Personalized Cutting Board']);
  assert.equal(cutting[0].row.rowNumber, 2);
  assert.ok(cutting[0].codes.includes('CT-J-12'));

  const bbq = findSheetMatches(sheet, ['BBQ Grill Set']);
  assert.equal(bbq[0].row.rowNumber, 3);

  const embroidery = findSheetMatches(sheet, ['刺绣T恤']);
  assert.equal(embroidery[0].row.rowNumber, 4);

  assert.deepEqual(findSheetMatches(sheet, ['完全无关的东西']), []);
});

test('不是 ZIP 的文件给出明确错误', async () => {
  const file = path.join(os.tmpdir(), `sku-not-zip-${process.pid}.xlsx`);
  fs.writeFileSync(file, 'not a zip');
  try {
    await assert.rejects(readZipEntries(file, ['xl/workbook.xml']), /不是有效的 ZIP 文件/);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test('缺少产品表时错误信息带路径', async () => {
  const missing = path.join(os.tmpdir(), `sku-missing-${process.pid}.xlsx`);
  await assert.rejects(loadProductSheet(missing), /读取产品表失败/);
  await assert.rejects(loadProductSheet(missing), new RegExp(missing.replace(/\\/g, '\\\\')));
});

test('ORDER_PRODUCT_SHEET_PATH 覆盖默认路径；都不存在时返回 missing 占位表', async () => {
  const previous = process.env.ORDER_PRODUCT_SHEET_PATH;
  const missing = path.join(os.tmpdir(), `sku-env-missing-${process.pid}.xlsx`);
  setProductSheetPath(null);
  process.env.ORDER_PRODUCT_SHEET_PATH = missing;
  try {
    assert.deepEqual(resolveProductSheetSource(), { source: 'none', path: null });
    const sheet = await loadProductSheet();
    assert.equal(sheet.missing, true);
    assert.deepEqual(sheet.rows, []);
    assert.equal(sheet.path, null);
  } finally {
    if (previous === undefined) delete process.env.ORDER_PRODUCT_SHEET_PATH;
    else process.env.ORDER_PRODUCT_SHEET_PATH = previous;
  }
});

const realSheetExists = fs.existsSync(DEFAULT_PRODUCT_SHEET_PATH);

test('真实产品表：Sheet1、B/D 列、293 行数据', { skip: !realSheetExists && '真实产品表不在本机' }, async () => {
  clearProductSheetCache();
  const sheet = await loadProductSheet();
  assert.equal(sheet.sheetName, 'Sheet1');
  assert.equal(sheet.columns.salesName, 'B');
  assert.equal(sheet.columns.warehouseSku, 'D');
  assert.ok(sheet.headers.find(header => header.column === 'B').title.includes('销售产品名'));
  assert.ok(sheet.headers.find(header => header.column === 'D').title.includes('仓库SKU'));
  assert.ok(sheet.rows.length >= 290, `数据行 ${sheet.rows.length}`);
  assert.ok(sheet.rows.length <= 300, `数据行 ${sheet.rows.length}`);

  const first = sheet.rows[0];
  assert.match(first.salesName, /菜板/);
  assert.match(first.warehouseSku, /CT-J-12/);
  assert.ok(first.warehouseCodes.includes('CT-J-12'));

  const byAlias = sheet.bySalesName.get(normalizeLookup('cutting board'));
  assert.ok(byAlias?.some(row => row.rowNumber === first.rowNumber));

  const again = await loadProductSheet();
  assert.equal(again, sheet, 'mtime/大小不变时应命中缓存');
});
