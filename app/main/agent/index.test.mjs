import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

async function fixture(t, name, sources = {}) {
  const workspaceDir = mkdtempSync(path.join(os.tmpdir(), 'agent-chat-'));
  const entry = new URL(`./index.mjs?${name}`, import.meta.url).href;
  const mocks = {
    './cli-detect.mjs': `export const detectClis = async () => [{id:'test',available:true,models:[{id:'local',promptCapabilities:{image:true}}]}]; export function noteCliFailure() {}`,
    './cli.mjs': `export async function runCli(args) { return globalThis.agentChatModel(args); }`,
    '../manager-scope.mjs': `export const scopedOrderTools = () => () => { throw Error('意外访问店小秘'); }; export async function checkActionOrders(){ throw Error('意外核对订单归属'); }`,
    ...sources,
  };
  const hooks = registerHooks({resolve(spec, context, next) {
    if (context.parentURL === entry && Object.hasOwn(mocks,spec)) return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(mocks[spec])};
    return next(spec,context);
  }});
  t.after(() => {
    hooks.deregister();
    delete globalThis.agentChatModel;
    delete globalThis.generatedChatImage;
    rmSync(workspaceDir,{recursive:true,force:true});
  });
  const {runTurn,reviewCanvaArtwork,compareListingCharts} = await import(entry);
  const options = {settings:{workspaceDir},signal:new AbortController().signal,event() {}};
  const shop = {envId:'demo',name:'Studio'};
  function chat(text, opts = {}) {
    const {shopRole, role, orderAction, attachments, earlier = [], compacted, messageId = 'user-current', ...rest} = opts;
    const history = [...earlier,{id:messageId,role:'user',text,attachments}];
    const session = {id:'session', history, ...compacted, orderAction, role, ...(shopRole && {shop,shopRole})};
    return runTurn({...options,session,...rest});
  }
  return {chat,workspaceDir,reviewCanvaArtwork,compareListingCharts};
}

test('固定页首次比对一次发送图表，不依赖工具提交，拒绝含糊结果',async t=>{
  const {compareListingCharts,workspaceDir}=await fixture(t,'chart-lookup');
  const reference={images:Array(4).fill('data:image/jpeg;base64,AA=='),summary:{item:{font:8,design:2}}};
  const compare=()=>compareListingCharts({select:async()=>({cli:{},model:'vision'}),settings:{},cwd:workspaceDir},reference,new AbortController().signal);
  let calls=0;
  globalThis.agentChatModel=async({tools,settings,attachmentInput,event})=>{
    calls++;
    assert.deepEqual(tools,[]);
    assert.equal(settings.maxSteps,1);
    assert.equal((await attachmentInput.blocks()).length,4);
    event({type:'text-delta',text:'{"matched":true,"canvaFont":3,"canvaDesign":7}'});
  };
  assert.deepEqual(await compare(),{canvaFont:3,canvaDesign:7});
  assert.equal(calls,1);
  for(const text of ['看起来一样','{"matched":false}','{"matched":true,"canvaFont":1,"canvaDesign":0}']){
    globalThis.agentChatModel=({event})=>event({type:'text-delta',text});
    await assert.rejects(compare(),/无法确定 Etsy F8 D2/);
  }
});

const imageLib = new URL('../../../lib/meishu-ai-image.mjs', import.meta.url).href;
const samplePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/bJ8AAAAASUVORK5CYII=','base64');

test('出图审美自检按顺序提供两张实际图片，并将模型限制为结构化排版意见',async t=>{
  const {reviewCanvaArtwork,workspaceDir}=await fixture(t,'artwork-visual-review');
  const make=async width=>'data:image/png;base64,'+(await sharp(samplePng).resize(width,8).png().toBuffer()).toString('base64');
  globalThis.agentChatModel=async({messages,tools,attachmentInput,event})=>{
    assert.deepEqual(tools,[]);
    assert.match(messages[0].content,/第一张图是实物效果图，第二张是刻字稿/);
    assert.match(messages[0].content,/截断或重叠/);
    const images=await attachmentInput.blocks();
    assert.deepEqual(images.map(image=>image.mimeType),['image/jpeg','image/jpeg']);
    assert.deepEqual(await Promise.all(images.map(async image=>(await sharp(Buffer.from(image.data,'base64')).metadata()).width)),[12,24]);
    event({type:'text-delta',text:'```json\n{"pass":false,"issue":"字与图案间距稍大","adjustment":{"gapScale":0.9}}\n```'});
  };
  const previews={effect:await make(12),engraving:await make(24),round:1,adjustment:{}};
  const result=await reviewCanvaArtwork({cli:{id:'test'},model:'local',settings:{},cwd:workspaceDir},previews,new AbortController().signal);
  assert.deepEqual(result,{pass:false,issue:'字与图案间距稍大',adjustment:{gapScale:.9}});
});

