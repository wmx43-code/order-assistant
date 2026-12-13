// 批量申请：演练结果留在待确认，不能算作已申请运单号。
// 运行：node --test app/tools/order-batch.test.mjs
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { shopArtworkLayoutVersion } from '../../lib/canva-layout.mjs';
import { ArtworkListingError } from '../../lib/order-artwork.mjs';
import { readShopSettings } from '../shops/shop-settings.mjs';
import { listingVerificationEntries } from './order-actions.mjs';
import { missingShopCanvaMaterial } from '../../lib/shop-canva-project.mjs';
import { planListingWaves, formatBatchDispatchSummary } from './batch-planner.mjs';

const batchHref = new URL('./order-batch.mjs', import.meta.url).href;
let hooks, runOrderBatch;

before(async () => {
  hooks = registerHooks({ resolve(spec, ctx, next) {
    const original = next(spec, ctx);
    if (ctx.parentURL !== batchHref || spec !== './order-actions.mjs') return original;
    const overrides = `export async function submitConfirmedOrder(order,_signal,_reviewPending,recordOrderWrite){
      globalThis.batchShipCalls.push(order.orderId);
      if (!globalThis.batchShipResult.summary.rehearsal) recordOrderWrite?.(order.envId,order.orderId);
      return globalThis.batchShipResult;
    }
    export async function prepareShipment(order,_signal,_image,options){ return globalThis.batchPrepare(order,options); }
    export function shipmentListings(order){ return globalThis.batchListings?.(order) ?? new Map(); }
    export async function orderActionStep(session){ return globalThis.batchStep(session.orderAction); }
    export async function exportFiles(_session,_root,_signal,flow){
      globalThis.batchTestExports?.push(flow.orderId);
      if(globalThis.batchTestExportError)throw globalThis.batchTestExportError;
      return ['sample.jpg'];
    }
    export async function prepareShipmentConfirmation(order,_signal,recordOrderWrite){ return globalThis.batchPreflight(order,recordOrderWrite); }`;
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`export * from ${JSON.stringify(original.url)};${overrides}`) };
  } });
  ({ runOrderBatch } = await import(batchHref));
});

after(() => hooks?.deregister());

function shipBatch(ids) {
  const orders = ids.map(orderId => ({ orderId, envId: 'env', action: 'ship', stage: 'prepare', index: 0, proofs: [], files: [] }));
  return { kind: 'batch', action: 'ship', stage: 'prepare', orders };
}
function installShipMocks(calls) {
  globalThis.batchPrepare = async order => {
    calls.push(['prepare', order.orderId]);
    order.items = [{ listingId: '555', sku: 'SCOOP', pieces: 1, font: 1, design: 2, text: 'Janon', defaults: [] }];
    if (order.orderId === '4274563743') {
      order.orderSource = 'dxm';
      order.orderNotice = '订单数据来自店小秘';
    }
    order.stage = 'source';
  };
  globalThis.batchListings = () => new Map([['555', { title: 'Ice Cream Scoop', dataUrl: 'data:image/jpeg;base64,AA==' }]]);
  globalThis.batchStep = async flow => {
    calls.push(['step', flow.orderId, flow.stage]);
    if (flow.stage === 'source') { flow.stage = 'listingApproval'; return { data: {}, summary: {} }; }
    if (flow.stage === 'listingApproval') { flow.stage = 'exampleApproval'; flow.example = { canvaFont: 3, canvaDesign: 4 }; return { data: {}, summary: {} }; }
    flow.stage = 'sample';
    flow.proofs[flow.index] = { sampleLayout:{verified:true,version:shopArtworkLayoutVersion} };
    return { data: { title: `Canva · ${flow.orderId} · 实物效果图`, dataUrl: 'data:image/jpeg;base64,AA==' }, extraCaptures: [], summary: { item: flow.items[flow.index], font: 'F', design: 'D' } };
  };
}
function runShip(batch, history, events, reviewInscription, correctInscription) {
  return runOrderBatch({ batch, history, workspace: 'workspace', signal: new AbortController().signal, event: e => events.push(e), match: async () => {}, interpretReview: async () => ({ actions: [] }), reviewInscription, correctInscription });
}

