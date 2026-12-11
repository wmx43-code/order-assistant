import assert from 'node:assert/strict';
import test from 'node:test';
import { createReviewApi, reviewDeclaration, reviewDetail } from './dxm-review.mjs';
import { createReviewWorkflow } from '../app/tools/review-tools.mjs';
import { setDeclareSettings } from '../app/sku/declare.mjs';

const data = {parentOrder:{idStr:'111',shopId:22,platform:'amazon',orderState:'paid',storageId:7,productList:[{
  idStr:'333',productCount:1,productId:'platform-product',stockProductId:'variant',productDisplaySku:'SPOON',productSku:'SPOON',
  customsForm:{nameEn:'Kraft bag',nameCh:'牛皮纸袋',hsCode:'123',isBattery:0,declaredValue:3,weight:12},
}]}};

test('配对、报关、审核预演都只构造请求，真实报关仅替换单件值',async()=>{
  const sent=[];
  const api=createReviewApi({transport:async request=>{sent.push(request);}});
  const [row]=reviewDetail(data,'111').rows;
  const item={id:'987654321012345678',sku:'SPOON-4pcs'};
  await assert.rejects(api.repairSku(row,item,{quantity:2,dryRun:false}),/编辑\/追加/);
  const pair=await api.pairSku(row,item,{quantity:1,dryRun:true});
  assert.deepEqual(await api.repairSku(row,item,{quantity:1,dryRun:true}),pair);
  assert.equal(pair.fields.productId,item.id);
  assert.equal(pair.fields.orderCount,'1');
  const updated={...row,unitPrice:1.5,unitWeight:20};
  const [preview]=await api.saveDeclaration('111',[updated],{dryRun:true});
  const audit=await api.audit('111',{dryRun:true});
  assert.deepEqual(audit.fields,{packageId:'111'});
  assert.deepEqual(sent,[]);
  await api.saveDeclaration('111',[updated],{dryRun:false});
  assert.deepEqual(sent,[preview]);
  assert.deepEqual(preview.fields,{orderId:'111',sku:'SPOON',displaySku:'SPOON',nameCh:'牛皮纸袋',nameEn:'Kraft bag',hsCode:'123',isBattery:'0',isAddProduct:'0',declaredValue:'1.5',weight:'20'});
});

test('按配对库存总数回读四件装，阻止把 4 组当一组，识别共用配对记录',async()=>{
  const raw=structuredClone(data), [product]=raw.parentOrder.productList;
  Object.assign(product,{productCount:4,relationCount:4,dxmCpr:{id:'55',sku:'CUP-4pcs',orderNum:4}});
  const [row]=reviewDetail(raw,'111').rows;
  assert.equal(row.currentQuantity,4);
  const sent=[];
  const api=createReviewApi({transport:async request=>sent.push(request)});
  for (const dryRun of [true,false]) await assert.rejects(api.pairSku(row,{id:'55',sku:'CUP-4pcs'},{quantity:1,dryRun}),/沿用当前数量/);
  assert.deepEqual(sent,[]);
  product.dxmCpr.orderNum=1;
  assert.throws(()=>reviewDetail(raw,'111'),/不一致/);
  product.relationCount=1;
  raw.parentOrder.orderId='ORDER';
  const [corrected]=reviewDetail(raw,'111',[{orderId:'ORDER',items:[{sku:'SPOON',quantity:4}]}]).rows;
  assert.deepEqual([corrected.quantity,corrected.currentQuantity,corrected.pairFields.orderCount],[4,1,1]);
  raw.parentOrder.productList.push({...structuredClone(product),idStr:'334'});
  assert.throws(()=>reviewDetail(raw,'111'),/共用库存配对/);
});

test('按订单号和唯一平台行取原始件数，重复 SKU 仅在交易号能逐行匹配时可用',()=>{
  const raw = structuredClone(data), order = raw.parentOrder, [product] = order.productList;
  order.orderId = 'O';
  const snapshot = [{orderId:'O',items:[{sku:'SPOON',quantity:'4',transactionId:'T1'}]}];
  const read = (orders=snapshot) => reviewDetail(raw,'111',orders).rows.map(row=>row.quantity);
  assert.deepEqual(read(),[4]);
  assert.deepEqual(read([]),[null]);
  assert.deepEqual(read([{...snapshot[0],orderId:'OTHER'}]),[null]);
  assert.deepEqual(read([snapshot[0],snapshot[0]]),[null]);
  for (const quantity of ['0','1.5',null]) assert.deepEqual(read([{orderId:'O',items:[{sku:'SPOON',quantity}]}]),[null]);
  order.isSplit = true;
  assert.deepEqual(read(),[null]);
  order.isSplit = false;
  const second = {...product,idStr:'334'};
  order.productList.push(second);
  assert.deepEqual(read(),[null,null]);
  snapshot[0].items.push({sku:'SPOON',quantity:2,transactionId:'T2'});
  assert.deepEqual(read(),[null,null]);
  product.transactionId='T1'; second.transactionId='T2';
  assert.deepEqual(read(),[4,2]);
});

