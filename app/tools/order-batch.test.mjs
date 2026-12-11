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
    export async function exportFiles(){ return ['sample.jpg']; }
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
  globalThis.batchPrepare = async () => { throw Error('读取 Etsy 商品页 555 失败：专用 Edge 未打开'); };
  const batch = shipBatch(['333']);
  await runShip(batch, [{ role: 'user', id: 'start', text: '开始' }], events);
  assert.equal(batch.stage, 'done');
  assert.equal(batch.orders[0].status, 'failed');
  assert.match(events.map(e => e.text || '').join(''), /专用 Edge 未打开/);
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
  assert.match(events.map(event=>event.text||'').join(''), /人机验证.*专用 Edge.*手动/);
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
