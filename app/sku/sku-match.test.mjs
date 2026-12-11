// SKU 匹配规则测试：全部用假库存搜索，不连店小秘。
// 运行：node --test app/sku
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  learnColorCodes,
  matchSku,
  parsePieceInfo,
  pieceEvidence,
  platformStem,
  requestedPieces,
  resolveRequestedPieces,
  variantRequirements,
  variantVerdict,
} from './sku-match.mjs';
import { normalizeText } from './text.mjs';
import { missingProductSheet } from './product-sheet.mjs';

function makeSearch(items) {
  return async (keyword, type) => {
    const query = normalizeText(keyword);
    if (!query) return [];
    return items.filter(item => {
      const sku = normalizeText(item.sku);
      const name = normalizeText(item.name || '');
      const extra = normalizeText([item.code, item.identifier].filter(Boolean).join(' '));
      if (type === '商品名称') return name.includes(query) || query.includes(name);
      if (type === '商品编码') return extra.includes(query) || sku.includes(query) || name.includes(query);
      if (type === '识别码') return extra.includes(query) || sku.includes(query) || name.includes(query);
      return sku.includes(query) || name.includes(query);
    });
  };
}

function item(sku, name, extra = {}) {
  return { sku, name, ...extra };
}

test('平台 SKU 主干与件数', () => {
  assert.equal(platformStem('TKHNpatula_4wbox'), 'tkhnpatula');
  assert.equal(platformStem('TKBGiftB-MBL-12pcs'), 'tkbgiftb-mbl');
  assert.equal(platformStem(''), '');
  assert.deepEqual(parsePieceInfo('TKBGiftB-MBL-12pcs'), { pieces: 12, hasPcsSuffix: true });
  assert.deepEqual(parsePieceInfo('TKBGiftB-MBL'), { pieces: 1, hasPcsSuffix: false });
  assert.equal(requestedPieces({ platformSku: 'TKBGiftB-MBL-12pcs', quantity: 2 }), 24);
  assert.equal(requestedPieces({ platformSku: 'TKBGiftB-MBL', quantity: 12 }), 12);
  assert.equal(requestedPieces({ platformSku: 'TKBGiftB-MBL-12pcs', quantity: 1, purchaseCount: 6 }), 6);
});

test('件数证据：标题、件套、张、英文 piece', () => {
  assert.deepEqual(parsePieceInfo('B系列 20张'), { pieces: 20, hasPcsSuffix: false });
  assert.deepEqual(parsePieceInfo('四件套'), { pieces: 4, hasPcsSuffix: false });
  assert.deepEqual(parsePieceInfo('Four-Piece Kitchen Utensil Set'), { pieces: 4, hasPcsSuffix: false });
  assert.deepEqual(parsePieceInfo('Napkins 50 Sheets'), { pieces: 50, hasPcsSuffix: false });

  const ambiguous = pieceEvidence('B 与 P 系列各有 20、50、100 张包装');
  assert.deepEqual(ambiguous.counts, [20, 50, 100]);
  assert.equal(ambiguous.ambiguous, true);

  assert.equal(requestedPieces({
    platformSku: 'TKHNpatula_4wbox',
    title: 'Four-Piece Kitchen Utensil Set',
    quantity: 1,
  }), 4);
  assert.equal(requestedPieces({ platformSku: 'TKHNpatula_4wbox', title: '四件厨具', quantity: 2 }), 8);
  assert.equal(requestedPieces({ platformSku: 'TKNAPS_1', title: '50 Sheets Paper Napkins', quantity: 1 }), 50);
});

