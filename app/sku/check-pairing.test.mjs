// 配对检查测试：none / ok / wrong / uncertain 四种结果和边界。
// 运行：node --test app/sku
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPairing } from './check-pairing.mjs';
import { missingProductSheet } from './product-sheet.mjs';
import { normalizeText } from './text.mjs';

function makeSearch(items) {
  return async (keyword, type) => {
    const query = normalizeText(keyword);
    if (!query) return [];
    return items.filter(item => {
      const sku = normalizeText(item.sku);
      const name = normalizeText(item.name || '');
      if (type === '商品名称') return name.includes(query) || query.includes(name);
      return sku.includes(query) || name.includes(query);
    });
  };
}

function item(sku, name, extra = {}) {
  return { sku, name, ...extra };
}

const giftBoxes = [
  item('TKBGiftB-MBL', 'Gift Box Marble'),
  item('TKBGiftB-MBL-6pcs', 'Gift Box Marble 6pcs'),
  item('TKBGiftB-MBL-12pcs', 'Gift Box Marble 12pcs'),
];

test('没配过返回 none', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12 },
    null,
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'none');
  assert.equal(result.expected.status, 'certain');
});

test('已配 12pcs 且 D=1、E=12 时返回 ok', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    [{ sku: 'TKBGiftB-MBL-12pcs', quantity: 1 }],
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'ok');
});

test('currentPairing 接受裸字符串（按 1 组算）', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    'TKBGiftB-MBL-12pcs',
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'ok');
});

test('currentPairing 接受裸对象 { sku, quantity }', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL-6pcs', title: 'Gift Box', quantity: 2, dxmQuantity: 2 },
    { sku: 'TKBGiftB-MBL-6pcs', quantity: 2 },
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'ok');
  assert.equal(result.currentPieces, 12);
});

test('currentPairing 是空字符串时按没配对处理', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    '   ',
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'none');
});

test('规则 A：D=1、E=12 时用 6pcs×2 组数与规格不符，返回 wrong', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    [{ sku: 'TKBGiftB-MBL-6pcs', quantity: 2 }],
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'wrong');
  assert.equal(result.currentPieces, 12);
});

test('件数不对返回 wrong', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 12 },
    [{ sku: 'TKBGiftB-MBL', quantity: 1 }],
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'wrong');
  assert.match(result.reason, /件数不对/);
});

test('颜色不对返回 wrong', async () => {
  const items = [
    item('TKBGiftB-MBL-Black-12pcs', 'Gift Box Black 12pcs'),
    item('TKBGiftB-MBL-White-12pcs', 'Gift Box White 12pcs'),
  ];
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, attributes: { color: 'White' } },
    [{ sku: 'TKBGiftB-MBL-Black-12pcs', quantity: 1 }],
    { search: makeSearch(items) },
  );
  assert.equal(result.verdict, 'wrong');
  assert.match(result.reason, /颜色不符/);
});

test('认不出当前 SKU 是不是同一商品时返回 uncertain', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 1 },
    [{ sku: 'WEIRD-1234', quantity: 1 }],
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'uncertain');
  assert.match(result.reason, /无法确认和订单商品是同一个/);
});

test('没有产品表时，需要查表确认的行按 uncertain 处理并说明未导入', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 1 },
    [{ sku: 'WEIRD-1234', quantity: 1 }],
    { search: makeSearch(giftBoxes), sheet: missingProductSheet() },
  );
  assert.equal(result.verdict, 'uncertain');
  assert.match(result.reason, /未导入产品表/);
});

test('规则拿不准但当前配对不矛盾时返回 ok', async () => {
  const items = [
    item('TKBGiftB-MBL-12pcs-A', 'Gift Box Design A 12pcs'),
    item('TKBGiftB-MBL-12pcs-B', 'Gift Box Design B 12pcs'),
  ];
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12, dxmQuantity: 1 },
    [{ sku: 'TKBGiftB-MBL-12pcs-A', quantity: 1 }],
    { search: makeSearch(items) },
  );
  assert.equal(result.expected.status, 'uncertain');
  assert.equal(result.verdict, 'ok');
});

test('配对数量不是正整数时返回 uncertain', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12 },
    [{ sku: 'TKBGiftB-MBL-12pcs', quantity: 0 }],
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'uncertain');
  assert.match(result.reason, /不是正整数/);
});

