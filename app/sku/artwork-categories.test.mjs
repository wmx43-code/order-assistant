import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyArtworkSetupReply, artworkProcessReply, artworkSetupMessage, classifiedShipmentArtwork, classifyArtwork, shipmentProcessReview } from './artwork-categories.mjs';

const row = (sku, salesName, process, extra = {}) => ({
  warehouseCodes: [sku], salesName, cells: { C: process }, values: extra,
});
const sheet = { rows: [
  row('TKGSBBQ3', 'BBQ Tools', '雕刻'),
  row('TKMIRROR', 'Mirror', '', { '订单信息属性参数\n': '水晶标，设计面积：背面直径6.5' }),
  row('TKBGiftB', 'Gift Box', '礼盒', { 订单信息组成属性: '印刷、烫金' }),
  row('MIXED', 'Steel Cup', '水晶标/雕刻'),
  row('FABRIC', 'Bag', '雕刻、刺绣'),
  row('OTHER', 'Flask', '普通印刷，闪粉不锈钢'),
] };
const defaults = [{ skuPrefix: 'TKBGiftB', category: 'crystal-label', productName: '磁吸礼盒' }];
const category = (sku, extra) => classifyArtwork({ sku, ...extra }, { sheet, defaults }).category;

test('按仓库 SKU、产品表工艺、明确订单选项和配置规则分流', () => {
  assert.equal(category('TKGSBBQ3-F'), 'engraving');
  assert.equal(category('tkmirror'), 'crystal-label');
  const box = classifyArtwork({ sku: 'TKBGiftB-MP' }, { sheet, defaults });
  assert.equal(box.category, 'crystal-label');
  assert.equal(box.productName, '磁吸礼盒');
  assert.equal(box.product.salesName, 'Gift Box');
  assert.equal(classifyArtwork({ sku: 'TKBGiftB-MP' }, { sheet, defaults,
    overrides: [{ productKeyword: 'Gift Box', category: 'engraving' }],
  }).category, 'engraving');
  assert.equal(category('MIXED', { customization: { attributes: { 工艺: '水晶标' } } }), 'crystal-label');
});

test('多个工艺、未知 SKU 和无关的产品色不猜测类别', () => {
  for (const sku of ['MIXED', 'FABRIC', 'OTHER', 'TKBGiftB2-MP', 'unknown']) {
    assert.equal(category(sku, { customization: { attributes: { color: 'Gold' } } }), null);
  }
  assert.equal(category('TKGSBBQ3', { customization: { attributes: { 工艺: '水晶标' } } }), null);
});

test('真实出图工艺从 ADS 字段或唯一仓库行读取，商品说明和店小秘属性不冒充 ADS 工艺', () => {
  function check(product, options, rows=sheet.rows) {
    const pkg = { productList: [{ productDisplaySku:'UNKNOWN', transactionId:'123', ...product }] };
    const etsy = options && { items: [{ transactionId:'123', props:options, personalization:'Engraving for Alex' }] };
    return shipmentProcessReview([pkg],etsy,{ rows })[0];
  }
  const sku={productDisplaySku:'TKGSBBQ3-F',productName:'BBQ Tools'};
  assert.equal(check({productSubSku:'TKGSBBQ3'},[]).process,'雕刻');
  assert.equal(check({productName:'BBQ Tools'},[]).process,'雕刻');
  assert.equal(check({productName:'Mirror'},[]).process,'水晶标');
  assert.equal(check({productDisplaySku:'MIXED'},[]).process,null);
  assert.match(check(sku,[],[...sheet.rows,row('TKGSBBQ3','Another Tool','雕刻')]).evidence,/匹配到 2 行/u);
  assert.equal(check(sku,[{label:'工艺',value:'待确认'}]).process,null);
  assert.equal(check(sku,[{label:'工艺',value:'雕刻／印刷'}]).process,null);
  assert.equal(check(sku,[{label:'工艺',value:'No engraving'}]).process,'无需定制');
  const conflict=check(sku,[{label:'Process',value:'Crystal Label'}]);
  assert.equal(conflict.process,'水晶标');
  assert.match(conflict.conflict,/写有雕刻.*按 ADS 订单的水晶标/u);
  assert.equal(check({productName:'Unknown'},[{label:'工艺',value:'激光雕刻'}]).process,'雕刻');
  assert.equal(check({attrList:[{pName:'工艺',pValue:'雕刻'}]},false).process,null);
  assert.equal(check({productName:'Unknown'},[]).process,null);
  assert.equal(check({productDisplaySku:'FABRIC'},[]).process,null);
  assert.equal(check({productDisplaySku:'OTHER'},[]).process,'印刷');
  const variantRows=[row('OTHER','Flask','烫银'),row('WAIT','Wait','待定',{订单信息属性参数:'雕刻'})];
  assert.equal(check({productDisplaySku:'OTHER'},[],variantRows).process,'烫银');
  assert.equal(check({productDisplaySku:'WAIT'},[],variantRows).process,null);
});

