import assert from 'node:assert/strict';
import test from 'node:test';
import { createReviewWorkflow } from './review-tools.mjs';
import { createReviewApi, reviewDetail } from '../../lib/dxm-review.mjs';

test.beforeEach(t => t.mock.method(globalThis,'fetch',() => { throw Error('单元测试禁止外部请求'); }));

function fixture({current='',ambiguous=false,broken=false,country='GB',check,items:extraItems}={}) {
  const calls=[], events=[];
  const row={rowId:'5', platformSku:'SPOON', title:'Spoon', attributes:current==='SPOON-red' ? [{label:'Color',value:'White'}] : [], quantity:1,
    currentSku:current,currentQuantity:current==='SPOON-red'?2:1,unitPrice:3,unitWeight:5,declFields:{nameEn:'Spoon',nameCh:'勺'}};
  const pkg={packageId:'2',packageNumber:'P',orderId:'O'};
  const detail={...pkg,shopId:'3',country,rows:[row]};
  const items=extraItems ?? (ambiguous ? [{sku:'SPOON-black',name:'Spoon black',id:'11'},{sku:'SPOON-red',name:'Spoon red',id:'12'}] : [{sku:'SPOON',name:'Spoon White',id:'11'}]);
  async function pair(_row,item,{dryRun,quantity}) {
    if (!dryRun) {calls.push('pair');row.currentSku=item.sku;row.currentQuantity=quantity;}
    return {path:'pair',quantity,sku:item.sku};
  }
  const api={
    listPendingReview:async()=>({shop:'unit-store',shopId:'3',packages:[pkg]}),
    getReviewDetail:async()=>structuredClone(detail),
    searchInventory:async(keyword,_type,{exact})=>items.filter(i=>exact ? i.sku===keyword : i.sku.toLowerCase().includes(keyword.toLowerCase())),
    pairSku:pair,repairSku:pair,
    saveDeclaration:async(_id,rows,{dryRun})=>{
      if (!dryRun && rows.length) {calls.push('save'); if (!broken) Object.assign(row,{unitPrice:rows[0].unitPrice,unitWeight:rows[0].unitWeight});}
      return rows.map(r=>({path:'save',price:r.unitPrice,weight:r.unitWeight}));
    },
    audit:async(_id,{dryRun})=>{assert.equal(dryRun,false);calls.push('audit');},
  };
  const flow=createReviewWorkflow({makeApi:()=>api,check,loadSheet:async()=>({rows:[]}),emit:(_id,event)=>events.push(event)});
  return {flow,calls,events,row};
}
for (const [current,action,expected] of [['SPOON','keep',['save']],['','pair',['pair','save']],['SPOON-red','repair',['pair','save']]]) {
  test(`${action}：保存后核对，仅确认后审核`,async()=>{
    const {flow,calls,events}=fixture({current});
    const writes=[];
    const recordOrderWrite=(...scope)=>writes.push(scope);
    const card=await flow.reviewShop({shop:'unit-store',envId:'env',recordOrderWrite}), [pkg]=card.packages;
    assert.equal(pkg.status,'ready',JSON.stringify(pkg)); assert.equal(pkg.lines[0].action,action);
    assert.equal(pkg.unitValueUsd,1.5); assert.deepEqual(calls,expected); assert.equal(events.at(-1).type,'review-card');
    assert.deepEqual(writes,expected.map(()=>['env','O']));
    await assert.rejects(flow.confirm(card.cardId,['other'],recordOrderWrite));
    assert.equal((await flow.confirm(card.cardId,['2'],recordOrderWrite)).packages[0].status,'audited');
    assert.deepEqual(writes,[...expected,'audit'].map(()=>['env','O']));
    assert.deepEqual(calls,[...expected,'audit']); await assert.rejects(flow.confirm(card.cardId,['2']));
  });
}
test('待选整包不写，选择一项现有 SKU 后继续',async()=>{
  const {flow,calls}=fixture({ambiguous:true});
  const writes=[];
  const recordOrderWrite=(...scope)=>writes.push(scope);
  const card=await flow.reviewShop({shop:'unit-store',envId:'env',recordOrderWrite});
  assert.equal(card.packages[0].lines[0].action,'choose'); assert.deepEqual(calls,[]);
  assert.deepEqual(writes,[]);
  await assert.rejects(flow.confirm(card.cardId,['2']));
  const choose=picks=>flow.choose('2',{5:picks},card.cardId,recordOrderWrite);
  await assert.rejects(choose([{sku:'OTHER',quantity:1}]));
  await assert.rejects(choose([{sku:'SPOON-red',quantity:2}]));
  await assert.rejects(choose([{sku:'SPOON-red',quantity:1},{sku:'SPOON-black',quantity:1}]));
  assert.equal((await choose([{sku:'SPOON-black',quantity:1}])).packages[0].status,'ready'); assert.deepEqual(calls,['pair','save']);
  assert.deepEqual(writes,[['env','O'],['env','O']]);
});