test('当前配对能通过产品表确认商品身份', async () => {
  const sheet = {
    rows: [{
      rowNumber: 2,
      salesName: '菜板\n\ncutting board',
      warehouseSku: 'CT-J-12(cuttingboard-榉木-12inch)',
      warehouseCodes: ['CT-J-12', 'CT-J'],
    }],
  };
  const result = await checkPairing(
    { platformSku: 'TKHNcuttingboard_4wbox', title: 'Personalized Cutting Board', quantity: 1 },
    [{ sku: 'CT-J-12', quantity: 1 }],
    { search: makeSearch([item('CT-J-12', 'Cutting Board 榉木 12inch')]), sheet },
  );
  assert.equal(result.verdict, 'ok');
});

test('一个商品行配了多个库存商品时返回 wrong', async () => {
  const result = await checkPairing(
    { platformSku: 'TKBGiftB-MBL', title: 'Gift Box', quantity: 12 },
    [
      { sku: 'TKBGiftB-MBL-12pcs', quantity: 1 },
      { sku: 'TKBGiftB-MBL-6pcs', quantity: 2 },
    ],
    { search: makeSearch(giftBoxes) },
  );
  assert.equal(result.verdict, 'wrong');
  assert.match(result.reason, /只能配一个库存商品/);
});

test('标题四件、当前只配了单件时返回 wrong', async () => {
  const result = await checkPairing(
    { platformSku: 'TKHNpatula_4wbox', title: 'Four-Piece Kitchen Utensil Set', quantity: 1 },
    [{ sku: 'TKHNpatula-Black', quantity: 1 }],
    { search: makeSearch([item('TKHNpatula-Black', 'Black Kitchen Utensil')]) },
  );
  assert.equal(result.verdict, 'wrong');
  assert.match(result.reason, /件数不对/);
});

test('当前配的是已有的四件组合商品时返回 ok', async () => {
  const items = [
    item('TKHNpatula-Black', 'Black Kitchen Utensil'),
    item('TKHNpatula-4pcs(组合)', 'Four-Piece Kitchen Utensil Set (组合)'),
  ];
  const result = await checkPairing(
    { platformSku: 'TKHNpatula_4wbox', title: 'Four-Piece Kitchen Utensil Set', quantity: 1 },
    [{ sku: 'TKHNpatula-4pcs(组合)', quantity: 1 }],
    { search: makeSearch(items) },
  );
  assert.equal(result.verdict, 'ok');
});

test('订单没写一组几件、当前 SKU 是 N 件装时先挂起而不是判错', async () => {
  const result = await checkPairing(
    { platformSku: 'TKNAPS_1', title: 'Paper Napkins', quantity: 1 },
    [{ sku: 'TKNAPS-B-20', quantity: 1 }],
    { search: makeSearch([item('TKNAPS-B-20', 'Napkins B series 20 张')]) },
  );
  assert.equal(result.verdict, 'uncertain');
  assert.match(result.reason, /没有写明一组几件/);
});

test('颜色代码配对：白色杯 E=4、D=1（SHOP02）配 TKSSCUP350-W-4pcs 返回 ok', async () => {
  const items = [
    item('TKSSCUP350-W', '白色'),
    item('TKSSCUP350-B', '黑色'),
    item('TKSSCUP350-lid', '透明翻片白皮圈'),
    item('TKSSCUP350-W-4pcs'),
    item('TKSSCUP350-lid-4pcs'),
  ];
  const sheet = {
    rows: [{
      rowNumber: 217,
      salesName: 'Stainless Steel Pint Cup',
      warehouseSku: 'TKSSCUP350\nTKSSCUP350-lid （盖子）',
      warehouseCodes: ['TKSSCUP350', 'TKSSCUP350-lid'],
      cells: { H: 'TKSSCUP350-W 白色' },
    }],
  };
  const result = await checkPairing(
    {
      platformSku: 'ANCUP-9',
      title: 'Personalized Stainless Steel Mini Pint Cup',
      quantity: 4,
      dxmQuantity: 1,
      attributes: [{ name: 'Color', value: 'White' }, { name: 'Font Color', value: 'Black' }],
    },
    [{ sku: 'TKSSCUP350-W-4pcs', quantity: 1 }],
    { search: makeSearch(items), sheet },
  );
  assert.equal(result.expected.status, 'certain');
  assert.equal(result.verdict, 'ok');
});