test('件数区间不会被误读成上限', () => {
  const title = '20-500 Pcs Personalised Scalloped Napkins, 33x33cm, Custom Logo/Text/Name Pink & Blue Napkins';
  const evidence = pieceEvidence(title);
  assert.deepEqual(evidence.counts, [20, 500]);
  assert.equal(evidence.ambiguous, true);
  assert.equal(evidence.hasPcsSuffix, true);
  assert.deepEqual(evidence.ranges, [[20, 500]]);

  const info = resolveRequestedPieces({ platformSku: 'TKNAPS_1', title, quantity: 1 });
  assert.equal(info.requested, 1);
  assert.equal(info.packPieces, null);
  assert.equal(info.source, 'quantity');
  assert.deepEqual(info.titleCounts, [20, 500]);
  assert.match(info.conflict, /区间 20–500/);

  // 其它区间/列表写法
  assert.deepEqual(pieceEvidence('20–500 Pcs').counts, [20, 500]);        // en dash
  assert.deepEqual(pieceEvidence('20 to 500 pieces').counts, [20, 500]);  // to
  assert.deepEqual(pieceEvidence('20/50/100 Pcs').counts, [20, 50, 100]); // 列表
  assert.deepEqual(pieceEvidence('20-500张').counts, [20, 500]);          // 中文区间
  assert.deepEqual(pieceEvidence('20-500 Sheets').counts, [20, 500]);     // sheets 区间
  // 单值件数不受影响
  assert.deepEqual(pieceEvidence('4-Pcs').counts, [4]);
  assert.deepEqual(pieceEvidence('12pcs').counts, [12]);
  assert.deepEqual(pieceEvidence('Napkins 50 Sheets').counts, [50]);
});

test('区间件数让候选挂起，而不是按 500 件滤空', async () => {
  const items = [
    item('TKNAPS-P20', 'UK-1016（20张pp袋装）'),
    item('TKNAPS-B20', 'UK-1019(20张pp袋装)'),
    item('TKNAPS-P50', 'UK-1017（50张盒装）'),
    item('TKNAPS-B50', 'UK-1020（50张盒装）'),
    item('TKNAPS-P100', 'UK-1018（100张盒装）'),
    item('TKNAPS-B100', 'UK-1021（100张盒装）'),
  ];
  const result = await matchSku(
    {
      platformSku: 'TKNAPS_1',
      title: '20-500 Pcs Personalised Scalloped Napkins, 33x33cm, Custom Logo/Text/Name Pink & Blue Napkins',
      attributes: { color: 'Pink, Blue', size: '33x33cm' },
      quantity: 1,
    },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.equal(result.requestedPieces, 1);
  assert.equal(result.requestedSource, 'quantity');
  assert.match(result.reason, /区间 20–500/);
  assert.equal(result.candidates.length, 6);
  assert.ok(result.candidates.every(candidate => [20, 50, 100].includes(candidate.pieces)));
  assert.ok(result.candidates.every(candidate => candidate.pieces !== 500));
});

test('买 1 件选没有 pcs 后缀的商品', async () => {
  const items = [
    item('TKBGiftB-MBL', 'Gift Box Marble'),
    item('TKBGiftB-MBL-12pcs', 'Gift Box Marble 12pcs'),
  ];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKBGiftB-MBL', quantity: 1 }]);
});

test('买 12 件且店小秘数量为 1 时选 12pcs 后缀（规则 A）', async () => {
  const items = [
    item('TKBGiftB-MBL', 'Gift Box Marble'),
    item('TKBGiftB-MBL-12pcs', 'Gift Box Marble 12pcs'),
  ];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKBGiftB-MBL-12pcs', quantity: 1 }]);
  assert.equal(result.pairingMode, 'bundle');
});

test('规则 A：单件 listing 且 Etsy=店小秘=4 时选单件 SKU × 4，不选 4pcs', async () => {
  const result = await matchSku(
    cupLine({ quantity: 4, dxmQuantity: 4 }),
    { search: makeSearch(cupItems().filter(i => !i.sku.startsWith('TKSSCUP500'))), sheet: cupSheet() },
  );
  assert.equal(result.status, 'certain');
  assert.equal(result.pairingMode, 'single');
  assert.deepEqual(result.picks, [{ sku: 'TKSSCUP350-W', quantity: 4 }]);
});

test('规则 A：单件 listing 且 Etsy=4、店小秘=2 时挂起并说明两边数量', async () => {
  const result = await matchSku(
    cupLine({ quantity: 4, dxmQuantity: 2 }),
    { search: makeSearch(cupItems()), sheet: cupSheet() },
  );
  assert.equal(result.status, 'uncertain');
  assert.equal(result.pairingMode, 'mismatch');
  assert.deepEqual(result.picks, []);
  assert.match(result.reason, /Etsy 购买数量为 4.*店小秘当前数量为 2/);
});

test('规则 A：变体写明多件装（Pack of 4）时按 4pcs × D 配对', async () => {
  const items = [
    item('TKSSCUP350-W', '白色'),
    item('TKSSCUP350-W-4pcs'),
  ];
  const result = await matchSku(
    cupLine({
      quantity: 2,
      dxmQuantity: 2,
      attributes: [
        { name: 'Color', value: 'White' },
        { name: 'Pack Size', value: 'Pack of 4' },
      ],
    }),
    { search: makeSearch(items), sheet: cupSheet() },
  );
  assert.equal(result.status, 'certain');
  assert.equal(result.pairingMode, 'pack');
  assert.equal(result.requestedPieces, 8);
  assert.deepEqual(result.picks, [{ sku: 'TKSSCUP350-W-4pcs', quantity: 2 }]);
});

test('平台 SKU 自带 12pcs 时按一组 12 件算', async () => {
  const items = [item('TKBGiftB-MBL-12pcs', 'Gift Box Marble 12pcs')];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL-12pcs', title: 'Gift Box', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKBGiftB-MBL-12pcs', quantity: 1 }]);
  assert.equal(result.requestedPieces, 12);
});

