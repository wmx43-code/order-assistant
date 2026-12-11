import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orderCustomizationText } from './order-customization-text.mjs';
import { requestedCrystalFinish } from './crystal-finishes.mjs';

const product = { salesName: 'Gift Box', cells: {
  H: 'S: 22*16.5*8.8cm\nM: 24*17.5*10.5cm\nL: 29*22*10.5cm',
  I: 'TKBGiftB-P粉色\nTKBGiftB-Be米色\nTKBGiftB-BL黑色\nTKBGiftB-MP粉色\nTKBGiftB-MBe米色\nTKBGiftB-MBL黑色',
} };

test('中文定制 TXT 用产品表尺寸和 Etsy 商品色、镀色、数量与定制文字', () => {
  const pink = { 'box color / font color': 'Pink / Gold' };
  const beige = { 'box color': 'Beige', 'font color': 'Silver', size: 'Medium' };
  const black = { 'box color': 'Black', 'font color': 'Silver', size: '24 × 17.5 × 10.5 cm' };
  const items = [pink, beige, black].map((attributes,i) => {
    const row = { sku: ['TKBGiftB-MP','TKBGiftB-MBe','TKBGiftB-MBL'][i], pieces: 1, category: 'crystal-label',
      text: ['Name One','Name Two','Name Three'][i], productName: '磁吸礼盒', product,
      customization: { attributes, quantity: 1 }, defaults: ['Design'] };
    return { ...row, crystalFinish: requestedCrystalFinish(row) };
  });
  const proofs = items.map(() => ({ font: 'Canva Script' }));
  const txt = orderCustomizationText('1234567890',items,proofs);
  assert.equal(txt.text.split('\r\n')[0], '1234567890，磁吸礼盒（24*17.5*10.5cm）1个粉色（镀金），磁吸礼盒（24*17.5*10.5cm）1个米色（镀银），磁吸礼盒（24*17.5*10.5cm）1个黑色（镀银）');
  assert.match(txt.text, /文字「Name Two」，字体 Canva Script/u);
  assert.deepEqual(txt.missing, []);
});

test('水晶标 TXT 分别写入盒色、字色和买家所选印刷位置', () => {
  const txt = orderCustomizationText('1234567890', [{
    sku: 'TKBGiftB-P-S++', category: 'crystal-label', product, productName: '磁吸礼盒',
    crystalFinish: '白色', text: 'Sample Name\nWill you join us?', pieces: 1, font: 7, defaults: ['Design'],
    customization: { quantity: 1, attributes: {
      color: 'Pink(S)', 'customization style': 'Top + Inside',
      personalization: 'Sample Name\nWill you join us?\nF7\nWhite',
    } },
  }], []);
  assert.match(txt.text, /磁吸礼盒（22\*16.5\*8.8cm）1个粉色（白色）/u);
  assert.match(txt.text, /文字「Sample Name Will you join us\?」，字体 订单 Font 7，印刷位置「Top \+ Inside」/u);
  assert.doesNotMatch(txt.text, /买家备注/u);
  assert.deepEqual(txt.missing, []);
});

test('雕刻 TXT 保留买家定制要求，缺失字段标记待确认', () => {
  const txt = orderCustomizationText('1234567890',[{
    product: { salesName: ' 木质锅铲 ', cells: { H: '定制印区：2*15cm' } }, sku: 'ENGRAVING-SKU',
    category: 'engraving', text: '刻字示例\n第二行', pieces: 1, font: 2, defaults: ['Design'],
    customization: { attributes: { 'font color': 'Gold', personalization: '第一行居中\n电话：00000000' } },
  }],[{ font: 'Verified Typeface', design: 'Verified Icon' }]);
  assert.match(txt.text,/木质锅铲（尺寸待确认）数量待确认颜色待确认（雕刻）/u);
  assert.match(txt.text,/文字「刻字示例 第二行」，字体 Verified Typeface，图案 Verified Icon，买家备注「第一行居中」/u);
  assert.doesNotMatch(txt.text,/2\*15cm|00000000/u);
  assert.deepEqual(txt.missing,['第 1 件 尺寸、颜色、数量']);
});

test('无明确产品尺寸和中文品名，或同一行商品色冲突时保留待确认', () => {
  const txt = orderCustomizationText('1234567890',[{
    sku: 'X-MP', title: 'Random Product', text: 'Text', category: 'engraving',
    product: { salesName: 'Gift Box', cells: { C: '雕刻', H: product.cells.H } },
    customization: { quantity: 1, attributes: { 'product color': 'pink', 'primary color': 'black' } },
  }],[{}]);
  assert.match(txt.text,/中文品名待确认（尺寸待确认）1个颜色待确认（雕刻）/u);
  assert.deepEqual(txt.missing, ['第 1 件 中文品名、尺寸、颜色、字体、图案']);
});