test('两行按原始购买件数分摊，再按各自的店小秘表头数量换算',()=>{
  const result = reviewDeclaration('AU',[
    {lineId:'A',sku:'SET-3pcs',quantity:3,customsQuantity:1},
    {lineId:'B',sku:'B',quantity:2,customsQuantity:2},
  ]);
  assert.deepEqual(result.rows.map(r=>[r.unitValueUsd,r.unitWeightG,r.valueUsd,r.weightG]),[[0.9,12,0.9,12],[0.3,4,0.6,8]]);
});

test('法国订单按报关行重新分摊时继续使用欧盟金额和重量', t => {
  setDeclareSettings({ eu: { valueUsd: 5, weightG: 50 }, other: { valueUsd: 2, weightG: 20 } });
  t.after(() => setDeclareSettings(null));
  const result = reviewDeclaration('FR', [
    { lineId: 'A', sku: 'SET-3pcs', quantity: 3, customsQuantity: 1 },
    { lineId: 'B', sku: 'B', quantity: 2, customsQuantity: 2 },
  ]);
  assert.equal(result.region, 'eu');
  assert.deepEqual(result.rows.map(row => [row.unitValueUsd, row.unitWeightG]), [[3, 30], [1, 10]]);
});

test('发货清单中同一行有两条记录时阻止审核',()=>{
  const raw = structuredClone(data);
  const [row] = raw.parentOrder.productList;
  raw.parentOrder.otherProductList = [row, {...row, productCount:2}];
  assert.throws(()=>reviewDetail(raw,'111'),/商品行标识重复/);
});

test('数量编辑仅允许修正库存组数等于店小秘数量 D，禁止改动 D，并保留整张发货清单和预演保护',async t=>{
  const raw=structuredClone(data), order=raw.parentOrder, [product]=order.productList;
  // 订单行 D=4，当前独立发货清单里库存组数误为 1（已配正确 SKU）
  Object.assign(product,{productCount:4});
  const shipped={...structuredClone(product),productCount:1,relationCount:1,dxmCpr:{sku:'CUP',productId:'123',orderNum:1}};
  order.otherProductList=[shipped];
  const detail=reviewDetail(raw,'111');
  assert.equal(detail.rows[0].dxmQuantity,4);
  assert.equal(detail.rows[0].currentQuantity,1);
  const gift={idStr:'334',addProduct:true,addGift:true,productCount:2,dxmCpr:{sku:'GIFT',productId:'456'}};
  const formOrder={...structuredClone(order),productList:[structuredClone(shipped),gift]};
  const fixToD=[{rowId:'333',sku:'CUP',productId:'123',quantity:4}];
  const writes=[];
  const api=createReviewApi({transport:async request=>{
    if (request.path.endsWith('/showAddProduct.json')) return structuredClone(formOrder);
    writes.push(request);
  }});
  const preview=await api.saveShippingQuantities(detail,fixToD,{dryRun:true});
  assert.deepEqual(preview.fields,{packageId:'111',param:'0±4±123±333±2;1±2±456±334±1',addFromOrderDetail:'1'});
  // 禁止把店小秘数量 D=4 改为 1
  await assert.rejects(api.saveShippingQuantities(detail,[{...fixToD[0],quantity:1}],{dryRun:true}),/禁止修改店小秘订单行数量/);
  // 已经等于 D 时也不允许再走编辑/追加
  const sameRaw=structuredClone(data);
  Object.assign(sameRaw.parentOrder.productList[0],{productCount:4,relationCount:4,dxmCpr:{sku:'CUP',productId:'123',orderNum:4}});
  const sameDetail=reviewDetail(sameRaw,'111');
  const sameApi=createReviewApi({transport:async request=>{
    if (request.path.endsWith('/showAddProduct.json')) return structuredClone(sameRaw.parentOrder);
    writes.push(request);
  }});
  await assert.rejects(sameApi.saveShippingQuantities(sameDetail,[{rowId:'333',sku:'CUP',productId:'123',quantity:1}],{dryRun:true}),/禁止修改店小秘订单行数量/);
  await assert.rejects(sameApi.saveShippingQuantities(sameDetail,[{rowId:'333',sku:'CUP',productId:'123',quantity:4}],{dryRun:true}),/禁止修改店小秘订单行数量/);
  formOrder.productList[1].productCount=3;
  await assert.rejects(api.saveShippingQuantities(detail,fixToD,{dryRun:false,expectedRequest:preview}),/清单已变化/);
  await assert.rejects(api.saveShippingQuantities(detail,[{...fixToD[0],productId:'124'}],{dryRun:false}),/尚未配对/);
  await assert.rejects(api.saveShippingQuantities(detail,[{...fixToD[0],quantity:0}],{dryRun:false}),/无效/);
  formOrder.isSplit=true;
  await assert.rejects(api.saveShippingQuantities(detail,fixToD,{dryRun:false}),/禁止编辑/);
  formOrder.isSplit=false;
  const before=process.env.ORDER_ACTION_REHEARSAL;
  t.after(()=>{if (before === undefined) delete process.env.ORDER_ACTION_REHEARSAL; else process.env.ORDER_ACTION_REHEARSAL=before;});
  process.env.ORDER_ACTION_REHEARSAL='1';
  const simulated=await api.saveShippingQuantities(detail,fixToD,{dryRun:false});
  assert.equal(simulated.rehearsal,true);
  assert.equal(simulated.path,preview.path);
  assert.deepEqual(writes,[]);
});

