import test from 'node:test';
import assert from 'node:assert/strict';
import { salesWindow, summarizeSales } from './dxm-sales.mjs';
import { readShopPage } from './dxm-shop.mjs';

const period = salesWindow(new Date('2026-12-12T20:24:43Z'));
const origin = 'https://www.dianxiaomi.com';
const item = { productUrl:'https://www.etsy.com/listing/123456/test', productName:'Pizza Cutter', productDisplaySku:'PC', quantity:3 };
const pkg = { shopId:'77', platform:'etsy', id:'88', orderId:'12345', orderCreateTime:period.start, orderPayTime:period.start+1000,
  orderAmount:12.99, orderUnit:'USD', orderState:'shipped', productList:[item], buyerName:'buyer name' };
function project(t, rows) {
  const loc = globalThis.location;
  t.after(()=>{ if (loc) globalThis.location=loc; else delete globalThis.location; });
  globalThis.location={origin};
  t.mock.method(globalThis,'fetch',async()=>({ ok:true, json:async()=>({code:0, data:{page:{
    totalSize:rows.length, pageSize:100, pageNo:1, list:rows.map((row,i)=>({...pkg,id:String(i+1),...row})),
  }}}) }));
  return readShopPage(origin,'Kitchen',{shopId:'77',pageNo:1},period);
}

test('店小秘按北京时间取七个自然日，包裹拆分不重复计算订单和金额，按 SKU 及链接分别合并',async t=>{
  const page=await project(t,[{}, {orderCreateTime:period.start-1},{orderCreateTime:period.end+1},
    {productList:[{...item,quantity:1},{...item,addGift:1}]},
    {orderId:'22222',orderCreateTime:period.end,productList:[{...item,productDisplaySku:'Other',cancelCount:1}]}]);
  assert.doesNotMatch(JSON.stringify(page),/buyer name/);
  const report=summarizeSales(page.list.filter(p=>p.orderId),period);
  assert.equal(report.days[0].date,'2026-12-07');
  assert.equal(report.days[6].date,'2026-12-13');
  assert.deepEqual(report.days.map(d=>d.units),[4,0,0,0,0,0,2]);
  assert.equal(report.orders,2);
  assert.equal(report.units,6);
  assert.equal(report.revenue,null);
  assert.deepEqual(report.products.map(p=>[p.key,p.units,p.orders]),[['PC',4,1],['Other',2,1]]);
  assert.equal(report.listings[0].units,6);
  assert.equal(report.listings[0].key,'123456');
  assert.equal(summarizeSales([page.list[0],page.list[3]],period).revenue,12.99);
  assert.doesNotMatch(JSON.stringify(report),/22222|orderId|buyerName/);
});

test('退款、搁置、取消、未支付、补寄和赠品不进入热销排行', async t=>{
  const {list}=await project(t,[{orderState:'refound'},{orderStatePlatform:'Canceled'},{refunded:2},
    {orderPayTime:null},{isVoided:1},{isFree:1},{isRemoved:1},{refundAmount:1},{productList:[{...item,addGift:true}]},{}]);
  const report=summarizeSales(list,period);
  assert.equal(report.excluded,9);
  assert.equal(report.orders,1);
  assert.equal(report.units,3);
  assert.equal(report.revenue,12.99);
});
test('店小秘拒绝跨店包裹',async t=>{
  await assert.rejects(project(t,[{shopId:'99'}]),/所选店铺以外/);
});