test('缺少图案等补充，重试只处理目标订单且不重画已成功的订单',async()=>{
  const batch=shipBatch(['51001','51002']), calls=[], events=[];
  installShipMocks(calls);
  const step=globalThis.batchStep;
  globalThis.batchStep=async flow=>{
    if(flow.orderId==='51001' && flow.stage==='listingApproval'){
      const cause=missingShopCanvaMaterial({projectShop:'Demo',template:'Kitchen'},flow.items[0],'图案表 2 号');
      throw Error('Listing 固定页读取失败',{cause});
    }
    return step(flow);
  };
  const history=[{role:'user',id:'start',text:'开始批量出图，订单 51001、51002。'}];
  await runShip(batch,history,events);
  const output=events.map(e=>e.text).join('');
  assert.deepEqual(batch.orders.map(o=>o.status),['missing-material','ready']);
  assert.match(output,/#51001 SCOOP 待补素材.*Kitchen.*图案表 2 号/);
  assert.doesNotMatch(output,/失败/);
  calls.length=0;
  globalThis.batchStep=step;
  history.push({role:'user',id:'retry',text:'#51001 已补素材，重试'});
  await runShip(batch,history,events);
  assert.deepEqual(batch.orders.map(o=>o.status),['ready','ready']);
  assert.ok(calls.length && calls.every(([,id])=>id==='51001'));
});

test('网络和未加载异常各自动重试一次，持久故障不提示补素材',async()=>{
  for(const reason of ['net::ERR_CONNECTION_CLOSED','net::ERR_TIMED_OUT','net::ERR_NETWORK_CHANGED','Canva 订单设计未加载']){
    const batch=shipBatch(['51003']), events=[];
    installShipMocks([]);
    const step=globalThis.batchStep;
    let attempts=0;
    globalThis.batchStep=async flow=>{
      if(flow.stage==='listingApproval' && (++attempts===1||reason.includes('NETWORK_CHANGED'))){
        throw missingShopCanvaMaterial({projectShop:'Demo',template:'Kitchen'},flow.items[0],'图案表',Error(reason));
      }
      return step(flow);
    };
    await runShip(batch,[{role:'user',id:'start',text:'开始批量出图，订单 51003。'}],events);
    assert.equal(attempts,2);
    assert.equal(batch.orders[0].status,reason.includes('NETWORK_CHANGED')?'failed':'ready');
    assert.doesNotMatch(events.map(e=>e.text).join(''),/补素材|请补充|缺少样式/);
  }
});

test('Canva 网格补读后仍不完整时只提示重读，点击后可续做',async()=>{
  const batch=shipBatch(['51006']),events=[];
  installShipMocks([]);
  const step=globalThis.batchStep;
  globalThis.batchStep=async()=>{
    const cause=Object.assign(Error('Canva 页面网格只加载了 31 / 35 页'),{code:'CANVA_GRID_INCOMPLETE',canvaReadRetried:true});
    throw Error('《测试设计》'+cause.message,{cause});
  };
  const history=[{role:'user',id:'start',text:'开始批量出图，订单 51006。'}];
  await runShip(batch,history,events);
  const text=events.map(e=>e.text).join('');
  assert.match(text,/素材加载待重试.*测试设计.*31 \/ 35/);
  assert.doesNotMatch(text,/失败|成功 0|待补素材/);
  assert.equal(batch.orders[0].status,'canva-retry');
  globalThis.batchStep=step;
  await runShip(batch,[...history,{role:'user',id:'retry',text:'#51006 重新出图'}],events);
  assert.equal(batch.orders[0].status,'ready');
});

const verificationError=()=>Error('Canva 页面加载超时',{cause:
  Object.assign(Error('需要手动验证'),{code:'CANVA_VERIFICATION_REQUIRED'})});

test('Canva 验证优先于网络重试和缺素材，手动重试只恢复该单并重新等待样品审批',async t=>{
  const batch=shipBatch(['52001','52002']),events=[],calls=[];
  installShipMocks(calls);
  const step=globalThis.batchStep;
  globalThis.batchTestExports=[];
  t.after(()=>{delete globalThis.batchTestExports;globalThis.batchStep=step;});
  let attempts=0;
  globalThis.batchStep=async order=>{
    if(order.orderId==='52001'&&order.stage==='listingApproval'){
      attempts++;
      throw Object.assign(verificationError(),{missingStyle:true});
    }
    return step(order);
  };
  const history=[{role:'user',id:'start',text:'开始批量出图'}];
  await runShip(batch,history,events);
  const [paused,other]=batch.orders;
  assert.equal(attempts,1);
  assert.equal(paused.status,'canva-retry');
  assert.equal(paused.canvaVerification,'artwork');
  assert.equal(other.status,'ready');
  const text=events.map(e=>e.text).join('');
  assert.match(text,/#52001 Canva 待验证：.*专用浏览器.*手动.*人机验证.*验证后重试/);
  assert.doesNotMatch(text,/重试一次|待补素材|素材加载待重试|失败/);
  const snapshot=structuredClone(other);
  calls.length=0;
  globalThis.batchStep=step;
  history.push({role:'user',id:'wrong',text:'#52001 重试保存 JPG'});
  await runShip(batch,history,events);
  assert.equal(paused.status,'canva-retry');
  history.push({role:'user',id:'retry',text:'#52001 重新出图'});
  await runShip(batch,history,events);
  assert.equal(paused.status,'ready');
  assert.equal(paused.canvaVerification,undefined);
  assert.equal(paused.error,undefined);
  assert.deepEqual(other,snapshot);
  assert.ok(calls.length&&calls.every(([,id])=>id==='52001'));
  assert.deepEqual(globalThis.batchTestExports,[]);
  assert.equal(batch.stage,'samples');
  assert.match(events.at(-1).text,/是否通过并保存 JPG/);
});

test('JPG 下载遇 Canva 验证后只重试已确认的该单，不重画、不预设物流、不申请运单号',async t=>{
  const {batchDirectSampleApproveIds,batchDirectShipIds}=await import('./order-batch.mjs');
  const batch=shipBatch(['52003','52004']), events=[], calls=[];
  batch.stage='samples';
  const [order,other]=batch.orders;
  Object.assign(order,{stage:'sample',status:'ready',items:[{text:'A',pieces:1}],proofs:[{
    text:'A',parts:1,designName:'52003',designPath:'/design/proof/edit',previewHash:'preview',
    engravingHash:'engraving',sampleLayout:{verified:true,version:shopArtworkLayoutVersion},
  }]});
  Object.assign(other,{stage:'final',status:'saved',files:['previous.jpg']});
  const snapshot=structuredClone(other);
  installShipMocks(calls);
  globalThis.batchTestExports=[];
  globalThis.batchTestExportError=verificationError();
  globalThis.batchPreflight=async o=>{calls.push(['preflight',o.orderId]);return {stage:'final'};};
  globalThis.batchShipCalls=[];
  t.after(()=>{
    delete globalThis.batchTestExports;delete globalThis.batchTestExportError;
    delete globalThis.batchPreflight;delete globalThis.batchShipCalls;
  });
  const history=[{role:'user',id:'approve',text:'#52003 同意保存 JPG'}];
  await runShip(batch,history,events);
  assert.equal(order.status,'canva-retry');
  assert.equal(order.canvaVerification,'jpg');
  assert.deepEqual(globalThis.batchTestExports,['52003']);
  assert.deepEqual(other,snapshot);
  assert.match(events.map(e=>e.text).join(''),/#52003 Canva 待验证（保存 JPG）：.*手动.*重试保存 JPG/);
  const msg={role:'user',id:'retry',text:'#52003 重试保存 JPG'};
  for(const bad of [{source:'automation'},{text:'#52004 重试保存 JPG'},{attachments:[{}]},{text:'重试保存 JPG'}]){
    assert.deepEqual(batchDirectSampleApproveIds(batch,{...msg,...bad}),[]);
  }
  order.items[0].text='changed';
  assert.deepEqual(batchDirectSampleApproveIds(batch,msg),[]);
  order.items[0].text='A';
  history.push(msg);
  await runShip(batch,history,events);
  assert.equal(order.canvaVerification,'jpg');
  assert.equal(order.status,'canva-retry');
  delete globalThis.batchTestExportError;
  history.push({...msg,id:'retry-again'});
  await runShip(batch,history,events);
  assert.deepEqual(globalThis.batchTestExports,['52003','52003','52003']);
  assert.deepEqual(order.files,['sample.jpg']);
  assert.equal(order.canvaVerification,undefined);
  assert.equal(order.error,undefined);
  assert.equal(order.status,'shipment-check');
  assert.deepEqual(batchDirectShipIds(batch,{text:'#52003 申请运单号'}),[]);
  assert.deepEqual(other,snapshot);
  assert.deepEqual(calls,[]);
  assert.deepEqual(globalThis.batchShipCalls,[]);
  assert.match(events.at(-1).text,/#52003 待补齐核对.*重新核对/);
});

test('本批次已保存两单，取消会结束流程且不申请运单号',async()=>{
  const batch=shipBatch(['51007','51008']);
  batch.stage='final';
  batch.askedIn='before';
  for(const o of batch.orders){o.status='saved';o.files=['saved.jpg'];}
  const original=structuredClone(batch.orders);
  const events=[],history=[{role:'user',id:'cancel',text:'取消'}];
  await runShip(batch,history,events);
  assert.equal(batch.stage,'done');
  assert.ok(batch.stoppedAt && !batch.askedIn);
  await runShip(batch,[...history,{role:'user',id:'later',text:'都申请'}],events);
  assert.deepEqual(batch.orders,original);
  assert.match(events.at(-1).text,/已停止本批次/);
});

test('单独缺图案时不报失败或零成功，画布创建结果不明确时不重放',async()=>{
  for(const uncertain of [false,true]){
    const batch=shipBatch(['51004']),events=[];
    installShipMocks([]);
    let attempts=0;
    globalThis.batchStep=async flow=>{
      attempts++;
      if(uncertain)throw Object.assign(Error('Canva 新画布状态待核实：net::ERR_TIMED_OUT'),{code:'CANVA_CREATION_UNCERTAIN'});
      throw missingShopCanvaMaterial({projectShop:'Demo',template:'Kitchen'},flow.items[0],'图案表 3 号');
    };
    await runShip(batch,[{role:'user',id:'start',text:'开始批量出图，订单 51004。'}],events);
    assert.equal(attempts,1);
    const text=events.map(e=>e.text).join('');
    if(uncertain)assert.match(text,/新画布状态待核实/);
    else{
      assert.match(text,/待补素材 1 单/);
      assert.doesNotMatch(text,/失败|成功 0/);
    }
  }
});

test('下载失败单明确重试保存时只导出已确认的样品，不重画、不发货、不动其它订单',async t=>{
  globalThis.batchTestExports=[];
  globalThis.batchPreflight=async order=>{assert.equal(order.orderId,'90002');return {stage:'final'};};
  t.after(()=>{delete globalThis.batchTestExports;delete globalThis.batchPreflight;});
  const {batchDirectSampleApproveIds}=await import('./order-batch.mjs');
  for(const stage of ['samples','final','done']){
    const batch=shipBatch(['90001','90002']);
    batch.stage=stage;
    const [saved,failed]=batch.orders;
    Object.assign(saved,{status:'saved',stage:'final',files:['previous.jpg']});
    const snapshot=structuredClone(saved);
    Object.assign(failed,{status:'failed',stage:'sample',error:'Canva 第 1 页：分享菜单中未找到下载',
      items:[{text:'A',pieces:1}],proofs:[{text:'A',parts:1,designName:'90002',designPath:'/design/proof/edit',
        previewHash:'preview',engravingHash:'engraving',sampleLayout:{verified:true,version:shopArtworkLayoutVersion}}]});
    const msg={role:'user',id:'retry',text:'#90002 重试保存 JPG'};
    for(const bad of [{source:'automation'},{text:'#90001 重试保存 JPG'},{text:'取消'},{attachments:[{}]},{text:'重试保存 JPG'}]){
      assert.deepEqual(batchDirectSampleApproveIds(batch,{...msg,...bad}),[]);
    }
    failed.items[0].text='B';
    assert.deepEqual(batchDirectSampleApproveIds(batch,msg),[]);
    failed.items[0].text='A';
    await runShip(batch,[msg],[]);
    assert.deepEqual(saved,snapshot);
    assert.equal(failed.status,'saved');
    assert.equal(failed.error,undefined);
    assert.deepEqual(globalThis.batchTestExports.splice(0),['90002']);
  }
});

test('批量出图先打开全部商品网页展示商品图，不问用户，直接去 Canva 出图', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; });
  const calls = [], events = [];
  installShipMocks(calls);
  const batch = shipBatch(['4274563743', '4274615245']);
  const history = [{ role: 'user', id: 'start', text: '开始批量出图' }];
  await runShip(batch, history, events);
  // 先读完所有订单的商品页，再进入 Canva。
  assert.deepEqual(calls.slice(0, 2), [['prepare', '4274563743'], ['prepare', '4274615245']]);
  assert.deepEqual(calls.slice(2).map(c => c[0]), ['step', 'step', 'step', 'step', 'step', 'step']);
  const shots = events.filter(e => e.type === 'tool-result' && e.data?.url === 'https://www.etsy.com/listing/555');
  assert.equal(shots.length, 1, '同一商品图册只展示一次');
  const firstShot = events.indexOf(shots[0]);
  const firstCanva = events.findIndex(e => e.type === 'tool-result' && /^Canva · /.test(e.data?.title || ''));
  assert.ok(firstShot < firstCanva, '商品图在 Canva 样品之前展示');
  const text = events.filter(e => e.type === 'text-delta').map(e => e.text).join('');
  assert.match(text, /#4274563743 订单数据来自店小秘/);
  assert.match(text, /#4274563743：SCOOP 1 件，Font 1、Design 2，刻字“Janon”/);
  assert.doesNotMatch(text, /是否按这些商品图/);
  assert.equal(batch.stage, 'samples');
  assert.deepEqual(batch.orders.map(o => o.status), ['ready', 'ready']);
});

test('批量只挂起工艺待确认和非雕刻的订单，明确回复后恢复对应订单并重新等候保存', async t => {
  t.after(()=>{delete globalThis.batchPrepare;delete globalThis.batchListings;delete globalThis.batchStep;delete globalThis.batchPreflight;});
  const calls=[],events=[];
  installShipMocks(calls);
  const ordinary=globalThis.batchPrepare;
  const [engraving,unknown,printing]=['4274563743','4275274399','4274615245'];
  globalThis.batchPrepare=async (order,options)=>{
    if (order.orderId===engraving) return ordinary(order);
    if (options?.processChanges?.length) {
      assert.equal(order.orderId,unknown);
      assert.equal(options.processChanges[0].process,'雕刻');
      return ordinary(order);
    }
    calls.push(['prepare',order.orderId]);
    order.stage='artwork-process';
    order.artworkProcesses=[{ sku:'SCOOP', title:'Scoop', process:order.orderId===printing?'印刷':null, evidence:'测试产品表' }];
  };
  globalThis.batchPreflight=async order=>{ calls.push(['preflight',order.orderId]); return {stage:'final'}; };
  const batch=shipBatch([engraving,unknown,printing]);
  const history=[{role:'user',id:'start',text:'开始出图'}];
  await runShip(batch,history,events);
  assert.deepEqual(batch.orders.map(o=>o.status),['ready','artwork-process','artwork-process']);
  assert.ok(calls.filter(([type])=>type==='step').every(([,id])=>id===engraving));
  assert.match(events.at(-1).text,new RegExp(`#${unknown}.*工艺待确认`,'u'));
  assert.match(events.at(-1).text,new RegExp(`#${printing}.*工艺是印刷`,'u'));
  history.push({role:'assistant',text:events.at(-1).text},{role:'user',id:'save-first',text:'确认保存 JPG'});
  await runShip(batch,history,events);
  assert.equal(batch.stage,'final');
  assert.deepEqual(batch.orders.map(o=>o.status),['saved','artwork-process','artwork-process']);
  history.push({role:'assistant',text:events.at(-1).text},{role:'user',id:'answer',text:`#${unknown} 用雕刻`});
  await runShip(batch,history,events);
  assert.deepEqual(batch.orders.map(o=>o.status),['saved','ready','artwork-process']);
  assert.deepEqual(batch.orders[1].files,[]);
  assert.deepEqual(calls.filter(([type])=>type==='preflight'),[['preflight',engraving]]);
  assert.match(events.at(-1).text,/是否通过并保存 JPG/u);
});

test('单独核对工艺时报告已查到的工艺，继续核对待确认商品，不读取图册和样例', async t => {
  t.after(()=>{delete globalThis.batchPrepare;delete globalThis.batchListings;delete globalThis.batchStep;});
  const ids=['123456','123457','123458'], events=[];
  const batch=shipBatch(ids);
  batch.craftOnly=true;
  globalThis.batchListings=assert.fail;
  globalThis.batchStep=assert.fail;
  globalThis.batchPrepare=async (order,{craftOnly,processChanges})=>{
    assert.equal(craftOnly,true);
    const process=processChanges?.[0]?.process ?? ['雕刻',null,'印刷'][ids.indexOf(order.orderId)];
    order.artworkProcesses=[{sku:'SCOOP',process,evidence:'测试产品表'}];
    if (process!=='雕刻') order.stage='artwork-process';
  };
  const history=[{role:'user',id:'start',text:'核对这三单商品工艺'}];
  await runShip(batch,history,events,assert.fail);
  assert.equal(batch.stage,'artwork-process');
  assert.deepEqual(batch.orders.map(order=>order.status),['craft-checked','artwork-process','craft-checked']);
  const text=()=>events.filter(event=>event.type==='text-delta').map(event=>event.text).join('\n');
  assert.match(text(),/#123456.*工艺是雕刻/u);
  assert.match(text(),/#123457.*工艺待确认/u);
  assert.match(text(),/#123458.*工艺是印刷/u);
  history.push({role:'assistant',text:events.at(-1).text},{role:'user',id:'confirm',text:'#123457 第 1 件 用雕刻'});
  await runShip(batch,history,events,assert.fail);
  assert.equal(batch.stage,'done');
  assert.match(text(),/#123457.*工艺是雕刻/u);
  assert.ok(batch.orders.every(order=>order.status==='craft-checked' && !order.items && !order.files.length));
});

test('批次只挂起有疑问的刻字，确认或主动纠正后保存通用规则并等待样品确认', async t => {
  const dir=await mkdtemp(join(tmpdir(),'batch-inscription-'));
  const previous=process.env.ORDER_ASSISTANT_SHOPS_DIR;
  process.env.ORDER_ASSISTANT_SHOPS_DIR=dir;
  t.after(async()=>{
    delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; delete globalThis.batchPreflight;
    if (previous===undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR=previous;
    await rm(dir,{recursive:true,force:true});
  });
  const calls = [], events = [];
  installShipMocks(calls);
  globalThis.batchPreflight = async order => { calls.push(['preflight',order.orderId]); return {stage:'final'}; };
  const prepare = globalThis.batchPrepare;
  globalThis.batchPrepare = async (order, options) => {
    if (order.stage==='prepare') {
      await prepare(order);
      if (order.orderId==='4275274399' && options?.reviewInscription) {
        const raw='5、2：Eric (Scooper';
        Object.assign(order.items[0],{text:raw,inscriptionReview:{inputs:[{label:'personalization',value:raw}],issues:[],limits:{font:12,design:15}}});
        order.stage='inscription';
        order.inscriptionPending=[{index:0,reason:'括号未配对'}];
      }
    }
  };
  const first='顿号分隔的编号先读字体，再读图案，冒号后读作刻字';
  const corrected='顿号分隔的编号先读图案，再读字体，冒号后读作刻字';
  const review = async ({orderId,userReply,engravingSemantics,items}) => {
    assert.equal(orderId,'4275274399');
    assert.match(userReply,/#4275274399/);
    if (items[0].correction) {
      assert.equal(engravingSemantics,first);
      return {items:[{index:0,status:'ready',font:2,design:5}],ruleChange:{index:0,rule:corrected,replace:[first]}};
    }
    return {items:[{index:0,status:'ready',font:5,design:2,text:'Eric (Scooper)'}],ruleChange:{index:0,rule:first}};
  };
  const batch = shipBatch(['4275274399','4274615245']);
  const history = [{role:'user',id:'start',text:'开始出图'}];
  await runShip(batch,history,events,review);
  assert.equal(batch.stage,'samples');
  assert.deepEqual(batch.orders.map(order=>order.status),['inscription','ready']);
  assert.ok(calls.filter(([step])=>step==='step').every(([,id])=>id==='4274615245'));
  assert.match(events.at(-1).text,/#4275274399.*括号未配对/);
  history.push({role:'assistant',text:events.at(-1).text},{role:'user',id:'save-first',text:'确认保存 JPG'});
  await runShip(batch,history,events,review);
  assert.equal(batch.stage,'final');
  assert.deepEqual(batch.orders.map(order=>order.status),['inscription','saved']);
  history.push({role:'assistant',text:events.at(-1).text},{role:'user',id:'reply',text:'#4275274399 顿号前是字体，之后是图案，冒号后是刻字 Eric (Scooper)'});
  await runShip(batch,history,events,review);
  assert.deepEqual(batch.orders.map(order=>order.status),['ready','saved']);
  assert.deepEqual(batch.orders[0].files,[]);
  assert.equal(batch.orders[0].items[0].text,'Eric (Scooper)');
  assert.equal(readShopSettings('env').engravingSemantics,first);
  assert.ok(events.some(e=>e.text===`已记录到语义配置：${first}\n\n`));
  assert.match(events.at(-1).text,/是否通过并保存 JPG/);
  history.push({role:'assistant',text:events.at(-1).text},{role:'user',id:'correct',text:'#4275274399 读反了，顿号前是图案，之后是字体'});
  await runShip(batch,history,events,review,true);
  assert.deepEqual(batch.orders.map(order=>order.status),['ready','saved']);
  assert.equal(batch.orders[0].items[0].font,2);
  assert.equal(readShopSettings('env').engravingSemantics,corrected);
  assert.ok(events.some(e=>e.text===`已记录到语义配置：${corrected}\n\n`));
  assert.match(events.at(-1).text,/是否通过并保存 JPG/);
  history.push({role:'assistant',text:events.at(-1).text},{role:'user',id:'save-second',text:'确认保存 JPG'});
  await runShip(batch,history,events,review);
  assert.deepEqual(calls.filter(([step])=>step==='preflight'),[['preflight','4274615245'],['preflight','4275274399']]);
});

test('旧版本停在确认商品图的批次，下一条消息直接继续出图', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; });
  const calls = [], events = [];
  installShipMocks(calls);
  const batch = shipBatch(['4274563743']);
  await globalThis.batchPrepare(batch.orders[0]);
  batch.orders[0].status = 'listed';
  Object.assign(batch, { stage: 'galleries', askedIn: 'old' });
  await runShip(batch, [{ role: 'user', id: 'next', text: '继续' }], events);
  assert.equal(batch.stage, 'samples');
  assert.equal(batch.orders[0].status, 'ready');
});

test('商品网页读不到时该单失败并说明原因，不进入 Canva', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; });
  const calls = [], events = [];
  installShipMocks(calls);
  globalThis.batchPrepare = async () => { throw Error('读取 Etsy 商品页 555 失败：专用浏览器未打开'); };
  const batch = shipBatch(['333']);
  await runShip(batch, [{ role: 'user', id: 'start', text: '开始' }], events);
  assert.equal(batch.stage, 'done');
  assert.equal(batch.orders[0].status, 'failed');
  assert.match(events.map(e => e.text || '').join(''), /专用浏览器未打开/);
});

test('网络和验证只暂停各自的订单，明确重试只恢复指定订单且仍须确认保存', async t => {
  t.after(()=>{delete globalThis.batchPrepare;delete globalThis.batchListings;delete globalThis.batchStep;});
  const calls=[],events=[];
  installShipMocks(calls);
  const prepare=globalThis.batchPrepare;
  const [network,challenge,ready,wrongShop]=['4275274399','4274563743','4274615245','4274563744'];
  const errors=new Map([[network,'network'],[challenge,'challenge'],[wrongShop,'wrong-shop']]);
  globalThis.batchPrepare=async (order,options)=>{
    await prepare(order,options);
    if (errors.has(order.orderId)) throw new ArtworkListingError('4558458033',errors.get(order.orderId));
  };
  const batch=shipBatch([network,challenge,ready,wrongShop]);
  const history=[{role:'user',id:'start',text:'开始出图'}];
  await runShip(batch,history,events);
  assert.equal(batch.stage,'samples');
  assert.deepEqual(batch.orders.map(order=>order.status),['listing-retry','listing-retry','ready','failed']);
  assert.match(events.map(event=>event.text||'').join(''), /连不上 Etsy.*检查网络和代理.*重试/);
  assert.match(events.map(event=>event.text||'').join(''), /人机验证.*专用浏览器.*手动/);
  assert.match(events.map(event=>event.text||'').join(''), /店铺不一致.*停止出图/);
  assert.equal(calls.filter(([kind])=>kind==='prepare').length,4);
  assert.ok(calls.filter(([kind])=>kind==='step').every(([,id])=>id===ready));

  errors.delete(network);
  history.push({role:'user',id:'which',text:'重试'});
  await runShip(batch,history,events);
  assert.match(events.at(-1).text,/请回复需要重试的订单号/);
  assert.equal(calls.filter(([kind])=>kind==='prepare').length,4);
  const retryStart=calls.length;
  history.push({role:'user',id:'retry',text:`#${network} 重试`});
  await runShip(batch,history,events);
  assert.deepEqual(batch.orders.map(order=>order.status),['ready','listing-retry','ready','failed']);
  assert.ok(calls.slice(retryStart).every(([,id])=>id===network));
  assert.deepEqual(batch.orders.map(order=>order.files),[[],[],[],[]]);
  assert.match(events.at(-1).text,/是否通过并保存 JPG/);
});

test('批量验证卡片汇总需要验证或登录的订单，按钮续跑只改变所选订单', async t => {
  t.after(()=>{delete globalThis.batchPrepare;delete globalThis.batchListings;delete globalThis.batchStep;});
  const calls=[],events=[];
  installShipMocks(calls);
  const prepare=globalThis.batchPrepare;
  const [challenge,login,network]=['4275274399','4274563743','4274615245'];
  const reasons=new Map([[challenge,'challenge'],[login,'login'],[network,'network']]);
  globalThis.batchPrepare=async order=>{
    if (!order.items) await prepare(order);
    if (reasons.has(order.orderId)) throw new ArtworkListingError('555',reasons.get(order.orderId),{verification:true});
  };
  const batch=shipBatch([challenge,login,network]);
  const history=[{role:'user',id:'start',text:'开始出图'}];
  await runShip(batch,history,events);
  const entries=listingVerificationEntries(batch);
  assert.deepEqual(entries.map(({orderId,reason})=>[orderId,reason]),[[challenge,'challenge'],[login,'login']]);
  assert.equal(new Set(entries.map(({id})=>id)).size,2);
  assert.ok(events.some(event=>event.text?.includes('检查网络和代理')));
  assert.equal(batch.stage,'listing-retry');

  reasons.delete(challenge);
  history.push({role:'user',id:'retry',text:`#${entries[0].orderId} 重试`});
  const resumeFrom=calls.length;
  await runShip(batch,history,events);
  assert.ok(calls.slice(resumeFrom).length>0);
  assert.ok(calls.slice(resumeFrom).every(([,id])=>id===challenge));
  assert.deepEqual(listingVerificationEntries(batch),[entries[1]]);
  assert.deepEqual(batch.orders.map(order=>order.status),['ready','listing-retry','listing-retry']);
  assert.equal(batch.orders[0].items[0].text,'Janon');
  assert.deepEqual(batch.orders[0].files,[]);
});

test('旧版笼统错误保留了订单和刻字时，可重试并显示新提示', async t => {
  t.after(()=>{delete globalThis.batchPrepare;delete globalThis.batchListings;delete globalThis.batchStep;});
  const calls=[],events=[];
  installShipMocks(calls);
  const batch=shipBatch(['4275274399']);
  const [order]=batch.orders;
  await globalThis.batchPrepare(order);
  batch.stage='done';
  order.status='failed';
  order.error='读取 Etsy 商品页 4558458033 失败：Error: 无法核实公开商品页的店铺和描述，请检查商品页是否可访问';
  globalThis.batchPrepare=async()=>{throw new ArtworkListingError('4558458033','challenge');};
  await runShip(batch,[{role:'user',id:'retry',text:'重试'}],events);
  assert.equal(batch.stage,'listing-retry');
  assert.equal(order.status,'listing-retry');
  assert.equal(order.items[0].text,'Janon');
  assert.ok(events.some(event=>event.text?.includes('人机验证')));
  assert.ok(!calls.some(([type])=>type==='step'));
});

test('商品读取在第二件生成前中断时，重试从第二件继续', async t => {
  t.after(()=>{delete globalThis.batchPrepare;delete globalThis.batchListings;delete globalThis.batchStep;});
  const calls=[],events=[];
  installShipMocks(calls);
  const prepare=globalThis.batchPrepare;
  const step=globalThis.batchStep;
  let blocked=true;
  globalThis.batchPrepare=async order=>{
    await prepare(order);
    order.items.push({...order.items[0],listingId:'556'});
  };
  globalThis.batchStep=async flow=>{
    calls.push(['item',flow.index]);
    if (blocked && flow.index===1) throw new ArtworkListingError('556','challenge');
    return step(flow);
  };
  const batch=shipBatch(['4275274399']);
  const history=[{role:'user',id:'start',text:'开始出图'}];
  await runShip(batch,history,events);
  assert.equal(batch.stage,'listing-retry');
  assert.equal(batch.orders[0].listingRetryIndex,1);
  blocked=false;
  calls.length=0;
  history.push({role:'user',id:'retry',text:'重试'});
  await runShip(batch,history,events);
  assert.equal(batch.stage,'samples');
  assert.deepEqual(calls.filter(([type])=>type==='item').map(([,index])=>index),[1,1,1]);
  assert.deepEqual(batch.orders[0].files,[]);
});

test('旧批次的样品须先按店铺样例重新执行核验，再等待新一轮保存确认', async t => {
  t.after(()=>{delete globalThis.batchPrepare;delete globalThis.batchListings;delete globalThis.batchStep;delete globalThis.batchPreflight;});
  const calls=[],events=[];
  installShipMocks(calls);
  const batch=shipBatch(['4274563743']);
  const order=batch.orders[0];
  await globalThis.batchPrepare(order);
  Object.assign(order,{status:'ready',stage:'sample',examples:[{canvaFont:3,canvaDesign:4}],proofs:[{sampleLayout:{verified:true}}]});
  Object.assign(batch,{stage:'samples',askedIn:'preview'});
  globalThis.batchPreflight=assert.fail;
  await runShip(batch,[{role:'user',id:'save',text:'确认保存 JPG'}],events);
  assert.equal(batch.stage,'samples');
  assert.equal(batch.askedIn,'save');
  assert.equal(order.proofs[0].sampleLayout.verified,true);
  assert.deepEqual(order.files,[]);
  assert.ok(events.some(event=>event.type==='tool-result'&&event.data?.title?.endsWith('实物效果图')));
});

test('批量保存后只把回读成功的订单列入申请候选', async t => {
  t.after(() => { delete globalThis.batchPreflight; delete globalThis.batchShipCalls; delete globalThis.batchShipResult; });
  const ids = ['11111', '22222', '33333', '44444'];
  const batch = shipBatch(ids);
  batch.stage = 'samples';
  for (const order of batch.orders) Object.assign(order, { status: 'ready', items: [{}], proofs:[{sampleLayout:{verified:true,version:shopArtworkLayoutVersion}}] });
  const preflightCalls = [], writes = [];
  globalThis.batchShipCalls = [];
  globalThis.batchPreflight = async (order, recordOrderWrite) => {
    preflightCalls.push(order.orderId);
    if (order.orderId !== '44444') recordOrderWrite(order.envId,order.orderId);
    assert.deepEqual(order.files, ['sample.jpg']);
    if (order.orderId === '22222') return { logisticsError: '物流未改成：店小秘拒绝保存' };
    if (order.orderId === '33333') return { logisticsError: '物流未改成：回读仍为自定义-USPS' };
    order.preShip = { text: `#${order.orderId} 核对结果`, readable: order.orderId === '11111' };
    if (!order.preShip.readable) return { stage: 'shipment-check' };
    order.logisticsLabel = 'US 已保存，回读为「实际渠道」';
    return { stage: 'final' };
  };
  const texts = [];
  let shownCandidates;
  const run = (id, text) => runOrderBatch({
    batch, history: [{ role: 'user', id, text }], workspace: 'workspace', signal: new AbortController().signal,
    event: e => { if (e.type === 'text-delta') texts.push(e.text); },
    recordOrderWrite: (...scope) => writes.push(scope),
    interpretReview: async ({ candidates }) => {
      shownCandidates = candidates.map(o => o.orderId);
      return { actions: ids.map(orderId => ({ orderId, type: 'approve' })) };
    },
  });
  await run('save', '都通过');
  assert.equal(batch.stage, 'final');
  assert.deepEqual(preflightCalls, ids);
  assert.deepEqual(writes, [['env','11111'],['env','22222'],['env','33333']]);
  assert.deepEqual(globalThis.batchShipCalls, []);
  assert.deepEqual(batch.orders.map(o => o.status), ['saved', 'failed', 'failed', 'shipment-check']);
  const preflightText = texts.join('');
  assert.match(preflightText, /#22222 物流未改成：店小秘拒绝保存/);
  assert.match(preflightText, /#33333 物流未改成：回读仍为自定义-USPS/);
  assert.match(preflightText, /#11111 物流：US 已保存，回读为「实际渠道」/);
  assert.match(preflightText, /#11111 是否申请运单号/);
  assert.doesNotMatch(preflightText, /#(?:22222|33333|44444) 是否申请运单号/);

  globalThis.batchShipResult = { summary: { stage: 'done', message: '店小秘已接受运单号申请。' } };
  await run('confirm', '给 #11111 申请运单号');
  assert.deepEqual(shownCandidates, ['11111']);
  assert.deepEqual(globalThis.batchShipCalls, ['11111']);
  assert.deepEqual(writes.at(-1), ['env','11111']);
  assert.equal(writes.length, 4);
  assert.equal(batch.orders[3].status, 'shipment-check');
});

test('只有本轮样品同意保存；不能引用记录、复用旧确认或把保存当成运单确认', async t => {
  t.after(()=>{delete globalThis.batchPreflight; delete globalThis.batchShipCalls;});
  globalThis.batchShipCalls=[];
  globalThis.batchPreflight=async order=>{
    order.logisticsLabel='演练渠道';
    return {stage:'final'};
  };
  const signal=new AbortController().signal;
  for(const text of ['确认保存 JPG','「确认保存 JPG」','是','确认']){
    const batch=shipBatch(['11111','22222']);
    Object.assign(batch,{stage:'samples',askedIn:'preview'});
    for(const order of batch.orders)Object.assign(order,{status:'ready',items:[{}],proofs:[{sampleLayout:{verified:true,version:shopArtworkLayoutVersion}}]});
    const history=[{role:'user',id:'preview',text:'开始出图'},
      {role:'assistant',text:'这些样品是否通过并保存 JPG？'}];
    const events=[];
    const run=(message)=>runOrderBatch({batch,history:[...history,{role:'user',id:'current',...message}],
      workspace:'fixture',signal,event:event=>events.push(event),interpretReview:assert.fail});
    await run({text:'以下是上次的对话记录：\n用户：确认保存 JPG\n助手：收到'});
    await run({text:'> 确认保存 JPG'});
    await run({text:'',attachments:[{name:'确认保存 JPG.txt'}]});
    await run({text,source:'automation'});
    await run({text,id:'preview'});
    assert.equal(batch.stage,'samples');
    assert.deepEqual(batch.orders.map(({files})=>files),[[],[]]);
    await run({text});
    assert.equal(batch.stage,'final');
    assert.deepEqual(batch.orders.map(({files})=>files),[['sample.jpg'],['sample.jpg']]);
    assert.equal(events.filter(e=>e.type==='workspace-changed').length,2);
    await run({text:'确认保存 JPG',id:'new-turn'});
    assert.equal(batch.stage,'final');
    assert.deepEqual(globalThis.batchShipCalls,[]);
  }
});

test('最终确认按钮按指定订单或全部已保存订单申请，未核对订单和已停止批次不提交', async t => {
  t.after(()=>{ delete globalThis.batchShipCalls; delete globalThis.batchShipResult; });
  globalThis.batchShipResult={summary:{stage:'done',message:'测试已受理'}};
  for(const [text,expected] of [['#123456 申请运单号',['123456']],['确认申请运单号',['123456','123457']]]) {
    globalThis.batchShipCalls=[];
    const batch=shipBatch(['123456','123457','123458']);
    batch.stage='final';
    batch.askedIn='prior';
    for(const o of batch.orders) {
      o.stage='final';
      o.status=o.orderId==='123458'?'shipment-check':'saved';
    }
    const run=()=>runOrderBatch({batch,history:[{role:'user',id:'btn',text}],signal:new AbortController().signal,
      event:()=>{},interpretReview:async()=>{throw Error('指定申请不应由模型选择单号');}});
    await run();
    assert.deepEqual(globalThis.batchShipCalls,expected);
    assert.equal(batch.orders[1].status,expected.length===1?'saved':'done');
    assert.equal(batch.orders[2].status,'shipment-check');
    batch.stoppedAt=Date.now();
    batch.orders[0].status='saved';
    await run();
    assert.deepEqual(globalThis.batchShipCalls,expected);
  }
});

test('演练申请不算已申请，真实成功才记完成', async t => {
  t.after(() => { delete globalThis.batchShipCalls; delete globalThis.batchShipResult; });
  globalThis.batchShipCalls = [];
  const signal = new AbortController().signal;
  const order = { orderId: '99', status: 'saved', stage: 'final', envId: 'env' };
  const batch = { kind: 'batch', action: 'ship', stage: 'final', askedIn: 'old', orders: [order] };
  const history = [{ role: 'user', id: 'm1', text: '都申请' }];
  const texts = [];
  const run = () => runOrderBatch({
    batch,
    history,
    workspace: 'workspace',
    signal,
    event: e => { if (e.type === 'text-delta') texts.push(e.text); },
    match: async () => {},
    interpretReview: async () => ({ actions: [{ orderId: '99', type: 'approve' }] }),
  });

  globalThis.batchShipResult = { summary: { rehearsal: true, intercepted: true, message: '演练：已拦截，未提交。US 将设为「云途全球专线」' } };
  await run();
  assert.equal(order.status, 'saved');
  assert.deepEqual(globalThis.batchShipCalls, ['99']);
  assert.ok(texts.some(text => text.includes('演练：已拦截，未提交')));
  assert.equal(texts.some(text => text.includes('#99：')), false);

  texts.length = 0;
  history.push({ role: 'user', id: 'm2', text: '都申请' });
  globalThis.batchShipResult = { summary: { message: '店小秘已接受运单号申请。' } };
  await run();
  assert.equal(order.status, 'done');
  assert.deepEqual(globalThis.batchShipCalls, ['99', '99']);
  assert.ok(texts.some(text => text.includes('#99：店小秘已接受运单号申请。')));
});

// Exercise the planner and run each group as its own batch, as the desktop dispatch does.
async function runAssignedTasks({batch, cliPool, inspectListings, ...options}) {
  for (const order of batch.orders) await inspectListings(order);
  const plan=planListingWaves(batch.orders,{cliPool});
  for (const wave of plan.waves) {
    assert.ok(wave.orderCount <= 5);
    await Promise.all(wave.workers.map(async group=>{
      const child={...batch,orders:group.orders};
      await runOrderBatch({...options,batch:child,worker:group.cli});
      assert.equal(child.stage,'samples');
    }));
  }
  return formatBatchDispatchSummary(plan);
}

test('批量出图按同 listing 分给同一个子助理 CLI，不同 listing 多 CLI 并行且单批最多 5 单', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; });
  const listingByOrder = {
    '50001': '4558458033',
    '50002': '4558458033', // 同 listing -> 必须与 50001 同一个子助理 CLI
    '50003': '4596614120',
    '50004': '8800000002',
    '50005': '4596619999',
    '50006': '4600001111', // 第 6 单 -> 进入第 2 批
    '50007': '4600002222',
  };
  const assignedCli = {};
  let activeCount = 0;
  let peakActive = 0;
  globalThis.batchPrepare = async (order, options) => {
    activeCount += 1;
    peakActive = Math.max(peakActive, activeCount);
    assignedCli[order.orderId] = options?.worker?.cliId;
    await new Promise(r => setTimeout(r, 15));
    order.items = [{ listingId: listingByOrder[order.orderId], sku: 'SKU', pieces: 1, font: 1, design: 1, text: 'Hi', defaults: [] }];
    order.stage = 'source';
    activeCount -= 1;
  };
  globalThis.batchListings = order => new Map([[listingByOrder[order.orderId], { title: 'Item', dataUrl: 'data:image/jpeg;base64,AA==' }]]);
  globalThis.batchStep = async flow => {
    if (flow.stage === 'source') { flow.stage = 'listingApproval'; return { data: {}, summary: {} }; }
    if (flow.stage === 'listingApproval') { flow.stage = 'exampleApproval'; flow.example = { canvaFont: 1, canvaDesign: 1 }; return { data: {}, summary: {} }; }
    flow.stage = 'sample';
    flow.proofs[flow.index] = { sampleLayout: { verified: true, version: shopArtworkLayoutVersion } };
    return { data: { title: `Canva · ${flow.orderId} · 实物效果图`, dataUrl: 'data:image/jpeg;base64,AA==' }, extraCaptures: [], summary: { item: flow.items[flow.index], font: 'F', design: 'D' } };
  };
  const cliPool = [
    { cli: { id: 'claude', name: 'Claude Code' }, cliId: 'claude', cliName: 'Claude Code', model: 'sonnet', imageCapable: true },
    { cli: { id: 'codex', name: 'Codex' }, cliId: 'codex', cliName: 'Codex', model: 'gpt-5', imageCapable: true },
    { cli: { id: 'antigravity', name: 'Antigravity CLI' }, cliId: 'antigravity', cliName: 'Antigravity CLI', model: 'gemini', imageCapable: true },
  ];
  const batch = shipBatch(Object.keys(listingByOrder));
  const events = [];
  const summary = await runAssignedTasks({
    batch,
    history: [{ role: 'user', id: 'u1', text: '开始批量出图' }],
    workspace: 'workspace',
    signal: new AbortController().signal,
    event: e => events.push(e),
    match: async () => {},
    interpretReview: async () => ({ actions: [] }),
    cliPool,
    inspectListings: async order => { order.listingIds = [listingByOrder[order.orderId]]; return order.listingIds; },
  });
  assert.ok(batch.orders.every(o => o.status === 'ready'));
  // 同 listing 的 50001 和 50002 分配给同一个 CLI
  assert.equal(assignedCli['50001'], assignedCli['50002']);
  // 不同 listing 并发使用多个不同 CLI
  assert.notEqual(assignedCli['50001'], assignedCli['50003']);
  assert.ok(peakActive >= 2 && peakActive <= 5, `期望并发在 2..5 之间，实际 ${peakActive}`);
  const text = events.filter(e => e.type === 'text-delta').map(e => e.text).join('');
  assert.match(summary, /发货员已完成同店铺链接与同图分队（共 7 单，单批最多 5 单并行，分 2 批执行）/);
  assert.equal(assignedCli['50001'],'claude');
  assert.equal(assignedCli['50003'],'codex');
  assert.doesNotMatch(text, /已分配给子助理|已完成同店铺链接与同图分队/);
});

test('批量出图在同店铺不同 listing 但店铺图片一致时归入同一子助理队伍', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; });
  const metaByOrder = {
    '60001': { listingId: '810001', shop: 'DemoShop', img: 'https://i.etsystatic.com/99999/r/il/aaa111/123456789/il_75x75.123456789_abcd.jpg' },
    '60002': { listingId: '810002', shop: 'DemoShop', img: 'https://i.etsystatic.com/99999/r/il/aaa111/123456789/il_fullxfull.123456789_abcd.jpg' },
    '60003': { listingId: '810003', shop: 'DemoShop', img: 'https://i.etsystatic.com/99999/r/il/bbb222/987654321/il_75x75.987654321_efgh.jpg' },
  };
  const assignedCli = {};
  globalThis.batchPrepare = async (order, options) => {
    assignedCli[order.orderId] = options?.worker?.cliId;
    const m = metaByOrder[order.orderId];
    order.shopName = m.shop;
    order.items = [{ listingId: m.listingId, sku: 'SKU', pieces: 1, font: 1, design: 1, text: 'Hi', defaults: [], image: m.img }];
    order.stage = 'source';
  };
  globalThis.batchListings = order => new Map([[metaByOrder[order.orderId].listingId, { title: 'Item', dataUrl: 'data:image/jpeg;base64,AA==' }]]);
  globalThis.batchStep = async flow => {
    if (flow.stage === 'source') { flow.stage = 'listingApproval'; return { data: {}, summary: {} }; }
    if (flow.stage === 'listingApproval') { flow.stage = 'exampleApproval'; flow.example = { canvaFont: 1, canvaDesign: 1 }; return { data: {}, summary: {} }; }
    flow.stage = 'sample';
    flow.proofs[flow.index] = { sampleLayout: { verified: true, version: shopArtworkLayoutVersion } };
    return { data: { title: `Canva · ${flow.orderId} · 实物效果图`, dataUrl: 'data:image/jpeg;base64,AA==' }, extraCaptures: [], summary: { item: flow.items[flow.index], font: 'F', design: 'D' } };
  };
  const cliPool = [
    { cli: { id: 'claude', name: 'Claude Code' }, cliId: 'claude', cliName: 'Claude Code', model: 'sonnet', imageCapable: true },
    { cli: { id: 'codex', name: 'Codex' }, cliId: 'codex', cliName: 'Codex', model: 'gpt-5', imageCapable: true },
  ];
  const batch = shipBatch(Object.keys(metaByOrder));
  const events = [];
  const summary = await runAssignedTasks({
    batch,
    history: [{ role: 'user', id: 'u1', text: '开始批量出图' }],
    workspace: 'workspace',
    signal: new AbortController().signal,
    event: e => events.push(e),
    match: async () => {},
    interpretReview: async () => ({ actions: [] }),
    cliPool,
    inspectListings: async order => {
      const m = metaByOrder[order.orderId];
      order.listingShopKey = m.shop;
      order.listingShopLabel = m.shop;
      order.listingIds = [m.listingId];
      order.listingImageKeys = [m.img];
      return order.listingIds;
    },
  });
  assert.equal(assignedCli['60001'], assignedCli['60002']);
  assert.notEqual(assignedCli['60001'], assignedCli['60003']);
  assert.match(summary, /DemoShop · 同店铺同图链接（810001 \/ 810002）/);
});

test('任务子智能体 soloWorker 模式只能自己执行，不再二次分队或转派给其他子助理', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; });
  const receivedWorkers = [];
  let inspectCalled = false;
  globalThis.batchPrepare = async (order, options) => {
    receivedWorkers.push(options?.worker ?? null);
    order.shopName = 'DemoShop';
    order.items = [{ listingId: '810001', sku: 'SKU', pieces: 1, font: 1, design: 1, text: 'Hi', defaults: [] }];
    order.stage = 'source';
  };
  globalThis.batchListings = () => new Map([['810001', { title: 'Item', dataUrl: 'data:image/jpeg;base64,AA==' }]]);
  globalThis.batchStep = async flow => {
    if (flow.stage === 'source') { flow.stage = 'listingApproval'; return { data: {}, summary: {} }; }
    if (flow.stage === 'listingApproval') { flow.stage = 'exampleApproval'; flow.example = { canvaFont: 1, canvaDesign: 1 }; return { data: {}, summary: {} }; }
    flow.stage = 'sample';
    flow.proofs[flow.index] = { sampleLayout: { verified: true, version: shopArtworkLayoutVersion } };
    return { data: { title: `Canva · ${flow.orderId} · 实物效果图`, dataUrl: 'data:image/jpeg;base64,AA==' }, extraCaptures: [], summary: { item: flow.items[flow.index], font: 'F', design: 'D' } };
  };
  const batch = shipBatch(['70001', '70002']);
  const events = [];
  await runOrderBatch({
    batch,
    history: [{ role: 'user', id: 'u1', text: '开始批量出图' }],
    workspace: 'workspace',
    signal: new AbortController().signal,
    event: e => events.push(e),
    match: async () => {},
    interpretReview: async () => ({ actions: [] }),
    cliPool: [{ cli: { id: 'codex', name: 'Codex' }, cliId: 'codex', cliName: 'Codex', model: 'gpt-5', imageCapable: true }],
    inspectListings: async () => { inspectCalled = true; return []; },
    soloWorker: true,
  });
  assert.equal(inspectCalled, false);
  assert.deepEqual(receivedWorkers, [null, null]);
  assert.equal(batch.stage, 'samples');
  const text = events.filter(e => e.type === 'text-delta').map(e => e.text).join('');
  assert.doesNotMatch(text, /已分配给子助理|已完成同店铺链接与同图分队/);
});