test('不再动态拼单：D=1、E=12 时 10pcs + 1pcs 凑 12 件挂起', async () => {
  const items = [
    item('TKBGiftB-MBL-10pcs', 'Gift Box Marble 10pcs'),
    item('TKBGiftB-MBL', 'Gift Box Marble'),
  ];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.match(result.reason, /组合/);
});

test('TKHNpatula_4wbox：标题四件、库存只有单色单件时挂起', async () => {
  const items = [item('TKHNpatula-Black', 'Black Kitchen Utensil')];
  const result = await matchSku(
    { platformSku: 'TKHNpatula_4wbox', title: 'Four-Piece Kitchen Utensil Set', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.equal(result.requestedPieces, 4);
  assert.match(result.reason, /4 件/);
});

test('缺少四件普通 SKU 时选已有的四件组合商品', async () => {
  const items = [
    item('TKHNpatula-Black', 'Black Kitchen Utensil'),
    item('TKHNpatula-4pcs(组合)', 'Four-Piece Kitchen Utensil Set (组合)'),
  ];
  const result = await matchSku(
    { platformSku: 'TKHNpatula_4wbox', title: 'Four-Piece Kitchen Utensil Set', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKHNpatula-4pcs(组合)', quantity: 1 }]);
});

test('普通 SKU 和组合商品都吻合时优先普通 SKU', async () => {
  const items = [
    item('TKHNpatula-4pcs', 'Four-Piece Kitchen Utensil Set'),
    item('TKHNpatula-4pcs(组合)', 'Four-Piece Kitchen Utensil Set (组合)'),
  ];
  const result = await matchSku(
    { platformSku: 'TKHNpatula_4wbox', title: 'Four-Piece Kitchen Utensil Set', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKHNpatula-4pcs', quantity: 1 }]);
});

test('普通 SKU 缺货时接受已有的四件组合商品', async () => {
  const items = [
    item('TKHNpatula-4pcs', 'Four-Piece Kitchen Utensil Set', { stock: 0 }),
    item('TKHNpatula-4pcs(组合)', 'Four-Piece Kitchen Utensil Set (组合)', { stock: 3 }),
  ];
  const result = await matchSku(
    { platformSku: 'TKHNpatula_4wbox', title: 'Four-Piece Kitchen Utensil Set', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKHNpatula-4pcs(组合)', quantity: 1 }]);
});

test('TKNAPS_1：候选 20/50/100 张包装、订单没写张数时挂起', async () => {
  const items = [
    item('TKNAPS-B-20', 'Napkins B series 20 张'),
    item('TKNAPS-B-50', 'Napkins B series 50 张'),
    item('TKNAPS-B-100', 'Napkins B series 100 张'),
  ];
  const result = await matchSku(
    { platformSku: 'TKNAPS_1', title: 'Paper Napkins', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.ok(result.candidates.every(candidate => candidate.pieces !== 1));
});

test('TKNAPS_1：只剩一个 20 张候选也不当成 1 件', async () => {
  const result = await matchSku(
    { platformSku: 'TKNAPS_1', title: 'Paper Napkins', quantity: 1 },
    { search: makeSearch([item('TKNAPS-B-20', 'Napkins B series 20 张')]) },
  );
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.equal(result.candidates[0].pieces, 20);
});

test('TKNAPS_1：标题写明 50 张时选 50 张包装', async () => {
  const items = [
    item('TKNAPS-B-20', 'Napkins B series 20 张'),
    item('TKNAPS-B-50', 'Napkins B series 50 张'),
    item('TKNAPS-B-100', 'Napkins B series 100 张'),
  ];
  const result = await matchSku(
    { platformSku: 'TKNAPS_1', title: '50 Sheets Paper Napkins', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKNAPS-B-50', quantity: 1 }]);
});

test('平台 SKU 和标题的件数证据冲突时挂起', async () => {
  const items = [item('TKBGiftB-MBL-12pcs', 'Gift Box Marble 12pcs')];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL-12pcs', title: 'Four-Piece Gift Box Set', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.match(result.reason, /件数证据冲突/);
});

test('颜色对上才选；对不上返回 uncertain 并列出候选', async () => {
  const items = [
    item('TKBGiftB-MBL-Black-12pcs', 'Gift Box Black 12pcs'),
    item('TKBGiftB-MBL-White-12pcs', 'Gift Box White 12pcs'),
  ];
  const ok = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1, attributes: { color: 'White' } },
    { search: makeSearch(items) },
  );
  assert.equal(ok.status, 'certain');
  assert.deepEqual(ok.picks, [{ sku: 'TKBGiftB-MBL-White-12pcs', quantity: 1 }]);

  const bad = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1, attributes: { color: 'Red' } },
    { search: makeSearch([items[0]]) },
  );
  assert.equal(bad.status, 'uncertain');
  assert.equal(bad.picks.length, 0);
  assert.match(bad.reason, /颜色不符/);
  assert.ok(bad.candidates.some(candidate => candidate.sku === 'TKBGiftB-MBL-Black-12pcs'));
});

test('尺寸对不上返回 uncertain', async () => {
  const items = [item('TKBoard-10inch', 'Cutting Board 10 inch')];
  const result = await matchSku(
    { platformSku: 'TKBoard', title: 'Cutting Board', quantity: 1, attributes: { size: '12 inch' } },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'uncertain');
  assert.match(result.reason, /尺寸不符/);
});

test('同规格多个候选、又没有颜色信息时返回 uncertain', async () => {
  const items = [
    item('TKBGiftB-MBL-12pcs-A', 'Gift Box Design A 12pcs'),
    item('TKBGiftB-MBL-12pcs-B', 'Gift Box Design B 12pcs'),
  ];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'uncertain');
  assert.match(result.reason, /无法确定选哪个/);
});

test('库存搜不到时查产品表，再用仓库 SKU 搜库存', async () => {
  const sheet = {
    rows: [{
      rowNumber: 2,
      salesName: '菜板\n\ncutting board',
      warehouseSku: 'CT-J-12(cuttingboard-榉木-12inch)\n菜板（木质工艺）',
      warehouseCodes: ['CT-J-12', 'CT-J'],
    }],
  };
  const items = [item('CT-J-12', 'Cutting Board 榉木 12inch')];
  const result = await matchSku(
    { platformSku: 'TKHNcuttingboard_4wbox', title: 'Personalized Cutting Board', quantity: 1 },
    { search: makeSearch(items), sheet },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'CT-J-12', quantity: 1 }]);
  assert.ok(result.sheetMatches.length > 0);
});

test('组合商品 exact 匹配可以选', async () => {
  const items = [item('TKJSpatula-3-in-1 set-Black(组合)', 'Spatula Set Black', { isCombo: true })];
  const result = await matchSku(
    { platformSku: 'TKJSpatula-3-in-1 set-Black', title: 'Spatula Set', quantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKJSpatula-3-in-1 set-Black(组合)', quantity: 1 }]);
});

test('stock=0 的 SKU 不参与匹配', async () => {
  const items = [
    item('TKBGiftB-MBL-12pcs-A', 'Gift Box A 12pcs', { stock: 0 }),
    item('TKBGiftB-MBL-12pcs-B', 'Gift Box B 12pcs', { stock: 5 }),
  ];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKBGiftB-MBL-12pcs-B', quantity: 1 }]);
});

test('库存和产品表都没有时返回 notfound', async () => {
  const result = await matchSku(
    { platformSku: 'TKNothing', title: 'Nothing', quantity: 1 },
    { search: makeSearch([]) },
  );
  assert.equal(result.status, 'notfound');
  assert.deepEqual(result.picks, []);
});

test('没有导入产品表时，需要查表的行按 uncertain 挂起并说明原因', async () => {
  const result = await matchSku(
    { platformSku: 'TKNothing', title: 'Nothing', quantity: 1 },
    { search: makeSearch([]), sheet: missingProductSheet() },
  );
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.match(result.reason, /未导入产品表/);
});

test('搜索全部报错时返回 uncertain，不假装 notfound', async () => {
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 1 },
    { search: async () => { throw new Error('CDP 断了'); } },
  );
  assert.equal(result.status, 'uncertain');
  assert.match(result.reason, /库存搜索失败/);
});

test('属性字符串和多颜色属性', async () => {
  const items = [item('TKBGiftB-MBL-Black-12pcs', 'Gift Box Black 12pcs')];
  const single = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1, attributes: 'color: Black; size: One Size' },
    { search: makeSearch(items) },
  );
  assert.equal(single.status, 'certain');

  const multi = await matchSku(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1, attributes: { color: 'Black, White' } },
    { search: makeSearch(items) },
  );
  assert.equal(multi.status, 'uncertain');
  assert.equal(multi.multiColor, true);
  assert.match(multi.reason, /多种颜色|无法确定/);
});

// ---------- 颜色代码（真实库存数据） ----------

// 真实库存：同系列单件 SKU 带中文颜色名，包装商品（-4pcs 等）名称为空。
const cupItems = () => [
  item('TKSSCUP350-W', '白色'),
  item('TKSSCUP350-B', '黑色'),
  item('TKSSCUP350-P', '粉色'),
  item('TKSSCUP350-Y', '黄色'),
  item('TKSSCUP350-G', '绿色'),
  item('TKSSCUP350-PB', '浅蓝色'),
  item('TKSSCUP350-PU', '薰衣草紫'),
  item('TKSSCUP350-S', '不锈钢'),
  item('TKSSCUP350-lid', '透明翻片白皮圈'),
  item('TKSSCUP350-Straw', '不锈钢吸管'),
  item('TKSSCUP350-W-4pcs'),
  item('TKSSCUP350-B-4pcs'),
  item('TKSSCUP350-Y-8pcs'),
  item('TKSSCUP350-lid-4pcs'),
  item('TKSSCUP500-W', '500ml 米白'),
  item('TKSSCUP500-B', '500ml 黑色'),
  item('TKSSCUP500-lid-4pcs'),
];

// 真实产品表第 168/169 行（A 列序号）：D 列仓库 SKU，H 列代码和颜色对应。
const cupSheet = () => ({
  rows: [
    {
      rowNumber: 217,
      salesName: 'Stainless Steel Pint Cup',
      warehouseSku: 'TKSSCUP350\nTKSSCUP350-lid （盖子）',
      warehouseCodes: ['TKSSCUP350', 'TKSSCUP350-lid'],
      cells: {
        H: '包装纸箱9*9\nTKSSCUP350-Y\nTKSSCUP350--W\nTKSSCUP350-G\nTKSSCUP350-B\nTKSSCUP350-P\nTKSSCUP350-PB 浅蓝\nTKSSCUP350--B\nTKSSCUP350-PU 紫色\nTKSSCUP350-S 本色',
      },
    },
    {
      rowNumber: 219,
      salesName: 'Stainless Steel Pint Cup',
      warehouseSku: 'TKSSCUP500\nTKSSCUP500-lid （盖子）',
      warehouseCodes: ['TKSSCUP500', 'TKSSCUP500-lid'],
      cells: {
        H: 'TKSSCUP500-S 本色\nTKSSCUP500-Y 黄色\nTKSSCUP500-W 白色\nTKSSCUP500-B 黑色\nTKSSCUP500-PB 浅蓝\nTKSSCUP500-P 粉色\nTKSSCUP500-PU 紫色',
      },
    },
  ],
});

const cupLine = (extra = {}) => ({
  platformSku: 'ANCUP-9',
  title: 'Personalized Stainless Steel Mini Pint Cup',
  quantity: 4,
  dxmQuantity: 1,
  attributes: [
    { name: 'Customization', value: 'Customized' },
    { name: 'Color', value: 'White' },
    { name: 'Your Text And Font', value: 'Birdie Juice Font 1' },
    { name: 'Font Color', value: 'Black' },
    { name: 'Select the design', value: 'Design 2' },
  ],
  ...extra,
});

test('颜色代码：白色杯子单自动配 TKSSCUP350-W-4pcs', async () => {
  const result = await matchSku(cupLine(), { search: makeSearch(cupItems()), sheet: cupSheet() });
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKSSCUP350-W-4pcs', quantity: 1 }]);
  assert.equal(result.requestedPieces, 4);
  assert.equal(result.requestedSource, 'quantity');
  assert.doesNotMatch(result.reason, /盖子|吸管/);
});

test('颜色代码：350 和 500 都有 4 件白色时挂起并列候选', async () => {
  const items = [...cupItems(), item('TKSSCUP500-W-4pcs')];
  const result = await matchSku(cupLine(), { search: makeSearch(items), sheet: cupSheet() });
  assert.equal(result.status, 'uncertain');
  assert.deepEqual(result.picks, []);
  assert.match(result.reason, /无法确定选哪个/);
  const fourPacks = result.candidates.filter(candidate => candidate.pieces === 4 && candidate.variantOk === true);
  assert.deepEqual(
    fourPacks.map(candidate => candidate.sku).sort(),
    ['TKSSCUP350-W-4pcs', 'TKSSCUP500-W-4pcs'],
  );
});

test('订单没提盖子/吸管时，lid/Straw 候选不参与选品', async () => {
  const result = await matchSku(cupLine({ attributes: [] }), {
    search: makeSearch([item('TKSSCUP350-W'), item('TKSSCUP350-W-4pcs'), item('TKSSCUP350-lid-4pcs')]),
    sheet: cupSheet(),
  });
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKSSCUP350-W-4pcs', quantity: 1 }]);
});

test('Font Color 是定制属性，不当成商品颜色', () => {
  const requirements = variantRequirements([
    { name: 'Color', value: 'White' },
    { name: 'Font Color', value: 'Black' },
  ]);
  assert.equal(requirements.length, 1);
  assert.equal(requirements[0].type, 'color');
  assert.equal(requirements[0].values[0].canonical, 'white');
});

test('没有库存名称和产品表时用通用缩写兜底：W 白色、B 黑色', () => {
  const requirements = variantRequirements({ color: 'White' });
  assert.equal(variantVerdict(requirements, 'TKSSCUP350-W-4pcs', { sku: 'TKSSCUP350-W-4pcs' }).ok, true);
  const black = variantVerdict(requirements, 'TKSSCUP350-B-4pcs', { sku: 'TKSSCUP350-B-4pcs' });
  assert.equal(black.ok, false);
  assert.match(black.reason, /颜色不符/);
});

test('库存名称学到的代码含义优先于通用缩写', () => {
  const lexicon = learnColorCodes([{ sku: 'TKX-B', name: '蓝色' }]);
  assert.equal(lexicon.get('tkx|b'), 'blue');
  const blue = variantRequirements({ color: 'Blue' });
  assert.equal(variantVerdict(blue, 'TKX-B-4pcs', { sku: 'TKX-B-4pcs' }).ok, false);
  assert.equal(variantVerdict(blue, 'TKX-B-4pcs', { sku: 'TKX-B-4pcs', colorLexicon: lexicon }).ok, true);
  // 代码含义按同系列前缀隔离，不会把别的系列也改成蓝色。
  assert.equal(variantVerdict(blue, 'TKY-B-4pcs', { sku: 'TKY-B-4pcs', colorLexicon: lexicon }).ok, false);
});

test('quantity × 平台 pcs 大于单组时仍只返回一项，quantity 为组数', async () => {
  const items = [item('TKBGiftB-MBL-12pcs', 'Gift Box Marble 12pcs')];
  const result = await matchSku(
    { platformSku: 'TKBGiftB-MBL-12pcs', title: 'Gift Box', quantity: 2 },
    { search: makeSearch(items) },
  );
  assert.equal(result.status, 'certain');
  assert.deepEqual(result.picks, [{ sku: 'TKBGiftB-MBL-12pcs', quantity: 2 }]);
});

// ---------- 规则 B：多颜色订单不配同色套装 ----------

test('规则 B：变体混色 + 个性化写明 2 white, 2 black 时返回各颜色单件 SKU，绝不配 4pcs 同色套装', async () => {
  const result = await matchSku(
    cupLine({
      quantity: 4,
      dxmQuantity: 1,
      attributes: [
        { name: 'Color', value: 'Mix colors' },
        { name: 'Font Color', value: 'Gold' },
      ],
      personalization: '2 white, 2 black, gold font',
    }),
    { search: makeSearch(cupItems().filter(i => !i.sku.startsWith('TKSSCUP500'))), sheet: cupSheet() },
  );
  assert.equal(result.status, 'certain');
  assert.equal(result.multiColor, true);
  assert.deepEqual(result.picks, [
    { sku: 'TKSSCUP350-W', quantity: 2 },
    { sku: 'TKSSCUP350-B', quantity: 2 },
  ]);
});

test('规则 B：个性化逐行列出各件颜色与名字时按行数汇总单件 SKU', async () => {
  const result = await matchSku(
    cupLine({
      quantity: 4,
      dxmQuantity: 4,
      attributes: [{ name: 'Color', value: 'Assorted' }],
      personalization: '1. White - Sarah (black text)\n2. Black - Tom\n3. Pink - Amy\n4. White - Mia',
    }),
    { search: makeSearch(cupItems().filter(i => !i.sku.startsWith('TKSSCUP500'))), sheet: cupSheet() },
  );
  assert.equal(result.status, 'certain');
  assert.equal(result.multiColor, true);
  assert.deepEqual(result.picks, [
    { sku: 'TKSSCUP350-W', quantity: 2 },
    { sku: 'TKSSCUP350-B', quantity: 1 },
    { sku: 'TKSSCUP350-P', quantity: 1 },
  ]);
});

test('规则 B：买家备注写中文多色数量（2个白色，2个黑色）时解析为各颜色单件 SKU', async () => {
  const result = await matchSku(
    cupLine({
      quantity: 4,
      dxmQuantity: 1,
      attributes: [{ name: 'Color', value: '混色' }],
      buyerNote: '要2个白色，2个黑色，黑色字',
    }),
    { search: makeSearch(cupItems().filter(i => !i.sku.startsWith('TKSSCUP500'))), sheet: cupSheet() },
  );
  assert.equal(result.status, 'certain');
  assert.equal(result.multiColor, true);
  assert.deepEqual(result.picks, [
    { sku: 'TKSSCUP350-W', quantity: 2 },
    { sku: 'TKSSCUP350-B', quantity: 2 },
  ]);
});

test('规则 B：多颜色但读不出每种颜色各几个时必须挂起，不能配同色套装', async () => {
  const result = await matchSku(
    cupLine({
      quantity: 4,
      dxmQuantity: 1,
      attributes: [{ name: 'Color', value: 'White' }],
      buyerNote: 'White and Black please',
    }),
    { search: makeSearch(cupItems().filter(i => !i.sku.startsWith('TKSSCUP500'))), sheet: cupSheet() },
  );
  assert.equal(result.status, 'uncertain');
  assert.equal(result.multiColor, true);
  assert.deepEqual(result.picks, []);
  assert.match(result.reason, /多种颜色|同色套装/);
});

test('规则 B：字体颜色不算多颜色，单色白杯+黑色字体仍按白色配对', async () => {
  const result = await matchSku(
    cupLine({
      quantity: 4,
      dxmQuantity: 1,
      attributes: [
        { name: 'Color', value: 'White' },
        { name: 'Font Color', value: 'Black' },
      ],
      personalization: 'Birdie Juice, black font, gold text',
    }),
    { search: makeSearch(cupItems()), sheet: cupSheet() },
  );
  assert.equal(result.status, 'certain');
  assert.equal(result.multiColor, false);
  assert.deepEqual(result.picks, [{ sku: 'TKSSCUP350-W-4pcs', quantity: 1 }]);
});

test('规则 B：变体颜色与备注拆色冲突（Pink vs 2 white, 2 black）时挂起', async () => {
  const result = await matchSku(
    cupLine({
      quantity: 4,
      dxmQuantity: 1,
      attributes: [{ name: 'Color', value: 'Pink' }],
      buyerNote: '2 white, 2 black',
    }),
    { search: makeSearch(cupItems().filter(i => !i.sku.startsWith('TKSSCUP500'))), sheet: cupSheet() },
  );
  assert.equal(result.status, 'uncertain');
  assert.equal(result.multiColor, true);
  assert.deepEqual(result.picks, []);
});

test('规则 B：多颜色某颜色单件缺货时挂起，不降级到同色套装', async () => {
  const items = cupItems()
    .filter(i => !i.sku.startsWith('TKSSCUP500'))
    .map(i => (i.sku === 'TKSSCUP350-B' ? { ...i, stock: 0 } : i));
  const result = await matchSku(
    cupLine({
      quantity: 4,
      dxmQuantity: 1,
      attributes: [{ name: 'Color', value: 'Mix' }],
      personalization: '2 white, 2 black',
    }),
    { search: makeSearch(items), sheet: cupSheet() },
  );
  assert.equal(result.status, 'uncertain');
  assert.equal(result.multiColor, true);
  assert.deepEqual(result.picks, []);
  assert.match(result.reason, /black/);
});

