// 申请运单号前按国家选择物流。全部走替身，不连接店小秘。
// 运行：node --test app/tools/order-actions.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ArtworkListingError, artworkItems } from '../../lib/order-artwork.mjs';
import { shopArtworkLayoutVersion } from '../../lib/canva-layout.mjs';
import { configureShopCacheDir } from '../shops/cache.mjs';
import { numberedEngravingRule, readShopSettings, saveListingExample, writeShopSettings } from '../shops/shop-settings.mjs';

const actionsHref = new URL('./order-actions.mjs', import.meta.url).href;
const preShipText = '#99 申请前核对：一致';
let hooks, actions, shopDir;

before(async () => {
  shopDir = await mkdtemp(join(tmpdir(),'order-artwork-test-'));
  configureShopCacheDir(shopDir);
  hooks = registerHooks({ resolve(spec, ctx, next) {
    const original = next(spec, ctx);
    let overrides;
    if (ctx.parentURL === actionsHref && spec === './orders-tools.mjs') {
      overrides = `export async function getOrderDetail(){ return globalThis.shipFixture.detail; }
        export async function etsyOrder(){
          if (!globalThis.shipFixture.etsy) throw Error('本地没有该订单的 Etsy 快照');
          return { order: globalThis.shipFixture.etsy, fetchedAt: '2026-12-10T08:00:00.000Z' };
        }`;
    } else if (ctx.parentURL === actionsHref && spec === '../sku/product-sheet.mjs') {
      overrides = `export async function loadProductSheet(){ return globalThis.shipFixture.productSheet; }`;
    } else if (ctx.parentURL === actionsHref && spec.endsWith('/ads.mjs')) {
      overrides = `export async function discoverEnvs(){ return globalThis.shipFixture.envs ?? []; }`;
    } else if (ctx.parentURL === actionsHref && spec.endsWith('/order-artwork.mjs')) {
      overrides = `export async function listingOptions(...args){
        globalThis.shipFixture.listingCalls.push(args);
        if (globalThis.shipFixture.listingError) throw globalThis.shipFixture.listingError;
        return { title: 'Spoon', images: [{ position: 1 }], dataUrl: 'data:image/jpeg;base64,AA==' };
      }`;
    } else if (ctx.parentURL === actionsHref && spec.endsWith('/dxm.mjs')) {
      overrides = `export async function dxmSearch(){ return globalThis.shipFixture.dxm; }
        export function formatPreShipSummary(orderId, check){
          return globalThis.shipFixture.mockSummary ? ${JSON.stringify(preShipText)} : realSummary(orderId, check);
        }
        import { formatPreShipSummary as realSummary } from ${JSON.stringify(original.url)};`;
    } else if (ctx.parentURL === actionsHref && spec.endsWith('/dxm-actions.mjs')) {
      overrides = `export async function submitPackageForm(_cfg, operation, fields){
          globalThis.shipFixture.ships.push({ operation, fields });
          return true;
        }`;
    }
    return overrides ? { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export * from ${JSON.stringify(original.url)};${overrides}`) } : original;
  } });
  actions = await import(actionsHref);
});

after(async () => {
  hooks?.deregister();
  delete globalThis.shipFixture;
  configureShopCacheDir(undefined);
  if (shopDir) await rm(shopDir,{recursive:true,force:true});
});

test('用户换图案后清除旧素材标识，保留字体核对记录',()=>{
  const example={canvaFont:5,font:'Script',canvaDesign:2,design:'Star',designAsset:'old-id'};
  const flow={index:0,items:[{text:'Example'}],examples:[example]};
  actions.applyOrderRevision(flow,0,{canvaDesign:3});
  assert.deepEqual(example,{canvaFont:5,font:'Script',canvaDesign:3});
});

test('单独调整效果图图案与刻字稿文字时，各页保留自己的样例和数字参数',()=>{
  const flow={index:0,items:[{text:'Example'},{text:'Other'}]};
  const scoped=actions.actionDefinition.inputSchema.properties.adjustment.properties;
  assert.deepEqual(scoped.iconTransform.properties.sample.items.enum,['rotation','position','size']);
  actions.applyOrderRevision(flow,0,{iconTransform:{sample:['rotation']},target:'effect'});
  actions.applyOrderRevision(flow,0,{textTransform:{rotation:-15,offsetY:.02,scaleFactor:1.1}},'engraving');
  assert.deepEqual(flow.adjustment.iconTransform,{sample:['rotation']});
  assert.deepEqual(flow.adjustment.printAdjustment.textTransform,{rotation:-15,offsetY:.02,scale:1.1});
  assert.equal(flow.adjustment.engravingOnly,true);
  assert.equal(flow.adjustment.textTransform,undefined);
  assert.equal(flow.adjustment.printAdjustment.iconTransform,undefined);
  assert.equal(flow.adjustments[1],undefined);
});

const pkg = {
  id: '88',
  idStr: '88',
  orderId: '4274563743',
  orderState: 'approved',
  platform: 'etsy',
  dxmPackageAddr: { country: 'US' },
  productList: [{
    productDisplaySku: 'SPOON',
    productName: 'Spoon',
    quantity: 1,
    productUrl: 'https://www.etsy.com/listing/1234567890/spoon',
    attrList: [
      { pName: 'Font', pValue: '1' },
      { pName: 'Design', pValue: '1' },
      { pName: 'Personalization', pValue: 'Hello' },
    ],
  }],
};
const etsy = {
  orderId: '99',
  address: { name: 'Test Buyer', line1: 'Test Street', country: 'US', zip: '10000', phone: null },
  note: null,
  items: [{
    sku: 'SPOON',
    listingId: '1234567890',
    quantity: 1,
    props: [{ label: 'Font', value: '1' }, { label: 'Design', value: '1' }],
    personalization: 'Hello',
  }],
};

const table = process => ({ rows: [{ warehouseCodes: ['SPOON'], salesName: 'Spoon', cells: { C: process } }] });

function freshFlow(request, quantity = 1) {
  const packages = [{ ...pkg, productList: [{ ...pkg.productList[0], quantity }] }];
  const order = { ...etsy, items: [{ ...etsy.items[0], quantity }] };
  const detail = { shop: { etsyName: 'TestShop', name: 'TestShop' }, packages };
  globalThis.shipFixture = { detail, etsy: order, dxm: { packages: [{ id: '88' }] }, ships: [], listingCalls: [], mockSummary: true, productSheet: table('雕刻') };
  const items = artworkItems(packages, order);
  return {
    stage: 'final',
    action: 'ship',
    envId: 'env',
    orderId: '99999',
    packages: ['88'],
    signature: actions.shipmentSignature(items, packages),
    preShip: { text: preShipText },
    items,
    files: [],
    logisticsSettings: { rules: [{ country: 'US', method: '云途全球专线' }] },
    logisticsRequest: request,
  };
}

function scripted(mode) {
  const calls = [];
  let wrote = false;
  return {
    calls,
    reset() { wrote = false; },
    async request(operation, fields) {
      calls.push({ operation, fields });
      if (operation === 'providers') return [{ idStr: '501', providerName: '云途全球专线', displayName: '别名' }];
      if (operation === 'read') {
        const hasTarget = mode === 'already' || (wrote && mode !== 'mismatch');
        return { parentOrder: {
          idStr: fields.packageId, orderId: fields.orderId, orderState: 'approved',
          authId: hasTarget || (wrote && mode === 'mismatch') ? '501' : '9',
          agentProviderName: hasTarget ? '别名' : '自定义-USPS',
        } };
      }
      if (mode === 'failure') throw Error('店小秘拒绝保存');
      wrote = true;
      return {};
    },
  };
}

test('单单与批量在缺 Etsy 快照时携带店小秘来源，复用在 Edge 读取的图册', async () => {
  freshFlow();
  writeShopSettings('env_demo_01', { engravingSemantics: `${numberedEngravingRule}\nF数字=字体，D数字=图案` });
  const fixture=globalThis.shipFixture;
  fixture.etsy=null;
  // Two same-SKU lines without transaction IDs still retain their own personalization.
  fixture.detail.packages=[{...pkg,productList:[pkg.productList[0],{...pkg.productList[0],attrList:[
    ...pkg.productList[0].attrList.slice(0,2),{pName:'Personalization',pValue:'Second'},
  ]}]}];
  const signal=new AbortController().signal;
  const input={envId:'env',orderId:pkg.orderId,action:'ship'};
  const history=[{role:'user',id:'first',text:'开始出图'}];
  const single=actions.startOrderAction(input);
  const gallery=await actions.orderActionStep({orderAction:single,history},{},'',signal);
  assert.equal(gallery.summary.stage,'listingApproval');
  assert.equal(gallery.summary.orderNotice,'订单数据来自店小秘');
  assert.equal(gallery.data.browser,'edge');
  assert.deepEqual(single.items.map(item=>item.text),['Hello','Second']);

  const batch=actions.startOrderAction(input);
  await actions.prepareShipment(batch,signal,false);
  assert.equal(batch.orderSource,'dxm');
  assert.ok(actions.shipmentListings(batch).has('1234567890'));
  await actions.orderActionStep({orderAction:batch,history},{},'',signal,{batch:true});
  assert.equal(fixture.listingCalls.length,2);
  assert.ok(fixture.listingCalls.every(args=>args[3].skipAds));

  fixture.etsy=etsy;
  fixture.detail.packages=[pkg];
  const cached=actions.startOrderAction(input);
  const cachedGallery=await actions.orderActionStep({orderAction:cached,history},{},'',signal);
  assert.equal(cachedGallery.summary.orderSource,'etsy');
  assert.equal(cachedGallery.summary.orderFetchedAt,'2026-12-10T08:00:00.000Z');
  assert.equal(fixture.listingCalls.at(-1)[3].skipAds,false);
});

test('单单验证失败直接提示，只有本轮明确重试才从已核对的商品继续', async () => {
  freshFlow();
  writeShopSettings('env_demo_01', { engravingSemantics: `${numberedEngravingRule}\nF数字=字体，D数字=图案` });
  const fixture=globalThis.shipFixture;
  const messages=[];
  const flow=actions.startOrderAction({envId:'env',orderId:pkg.orderId,action:'ship'});
  const history=[];
  const signal=new AbortController().signal;
  const step=(id,text,attachments)=>{
    history.push({role:'user',id,text,attachments});
    return actions.orderActionStep({orderAction:flow,history},{},'',signal,{onArtworkProcessMessage:text=>messages.push(text)});
  };
  fixture.listingError=new ArtworkListingError('1234567890','challenge',{verification:true});
  const first=await step('start','开始出图');
  assert.equal(first.summary.listingFailure,true);
  assert.equal(flow.stage,'source');
  assert.match(messages[0],/#4274563743.*人机验证/);
  const [entry]=actions.listingVerificationEntries(flow);
  assert.ok(entry.id);
  assert.deepEqual([entry.orderId,entry.listingId,entry.reason],[pkg.orderId,'1234567890','challenge']);
  assert.equal(fixture.listingCalls.length,1);
  assert.equal(fixture.listingCalls[0][3].verifyInEdge,true);
  assert.deepEqual(flow.files,[]);
  delete fixture.listingError;
  await step('wrong','#12345 重试');
  await step('attachment','重试',[{name:'note.txt'}]);
  await step('record','发货员：重试');
  assert.equal(fixture.listingCalls.length,1);
  const gallery=await step('retry','#4274563743 重试');
  assert.equal(gallery.summary.stage,'listingApproval');
  assert.equal(fixture.listingCalls.length,2);
  assert.equal(flow.items[0].text,'Hello');
  assert.equal(flow.listingRetry,undefined);
  assert.equal(flow.listingVerification,undefined);
  assert.deepEqual(actions.listingVerificationEntries(flow),[]);
  assert.deepEqual([flow.files,fixture.ships],[[],[]]);
});

test('单单确认商品下架后结束该单并给出核对链接提示', async () => {
  freshFlow();
  writeShopSettings('env_demo_01', { engravingSemantics: `${numberedEngravingRule}\nF数字=字体，D数字=图案` });
  const fixture=globalThis.shipFixture;
  fixture.listingError=new ArtworkListingError('1234567890','unavailable');
  const flow=actions.startOrderAction({envId:'env',orderId:pkg.orderId,action:'ship'});
  const history=[{role:'user',id:'start',text:'开始出图'}];
  const {summary}=await actions.orderActionStep({orderAction:flow,history},{},'',new AbortController().signal);
  assert.equal(flow.stage,'done');
  assert.equal(flow.listingRetry,undefined);
  assert.match(summary.message,/已下架.*停止出图.*核对订单商品链接/);
  assert.deepEqual([flow.files,fixture.ships],[[],[]]);
});

test('工艺核对先于刻字自审，一单按 ADS、产品表或本轮明确回复决定是否继续', async () => {
  const signal = new AbortController().signal;
  const input = { envId:'env',orderId:pkg.orderId,action:'ship' };
  for (const scenario of [
    { table:'印刷', order:'Laser Engraving', stage:'listingApproval', conflict:true },
    { table:'激光刻字', stage:'listingApproval' },
    { table:'印刷', stage:'artwork-process', question:/工艺是印刷/ },
    { table:'雕刻', order:'水晶标', stage:'artwork-process', conflict:true, question:/工艺是水晶标/ },
    { table:'雕刻/水晶标', stage:'artwork-process', question:/Spoon · SPOON.*雕刻、水晶标.*工艺待确认/ },
    { table:'', stage:'artwork-process', question:/没有明确工艺.*用什么工艺/, clarify:true },
  ]) {
    freshFlow();
  writeShopSettings('env_demo_01', { engravingSemantics: `${numberedEngravingRule}\nF数字=字体，D数字=图案` });
    const fixture=globalThis.shipFixture;
    fixture.productSheet=table(scenario.table);
    if (scenario.order) fixture.etsy.items[0].props=[...etsy.items[0].props,{label:'Personalization method',value:scenario.order}];
    const flow=actions.startOrderAction(input);
    const history=[{role:'user',id:'start',text:'#4274563743 用雕刻'}];
    let reviews=0;
    const notices=[], transitions=[];
    const reviewInscription=async()=>{ reviews++; transitions.push('刻字自审'); return {items:[{index:0,status:'ready'}]}; };
    const step=()=>actions.orderActionStep({orderAction:flow,history},{},'',signal,{
      reviewInscription,onArtworkProcessMessage:notice=>notices.push(notice),
      onArtworkStart:()=>{ assert.ok(flow.artworkProcesses.every(item=>item.process==='雕刻')); transitions.push('雕刻流程'); },
    });
    const {summary}=await step();
    assert.equal(summary.stage,scenario.stage);
    assert.equal(reviews,scenario.stage==='listingApproval'?1:0);
    assert.equal(fixture.listingCalls.length,reviews);
    assert.deepEqual(transitions,reviews ? ['雕刻流程','刻字自审'] : []);
    assert.equal(notices.length,scenario.conflict?1:0);
    if (scenario.conflict) assert.match(notices[0],/产品表.*已按 ADS 订单/u);
    if (scenario.question) assert.match(summary.message,scenario.question);
    if (scenario.stage==='artwork-process') {
      assert.equal(flow.items,undefined);
      history.push({role:'user',id:'attachment',text:'雕刻',attachments:[{}]});
      assert.equal((await step()).summary.stage,'artwork-process');
      history.push({role:'user',id:'ambiguous',text:'雕刻吗？'});
      assert.equal((await step()).summary.stage,'artwork-process');
      history.push({role:'user',id:'confirmation',text:'确认保存 JPG'});
      assert.equal((await step()).summary.stage,'artwork-process');
      assert.equal(reviews,0);
    }
    if (scenario.clarify) {
      history.push({role:'user',id:'process-reply',text:'#4274563743 第 1 件 用激光雕刻'});
      assert.equal((await step()).summary.stage,'listingApproval');
      assert.equal(reviews,1);
      assert.deepEqual(transitions,['雕刻流程','刻字自审']);
      assert.equal(fixture.listingCalls.length,1);
    }
    assert.deepEqual([flow.files,fixture.ships],[[],[]]);
  }
});

test('标准刻字和固定页无需模型即可核对原文并加载商品图册',async()=>{
  freshFlow();
  const envId='env_engraving_demo';
  writeShopSettings(envId,{canvaProject:'Demo',engravingSemantics:numberedEngravingRule+'\nF数字=字体，D数字=图案'});
  saveListingExample(envId,{listingId:'1234567890',canvaProject:'Demo',canvaPages:{examplePage:1,fontPage:3,designPage:5}});
  const flow=actions.startOrderAction({envId,orderId:'4274563743',action:'ship'});
  const signal=new AbortController().signal;
  let reviews=0;
  await actions.prepareShipment(flow,signal,false,{reviewInscription:async()=>{reviews++;return {items:[]};}});
  assert.equal(reviews,0);
  assert.equal(flow.stage,'source');
  assert.equal(flow.items[0].text,'Hello');
  assert.equal(globalThis.shipFixture.listingCalls.length,1);
});

test('已启用编号语义的刻字先自审，待确认项直到用户回复才读取图册', async t => {
  const dir = await mkdtemp(join(tmpdir(),'inscription-'));
  const oldDir = process.env.ORDER_ASSISTANT_SHOPS_DIR;
  process.env.ORDER_ASSISTANT_SHOPS_DIR = dir;
  t.after(async()=>{
    if (oldDir === undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR=oldDir;
    await rm(dir,{recursive:true,force:true});
  });
  freshFlow();
  writeShopSettings('env_demo_01', { engravingSemantics: `${numberedEngravingRule}\nF数字=字体，D数字=图案` });
  const fixture = globalThis.shipFixture;
  fixture.detail.packages = [{...pkg,productList:[{...pkg.productList[0],productUrl:'https://www.etsy.com/listing/4571863048'}]}];
  fixture.etsy = {...etsy,items:[{...etsy.items[0],listingId:'4571863048',props:[],personalization:"1. 5 2. 2 3. Eric' Scooper"}]};
  const signal = new AbortController().signal;
  const input = { envId:'env_demo_01',orderId:'4275274399',action:'ship' };
  const clear = actions.startOrderAction(input);
  const reviewInscription = async ({engravingSemantics,items}) => {
    assert.match(engravingSemantics,/1.X 表示字体/u);
    assert.deepEqual([items[0].font,items[0].design,items[0].text],[5,2,"Eric' Scooper"]);
    return {items:[{index:0,status:'ready'}]};
  };
  await actions.prepareShipment(clear,signal,false,{reviewInscription});
  assert.equal(clear.stage,'source');
  assert.equal(fixture.listingCalls.length,1);

  fixture.etsy.items[0].personalization = '1. 13 2. 2 3. Eric (Scooper';
  const pending = actions.startOrderAction(input);
  const history = [{role:'user',id:'start',text:'开始出图'}];
  const session = {history,orderAction:pending};
  const check = async ({userReply})=>({items:userReply?.startsWith('Font 5')
    ? [{index:0,status:'ready',font:5,text:'Eric (Scooper)'}]
    : [{index:0,status:'ready'}]});
  const step = () => actions.orderActionStep(session,{},'',signal,{reviewInscription:check});
  const asked = await step();
  assert.equal(asked.summary.stage,'inscription');
  assert.match(asked.summary.message,/#4275274399.*Font 13.*超出已核实图表范围/);
  assert.equal(fixture.listingCalls.length,1);
  assert.equal((await step()).summary.stage,'inscription');
  history.push({role:'user',id:'correction',text:'Font 5，图案 D2，刻字 Eric (Scooper)'});
  const corrected = await step();
  assert.equal(corrected.summary.stage,'listingApproval');
  assert.equal(corrected.summary.item.text,'Eric (Scooper)');
  assert.equal(corrected.summary.item.font,5);
  assert.equal(fixture.listingCalls.length,2);
  assert.equal(pending.signature,actions.shipmentSignature(
    artworkItems(fixture.detail.packages,fixture.etsy,{numberedInscription:true,includeInscriptionReview:true}),fixture.detail.packages));
});

test('按备注逐行出图，模型不能自行合并明确的两行或替用户决定斜杠含义', async () => {
  freshFlow();
  writeShopSettings('env_demo_01', { engravingSemantics: `${numberedEngravingRule}\nF数字=字体，D数字=图案` });
  const fixture = globalThis.shipFixture;
  const orderId = '4712345681';
  const signal = new AbortController().signal;
  const start = () => actions.startOrderAction({ envId:'env',orderId,action:'ship' });
  const text = 'Ava Rose\n2026!';
  fixture.etsy.items[0].personalization = text;
  const explicit = start();
  await actions.prepareShipment(explicit,signal,false,{reviewInscription:async () => ({items:[{index:0,status:'ready',text:'Ava Rose 2026!'}]})});
  assert.equal(explicit.stage,'inscription');
  assert.match(actions.inscriptionQuestion(explicit),/请核对买家指定的每行刻字及断行/u);
  assert.equal(fixture.listingCalls.length,0);

  fixture.etsy.items[0].personalization = 'Ava Rose';
  fixture.etsy.note = 'Please add 2026! on the second line.';
  const noted = start();
  await actions.prepareShipment(noted,signal,false,{reviewInscription:async ({items:[item]}) => {
    assert.deepEqual(item.lineRequests,[fixture.etsy.note]);
    return {items:[{index:0,status:'ready',text}]};
  }});
  assert.equal(noted.stage,'source');
  assert.equal(noted.items[0].text,text);
  assert.equal(fixture.listingCalls.length,1);

  fixture.etsy.note = null;
  fixture.etsy.items[0].personalization = 'Ava Rose / 2026!';
  const ambiguous = start();
  const history = [{role:'user',id:'start-two-lines',text:'开始出图'}];
  const reviewInscription = async () => ({items:[{index:0,status:'ready',text}]});
  const step = () => actions.orderActionStep({orderAction:ambiguous,history},{},'',signal,{reviewInscription});
  const asked = await step();
  assert.equal(asked.summary.stage,'inscription');
  assert.match(asked.summary.message,/斜杠可能表示分行/u);
  assert.equal(fixture.listingCalls.length,1);
  history.push({role:'user',id:'confirm-two-lines',text:`#${orderId} 第一行 Ava Rose，第二行 2026!`});
  const approved = await step();
  assert.equal(approved.summary.stage,'listingApproval');
  assert.equal(approved.summary.item.text,text);
  assert.equal(fixture.listingCalls.length,2);
  assert.deepEqual(fixture.ships,[]);
});

test('用户澄清后记住斜线格式，下一单使用，主动纠正可替换且不保存买家姓名', async t => {
  const dir=await mkdtemp(join(tmpdir(),'inscription-rule-'));
  const oldDir=process.env.ORDER_ASSISTANT_SHOPS_DIR;
  process.env.ORDER_ASSISTANT_SHOPS_DIR=dir;
  t.after(async()=>{
    if (oldDir===undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR=oldDir;
    await rm(dir,{recursive:true,force:true});
  });
  freshFlow();
  writeShopSettings('env_demo_01', { engravingSemantics: `${numberedEngravingRule}\nF数字=字体，D数字=图案` });
  const fixture=globalThis.shipFixture;
  fixture.etsy.items[0]={...fixture.etsy.items[0],props:[],personalization:'5 / 2 / Nova'};
  const first='斜线分隔的三段依次是字体、图案、刻字';
  const updated='斜线分隔的三段依次是图案、字体、刻字';
  const input={envId:'env',orderId:'4712345678',action:'ship'};
  const signal=new AbortController().signal;
  const notifications=[];
  const onInscriptionMessage=message=>notifications.push(message);
  const reviewInscription=async ({engravingSemantics,items:[item],userReply})=>{
    const row={index:item.index,status:'ready'};
    if (userReply?.includes('首段是字体')) return {items:[{...row,font:5,design:2,text:'Nova'}],ruleChange:{index:0,rule:first}};
    if (userReply?.includes('原文首段是图案')) {
      assert.equal(item.correction,true);
      assert.equal(engravingSemantics,first);
      return {items:[{...row,font:3,design:6,text:'Lyra'}],ruleChange:{index:0,rule:updated,replace:[first]}};
    }
    if (userReply?.includes('Lyra 专用')) return {items:[{...row,font:3,design:6,text:'Lyra'}],ruleChange:{index:0,rule:'Lyra 专用斜线格式'}};
    if (engravingSemantics===first) {
      assert.match(item.issues.join('，'),/font 选择无法辨认/);
      return {items:[{...row,font:6,design:3,text:'Lyra',appliedRule:first}]};
    }
    return {items:[{index:item.index,status:'ask',reason:'斜线的两个数字未标明含义'}]};
  };
  const options={reviewInscription,onInscriptionMessage};
  const flow=actions.startOrderAction(input);
  const history=[{role:'user',id:'open',text:'开始出图'}];
  assert.equal((await actions.orderActionStep({orderAction:flow,history},{},'',signal,options)).summary.stage,'inscription');
  history.push({role:'user',id:'resolve',text:'斜线格式首段是字体，第二段是图案，末段是刻字'});
  await actions.orderActionStep({orderAction:flow,history},{},'',signal,options);
  assert.deepEqual([flow.items[0].font,flow.items[0].design,flow.items[0].text],[5,2,'Nova']);
  assert.deepEqual(notifications,[`已记录到语义配置：${first}`]);
  assert.equal(readShopSettings(input.envId).engravingSemantics,first);

  fixture.etsy.items[0].props=[{label:'Font',value:'See notes'}];
  fixture.etsy.items[0].personalization='6 / 3 / Lyra';
  const next=actions.startOrderAction({...input,orderId:'4712345679'});
  await actions.prepareShipment(next,signal,false,{reviewInscription});
  assert.equal(next.stage,'source');
  assert.deepEqual([next.items[0].font,next.items[0].design,next.items[0].text],[6,3,'Lyra']);
  next.stage='sample';
  history.push({role:'user',id:'correct',text:'#4712345679 原文首段是图案，第二段才是字体，第三段为刻字'});
  const revised=await actions.orderActionStep({orderAction:next,history},{correctInscription:true},'',signal,options);
  assert.equal(revised.summary.stage,'listingApproval');
  assert.deepEqual([next.items[0].font,next.items[0].design,next.items[0].text],[3,6,'Lyra']);
  assert.deepEqual(notifications,[`已记录到语义配置：${first}`,`已记录到语义配置：${updated}`]);
  assert.equal(readShopSettings(input.envId).engravingSemantics,updated);

  history.push({role:'user',id:'private',text:'Lyra 专用，只改这单的文字'});
  await actions.orderActionStep({orderAction:next,history},{correctInscription:true},'',signal,options);
  assert.equal(readShopSettings(input.envId).engravingSemantics,updated);
  assert.deepEqual(notifications,[`已记录到语义配置：${first}`,`已记录到语义配置：${updated}`]);
});

test('发货前逐项列出缺失的 Etsy 数据，离线确认不能写入', async () => {
  const logistics=scripted('change');
  const flow=freshFlow(logistics.request);
  const fixture=globalThis.shipFixture;
  fixture.mockSummary=false;
  fixture.etsy=null;
  const signal=new AbortController().signal;
  const offline=await actions.preShipCheckOrder(flow,signal);
  assert.equal(offline.allMatch,false);
  assert.equal(offline.readable,false);
  assert.deepEqual(offline.matched,[]);
  assert.deepEqual(offline.mismatches,[]);
  assert.deepEqual(offline.unchecked,['收件人姓名','地址','国家/邮编','电话','商品 SKU/数量','个性化文字/Font/Design','备注']);
  assert.ok(offline.text.includes(`未核对：${offline.unchecked.join('、')}`));
  const blocked=await actions.submitConfirmedOrder(flow,signal);
  assert.equal(blocked.summary.stage,'shipment-check');
  assert.equal(blocked.summary.requiresConfirmation,undefined);
  assert.match(blocked.summary.message,/未核对/);
  assert.deepEqual(logistics.calls,[]);
  assert.deepEqual(fixture.ships,[]);

  fixture.etsy={...etsy,address:null};
  const partial=await actions.preShipCheckOrder(flow,signal);
  assert.deepEqual(partial.unchecked,['收件人姓名','地址','国家/邮编','电话']);
  assert.ok(partial.matched.includes('备注（均无）'));
  assert.ok(!partial.matched.includes('电话（均无）'));

  fixture.envs=[{envId:'env'}];
  const online=await actions.preShipCheckOrder(flow,signal);
  assert.deepEqual(online.unchecked,[]);
  assert.ok(online.matched.includes('电话（均无）'));
  assert.equal(online.readable,true);

  flow.orderSource='dxm';
  flow.signature=actions.shipmentSignature(artworkItems([pkg]),[pkg]);
  fixture.etsy=etsy;
  const recovered=await actions.submitConfirmedOrder(flow,signal);
  assert.equal(recovered.summary.requiresConfirmation,true);
  assert.match(recovered.summary.message,/核对或物流确认已更新/);
  assert.deepEqual(logistics.calls.map(call=>call.operation),['providers','read','set','read']);
  fixture.etsy={...etsy,items:[{...etsy.items[0],personalization:'Changed'}]};
  await assert.rejects(actions.submitConfirmedOrder(flow,signal),/商品定制内容已变化/);
  assert.equal(logistics.calls.length,4);
  assert.deepEqual(fixture.ships,[]);
});

function testMode(t, rehearsal, intercept) {
  for (const [key, value] of Object.entries({ ORDER_ACTION_REHEARSAL: rehearsal, ORDER_ACTION_INTERCEPT_SHIPMENT: intercept })) {
    const previous = process.env[key];
    if (value) process.env[key] = '1';
    else delete process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
}

test('预览阶段使用截图，只有用户明确确认保存后才触发 Canva 原生 JPG 下载并原样保存', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'confirm-download-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const orderId='1234567890';
  const previewUrl='data:image/jpeg;base64,AA==';
  const hash=createHash('sha256').update(previewUrl).digest('hex');
  const effectJpeg=Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b0802f402f401011100ffda0008010100003f0000ffd9','hex');
  const engravingJpeg=Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b0803e803e801011100ffda0008010100003f0000ffd9','hex');
  const flow={
    orderId,displayShopName:'SHOP01-Demo',action:'ship',stage:'sample',index:0,files:[],items:[{sku:'TKCOOK-CS'}],
    artworkProcesses:[{process:'雕刻'}],orderFolderName:orderId+'-木勺×1',
    proofs:[{designName:orderId,designPath:'/design/DAOrder123/edit',sampleLayout:{verified:true,version:shopArtworkLayoutVersion,expected:[[],[]]},previewHash:hash,engravingHash:hash}],
    askedIn:'preview',
  };
  const history=['实物效果图','刻字稿'].map(title=>({role:'tool',toolResult:{data:{kind:'screenshot',title:`Canva · ${orderId} · ${title}`,dataUrl:previewUrl}}}));
  history.push({role:'user',id:'preview',text:'生成预览'},{role:'assistant',text:'是否通过这两页并保存 JPG？'});
  const session={orderAction:flow,history};
  const signal=new AbortController().signal;
  let calls=0;
  const downloadProof=async(proof,opts)=>{
    calls++;
    assert.equal(proof.designPath,'/design/DAOrder123/edit');
    assert.equal(opts.orderId,orderId);
    assert.equal(opts.itemIndex,0);
    return [effectJpeg,engravingJpeg];
  };
  // 未确认时不触发 Canva 下载
  history.push({role:'user',id:'not-yet',text:'先别保存'});
  const held=await actions.orderActionStep(session,{},workspace,signal,{downloadProof});
  assert.equal(held.summary.stage,'sample');
  assert.equal(calls,0);
  history.pop();
  // 明确确认保存后才下载原生 JPG，写入的是下载的原生字节而非预览截图
  const files=await actions.exportFiles(session,workspace,signal,flow,0,{downloadProof});
  assert.equal(calls,1);
  assert.equal(files.length,2);
  assert.equal(files[0],join('SHOP01-Demo','雕刻',flow.orderFolderName,orderId+'-效果图.jpg'));
  const found=await actions.inspectLocalOrderArtwork({...flow,orderFolderName:undefined},workspace);
  assert.equal(found.complete,true);
  assert.deepEqual(found.existingFiles,files);
  const other=await actions.inspectLocalOrderArtwork({...flow,artworkProcesses:[{process:'水晶标'}]},workspace);
  assert.equal(other.exists,false);
  assert.equal(other.relative,join('SHOP01-Demo',flow.orderFolderName));
  const {readFile}=await import('node:fs/promises');
  assert.deepEqual(await readFile(join(workspace,files[0])),effectJpeg);
  assert.deepEqual(await readFile(join(workspace,files[1])),engravingJpeg);
  // Complete older orders in their original folder, without splitting the pair.
  const {writeFile,mkdir}=await import('node:fs/promises');
  const old=join('OldShop',orderId);
  await mkdir(join(workspace,old),{recursive:true});
  await writeFile(join(workspace,old,orderId+'-效果图.jpg'),effectJpeg);
  const legacy={...flow,displayShopName:'NewShop',shopName:'OldShop'};
  legacy.localArtwork=await actions.inspectLocalOrderArtwork(legacy,workspace);
  assert.equal(legacy.localArtwork.complete,false);
  const added=await actions.exportFiles(session,workspace,signal,legacy,0,{downloadProof});
  assert.equal(added[1],join(old,orderId+'-刻字稿.jpg'));
  assert.equal((await actions.inspectLocalOrderArtwork(legacy,workspace)).complete,true);
});

test('未通过样例布局核验的预览不能保存，即使会话已经有两张 JPG', async () => {
  const orderId='1234567890';
  const dataUrl='data:image/jpeg;base64,AA==';
  const hash=createHash('sha256').update(dataUrl).digest('hex');
  const flow={orderId,index:0,items:[{}],proofs:[{designName:orderId,previewHash:hash,engravingHash:hash}]};
  const history=['实物效果图','刻字稿'].map(title=>({toolResult:{data:{kind:'screenshot',title:`Canva · ${orderId} · ${title}`,dataUrl}}}));
  const session={history,orderAction:flow};
  const signal=new AbortController().signal;
  await assert.rejects(actions.exportFiles(session,undefined,signal),/尚未通过店铺样例布局核验/);
  flow.proofs[0].sampleLayout={verified:true};
  await assert.rejects(actions.exportFiles(session,undefined,signal),/尚未通过店铺样例布局核验/);
});

async function saveSample(t, flow, signal, recordOrderWrite) {
  const workspace = await mkdtemp(join(tmpdir(), 'shipment-confirmation-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const exported=Buffer.from('ffd8ffe000104a46494600010100000100010000ffc0000b0802f402f401011100ffda0008010100003f0000ffd9','hex');
  const dataUrl='data:image/jpeg;base64,'+exported.toString('base64');
  const hash=createHash('sha256').update(dataUrl).digest('hex');
  const proof = { designName: flow.orderId, sampleLayout:{verified:true,version:shopArtworkLayoutVersion}, previewHash:hash, engravingHash:hash };
  const history = ['实物效果图', '刻字稿'].map(title => ({ role: 'tool', toolResult: { data: {
    kind: 'screenshot', title: `Canva · ${flow.orderId} · ${title}`, dataUrl,
  } } }));
  history.push({ role: 'user', id: 'preview', text: '生成预览' },
    { role: 'assistant', text: '这张样品是否通过并保存 JPG？' });
  // Earlier items have already been exported in the six-piece flow.
  Object.assign(flow, { stage: 'sample', index: flow.items.length - 1, proofs: flow.items.map(() => proof), askedIn:'preview' });
  const session={orderAction:flow,history};
  for(const text of ['> 确认保存 JPG','以下是旧记录：\n用户：确认保存 JPG','确认申请运单号']){
    history.push({role:'user',id:'unapproved',text});
    const result=await actions.orderActionStep(session,{confirm:true},workspace,signal,{recordOrderWrite});
    assert.equal(result.summary.stage,'sample');
    assert.equal(flow.files.length,0);
    history.pop();
  }
  history.push({role:'user',id:'save',text:'「确认保存 JPG」'});
  const result=await actions.orderActionStep(session,{},workspace,signal,{recordOrderWrite});
  const {readFile}=await import('node:fs/promises');
  for(const file of flow.files.slice(-2))assert.deepEqual(await readFile(join(workspace,file)),exported);
  if(flow.stage==='final'){
    assert.equal(flow.askedIn,'save');
    history.push({role:'user',id:'different-step',text:'确认保存 JPG'});
    const repeat=await actions.orderActionStep(session,{confirm:true},workspace,signal,{recordOrderWrite});
    assert.equal(repeat.summary.stage,'final');
    assert.match(repeat.summary.message,/申请运单号/);
  }
  return result;
}

for (const quantity of [1, 6]) {
  test(`保存 ${quantity} 件订单出图后写入并回读物流，随后才允许申请`, async t => {
    testMode(t);
    const signal = new AbortController().signal;
    const live = scripted('change');
    const flow = freshFlow(live.request, quantity);
    const writes = [];
    const record = (...scope) => writes.push(scope);
    // Restored flows might still contain the old settings-derived label.
    flow.logisticsLabel = 'US 云途全球专线';
    const saved = await saveSample(t, flow, signal, record);
    assert.deepEqual(writes, [['env', '99999']]);
    assert.equal(saved.summary.stage, 'final');
    assert.equal(saved.summary.files.length, 2);
    assert.match(saved.summary.logisticsLabel, /回读为「别名」/);
    assert.match(actions.shipmentReply(flow, saved.data), /物流：US 已保存，回读为「别名」/);
    assert.deepEqual(live.calls.map(call => call.operation), ['providers', 'read', 'set', 'read']);
    assert.deepEqual(live.calls[2].fields, {
      packageIds: '88', authId: '501', orderState: 'approved', saveType: '0', isAll: '0',
    });
    assert.deepEqual(globalThis.shipFixture.ships, []);

    const shipped = await actions.submitConfirmedOrder(flow, signal, undefined, record);
    assert.deepEqual(writes, [['env', '99999'], ['env', '99999']]);
    assert.equal(shipped.summary.stage, 'done');
    assert.match(shipped.summary.message, /店小秘已接受运单号申请。物流：US 「别名」/);
    assert.deepEqual(live.calls.map(call => call.operation), ['providers', 'read', 'set', 'read', 'providers', 'read']);
    assert.deepEqual(globalThis.shipFixture.ships, [{ operation: 'ship', fields: { packageId: '88' } }]);
  });
}

test('保存物流失败或出现矛盾回读时保留 JPG，终止该单并给出原因', async t => {
  testMode(t);
  const signal = new AbortController().signal;
  for (const [mode, error, callCount] of [
    ['failure', /保存物流失败：店小秘拒绝保存/, 3],
    ['mismatch', /物流方式回读不一致：期望「云途全球专线」，店小秘为「自定义-USPS」/, 4],
  ]) {
    const logistics = scripted(mode);
    const flow = freshFlow(logistics.request, 6);
    const attempts = [];
    const saved = await saveSample(t, flow, signal, (...scope) => attempts.push(scope));
    assert.deepEqual(attempts, [['env', '99999']]);
    assert.equal(saved.summary.stage, 'done');
    assert.equal(saved.summary.files.length, 2);
    assert.match(saved.summary.message, /#99999 物流未改成/);
    assert.match(saved.summary.logisticsError, error);
    assert.doesNotMatch(saved.summary.message, /是否申请运单号/);
    assert.equal(flow.logistics, undefined);
    assert.equal(logistics.calls.length, callCount);
    await assert.rejects(actions.submitConfirmedOrder(flow, signal), /尚未准备好提交/);
    assert.deepEqual(globalThis.shipFixture.ships, []);
  }
});

test('旧会话及物流发生变化时需重新确认，提交前物流失败会停止', async t => {
  testMode(t);
  const signal = new AbortController().signal;
  const logistics = scripted('change');
  const flow = freshFlow(logistics.request);
  const old = await actions.submitConfirmedOrder(flow, signal);
  assert.equal(old.summary.requiresConfirmation, true);
  assert.match(old.summary.logisticsLabel, /回读为「别名」/);
  assert.deepEqual(globalThis.shipFixture.ships, []);
  logistics.reset();
  const changed = await actions.submitConfirmedOrder(flow, signal);
  assert.equal(changed.summary.requiresConfirmation, true);
  assert.deepEqual(globalThis.shipFixture.ships, []);
  flow.logisticsRequest = scripted('failure').request;
  const failure = await actions.submitConfirmedOrder(flow, signal);
  assert.equal(failure.summary.stage, 'done');
  assert.match(failure.summary.logisticsError, /保存物流失败/);
  assert.deepEqual(globalThis.shipFixture.ships, []);
});

test('演练和测试拦截可在最终确认前展示计划，确认后均保持零写入', async t => {
  testMode(t, true);
  const signal = new AbortController().signal;
  await assert.rejects(() => actions.logisticsRequest('set', {}), /演练禁止向店小秘写入物流方式/);
  await assert.rejects(() => actions.logisticsRequest('nope', {}), /物流操作无效/);
  const rehearsal = scripted('old');
  const flow = freshFlow(rehearsal.request);
  const record = () => assert.fail('演练不得发出写入标记');
  const prepared = await actions.prepareShipmentConfirmation(flow, signal, record);
  assert.equal(prepared.stage, 'final');
  assert.match(prepared.message, /US 将设为「云途全球专线」/);
  assert.match(prepared.message, /演练：未写入，当前为「自定义-USPS」/);
  const rehearsed = await actions.submitConfirmedOrder(flow, signal, undefined, record);
  assert.equal(rehearsed.summary.rehearsal, true);
  assert.equal(rehearsed.summary.intercepted, true);
  assert.match(rehearsed.summary.message, /演练：已拦截，未提交/);
  assert.deepEqual(rehearsal.calls.map(call => call.operation), ['providers', 'read', 'providers', 'read']);
  assert.deepEqual(globalThis.shipFixture.ships, []);

  process.env.ORDER_ACTION_INTERCEPT_SHIPMENT = '1';
  actions.clearInterceptedShipments();
  const intercepted = scripted('old');
  const interceptedFlow = freshFlow(intercepted.request);
  await actions.prepareShipmentConfirmation(interceptedFlow, signal);
  const blocked = await actions.submitConfirmedOrder(interceptedFlow, signal);
  assert.equal(blocked.summary.intercepted, true);
  assert.match(blocked.summary.message, /本应点击申请：99999/);
  assert.deepEqual(intercepted.calls.map(call => call.operation), ['providers', 'read', 'providers', 'read']);
  assert.deepEqual(globalThis.shipFixture.ships, []);
});