test('reviewDetail 透传 dxmQuantity、Etsy 个性化文字和买家备注',()=>{
  const raw=structuredClone(data);
  Object.assign(raw.parentOrder,{orderId:'44444',buyerMessage:'2 white, 2 black'});
  raw.parentOrder.productList[0].productCount=1;
  const detail=reviewDetail(raw,'111',[{
    orderId:'44444',
    note:'gift note',
    items:[{sku:'SPOON',quantity:'4',personalization:'White x2, Black x2'}],
  }]);
  const [row]=detail.rows;
  assert.equal(row.quantity,4);
  assert.equal(row.dxmQuantity,1);
  assert.equal(row.personalization,'White x2, Black x2');
  assert.match(row.buyerNote,/2 white, 2 black/);
  assert.match(row.buyerNote,/gift note/);
});

test('审核写接口逐行核实实际保存凭据、新鲜配对和当前报关规则',async()=>{
  for (const scenario of ['缺配对','未实存','错误金额','少保存一行']) {
    const raw=structuredClone(data);
    Object.assign(raw.parentOrder,{buyerCountry:'GB',platform:'etsy',orderId:'44444'});
    const product=raw.parentOrder.productList[0];
    product.dxmCpr={sku:'SPOON'};
    const writes=[];
    const api=createReviewApi({loadShopOrders:()=>[{orderId:'44444',items:[{sku:'SPOON',quantity:1},{sku:'FORK',quantity:1}]}],transport:async request=>{
      if (request.path.endsWith('/userIn.json')) return {shopMap:{22:{id:22,platform:'etsy',merchantUserName:'ExampleShop'}}};
      if (request.path.endsWith('/detail.json')) return structuredClone(raw);
      if (request.path.endsWith('/updateCustomForm.json')) Object.assign(product.customsForm,{declaredValue:request.fields.declaredValue,weight:request.fields.weight});
      writes.push(request.path);
    }});
    const [row]=(await api.getReviewDetail('111')).rows;
    const receipt=await api.saveDeclaration('111',[{...row,unitPrice:scenario==='错误金额'?3:1.5,unitWeight:20}],{dryRun:scenario==='未实存'});
    if (scenario==='缺配对') delete product.dxmCpr;
    if (scenario==='少保存一行') raw.parentOrder.productList.push({...structuredClone(product),idStr:'334',productDisplaySku:'FORK'});
    const snapshot=await api.getReviewDetail('111');
    await assert.rejects(api.audit('111',{dryRun:false,receipt,snapshot}),/未配对|保存记录/);
    assert.ok(!writes.includes('/api/package/audit.json'),scenario);
  }
});

test('绑定店铺按平台及真实商户名匹配，同名跨平台店铺不能越界',async()=>{
  const shops=[{id:1,platform:'amazon',name:'Same',merchantUserName:'Same'}, {id:2,platform:'etsy',name:'Same',merchantUserName:'Same'}];
  const api=createReviewApi({transport:async request=>{
    if (request.method==='GET') return {shopMap:Object.fromEntries(shops.map(s=>[s.id,s]))};
    assert.equal(request.fields.shopId,'2');
    return {page:{pageNo:1,list:[],totalSize:0}};
  }});
  await assert.rejects(api.listPendingReview({shop:'Same'}),/匹配 2 家/);
  assert.equal((await api.listPendingReview({shop:'Same',boundMerchant:'Same'})).shopId,'2');
});