test('报关回读失败仍记录已尝试写入的订单',async()=>{
  const {flow,calls}=fixture({current:'SPOON',broken:true});
  const writes=[];
  const card=await flow.reviewShop({shop:'unit-store',envId:'env',recordOrderWrite:(...scope)=>writes.push(scope)});
  assert.equal(card.packages[0].status,'failed');
  assert.match(card.packages[0].error,/保存核对/);
  assert.deepEqual(calls,['save']);
  assert.deepEqual(writes,[['env','O']]);
});
test('冲突变体不能选择，信息不足的变体由用户确认',async()=>{
  const candidates=[{sku:'SPOON-red',pieces:1,variantOk:false},{sku:'SPOON-black',pieces:1,variantOk:'unknown'}];
  const check=async()=>({verdict:'none',expected:{status:'uncertain',picks:[],requestedPieces:1,candidates}});
  const {flow,calls}=fixture({ambiguous:true,check});
  const card=await flow.reviewShop({shop:'unit-store'});
  assert.deepEqual(card.packages[0].lines[0].candidates.map(c=>c.sku),['SPOON-black']);
  const choose=sku=>flow.choose('2',{5:[{sku,quantity:1}]},card.cardId);
  await assert.rejects(choose('SPOON-red')); assert.deepEqual(calls,[]);
  assert.equal((await choose('SPOON-black')).packages[0].status,'ready');
});
test('餐巾单保留六个包装供人工选择，并提醒核对原报关名',async()=>{
  // 来自只读核对的 card.json 与 inventory.json，只保留复现需要的商品字段。
  const items = [
    ['TKNAPS-B100','UK-1021（100张盒装）'], ['TKNAPS-P100','UK-1018（100张盒装）'],
    ['TKNAPS-B50','UK-1020（50张盒装）'], ['TKNAPS-P50','UK-1017（50张盒装'],
    ['TKNAPS-B20','UK-1019(20张opp袋装）'], ['TKNAPS-P20','UK-1016(20张opp袋装）'],
  ].map(([sku,name]) => ({sku,name,id:sku}));
  const {flow,calls,row} = fixture({items});
  Object.assign(row, {
    platformSku:'TKNAPS_1',
    title:'20-500 Pcs Personalised Scalloped Napkins, 33x33cm, Custom Logo/Text/Name Pink & Blue Napkins, Luncheon Dessert Paper Serviettes Party Cocktail Decor for Birthday, Wedding, Baby Shower',
    attributes:[{label:'color',value:'Pink, Blue'},{label:'size',value:'33x33cm'}],
    declFields:{nameEn:'Kraft bag',nameCh:'牛皮纸袋'},
  });
  const card = await flow.reviewShop({shop:'unit-store'});
  const [pkg] = card.packages;
  assert.equal(pkg.status,'pending');
  assert.deepEqual(pkg.lines[0].candidates.map(c=>[c.sku,c.quantity]).sort(), items.map(i=>[i.sku,1]).sort());
  assert.match(pkg.warnings.join(' '), /Kraft bag/);
  assert.deepEqual(calls,[]);
  const ready = await flow.choose('2',{5:[{sku:'TKNAPS-B50',quantity:1}]},card.cardId);
  assert.equal(ready.packages[0].status,'ready');
  assert.equal(ready.packages[0].lines[0].nameEn,'Kraft bag');
  assert.equal(ready.packages[0].warnings.length,1);
  assert.deepEqual(calls,['pair','save']);
});