test('出图审美自检在配置了 Listing 产出图范例时附带第 3 张范例图与商家说明',async t=>{
  const {reviewCanvaArtwork,workspaceDir}=await fixture(t,'artwork-visual-review-ref');
  const make=async width=>'data:image/png;base64,'+(await sharp(samplePng).resize(width,8).png().toBuffer()).toString('base64');
  globalThis.agentChatModel=async({messages,attachmentInput,event})=>{
    assert.match(messages[0].content,/第 3 张图是商家为该 Listing 配置的标准效果图范例/);
    assert.match(messages[0].content,/木柄右侧居中/);
    const images=await attachmentInput.blocks();
    assert.deepEqual(images.map(image=>image.mimeType),['image/jpeg','image/jpeg','image/jpeg']);
    assert.deepEqual(await Promise.all(images.map(async image=>(await sharp(Buffer.from(image.data,'base64')).metadata()).width)),[12,24,36]);
    event({type:'text-delta',text:'{"pass":true}'});
  };
  const previews={effect:await make(12),engraving:await make(24),referenceEffect:await make(36),referenceNote:'木柄右侧居中',round:0,adjustment:{}};
  const result=await reviewCanvaArtwork({cli:{id:'test'},model:'local',settings:{},cwd:workspaceDir},previews,new AbortController().signal);
  assert.deepEqual(result,{pass:true});
});

test('未完成的出图和审核流程保留，发货员普通问题直接走对话，无需访问店小秘', async t => {
  const {chat} = await fixture(t,'pending');
  globalThis.agentChatModel = ({messages,tools}) => ({text:messages.at(-1).content,tools});
  const batchOrders = [{orderId:'123456',envId:'demo'}];
  for (const orderAction of [
    {kind:'batch',stage:'samples',action:'ship',orders:batchOrders},
    {kind:'batch',stage:'prepare',action:'ship',orders:batchOrders},
    {stage:'prepare',action:'ship',orderId:'123456'},
    {stage:'sample',action:'ship',orderId:'123456',reviewed:true},
    {stage:'review-card',action:'audit',orderId:'123456'},
  ]) {
    const original = structuredClone(orderAction);
    const reply = await chat('木柄和不锈钢怎么保养？',{shopRole:'shipper',orderAction});
    assert.equal(reply.text,'木柄和不锈钢怎么保养？');
    assert.equal(reply.tools.includes('order_action_step'),orderAction.stage !== 'review-card');
    assert.ok(reply.tools.includes('read_file'));
    assert.deepEqual(orderAction,original);
    const followUp = await chat('可以',{shopRole:'shipper',orderAction});
    assert.equal(followUp.text,'可以');
    assert.deepEqual(orderAction,original);
  }
});

