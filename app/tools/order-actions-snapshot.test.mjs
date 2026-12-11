import assert from 'node:assert/strict';
import test from 'node:test';
import { artworkItems } from '../../lib/order-artwork.mjs';

const listing = 'https://www.etsy.com/listing/1234';
const props = (font, design) => [
  {label:'Font Option', value:font}, {label:'Design Option', value:design}, {label:'Text', value:'Sample'},
];
function product(font, design) {
  return {productUrl:listing, productDisplaySku:'same-sku', attrList:props(font,design).map(({label,value})=>({pName:label,pValue:value}))};
}
function row(id, font, design) {
  return {transactionId:id, sku:'same-sku', props:props(font,design), image:`image-${id}`};
}

test('同一订单相同 SKU 的两条商品行按各自 Etsy 选项对照，保留对应缩略图', () => {
  const packages=[{productList:[product('F6','2'),product('F5','3')]}];
  const order={items:[row('10','F5','3'),row('20','F6','2')]};
  const items=artworkItems(packages,order);
  assert.deepEqual(items.map(i=>[i.transactionId,i.font,i.design,i.image,i.defaults]),[
    ['20',6,2,'image-20',[]],['10',5,3,'image-10',[]],
  ]);
});

test('交易号已匹配时采用快照选项，不能回退到店小秘旧选项', () => {
  const packages=[{productList:[{...product('F1','1'),transactionId:'20'}]}];
  const [item]=artworkItems(packages,{items:[row('20','F6','2')]});
  assert.deepEqual([item.font,item.design],[6,2]);
});

test('无法区分相同 SKU 的定制项时停止；快照缺商品行时停止', () => {
  const packages=[{productList:[product('F5','2')]}];
  assert.throws(()=>artworkItems(packages,{items:[row('10','F5','2'),row('20','F5','2')]}),/唯一对应/);
  assert.throws(()=>artworkItems(packages,{items:[]}),/唯一对应/);
});