test('没有可靠件数时保留无变体冲突的候选，默认一组', async()=>{
  const candidates = [
    {sku:'SPOON-A',pieces:20,variantOk:'unknown',piecesAmbiguous:true},
    {sku:'SPOON-B',pieces:50,variantOk:true,stock:0},
    {sku:'SPOON-C',pieces:100,variantOk:false},
  ];
  for (const evidence of [{requestedPieces:null},{requestedSource:'quantity',requestedPieces:3}]) {
    const check = async()=>({verdict:'none',expected:{...evidence,status:'uncertain',picks:[],candidates}});
    const {flow,calls,row} = fixture({check});
    row.quantity = 3;
    const card = await flow.reviewShop({shop:'unit-store'});
    assert.deepEqual(card.packages[0].lines[0].candidates.map(c=>[c.sku,c.quantity]), [['SPOON-A',1],['SPOON-B',1]]);
    await assert.rejects(flow.choose('2',{5:[{sku:'SPOON-B',quantity:1}]},card.cardId), /可用数量不足/);
    assert.deepEqual(calls,[]);
  }
});

test('不同品类使用同一报关名提醒，标题明确为牛皮纸袋时无需提醒', async()=>{
  for (const [title, warning] of [['Kitchen Utensil Set 4-Pcs with Kraft Box',true],['Ceramic Mug',true],['Kraft Paper Bags',false]]) {
    const {flow,row} = fixture();
    row.title = title;
    row.declFields.nameEn = 'Kraft bag';
    const {packages:[pkg]} = await flow.reviewShop({shop:'unit-store', dryRun:true});
    assert.equal(pkg.warnings.some(text=>text.includes('Kraft bag')), warning, title);
    assert.equal(pkg.lines[0].nameEn,'Kraft bag');
  }
});
test('dryRun 给出请求体并禁止确认',async()=>{
  const {flow,calls}=fixture(); const card=await flow.reviewShop({shop:'unit-store',dryRun:true});
  assert.equal(card.packages[0].status,'planned'); assert.deepEqual(card.packages[0].requests,[{path:'pair',quantity:1,sku:'SPOON'},{path:'save',price:1.5,weight:20}]);
  await assert.rejects(flow.confirm(card.cardId,['2'])); assert.deepEqual(calls,[]);
});
test('演练模拟到确认卡，提交显示已拦截且不写',async()=>{
  const previous=process.env.ORDER_ACTION_REHEARSAL;
  process.env.ORDER_ACTION_REHEARSAL='1';
  try {
    for (const dryRun of [true,false]) {
      const {flow,calls}=fixture();
      const card=await flow.reviewShop({shop:'unit-store',dryRun});
      assert.equal(card.rehearsal,true);
      assert.equal(card.dryRun,false);
      assert.equal(card.packages[0].status,'ready');
      assert.match(card.packages[0].warnings.join('\n'),/演练：未写入/);
      assert.deepEqual(calls,[]);
      const confirmed=await flow.confirm(card.cardId,['2']);
      assert.equal(confirmed.intercepted,true);
      assert.equal(confirmed.packages[0].status,'intercepted');
      assert.match(confirmed.packages[0].warnings.join('\n'),/演练：已拦截，未提交/);
      assert.deepEqual(calls,[]);
      await assert.rejects(flow.confirm(card.cardId,['2']));
    }
  } finally {
    if (previous===undefined) delete process.env.ORDER_ACTION_REHEARSAL;
    else process.env.ORDER_ACTION_REHEARSAL=previous;
  }
});
test('演练传输层：写请求为 0，确认卡可提交且显示已拦截',async()=>{
  const previous=process.env.ORDER_ACTION_REHEARSAL;
  process.env.ORDER_ACTION_REHEARSAL='1';
  try {
    const writes=[];
    const product={idStr:'51',productId:'88',productCount:1,productDisplaySku:'SPOON',customsForm:{nameEn:'Spoon',declaredValue:2,weight:5}};
    const order={idStr:'11',shopId:'22',orderId:'44444',platform:'etsy',orderState:'paid',buyerCountry:'GB',productList:[product]};
    const item={idStr:'989898989898989898',sku:'SPOON',name:'Spoon'};
    const page=list=>({page:{list,pageNo:1,totalSize:list.length}});
    const api=createReviewApi({loadShopOrders:()=>[{orderId:'44444',items:[{sku:'SPOON',quantity:'1'}]}],transport:async({path})=>{
      const name=path.split('/').pop();
      if (['addProductRealition.json','addProduct.json','updateCustomForm.json','audit.json'].includes(name)) {
        writes.push(name);
        return {};
      }
      switch (name) {
        case 'userIn.json': return {shopMap:{22:{id:22,platform:'etsy',name:'demo',merchantUserName:'ExampleShop'}}};
        case 'list.json': return page([order]);
        case 'detail.json': return {parentOrder:structuredClone(order)};
        case 'getProductsOrderPageList.json': return page([item]);
        default: throw Error(path);
      }
    }});
    const check=async()=>({verdict:'none',expected:{status:'certain',picks:[{sku:'SPOON',quantity:1}],requestedPieces:1,candidates:[]}});
    const flow=createReviewWorkflow({makeApi:()=>api,check,loadSheet:async()=>({rows:[]})});
    const card=await flow.reviewShop({shop:'demo'});
    assert.equal(card.packages[0].status,'ready',card.packages[0].error);
    assert.equal(card.dryRun,false);
    assert.match(card.packages[0].warnings.join('\n'),/演练：未写入/);
    assert.deepEqual(writes,[]);
    const confirmed=await flow.confirm(card.cardId,['11']);
    assert.equal(confirmed.packages[0].status,'intercepted');
    assert.match(confirmed.packages[0].warnings.join('\n'),/演练：已拦截，未提交/);
    assert.notEqual(confirmed.packages[0].status,'failed');
    assert.deepEqual(writes,[]);
  } finally {
    if (previous===undefined) delete process.env.ORDER_ACTION_REHEARSAL;
    else process.env.ORDER_ACTION_REHEARSAL=previous;
  }
});
test('本地缺少新单时只读补取 Etsy 原始数量，来源不可用或数量无效时挂起', async () => {
  const sku = 'TONG-TEST';
  const personalization = 'Un cadeau d’amour ❤';
  const product = {idStr:'51',productId:'88',productCount:1,quantity:1,oldQuantity:0,productDisplaySku:sku,
    productName:'Barbecue tongs',attrList:[{pName:'Custom or not',pValue:'Custom'},{pName:'Single or 3pcs Set',pValue:'Tongs'},
      {pName:'Personalization',pValue:personalization}],customsForm:{nameEn:'Tongs'}};
  const order = {idStr:'11',shopId:'22',orderId:'44444',platform:'etsy',orderState:'paid',buyerCountry:'FR',productList:[product]};
  const page = list => ({page:{list,pageNo:1,totalSize:list.length}});
  for (const liveQuantity of ['1',null,undefined]) {
    const merchants = [];
    let inventoryReads = 0;
    const api = createReviewApi({
      loadShopOrders:() => [],
      loadLiveShopOrders:async merchant => {
        merchants.push(merchant);
        if (liveQuantity === undefined) throw Error('未打开 Etsy 订单页');
        return [{orderId:order.orderId,items:[{sku,quantity:liveQuantity,transactionId:'12345',personalization}]}];
      },
      transport:async ({path}) => {
        switch (path) {
          case '/api/userIn.json': return {shopMap:{22:{id:22,platform:'etsy',name:'demo',merchantUserName:'ExampleShop'}}};
          case '/api/package/list.json': return page([order]);
          case '/api/package/detail.json': return {parentOrder:structuredClone(order)};
          case '/api/dxmCommodityProduct/getProductsOrderPageList.json':
            inventoryReads++;
            return page([{idStr:'98',sku,name:'Tongs'}]);
          default: assert.fail(`预演不应调用非读取接口 ${path}`);
        }
      },
    });
    const check = async row => {
      assert.equal(row.quantity,1);
      assert.equal(row.personalization,personalization);
      return {verdict:'none',expected:{status:'certain',picks:[{sku,quantity:1}],requestedPieces:1,candidates:[]}};
    };
    const flow = createReviewWorkflow({makeApi:() => api,check,loadSheet:async () => ({rows:[]})});
    const {packages:[pkg]} = await flow.reviewShop({shop:'demo',orderId:order.orderId,dryRun:true});
    if (liveQuantity === '1') {
      assert.equal(pkg.status,'planned',pkg.error);
      assert.deepEqual(pkg.lines[0].picks,[{sku,quantity:1}]);
      assert.equal(pkg.lines[0].quantity,1);
      assert.equal(inventoryReads,1);
      assert.equal((await api.getReviewDetail(order.idStr)).rows[0].quantity,1);
    } else {
      assert.equal(pkg.status,'pending');
      assert.match(pkg.warnings.join('\n'),/无法核实 TONG-TEST 的原始购买数量/);
      assert.equal(inventoryReads,0);
      assert.deepEqual(pkg.requests,[]);
    }
    assert.deepEqual(merchants,['ExampleShop']);
  }
});