test('发货员待存样品时直接执行用户确认，继续闲聊、派单和引用记录不算确认', async t => {
  const {chat} = await fixture(t,'confirm-samples',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{};
      export async function checkActionOrders(_shop,orders){return {snapshotFetchedAt:orders[0].orderId};}`,
    '../../tools/order-batch.mjs':`export * from ${JSON.stringify(new URL('../../tools/order-batch.mjs',import.meta.url).href)};
    export async function runOrderBatch({batch,history,event}){
      batch.confirmedBy=history.at(-1).text;
      event({type:'text-delta',text:'已保存 JPG'});
    }`,
  });
  const batch={kind:'batch',stage:'samples',action:'ship',askedIn:'ask',orders:[{orderId:'123456',status:'ready'}]};
  const skillEvents = [];
  const earlier=[{id:'ask',role:'user',text:'开始出图'},
    {role:'assistant',text:'这些样品是否通过并保存 JPG？'}];
  const options={shopRole:'shipper',orderAction:batch,earlier,event:event=>skillEvents.push(event)};
  globalThis.agentChatModel=assert.fail;
  for(const text of ['确认保存 JPG','「确认保存 JPG」','是','确认']){
    await chat(text,options);
    assert.equal(batch.confirmedBy,text);
  }
  assert.deepEqual(skillEvents.filter(e=>e.type==='tool-call').map(e=>e.args.name),Array(4).fill('shipper-artwork'));
  assert.equal(skillEvents.filter(e=>e.text==='已保存 JPG').length,4);
  delete batch.confirmedBy;
  globalThis.agentChatModel=({messages})=>messages.at(-1).content;
  assert.equal(await chat('是',{...options,earlier:[...earlier,{role:'user',text:'为什么喜欢 JPG？'},
    {role:'assistant',text:'样品可以保存为 JPG。你想了解两种图片格式的区别吗？'}]}),'是');
  assert.equal(await chat('确认保存 JPG',{...options,delegated:true}),'确认保存 JPG');
  const pasted='以下是旧的聊天记录：\n助手：要保存样品吗？\n用户：确认保存 JPG';
  globalThis.agentChatModel=async ({call})=>{
    assert.ok((await call('load','load_skill',{name:'shipper-artwork'})).ok);
    return call('test','order_action_step',{});
  };
  const result=await chat(pasted,options);
  assert.equal(result.ok,false);
  assert.equal(batch.confirmedBy,undefined);
});

test('发货员单单起步直接显示 Etsy 验证提示，重试后展示当前商品图册', async t => {
  const actions = new URL('../../tools/order-actions.mjs',import.meta.url).href;
  const artwork = new URL('../../../lib/order-artwork.mjs',import.meta.url).href;
  const {chat} = await fixture(t,'retry-single-listing',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{}; export async function checkActionOrders(){return {};}`,
    '../../tools/order-actions.mjs':`export * from ${JSON.stringify(actions)};
      import { ArtworkListingError } from ${JSON.stringify(artwork)};
      export async function prepareShipment(flow,_signal,_image,{onArtworkStart}){
        onArtworkStart();
        flow.stage='source';
        throw new ArtworkListingError('4558458033','challenge');
      }
      export async function orderActionStep({orderAction}){
        const summary={stage:'listingApproval',item:{sku:'SCOOP'}};
        orderAction.stage=summary.stage;
        return {summary,data:{...summary,kind:'screenshot',dataUrl:'data:image/jpeg;base64,AA=='}};
      }`,
  });
  const flow = {stage:'prepare',action:'ship',orderId:'4275274399'};
  const events=[];
  const options={shopRole:'shipper',orderAction:flow,event:event=>events.push(event)};
  globalThis.agentChatModel=assert.fail;
  await chat('开始出图',{...options,messageId:'start',selectedSkill:'shipper-artwork'});
  assert.match(events.find(event=>event.text?.includes('人机验证')).text,/#4275274399.*专用 Edge.*手动.*重试/);
  assert.match(flow.listingRetry,/人机验证/);
  const skillCalls=()=>events.filter(e=>e.type==='tool-call'&&e.name==='load_skill').map(e=>e.args.name);
  assert.deepEqual(skillCalls(),['shipper-craft-check','shipper-artwork']);
  await chat('重试',options);
  assert.deepEqual(skillCalls(),['shipper-craft-check','shipper-artwork','shipper-artwork']);
  assert.equal(flow.stage,'listingApproval');
  assert.ok(events.some(event=>event.name==='browser_screenshot'&&event.type==='tool-result'));
  assert.match(events.at(-1).text,/已读取商品图册，是否按这些商品图去 Canva/);
});