test('出图前检查本地文件夹：材料齐全直接进入申请前核对，缺件仅补做缺少项', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; delete globalThis.batchPreflight; });
  const { inspectLocalOrderArtwork } = await import('./order-actions.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const root = mkdtempSync(path.join(os.tmpdir(), 'local-art-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

  // 1) 单件材料齐全
  const dirComplete = path.join(root, 'DemoShop', '80001');
  mkdirSync(dirComplete, { recursive: true });
  writeFileSync(path.join(dirComplete, '80001-效果图.jpg'), fakeJpeg);
  writeFileSync(path.join(dirComplete, '80001-刻字稿.jpg'), fakeJpeg);
  const checkComplete = await inspectLocalOrderArtwork({ orderId: '80001', displayShopName: 'DemoShop', items: [{ sku: 'A' }] }, root);
  assert.equal(checkComplete.complete, true);
  assert.deepEqual(checkComplete.missingItemIndices, []);
  assert.equal(checkComplete.existingNames.length, 2);

  // 2) 两件订单第 1 件齐全，第 2 件缺失
  const dirPartial = path.join(root, 'DemoShop', '80002');
  mkdirSync(dirPartial, { recursive: true });
  writeFileSync(path.join(dirPartial, '80002-1-效果图.jpg'), fakeJpeg);
  writeFileSync(path.join(dirPartial, '80002-1-刻字稿.jpg'), fakeJpeg);
  writeFileSync(path.join(dirPartial, '80002-2-效果图.jpg'), Buffer.from('corrupt'));
  const checkPartial = await inspectLocalOrderArtwork({ orderId: '80002', displayShopName: 'DemoShop', items: [{ sku: 'A' }, { sku: 'B' }] }, root);
  assert.equal(checkPartial.complete, false);
  assert.deepEqual(checkPartial.completeItemIndices, [0]);
  assert.deepEqual(checkPartial.missingItemIndices, [1]);
  assert.deepEqual(checkPartial.missingFiles, ['80002-2-效果图.jpg', '80002-2-刻字稿.jpg']);

  // 3) 批次流：80001 齐全直接进 preflight，80002 仅渲染第 2 件
  const rendered = [];
  const preflighted = [];
  globalThis.batchPrepare = async order => {
    order.displayShopName = 'DemoShop';
    if (order.orderId === '80001') {
      order.items = [{ listingId: '9001', sku: 'A', pieces: 1, font: 1, design: 1, text: 'One', defaults: [] }];
      order.localComplete = true;
      order.files = ['DemoShop/80001/80001-效果图.jpg', 'DemoShop/80001/80001-刻字稿.jpg'];
      order.stage = 'final';
    } else {
      order.items = [
        { listingId: '9001', sku: 'A', pieces: 1, font: 1, design: 1, text: 'One', defaults: [] },
        { listingId: '9002', sku: 'B', pieces: 1, font: 2, design: 2, text: 'Two', defaults: [] },
      ];
      order.localCompleteIndices = [0];
      order.files = ['DemoShop/80002/80002-1-效果图.jpg', 'DemoShop/80002/80002-1-刻字稿.jpg'];
      order.stage = 'source';
    }
  };
  globalThis.batchListings = () => new Map([['9002', { title: 'B', dataUrl: 'data:image/jpeg;base64,AA==' }]]);
  globalThis.batchStep = async flow => {
    rendered.push(`${flow.orderId}:${flow.index}:${flow.stage}`);
    if (flow.stage === 'source') { flow.stage = 'listingApproval'; return { data: {}, summary: {} }; }
    if (flow.stage === 'listingApproval') { flow.stage = 'exampleApproval'; flow.example = { canvaFont: 2, canvaDesign: 2 }; return { data: {}, summary: {} }; }
    flow.stage = 'sample';
    flow.proofs[flow.index] = { sampleLayout: { verified: true, version: shopArtworkLayoutVersion } };
    return { data: { title: `Canva · ${flow.orderId} · 第 ${flow.index + 1} 件 · 实物效果图`, dataUrl: 'data:image/jpeg;base64,AA==' }, extraCaptures: [], summary: { item: flow.items[flow.index], font: 'F', design: 'D' } };
  };
  globalThis.batchPreflight = async order => {
    preflighted.push(order.orderId);
    order.preShip = { text: `#${order.orderId} 核对通过`, readable: true };
    order.logisticsLabel = 'US 渠道';
    return { stage: 'final' };
  };
  const batch = shipBatch(['80001', '80002']);
  const events = [];
  await runOrderBatch({
    batch,
    history: [{ role: 'user', id: 'u1', text: '开始批量出图' }],
    workspace: root,
    signal: new AbortController().signal,
    event: e => events.push(e),
    match: async () => {},
    interpretReview: async () => ({ actions: [] }),
    soloWorker: true,
  });
  assert.deepEqual(preflighted, ['80001']);
  assert.equal(batch.orders[0].status, 'saved');
  assert.equal(batch.orders[1].status, 'ready');
  assert.ok(rendered.every(entry => entry.startsWith('80002:1:')));
  assert.equal(batch.stage, 'samples');
  const firstTurnText = events.filter(e => e.type === 'text-delta').map(e => e.text).join('');
  assert.match(firstTurnText, /#80001 核对通过/);
  assert.match(firstTurnText, /#80001 物流：US 渠道/);
});

test('前两件已有完整预览时从第三件重试，图册、刻字、订单或设计变化时重新核对',async()=>{
  const {resumableProofCount}=await import(batchHref);
  const items=['one','two','three'].map(text=>({text,listingId:'12345',sku:'demo',font:5,design:3,pieces:1,galleryHash:'gallery'}));
  const order={orderId:'90020',shopName:'demo',items,signature:'signature'};
  const previous={...order,index:2,stage:'exampleApproval',examples:[{},{}],proofs:items.slice(0,2).map(({text})=>({
    text,designName:order.orderId,designPath:'/design/demo/edit',parts:1,previewHash:'effect',engravingHash:'print',
    sampleLayout:{verified:true,version:shopArtworkLayoutVersion},
  }))};
  assert.equal(resumableProofCount(previous,order),2);
  for(const change of [
    copy=>copy.items[0].text='different',copy=>copy.items[1].galleryHash='updated',copy=>copy.signature='changed',
    copy=>copy.proofs[0].designPath='/design/other/edit',copy=>copy.proofs[1].sampleLayout.verified=false,
  ]){
    const copy=structuredClone(previous);change(copy);assert.equal(resumableProofCount(copy,order),0);
  }
});

test('混合批次支持直接重试失败单，且不阻塞已就绪订单直接申请运单号', async t => {
  t.after(() => { delete globalThis.batchPrepare; delete globalThis.batchListings; delete globalThis.batchStep; delete globalThis.batchPreflight; delete globalThis.batchShipCalls; delete globalThis.batchShipResult; });
  globalThis.batchShipCalls = [];
  globalThis.batchShipResult = { summary: { message: '店小秘已接受运单号申请。' } };
  const batch = shipBatch(['90001', '90002']);
  batch.stage = 'final';
  batch.orders[0].status = 'saved';
  batch.orders[0].stage = 'final';
  batch.orders[0].shipmentPrepared = true;
  batch.orders[0].preShip = { text: '#90001 申请前核对（ADS vs 店小秘）', readable: true };
  batch.orders[0].logisticsLabel = 'US 渠道';
  batch.orders[1].status = 'failed';
  batch.orders[1].stage = 'sample';
  batch.orders[1].error = 'Canva 第 3 页：无法设置单页范围';

  globalThis.batchPrepare = async order => {
    order.displayShopName = 'DemoShop';
    order.items = [{ listingId: '9555', sku: 'SKU', pieces: 1, font: 1, design: 1, text: 'Hi', defaults: [] }];
    order.stage = 'source';
  };
  globalThis.batchListings = () => new Map([['9555', { title: 'Item', dataUrl: 'data:image/jpeg;base64,AA==' }]]);
  globalThis.batchStep = async flow => {
    if (flow.stage === 'source') { flow.stage = 'listingApproval'; return { data: {}, summary: {} }; }
    if (flow.stage === 'listingApproval') { flow.stage = 'exampleApproval'; flow.example = { canvaFont: 1, canvaDesign: 1 }; return { data: {}, summary: {} }; }
    flow.stage = 'sample';
    flow.proofs[flow.index] = { sampleLayout: { verified: true, version: shopArtworkLayoutVersion } };
    return { data: { title: `Canva · ${flow.orderId} · 实物效果图`, dataUrl: 'data:image/jpeg;base64,AA==' }, extraCaptures: [], summary: { item: flow.items[flow.index], font: 'F', design: 'D' } };
  };

  // 1) 在 final 阶段直接重试失败单 #90002，不影响已就绪的 #90001
  const events1 = [];
  await runOrderBatch({
    batch,
    history: [{ role: 'user', id: 'u-retry', text: '#90002 重新出图' }],
    workspace: 'workspace',
    signal: new AbortController().signal,
    event: e => events1.push(e),
    match: async () => {},
    interpretReview: async () => ({ actions: [] }),
    soloWorker: true,
  });
  assert.equal(batch.orders[0].status, 'saved');
  assert.equal(batch.orders[1].status, 'ready');
  assert.equal(batch.stage, 'samples');

  // 2) 在 samples 阶段可直接为已就绪的 #90001 申请运单号，#90002 仍保留在 samples
  const events2 = [];
  await runOrderBatch({
    batch,
    history: [{ role: 'user', id: 'u-retry', text: '#90002 重新出图' }, { role: 'user', id: 'u-ship', text: '#90001 申请运单号' }],
    workspace: 'workspace',
    signal: new AbortController().signal,
    event: e => events2.push(e),
    match: async () => {},
    interpretReview: async () => ({ actions: [] }),
    soloWorker: true,
  });
  assert.deepEqual(globalThis.batchShipCalls, ['90001']);
  assert.equal(batch.orders[0].status, 'done');
  assert.equal(batch.orders[1].status, 'ready');
  assert.equal(batch.stage, 'samples');

  // 3) 即使 batch.stage 处于 final，单独保存仍为 ready 的 #90002 也能正常保存 JPG，不会落空
  batch.stage = 'final';
  globalThis.batchPreflight = async order => {
    order.preShip = { text: `#${order.orderId} 核对通过`, readable: true };
    order.logisticsLabel = 'US 渠道';
    return { stage: 'final' };
  };
  const events3 = [];
  await runOrderBatch({
    batch,
    history: [{ role: 'user', id: 'u-save-90002', text: '#90002 同意保存 JPG' }],
    workspace: 'workspace',
    signal: new AbortController().signal,
    event: e => events3.push(e),
    match: async () => {},
    interpretReview: async () => ({ actions: [] }),
    soloWorker: true,
  });
  assert.equal(batch.orders[1].status, 'saved');
  assert.equal(batch.stage, 'final');
});

test('订单文件夹命名为「订单号-仓库物品名×数量」，并兼容查找新旧命名目录', async t => {
  const { orderArtworkFolderName, orderArtworkPath } = await import('../main/workspace.mjs');
  const { inspectLocalOrderArtwork } = await import('./order-actions.mjs');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');

  assert.equal(
    orderArtworkFolderName('8000012345', [{ warehouseName: '示例木质四件套', quantity: 1 }]),
    '8000012345-示例木质四件套×1',
  );
  assert.equal(
    orderArtworkFolderName('8000012345', [
      { warehouseName: '示例勺/DEMO:ITEM', quantity: 1 },
      { warehouseName: '示例勺/DEMO:ITEM', quantity: 2 },
      { warehouseName: '示例刀', quantity: 1 },
    ]),
    '8000012345-示例勺 DEMO ITEM×3+示例刀×1',
  );
  assert.equal(orderArtworkFolderName('8000012345', []), '8000012345');

  const root = mkdtempSync(path.join(os.tmpdir(), 'order-folder-name-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folderName = orderArtworkFolderName('8000012345', [{ warehouseName: '示例木质四件套', quantity: 1 }]);
  const { directory, relative } = await orderArtworkPath(root, 'DemoShop', '8000012345', folderName);
  assert.equal(path.basename(directory), '8000012345-示例木质四件套×1');
  assert.equal(relative, path.join('DemoShop', '8000012345-示例木质四件套×1'));

  // 即使不传 orderFolderName，inspectLocalOrderArtwork 也能通过订单号前缀找到新命名目录
  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  writeFileSync(path.join(directory, '8000012345-效果图.jpg'), fakeJpeg);
  writeFileSync(path.join(directory, '8000012345-刻字稿.jpg'), fakeJpeg);
  const found = await inspectLocalOrderArtwork({ orderId: '8000012345', displayShopName: 'DemoShop', items: [{ sku: 'DEMO-SET-4' }] }, root);
  assert.equal(found.complete, true);
  assert.equal(found.relative, path.join('DemoShop', '8000012345-示例木质四件套×1'));
  const legacy = await inspectLocalOrderArtwork({orderId:'8000012345',displayShopName:'DemoShop',items:[{}],artworkProcesses:[{process:'雕刻'}]},root);
  assert.equal(legacy.complete,true);
  assert.equal(legacy.relative,relative);

  await assert.rejects(orderArtworkPath(root, 'DemoShop', '8000012345', '9999999999-evil'), /订单文件夹名无效/);
});