test('只接受本轮明确的工艺选择，须唯一对应订单与商品', () => {
  const orders=[{orderId:'12345',artworkProcesses:[{process:null},{process:null}]},
    {orderId:'12346',artworkProcesses:[{process:'水晶标'},{process:null}]}];
  for (const text of ['雕刻','第 2 件 雕刻','#12346 第 1 件 雕刻','#12345 第 1 件 雕刻吗？',
    '#12345 第 1 件 用雕刻\n#12346 第 2 件 用雕刻还是印刷','确认保存 JPG','「雕刻」']) {
    assert.deepEqual(artworkProcessReply(orders,text),[]);
  }
  const choices=artworkProcessReply(orders,'「＃１２３４５ 第 1 件 确认用镭雕」\n#12346 第 2 件 工艺是印刷');
  assert.deepEqual(choices.map(({target,process})=>[target.order.orderId,target.index,process]),[['12345',0,'雕刻'],['12346',1,'印刷']]);
});

test('人工确认必须对应唯一待确认行，拒绝疑问和混合无效指令', () => {
  const orders = [
    { orderId: '12345', items: [{ sku: 'A', categoryReason: '未匹配' }, { sku: 'B', category: 'engraving' }] },
    { orderId: '12346', items: [{ sku: 'C', categoryReason: '有多种工艺' }] },
  ];
  assert.match(artworkSetupMessage(orders), /#12346 第 1 件 C/u);
  assert.equal(applyArtworkSetupReply(orders, '水晶标'), false);
  assert.equal(applyArtworkSetupReply(orders, '#12345 第 1 件 水晶标\n#12346 第 1 件 雕刻吗？'), false);
  assert.equal(orders[0].items[0].category, undefined);
  assert.equal(applyArtworkSetupReply(orders, '#12345 第 1 件 水晶标'), true);
  assert.match(artworkSetupMessage(orders), /水晶标镀色或字色待确认/u);
  assert.equal(applyArtworkSetupReply(orders, '#12345 第 1 件 镀银'), true);
  assert.equal(applyArtworkSetupReply(orders, '雕刻'), true);
  assert.equal(orders[0].items[0].category, 'crystal-label');
  assert.equal(orders[0].items[0].crystalFinish, '镀银');
  assert.equal(orders[1].items[0].category, 'engraving');
  assert.equal(artworkSetupMessage(orders), '');
});

function shipmentItems(rows) {
  const items = rows.map(({ sku = 'TKBGiftB-MP', personalization, props = [] }, i) => ({
    sku, personalization, props, transactionId: String(i + 1),
  }));
  const productList = items.map(({ sku, transactionId }) => ({
    productDisplaySku: sku, productUrl: 'https://www.etsy.com/listing/123', transactionId,
  }));
  return classifiedShipmentArtwork([{ productList }], { items }, { sheet, defaults });
}

test('八行水晶标从末尾选项读取 F7 与白色，制作文字保留此前的所有行', () => {
  const texts = Array.from({ length: 8 }, (_, i) => `Name ${i + 1}\nWill you join us?`);
  const items = shipmentItems(texts.map(text => ({ personalization: `${text}\nF7\nWhite` })));
  assert.deepEqual(items.map(item => item.text), texts);
  for (const item of items) {
    assert.equal(item.font, 7);
    assert.equal(item.crystalFinish, '白色');
    assert.deepEqual(item.defaults, ['Design']);
  }
  assert.equal(artworkSetupMessage([{ orderId: '12345', items }]), '');
});

test('水晶标识别定制文字字段的末尾组合，雕刻和普通文字仍按原文处理', () => {
  const [box, engraved, ordinary] = shipmentItems([
    { props: [{ label: 'Name', value: 'Jess / F7 / Rose Gold' }, { label: 'Font Style', value: 'Font 7' }] },
    { sku: 'TKGSBBQ3-F', personalization: 'Label / F7 / White' },
    { personalization: 'Label F7 / White\nWhite House', props: [{ label: 'Color', value: 'Gold' }] },
  ]);
  assert.deepEqual([box.text, box.font, box.crystalFinish], ['Jess', 7, '镀玫瑰金']);
  assert.deepEqual([engraved.text, engraved.font, engraved.crystalFinish], ['Label / F7 / White', 1, undefined]);
  assert.deepEqual([ordinary.text, ordinary.font, ordinary.crystalFinish], ['Label F7 / White\nWhite House', 1, null]);
});

test('水晶标认识无标签的末尾字色、前置字色和同一后缀的两种字色', () => {
  const items = shipmentItems([
    { personalization: 'White House\nWhite' },
    { personalization: 'White House\nWhite\nF7' },
    { personalization: 'White House\nWhite\nF7\nGold' },
    { personalization: 'White' },
  ]);
  assert.deepEqual(items.map(item => [item.text, item.font, item.crystalFinish]), [
    ['White House', 1, '白色'], ['White House', 7, '白色'], ['White House', 7, null], ['White', 1, null],
  ]);
  assert.match(artworkSetupMessage([{ orderId: '12345', items }]), /第 3 件[^；]*字色有冲突（白色、镀金）/u);
});

test('同一订单的同类待确认项合并行号，其他待确认项放在同一条问题', () => {
  const items = shipmentItems([
    { personalization: 'Sample One' },
    { personalization: 'Sample Two\nGold\nSilver' },
    { personalization: 'Sample Three' },
  ]);
  const message = artworkSetupMessage([{ orderId: '12345', items }]);
  const [question] = message.split('\n\n');
  assert.match(question, /^#12345 第 1、3 件：水晶标镀色或字色待确认；第 2 件 [^：]+：水晶标字色有冲突（镀金、镀银）。$/u);
});

test('字体和字色冲突仅汇总待确认行，允许逐项或同一行确认两个选项', () => {
  const items = shipmentItems([
    { personalization: 'Sample\nF7 / White', props: [{ label: 'Font Style', value: 'F6' }, { label: 'Font Color', value: 'Gold' }] },
    { personalization: 'Sample\nF7\nWhite' },
    { personalization: 'Sample\nFont: F9\nF7\nWhite' },
    { personalization: 'Sample\nF7\nWhite', props: [{ label: 'Font Color', value: 'Silver' }] },
  ]);
  const orders = [{ orderId: '12345', items }];
  const message = artworkSetupMessage(orders);
  assert.match(message, /第 1 件[^\n]*字体有冲突（F7、F6）[^\n]*字色有冲突（镀金、白色）/u);
  assert.doesNotMatch(message, /第 2 件/u);
  assert.match(message, /第 3 件[^\n]*字体有冲突（F7、F9）/u);
  assert.match(message, /第 4 件[^\n]*字色有冲突（镀银、白色）/u);
  assert.equal(applyArtworkSetupReply(orders, '#12345 第 1 件 F7\n#12345 第 2 件 镀银'), false);
  assert.equal(items[0].font, null);
  assert.equal(applyArtworkSetupReply(orders, '#12345 第 1 件 F7\n#12345 第 3 件 F9'), true);
  assert.equal(items[0].crystalFinish, null);
  assert.match(artworkSetupMessage(orders), /第 1 件[^\n]*字色有冲突/u);
  assert.equal(applyArtworkSetupReply(orders, '#12345 第 1 件 White\n#12345 第 4 件 镀银'), true);
  assert.equal(artworkSetupMessage(orders), '');
  assert.equal(items[0].font, 7);
  assert.equal(items[0].crystalFinish, '白色');
  assert.equal(items[2].font, 9);
  assert.equal(items[3].crystalFinish, '镀银');

  const combined = [{ orderId: '12346', items: shipmentItems([{
    personalization: 'Sample\nF7 / White', props: [{ label: 'Font Style', value: 'F6' }, { label: 'Font Color', value: 'Gold' }],
  }]) }];
  assert.equal(applyArtworkSetupReply(combined, 'F6 / Gold'), true);
  assert.equal(artworkSetupMessage(combined), '');
});