test('规则 A：E=4、D=4 时配单件×4 判 ok，配 4pcs×1 判 wrong；E=4、D=2 判 uncertain', async () => {
  const items = [
    item('TKSSCUP350-W', '白色'),
    item('TKSSCUP350-W-4pcs'),
  ];
  const baseLine = {
    platformSku: 'TKSSCUP350',
    title: 'Stainless Steel Mini Pint Cup',
    quantity: 4,
    attributes: [{ name: 'Color', value: 'White' }],
  };
  const singleOk = await checkPairing(
    { ...baseLine, dxmQuantity: 4 },
    [{ sku: 'TKSSCUP350-W', quantity: 4 }],
    { search: makeSearch(items) },
  );
  assert.equal(singleOk.verdict, 'ok');

  const bundleWrong = await checkPairing(
    { ...baseLine, dxmQuantity: 4 },
    [{ sku: 'TKSSCUP350-W-4pcs', quantity: 1 }],
    { search: makeSearch(items) },
  );
  assert.equal(bundleWrong.verdict, 'wrong');
  assert.deepEqual(bundleWrong.expected.picks, [{ sku: 'TKSSCUP350-W', quantity: 4 }]);

  const mismatch = await checkPairing(
    { ...baseLine, dxmQuantity: 2 },
    [{ sku: 'TKSSCUP350-W', quantity: 2 }],
    { search: makeSearch(items) },
  );
  assert.equal(mismatch.verdict, 'uncertain');
  assert.match(mismatch.reason, /Etsy 购买数量为 4.*店小秘当前数量为 2/);
});

test('规则 B：多颜色订单已配单色 4pcs 套装判 wrong；已配正确多色单件判 ok', async () => {
  const items = [
    item('TKSSCUP350-W', '白色'),
    item('TKSSCUP350-B', '黑色'),
    item('TKSSCUP350-W-4pcs'),
  ];
  const resolvedLine = {
    platformSku: 'TKSSCUP350',
    title: 'Stainless Steel Mini Pint Cup',
    quantity: 4,
    dxmQuantity: 1,
    attributes: [{ name: 'Color', value: 'Mix colors' }],
    personalization: '2 white, 2 black',
  };
  const wrongBundle = await checkPairing(
    resolvedLine,
    [{ sku: 'TKSSCUP350-W-4pcs', quantity: 1 }],
    { search: makeSearch(items) },
  );
  assert.equal(wrongBundle.verdict, 'wrong');
  assert.deepEqual(wrongBundle.expected.picks, [
    { sku: 'TKSSCUP350-W', quantity: 2 },
    { sku: 'TKSSCUP350-B', quantity: 2 },
  ]);

  const okMulti = await checkPairing(
    resolvedLine,
    [{ sku: 'TKSSCUP350-W', quantity: 2 }, { sku: 'TKSSCUP350-B', quantity: 2 }],
    { search: makeSearch(items) },
  );
  assert.equal(okMulti.verdict, 'ok');

  const unresolvedWrong = await checkPairing(
    {
      platformSku: 'TKSSCUP350',
      title: 'Stainless Steel Mini Pint Cup',
      quantity: 4,
      dxmQuantity: 1,
      attributes: [{ name: 'Color', value: 'White, Black' }],
    },
    [{ sku: 'TKSSCUP350-W-4pcs', quantity: 1 }],
    { search: makeSearch(items) },
  );
  assert.equal(unresolvedWrong.verdict, 'wrong');
  assert.match(unresolvedWrong.reason, /多种颜色.*不能配单色商品或同色套装/);
});

test('配对检查用 matchSku 学到的代码含义，不按通用缩写误判', async () => {
  const items = [item('TKX-B', '蓝色'), item('TKX-B-2pcs')];
  const result = await checkPairing(
    { platformSku: 'TKX', title: 'Gift', quantity: 2, dxmQuantity: 1, attributes: { color: 'Blue' } },
    [{ sku: 'TKX-B-2pcs', quantity: 1 }],
    { search: makeSearch(items) },
  );
  assert.equal(result.expected.status, 'certain');
  assert.deepEqual(result.expected.picks, [{ sku: 'TKX-B-2pcs', quantity: 1 }]);
  assert.equal(result.verdict, 'ok');
});