for (const scenario of ['单件装E4D4','四件装E4D1','已有四件装E4D1','修正错组数','保存被忽略','详情回读不符','保存后重试']) {
  test(`${scenario}：按规则 A 决定单件×E 或 Npcs×1，仅错组数时修正发货组数`,async()=>{
    const isBundle = scenario === '四件装E4D1' || scenario === '已有四件装E4D1';
    const isFixGroup = ['修正错组数','保存被忽略','详情回读不符','保存后重试'].includes(scenario);
    const dxmCount = isBundle ? 1 : 4;
    const sku = isBundle ? 'CUP-4pcs' : 'CUP';
    const targetQuantity = dxmCount;
    const item = {idStr:'989898989898989898',sku};
    const original = {idStr:'51',productId:'88',productCount:dxmCount,productDisplaySku:'CUP-PLATFORM',customsForm:{nameEn:'Cup'}};
    const order = {idStr:'11',shopId:'22',orderId:'44444',platform:'etsy',orderState:'paid',buyerCountry:'GB',productList:[original]};
    const formRow = {...original};
    function setPair(row, pairedSku, id, count) {
      Object.assign(row,{relationCount:count,dxmCpr:{sku:pairedSku,productId:id,orderNum:count}});
    }
    if (scenario === '已有四件装E4D1') {
      for (const row of [formRow,original]) setPair(row,sku,item.idStr,1);
    } else if (isFixGroup) {
      // 订单行 D=4，已配单件 CUP，但发货清单里的库存组数错为 1（≠ D=4）。
      formRow.productCount = 1;
      setPair(formRow,sku,item.idStr,1);
      order.otherProductList = [structuredClone(formRow)];
    }
    const writes = [];
    const page = list => ({page:{list,pageNo:1,totalSize:list.length}});
    const api = createReviewApi({loadShopOrders:name=>{
      assert.equal(name,'ExampleShop');
      return [{orderId:'44444',items:[{sku:'CUP-PLATFORM',quantity:'4'}]}];
    },transport:async ({path,fields})=>{
      switch (path.split('/').pop()) {
        case 'userIn.json': return {shopMap:{22:{id:22,platform:'etsy',name:'demo',merchantUserName:'ExampleShop'}}};
        case 'list.json': return page([order]);
        case 'detail.json': return {parentOrder:structuredClone(order)};
        case 'getProductsOrderPageList.json': return page([item]);
        case 'showAddProduct.json': return {...order,productList:[structuredClone(formRow)]};
        case 'addProductRealition.json':
          writes.push('pair'); assert.equal(fields.orderCount,String(dxmCount));
          for (const row of [original,formRow]) setPair(row,sku,fields.productId,dxmCount);
          break;
        case 'addProduct.json':
          writes.push('edit'); assert.deepEqual(fields,{packageId:'11',param:`0±4±${item.idStr}±51±2`,addFromOrderDetail:'1'});
          if (scenario !== '保存被忽略') {
            setPair(formRow,sku,item.idStr,4); formRow.productCount=4;
            if (scenario !== '详情回读不符') order.otherProductList=[structuredClone(formRow)];
          }
          break;
        case 'updateCustomForm.json':
          writes.push('save'); Object.assign(original.customsForm,{declaredValue:fields.declaredValue,weight:fields.weight}); break;
        case 'audit.json': writes.push('audit'); break;
        default: throw Error(path);
      }
    }});
    const picks = [{sku,quantity:targetQuantity}];
    const check = async (row,current) => {
      assert.equal(row.quantity,4);
      assert.equal(row.dxmQuantity,dxmCount);
      return {verdict:!current.length?'none':current[0].sku!==sku || current[0].quantity!==targetQuantity?'wrong':'ok',expected:{status:'certain',picks,requestedPieces:4,candidates:[]}};
    };
    const flow = createReviewWorkflow({makeApi:()=>api,check,loadSheet:async()=>({rows:[]})});
    const {packages:[preview]} = await flow.reviewShop({shop:'demo',dryRun:true});
    assert.equal(preview.status,'planned',preview.error); assert.deepEqual(writes,[]);
    const expected = [...(['单件装E4D4','四件装E4D1'].includes(scenario)?['pair']:[]),...(isFixGroup?['edit']:[]),'save'];
    const operations = {'addProductRealition.json':'pair','addProduct.json':'edit','updateCustomForm.json':'save'};
    assert.deepEqual(preview.requests.map(r=>operations[r.path.split('/').pop()]),expected);
    const card = await flow.reviewShop({shop:'demo'});
    if (['保存被忽略','详情回读不符'].includes(scenario)) {
      assert.equal(card.packages[0].status,'failed'); assert.match(card.packages[0].error,/回读/);
      assert.deepEqual(writes,['edit']); await assert.rejects(flow.confirm(card.cardId,['11']));
    } else {
      assert.equal(card.packages[0].status,'ready',card.packages[0].error);
      assert.equal(card.packages[0].lines[0].quantity,4); assert.deepEqual(writes,expected);
      const multiplier = original.productCount;
      assert.equal(Number(original.customsForm.weight)*multiplier,20);
      assert.equal(Number(original.customsForm.declaredValue),multiplier===1?1.5:0.4);
      if (scenario === '保存后重试') {
        const restarted = createReviewWorkflow({makeApi:()=>api,loadSheet:async()=>({rows:[]})});
        const retry=await restarted.reviewShop({shop:'demo'});
        const [line]=retry.packages[0].lines;
        assert.deepEqual([line.action,line.verdict,line.quantity,line.customsQuantity],['keep','ok',4,4]);
        assert.deepEqual(writes,['edit','save','save']);
        assert.equal((await restarted.confirm(retry.cardId,['11'])).packages[0].status,'audited');
      }
    }
  });
}