test('发货员直接处理暂停批次和旧版失败批次的明确重试', async t => {
  const batchModule = new URL('../../tools/order-batch.mjs',import.meta.url).href;
  const {chat} = await fixture(t,'retry-batch-listing',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{}; export async function checkActionOrders(){return {};}`,
    '../../tools/order-batch.mjs':`export * from ${JSON.stringify(batchModule)};
      export async function runOrderBatch({batch,history,event}) {
        event({type:'retry-test',batch,text:history.at(-1).text});
      }`,
  });
  const legacy={orderId:'4275274399',status:'failed',stage:'source',items:[{listingId:'4558458033'}],error:'读取 Etsy 商品页 4558458033 失败：Error: 无法核实公开商品页的店铺和描述，请检查商品页是否可访问'};
  const failed={kind:'batch',action:'ship',stage:'done',orders:['123456','789012'].map(orderId=>({orderId,status:'failed',stage:'exampleApproval'}))};
  const retried=[];
  globalThis.agentChatModel=assert.fail;
  await chat('#123456、#789012 重新出图',{shopRole:'shipper',orderAction:failed,event:e=>retried.push(e)});
  assert.equal(retried.find(e=>e.type==='retry-test')?.batch,failed);
  const {shopArtworkLayoutVersion}=await import('../../../lib/canva-layout.mjs');
  const failedSave={kind:'batch',action:'ship',stage:'done',orders:[{
    orderId:'123456',status:'failed',stage:'sample',error:'Canva 第 1 页：分享菜单中未找到下载',
    items:[{text:'Demo',pieces:1}],proofs:[{designName:'123456',designPath:'/design/order/edit',
      text:'Demo',parts:1,previewHash:'preview',engravingHash:'engraving',
      sampleLayout:{verified:true,version:shopArtworkLayoutVersion}}],
  }]};
  const saveEvents=[];
  await chat('#123456 重试保存 JPG',{shopRole:'shipper',orderAction:failedSave,event:e=>saveEvents.push(e)});
  assert.equal(saveEvents.find(e=>e.type==='retry-test')?.batch,failedSave);
  for (const [stage,order] of [['listing-retry',{orderId:'4275274399',status:'listing-retry'}],['done',legacy]]) {
    const orderAction={kind:'batch',action:'ship',stage,orders:[order]};
    const events=[];
    const options={shopRole:'shipper',orderAction,event:event=>events.push(event)};
    globalThis.agentChatModel=assert.fail;
    await chat('#4275274399 重试',options);
    assert.equal(events.find(event=>event.type==='retry-test').batch,orderAction);
    globalThis.agentChatModel=({messages})=>messages.at(-1).content;
    assert.equal(await chat('重试',{...options,delegated:true}),'重试');
    assert.equal(events.filter(event=>event.type==='retry-test').length,1);
  }
});

test('订单按钮先加载工艺核对，聊天启动雕刻流程时保留单号和本轮修改意见', async t => {
  const batchModule = new URL('../../tools/order-batch.mjs',import.meta.url).href;
  const {chat} = await fixture(t,'order-skill-entry',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{};
      export async function checkActionOrders(shop,orders){
        if (shop.envId !== 'demo' || orders.some(o=>o.envId !== shop.envId)) throw Error('订单越出本店');
        return {};
      }`,
    '../../tools/order-batch.mjs':`export * from ${JSON.stringify(batchModule)};
      export async function runOrderBatch({batch,history,event,onArtworkStart}) {
        event({type:'craft-checked'});
        onArtworkStart();
        batch.stage='samples';
        event({type:'test-batch',orders:batch.orders,user:history.at(-1).text});
      }`,
  });
  const dispatch = events=>({shopRole:'shipper',event:e=>events.push(e)});
  const panel = [];
  globalThis.agentChatModel = assert.fail;
  await chat('使用所选订单',{...dispatch(panel),selectedSkill:'shipper-artwork',
    orderAction:{action:'ship',kind:'batch',stage:'prepare',orders:[{envId:'demo',orderId:'123456'}]}});
  assert.deepEqual(panel.filter(e=>e.type==='tool-call').map(e=>e.args.name),['shipper-craft-check','shipper-artwork']);
  assert.ok(panel.findIndex(e=>e.type==='craft-checked') < panel.findIndex(e=>e.args?.name==='shipper-artwork'));
  assert.equal(panel.find(e=>e.type==='test-batch').orders[0].orderId,'123456');

  const text = '只给 123457 出图，把第二件商品的效果图文字缩小一点';
  const conversation = [];
  globalThis.agentChatModel = async ({messages,call})=>{
    assert.equal(messages.at(-1).content,text);
    assert.match(messages[0].content,/load_skill.*业务/u);
    assert.equal((await call('wrong','load_skill',{name:'art-reference-image'})).ok,false);
    const loaded = await call('load','load_skill',{name:'shipper-artwork'});
    assert.match(loaded.data.instructions,/用户明确同意当前样品后保存 JPG/);
    const changes = {itemIndex:1,adjustment:{target:'effect',textScaleFactor:.85}};
    assert.equal((await call('foreign','start_order_skill',{orderIds:['123457'],adjustments:[{orderId:'123456',...changes}]})).ok,false);
    return call('start','start_order_skill',{orderIds:['123457'],adjustments:[{orderId:'123457',...changes}]});
  };
  assert.equal((await chat(text,dispatch(conversation))).data.stage,'samples');
  const ran = conversation.find(e=>e.type==='test-batch');
  assert.deepEqual(ran.orders.map(o=>o.orderId),['123457']);
  assert.deepEqual(ran.orders[0].initialAdjustments,[{itemIndex:1,adjustment:{target:'effect',textScaleFactor:.85}}]);
  assert.equal(ran.user,text);
});