function batchFixture(ids, {detailFailure, auditFailure} = {}) {
  const records=new Map(ids.map(id=>{
    const {parentOrder:p}=structuredClone(data);
    Object.assign(p,{idStr:id,platform:'etsy',packageNumber:`PK${id}`,orderId:`ORDER${id}`,buyerCountry:'GB'});
    Object.assign(p.productList[0],{dxmCpr:{sku:'SPOON'},relationCount:1,isCancel:'0'});
    return [id,{parentOrder:p,packCf:{isUsed:'0'}}];
  }));
  const audited=[], reads=[], saved=[], events=[];
  const page=list=>({page:{list,pageNo:1,totalSize:list.length}});
  const api=createReviewApi({loadShopOrders:()=>ids.map(id=>({orderId:`ORDER${id}`,items:[{sku:'SPOON',quantity:1}]})),transport:async({path,fields})=>{
    switch (path) {
      case '/api/userIn.json': return {shopMap:{22:{id:22,platform:'etsy',name:'demo',merchantUserName:'ExampleShop'}}};
      case '/api/package/list.json': return page([...records.values()].map(r=>r.parentOrder));
      case '/api/package/detail.json':
        reads.push(fields.packageId);
        if (fields.packageId === detailFailure) throw Error('详情读取失败');
        return structuredClone(records.get(fields.packageId));
      case '/api/dxmCommodityProduct/getProductsOrderPageList.json': return page([{idStr:'555',sku:'SPOON',name:'Spoon'}]);
      case '/api/customsForm/updateCustomForm.json': {
        saved.push(fields.orderId);
        const row=records.get(fields.orderId).parentOrder.productList[0];
        Object.assign(row.customsForm,{declaredValue:fields.declaredValue,weight:fields.weight});
        return;
      }
      case '/api/package/audit.json':
        audited.push(fields.packageId);
        if (fields.packageId === auditFailure) throw Error('提交失败');
        return;
      default: throw Error(`意外写入 ${path}`);
    }
  }});
  const workflow=createReviewWorkflow({makeApi:()=>api,loadSheet:async()=>({rows:[]}),emit:(sessionId,event)=>events.push({sessionId,...event})});
  return {workflow, audited, reads, saved, events};
}

test('整店生成一张汇总卡，审核只提交勾选的包裹，重复点击也只提交一次',async()=>{
  const {workflow,audited,events}=batchFixture(['111','112']);
  const card=await workflow.reviewShop({shop:'demo'});
  assert.deepEqual(events.filter(e=>e.type==='review-card').map(e=>e.card),[card]);
  assert.deepEqual(card.packages.map(p=>p.status),['ready','ready']);
  assert.deepEqual(audited,[]);
  const results=await Promise.allSettled([workflow.confirm(card.cardId,['112']),workflow.confirm(card.cardId,['112'])]);
  assert.deepEqual(results.map(r=>r.status),['fulfilled','rejected']);
  assert.deepEqual(results[0].value.packages.map(p=>p.status),['ready','audited']);
  assert.deepEqual(audited,['112']);
});

test('勾选批次逐包准备，缺失与详情失败的包裹保留在卡中，其余继续保存和确认',async()=>{
  const {workflow, reads, saved, audited, events} = batchFixture(['111','112','113','114'], {detailFailure:'112', auditFailure:'111'});
  const packageIds = ['111','999','112','113'];
  const card = await workflow.reviewShop({shop:'demo', packageIds, sessionId:'session-1'});
  assert.deepEqual(card.packages.map(p=>p.packageId), packageIds);
  assert.deepEqual(card.packages.map(p=>p.status), ['ready','failed','failed','ready']);
  assert.match(card.packages[1].error, /不在本店待审核列表/);
  assert.match(card.packages[2].error, /详情读取失败/);
  assert.deepEqual([...new Set(reads)], ['111','112','113']);
  assert.deepEqual(saved, ['111','113']);
  assert.deepEqual(audited, []);
  assert.ok(events.every(e=>e.sessionId==='session-1'));
  assert.deepEqual(events.filter(e=>e.type==='review-card').map(e=>e.card), [card]);

  const final = await workflow.confirm(card.cardId, ['111','113']);
  assert.deepEqual(audited, ['111','113']);
  assert.equal(final.cardId, card.cardId);
  assert.deepEqual(final.packages.map(p=>p.status), ['failed','failed','failed','audited']);
  assert.match(final.packages[0].error, /提交失败/);
  assert.deepEqual(events.filter(e=>e.type==='review-card').map(e=>e.card), [card, final]);
});

test('从整店勾选单个包裹时只为该包裹生成预演卡',async()=>{
  const {workflow, reads, saved, audited} = batchFixture(['111','112']);
  const card = await workflow.reviewShop({shop:'demo', packageIds:['112'], dryRun:true});
  assert.deepEqual(card.packages.map(p=>[p.packageId,p.status]), [['112','planned']]);
  assert.deepEqual(reads, ['112']);
  await assert.rejects(workflow.confirm(card.cardId, ['112']));
  assert.deepEqual([saved,audited], [[],[]]);
});