test('禁止通过编辑/追加修改店小秘订单行数量 D：建议组数 ≠ D 时挂起且 0 写入',async()=>{
  const sku = 'CUP-4pcs';
  const check = async () => ({verdict:'wrong',expected:{status:'certain',picks:[{sku,quantity:1}],requestedPieces:4,candidates:[]}});
  const {flow,calls,row} = fixture({current:sku,check});
  Object.assign(row,{quantity:4,dxmQuantity:4,customsQuantity:4,currentQuantity:4});
  const {packages:[pkg]} = await flow.reviewShop({shop:'unit-store'});
  assert.equal(pkg.status,'pending');
  assert.equal(pkg.lines[0].action,'choose');
  assert.match(pkg.lines[0].reason,/禁止|不能通过编辑\/追加修改店小秘数量/);
  assert.deepEqual(calls,[]);
});

test('规则 B：多颜色读出多个单件 SKU 时在店小秘单行挂起并提示各颜色建议',async()=>{
  const check = async () => ({
    verdict:'none',
    expected:{
      status:'certain',
      multiColor:true,
      picks:[{sku:'TKSSCUP350-W',quantity:2},{sku:'TKSSCUP350-B',quantity:2}],
      requestedPieces:4,
      candidates:[],
    },
  });
  const {flow,calls,row} = fixture({check});
  Object.assign(row,{quantity:4,dxmQuantity:1,customsQuantity:1});
  const {packages:[pkg]} = await flow.reviewShop({shop:'unit-store'});
  assert.equal(pkg.status,'pending');
  assert.equal(pkg.lines[0].action,'choose');
  assert.match(pkg.lines[0].reason,/TKSSCUP350-W × 2.*TKSSCUP350-B × 2/);
  assert.match(pkg.warnings.join(' '),/多种颜色/);
  assert.deepEqual(calls,[]);
});