test('聊天单独启动工艺核对，明确回复后继续同一批次', async t => {
  const batchModule = new URL('../../tools/order-batch.mjs',import.meta.url).href;
  const {chat} = await fixture(t,'chat-craft-check',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{}; export async function checkActionOrders(){return {};}`,
    '../../tools/order-batch.mjs':`export * from ${JSON.stringify(batchModule)};
      export async function runOrderBatch({batch,history,event}) {
        const [order]=batch.orders;
        const user=history.at(-1);
        if (batch.stage==='prepare') {
          batch.stage=order.stage=order.status='artwork-process';
          batch.askedIn=user.id;
          order.artworkProcesses=[{sku:'SCOOP',process:null,evidence:'产品表没有明确工艺'}];
        } else batch.stage='done';
        event({type:'test-craft',batch,text:user.text});
      }`,
  });
  const events=[];
  const options={shopRole:'shipper',event:e=>events.push(e)};
  globalThis.agentChatModel=async ({call})=>{
    const loaded=await call('load','load_skill',{name:'shipper-craft-check'});
    assert.match(loaded.data.instructions,/ADS.*以订单工艺为准/u);
    return call('start','start_order_skill',{orderIds:['123456']});
  };
  const start=await chat('请核对 #123456 的商品工艺',{...options,messageId:'start'});
  assert.equal(start.data.stage,'artwork-process');
  const orderAction=events.find(e=>e.type==='test-craft').batch;
  assert.equal(orderAction.craftOnly,true);
  globalThis.agentChatModel=assert.fail;
  await chat('#123456 第 1 件 用雕刻',{...options,orderAction,earlier:[{id:'start',role:'user',text:'请核对 #123456 的商品工艺'}]});
  assert.equal(orderAction.stage,'done');
  assert.equal(events.filter(e=>e.type==='test-craft').at(-1).text,'#123456 第 1 件 用雕刻');
  assert.deepEqual(events.filter(e=>e.type==='tool-call'&&e.name==='load_skill').map(e=>e.args.name),['shipper-craft-check','shipper-craft-check']);
});

test('刻字自审用当前模型读取规则和解析结果，澄清只读本轮用户原话', async t => {
  const batchModule = new URL('../../tools/order-batch.mjs',import.meta.url).href;
  const {chat} = await fixture(t,'inscription-review',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{};
      export async function checkActionOrders(){return {};}`,
    '../../tools/order-batch.mjs':`export * from ${JSON.stringify(batchModule)};
      export async function runOrderBatch({batch,history,reviewInscription,event,signal}) {
        const result=await reviewInscription({orderId:'123456',engravingSemantics:'数字9是字体',items:[{index:0,font:1,text:'9 Test)'}],
          userReply:batch.stage==='inscription' ? history.at(-1).text : undefined},signal);
        batch.stage='inscription';batch.askedIn='ask';
        event({type:'test-inscription',result});
      }`,
  });
  const events=[];
  const orderAction={kind:'batch',action:'ship',stage:'prepare',orders:[{envId:'demo',orderId:'123456'}]};
  let models=0;
  globalThis.agentChatModel=async ({messages,tools,event})=>{
    assert.deepEqual(tools,[]);
    assert.match(messages[0].content,/姓名、缩写、外语/u);
    assert.equal(JSON.parse(messages[1].content).engravingSemantics,'数字9是字体');
    assert.equal(JSON.parse(messages[1].content).items[0].text,'9 Test)');
    if (++models===2) assert.equal(messages[2].content,'按候选出图');
    else assert.equal(messages.length,2);
    event({type:'text-delta',text:'{"items":[{"index":0,"status":"ask","font":9,"reason":"括号未配对"}]}'});
  };
  const opts={shopRole:'shipper',orderAction,event:e=>events.push(e)};
  await chat('开始出图',{...opts,selectedSkill:'shipper-artwork'});
  assert.equal(events.find(e=>e.type==='test-inscription').result.items[0].reason,'括号未配对');
  await chat('按候选出图',{...opts,earlier:[{id:'ask',role:'user',text:'开始出图'}]});
  assert.equal(models,2);
});