test('缺少原始购买数时整包挂起，不提供单件候选或写请求',async()=>{
  const {flow,calls,row} = fixture({current:'CUP-4pcs'});
  Object.assign(row,{quantity:null,customsQuantity:1,currentQuantity:1});
  const card = await flow.reviewShop({shop:'unit-store'});
  const [pkg] = card.packages;
  assert.equal(pkg.status,'pending');
  assert.match(pkg.warnings.join(' '),/原始购买数量/);
  assert.deepEqual([pkg.lines,pkg.requests,calls],[[],[],[]]);
  await assert.rejects(flow.choose('2',{5:[{sku:'CUP',quantity:1}]},card.cardId));
  await assert.rejects(flow.confirm(card.cardId,['2']));
});

test('同一 SKU 建议一组但改数量后仍有疑点，整包等待选择',async()=>{
  const sku = 'CUP-4pcs';
  const check = async () => ({verdict:'uncertain',expected:{status:'certain',picks:[{sku,quantity:1}],requestedPieces:4,candidates:[]}});
  const {flow,calls,row} = fixture({current:sku,check});
  Object.assign(row,{quantity:4,currentQuantity:4});
  const {packages:[pkg]} = await flow.reviewShop({shop:'unit-store'});
  assert.equal(pkg.status,'pending');
  assert.equal(pkg.lines[0].action,'choose');
  assert.deepEqual(calls,[]);
});

test('保存核对失败或确认前已变化均不能审核',async()=>{
  const broken=fixture({broken:true}); const fail=await broken.flow.reviewShop({shop:'unit-store'});
  assert.equal(fail.packages[0].status,'failed'); await assert.rejects(broken.flow.confirm(fail.cardId,['2']));
  const {flow,row,calls}=fixture(); const card=await flow.reviewShop({shop:'unit-store'}); row.quantity=2;
  assert.equal((await flow.confirm(card.cardId,['2'])).packages[0].status,'failed'); assert.deepEqual(calls,['pair','save']);
});
test('报关规则抛错时不会进行配对、报关或审核',async()=>{
  const {flow,calls}=fixture({country:''}); const card=await flow.reviewShop({shop:'unit-store'});
  assert.equal(card.packages[0].status,'pending'); assert.match(card.packages[0].warnings.join(' '),/人工核实/);
  await assert.rejects(flow.confirm(card.cardId,['2'])); assert.deepEqual(calls,[]);
});
test('详情保留配对包数，将 Etsy 已选颜色与尺寸传给规则',()=>{
  const data={parentOrder:{id:2,shopId:3,orderState:'paid',productList:[{id:5,productCount:1,relationCount:'2',productDisplaySku:'A',attrList:[{pName:'Color',pValue:'Black,White'}],props:[{label:'Color',value:'White'},{label:'Size',value:'One Size'}],dxmCpr:{sku:'A1'}}]}};
  const [row]=reviewDetail(data,'2').rows;
  assert.equal(row.currentQuantity,2); assert.deepEqual(row.attributes,[{label:'Color',value:'White'},{label:'Size',value:'One Size'}]);
});