test('发货按钮、指定订单与重新核对走已注册的业务技能，不请求模型解释', async t => {
  const batchModule = new URL('../../tools/order-batch.mjs',import.meta.url).href;
  const {chat}=await fixture(t,'shipment-buttons',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{};
      export async function checkActionOrders(){return {};}`,
    '../../tools/order-batch.mjs':`export * from ${JSON.stringify(batchModule)};
      export async function runOrderBatch({event}) {event({type:'batch-entered'});}`,
  });
  globalThis.agentChatModel=async()=>{throw Error('不应调用模型');};
  for (const [text,skill] of [['确认申请运单号','shipper-tracking'],['#123456 申请运单号','shipper-tracking'],
    ['都申请','shipper-tracking'],['#123456 重新核对','shipper-logistics'],['重新核对','shipper-logistics']]) {
    const events=[];
    const orderAction={kind:'batch',action:'ship',stage:'final',askedIn:'prior',orders:[
      {orderId:'123456',status:'saved'},{orderId:'123457',status:'saved'},
    ]};
    await chat(text,{shopRole:'shipper',orderAction,event:e=>events.push(e)});
    assert.equal(events.find(e=>e.type==='tool-call'&&e.name==='load_skill')?.args.name,skill,text);
    assert.equal(events.filter(e=>e.type==='batch-entered').length,1,text);
  }
});

test('物流 skill 只会在批准后重新核对指定订单，申请运单号仍待确认', async t => {
  const batchModule = new URL('../../tools/order-batch.mjs',import.meta.url).href;
  const {chat} = await fixture(t,'logistics-skill',{
    '../manager-scope.mjs':`export const scopedOrderTools=()=>()=>{};
      export async function checkActionOrders(){return {};}`,
    '../../tools/order-batch.mjs':`export * from ${JSON.stringify(batchModule)};
      export async function runOrderBatch({batch,recheckOrderIds,event}) {
        if (!recheckOrderIds) throw Error('不应提交运单');
        event({type:'recheck-test',orders:recheckOrderIds,stage:batch.stage});
      }`,
  });
  const events = [], approvals = [];
  const orderAction = {kind:'batch',action:'ship',stage:'final',askedIn:'prior',orders:[
    {orderId:'123456',status:'saved'}, {orderId:'123457',status:'shipment-check'},
  ]};
  globalThis.agentChatModel = async ({call})=>{
    assert.ok((await call('load','load_skill',{name:'shipper-logistics'})).ok);
    const foreign = await call('other','refresh_order_logistics',{orderIds:['555555']});
    assert.equal(foreign.ok,false);
    return call('one','refresh_order_logistics',{orderIds:['123457']});
  };
  const options = {shopRole:'shipper',orderAction,event:event=>events.push(event)};
  const text = '只重新核对 123457 的物流';
  assert.match((await chat(text,{...options,requestPermission:()=>{throw Error('用户已拒绝');}})).error,/用户已拒绝/);
  assert.ok(!events.some(e=>e.type==='recheck-test'));
  const approved = await chat(text,{...options,requestPermission:(...values)=>approvals.push(values)});
  assert.equal(approved.data.stage,'final');
  assert.deepEqual(events.find(e=>e.type==='recheck-test').orders,['123457']);
  assert.equal(approvals[0][5].订单,'123457');
});

test('聊天移入待打单必须先加载 skill 并取得当次用户批准', async t => {
  const {chat} = await fixture(t,'warehouse-skill');
  const moved = [], approvals = [];
  const args = {orderIds:['123456']};
  const options = {shopRole:'shipper',warehouseMove:async result=>{moved.push(result);return result;}};
  globalThis.agentChatModel = async ({call})=>{
    assert.match((await call('before','warehouse_move',args)).error,/load_skill/);
    await call('load','load_skill',{name:'shipper-warehouse'});
    return call('run','warehouse_move',args);
  };
  assert.match((await chat('将 123456 移入待打单',{...options,requestPermission:()=>{throw Error('用户已拒绝');}})).error,/用户已拒绝/);
  assert.deepEqual(moved,[]);
  assert.equal((await chat('将 123456 移入待打单',{...options,requestPermission:(...values)=>approvals.push(values)})).ok,true);
  assert.deepEqual(moved,[{...args,dryRun:false}]);
  assert.equal(approvals.length,1);
  assert.equal(approvals[0][5].订单,'123456');
});

test('附两张图片时使用用户指定的图片，允许后才生图并在工作区保存与显示', async t => {
  const {chat,workspaceDir} = await fixture(t,'generate',{
    '../../../lib/meishu-ai-image.mjs': `export * from ${JSON.stringify(imageLib)}; export async function checkCodexImageChannel(){ return {available:true,needsEnableFlag:true}; }
      export function createAiImageIo(){
        let checks = 0;
        return {
          describeProductReferences: async () => '短连杆连接刀轮与竹柄护手',
          generateSlotImage: async args => {
            globalThis.generatedChatImage = args;
            return {buffer:Buffer.from('${samplePng.toString('base64')}','base64'),mimeType:'image/png',ext:'.png'};
          },
          checkProductReferenceMatch: async () => (++checks === 1 ? {passed:false,reason:'护手离开套环'} : {passed:true}),
        };
      }`,
  });
  const attachments = [{name:'第一张.jpg',kind:'image'}, {name:'需求.txt',kind:'file'}, {name:'第二张.png',kind:'image'}];
  const blocks = [
    {type:'image',mimeType:'image/jpeg',data:Buffer.from('first').toString('base64')},
    {type:'text',text:'需求.txt'},
    {type:'image',mimeType:'image/png',data:Buffer.from('second').toString('base64')},
  ];
  const attachmentInput = {blocks:async () => blocks};
  const events = [], approvals = [];
  globalThis.agentChatModel = async ({messages,tools,attachmentInput:input,call}) => {
    assert.equal(input,attachmentInput);
    assert.match(messages[0].content,/"index":3,"name":"第二张\.png"/);
    assert.ok(tools.includes('generate_attachment_image'));
    const before = await call('unloaded','generate_attachment_image',{prompt:'类实拍图'});
    assert.match(before.error,/load_skill/);
    const loaded = await call('load','load_skill',{name:'art-reference-image'});
    assert.match(loaded.data.instructions,/店铺工作区/);
    const ambiguous = await call('ambiguous','generate_attachment_image',{prompt:'类实拍图'});
    assert.equal(ambiguous.ok,false);
    return call('image','generate_attachment_image',{prompt:'类实拍图，保留商品外观',attachmentIndex:3});
  };
  const options = {shopRole:'meishu',attachments,attachmentInput,event:event=>events.push(event)};
  const deny = await chat('用第二张生成类实拍图',{...options,requestPermission:() => { throw Error('用户已拒绝'); }});
  assert.deepEqual(deny,{ok:false,error:'用户已拒绝'});
  assert.equal(globalThis.generatedChatImage,undefined);
  const approve = await chat('用第二张生成类实拍图',{...options,requestPermission:(...args)=>approvals.push(args)});
  assert.equal(approve.ok,true);
  assert.equal(approvals.length,1);
  assert.deepEqual(approvals[0].slice(2,5),['generate_attachment_image','cli','根据附件 第二张.png 生图']);
  const generated = globalThis.generatedChatImage;
  assert.equal(generated.refImageBuffer.toString(),'second');
  assert.equal(generated.refImageExt,'.png');
  assert.equal(generated.needsEnableFlag,true);
  assert.match(generated.prompt,/类实拍图，保留商品外观/);
  assert.match(generated.prompt,/短连杆连接刀轮与竹柄护手/);
  assert.match(generated.prompt,/CORRECTIONS REQUIRED: 护手离开套环/);
  const changed = events.find(({type}) => type === 'workspace-changed');
  assert.ok(changed.path.startsWith(workspaceDir + path.sep));
  assert.deepEqual(readFileSync(changed.path),samplePng);
  const preview = events.find(({type,callId,ok}) => type === 'tool-result' && callId === 'image' && ok).data;
  assert.match(preview.dataUrl,/^data:image\/webp;base64,/);
  assert.deepEqual([preview.width,preview.height],[1,1]);
  assert.equal(preview.workspacePath,path.relative(workspaceDir,changed.path));
  assert.equal(approve.data.reference,'第二张.png');
  assert.equal(approve.data.dataUrl,undefined);
  assert.ok(!events.some(({name}) => name === 'meishu_prepare_mockup'));
});

test('美术无本轮附件时可使用早期附件、工作区图片、多张参考图和纯文字；无效引用不触发生图', async t => {
  const {chat,workspaceDir} = await fixture(t,'art-history',{
    '../../../lib/meishu-ai-image.mjs': `
      export * from ${JSON.stringify(imageLib)};
      import {defaultGenerateSlotImageWithCodex as generate} from ${JSON.stringify(imageLib)};
      export const checkCodexImageChannel = async () => ({available:true});
      export const defaultGenerateSlotImageWithCodex = options => generate({...options, runCmd:globalThis.generatedChatImage});
      export function createAiImageIo(){ return {
        describeProductReferences: async () => '保持参考产品外观',
        generateSlotImage: defaultGenerateSlotImageWithCodex,
        checkProductReferenceMatch: async () => ({passed:true}),
      }; }`,
  });
  const savedImage = samplePng;
  const historyImage = Buffer.concat([savedImage,Buffer.from('history')]);
  const workspaceImage = Buffer.concat([savedImage,Buffer.from('workspace')]);
  const name = '4272146243.jpg';
  const earlier = [
    {role:'user',text:'以后可能会用这张图',attachments:[{name:'说明.txt',kind:'file'},{name,kind:'image'}]},
    {role:'assistant',text:'收到。'},
  ];
  const directory = path.join(workspaceDir,'Studio');
  const attachmentDir = path.join(workspaceDir,'attachments');
  mkdirSync(directory);
  mkdirSync(attachmentDir);
  writeFileSync(path.join(attachmentDir,name),historyImage);
  writeFileSync(path.join(directory,'setup.png'),workspaceImage);
  writeFileSync(path.join(workspaceDir,'other-shop.png'),savedImage);
  const calls = [], approvals = [], events = [];
  globalThis.generatedChatImage = (args,{cwd,stdinText}) => {
    calls.push({args, prompt:stdinText, images:args.flatMap((arg,i) => arg === '-i' ? [readFileSync(args[i+1])] : [])});
    assert.equal(approvals.length,calls.length);
    writeFileSync(path.join(cwd,'output.png'),savedImage);
    return {code:0};
  };
  const options = {shopRole:'meishu',earlier,compacted:{summary:'此前收到图片。',summarizedUpTo:2},
    attachmentPath:file=>path.join(attachmentDir,file.name),event:event=>events.push(event),requestPermission:(...args)=>approvals.push(args)};
  async function generate(text,args) {
    globalThis.agentChatModel = async ({tools,messages,attachmentInput,call}) => {
      assert.equal(attachmentInput,undefined);
      assert.ok(tools.includes('generate_attachment_image'));
      assert.match(messages[0].content,/"number":1,"name":"4272146243\.jpg"/);
      assert.ok((await call('load','load_skill',{name:'art-reference-image'})).ok);
      return call(String(events.length),'generate_attachment_image',args);
    };
    return chat(text,options);
  }
  const historyResult = await generate(`用 ${name} 做一张类实拍图`,{prompt:'类实拍图',references:[{attachmentName:name}]});
  assert.equal(historyResult.ok,true,historyResult.error);
  assert.deepEqual(calls[0].images,[historyImage]);
  assert.equal(approvals[0][5].参考图片,name);
  assert.deepEqual(readFileSync(path.join(directory,historyResult.data.path)),savedImage);
  assert.match(events.find(event=>event.type === 'tool-result' && event.name === 'generate_attachment_image').data.dataUrl,/^data:image\/webp;base64,/);

  const mixed = await generate('把店铺图和第一张图片放在一起',{prompt:'两张图合成一张',references:[{workspacePath:'setup.png'},{attachmentNumber:1}]});
  assert.equal(mixed.ok,true,mixed.error);
  assert.deepEqual(calls[1].images,[workspaceImage,historyImage]);
  assert.match(calls[1].prompt,/using all attached images/);
  assert.equal(approvals[1][5].参考图片,`setup.png、${name}`);

  const textOnly = await generate('用文字做一张红色杯子的图',{prompt:'红色杯子'});
  assert.equal(textOnly.ok,true,textOnly.error);
  assert.deepEqual(calls[2].images,[]);
  assert.match(calls[2].prompt,/from the visual direction/);
  assert.equal(approvals[2][5].参考图片,'无');

  for (const [ref,error] of [
    [{attachmentName:'missing.jpg'},/本会话找不到图片附件/],
    [{attachmentNumber:2},/本会话找不到第 2 张图片/],
    [{workspacePath:'missing.png'},/工作区找不到参考图片/],
    [{workspacePath:'../other-shop.png'},/路径超出工作区/],
  ]) {
    const missing = await generate('用指定的图',{prompt:'参考此图',references:[ref]});
    assert.equal(missing.ok,false);
    assert.match(missing.error,error);
  }
  assert.equal(calls.length,3);
  assert.equal(approvals.length,3);
});

test('大图按原始宽高比缩略后才发送给聊天界面', async () => {
  const {makeGeneratedImagePreview} = await import('./index.mjs');
  const original = await sharp({create:{width:1280,height:960,channels:3,background:'#436b9a'}})
    .png({compressionLevel:0}).toBuffer();
  assert.ok(original.length > 2 * 1024 * 1024);
  const preview = await makeGeneratedImagePreview(original);
  assert.deepEqual([preview.width,preview.height],[640,480]);
  assert.match(preview.dataUrl,/^data:image\/webp;base64,/);
  const encoded = Buffer.from(preview.dataUrl.split(',')[1],'base64');
  assert.ok(encoded.length < original.length / 10);
  const decoded = await sharp(encoded).metadata();
  assert.deepEqual([decoded.width,decoded.height],[640,480]);
});

test('普通会话仅在本轮附图时可生图，美术只读任务不发布生图工具', async t => {
  const {chat} = await fixture(t,'image-tool-scope');
  const tool = 'generate_attachment_image';
  globalThis.agentChatModel = async ({tools,extraTools,call}) => ({
    exposed:(tools ?? extraTools).includes(tool),
    result:await call('1',tool,{prompt:'生图',references:[]}),
  });
  let approvals = 0;
  const options = {requestPermission:()=>approvals++};
  for (const scope of [{},{shopRole:'kefu'},{shopRole:'shipper'},{shopRole:'meishu',readOnly:true},{shopRole:'meishu',automation:{id:'timer'}}]) {
    const unexposed = await chat('生成一张图',{...options,...scope});
    assert.equal(unexposed.exposed,false);
    assert.equal(unexposed.result.ok,false);
  }
  const attached = await chat('生成一张图',{...options,attachments:[{name:'source.png',kind:'image'}]});
  assert.equal(attached.exposed,true);
  assert.match(attached.result.error,/只能使用本轮上传的一张图片/);
  assert.equal(approvals,0);
});

test('客服通用文件工具遵循店铺目录和写入确认，不能从对话发送买家消息', async t => {
  const {chat} = await fixture(t,'files');
  let requests = 0;
  globalThis.agentChatModel = async ({tools,call}) => {
    assert.ok(tools.includes('kefu_prepare_reply'));
    assert.equal(tools.includes('kefu_send_reply'),false);
    assert.equal((await call('outside','write_file',{path:'../outside.md',content:'hello'})).ok,false);
    const written = await call('inside','write_file',{path:'note.md',content:'hello'});
    assert.equal(written.ok,true);
    return call('read','read_file',{path:'note.md'});
  };
  const out = await chat('在工作区建个 note.md 写 hello',{shopRole:'kefu',requestPermission:(_s,_id,name,category)=>{
    assert.equal(name,'write_file');
    assert.equal(category,'file');
    requests++;
  }});
  assert.equal(requests,1);
  assert.equal(out.data.content,'hello');
});
