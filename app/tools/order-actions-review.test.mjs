import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, test } from 'node:test';
import { createReviewWorkflow } from './review-tools.mjs';
import { createReviewApi } from '../../lib/dxm-review.mjs';
import { submitPackageForm } from '../../lib/dxm-actions.mjs';

const shop={envId:'env',name:'TestShop'};
const orderId='4272936629';
const packageId='123';
const signal=new AbortController().signal;
let runTurn, hooks;

before(async()=>{
  const actions=new URL('./order-actions.mjs',import.meta.url).href;
  const agent=new URL('../main/agent/index.mjs',import.meta.url).href;
  hooks=registerHooks({resolve(spec,ctx,next){
    const original=next(spec,ctx);
    let overrides;
    if (ctx.parentURL===agent && spec==='../manager-scope.mjs') {
      overrides=`export async function checkActionOrders(shop,orders){ if(shop.envId!=='env'||orders[0].orderId!=='${orderId}') throw Error('订单范围错误'); return {}; }`;
    } else if (ctx.parentURL===agent && spec==='./cli-detect.mjs') {
      overrides=`export async function detectClis(){return [{id:'test',available:true,models:[{id:'local'}]}];}`;
    } else if (ctx.parentURL===agent && spec==='./cli.mjs') {
      overrides=`export async function runCli({messages,call}) {
        if (!messages.at(-1).content.includes('${orderId}')) throw Error('订单范围错误');
        const loaded=await call('load','load_skill',{name:'shipper-audit'});
        if (!loaded.ok) throw Error(loaded.error);
        const result=await call('review','dxm_review_pending',{orderId:'${orderId}',dryRun:true});
        if (!result.ok) throw Error(result.error);
      }`;
    } else if (ctx.parentURL===actions && spec==='./orders-tools.mjs') {
      overrides=`export async function getOrderDetail(){ return {shop:{etsyName:'TestShop'},packages:[{id:'${packageId}',orderState:'paid'}]}; } export async function etsyOrder(){ return {order:{orderId:'${orderId}'}}; }`;
    } else if (ctx.parentURL===actions && spec.endsWith('/dxm-actions.mjs')) {
      overrides=`export async function reconcileAudit(){ globalThis.auditTestSteps.push('etsy'); return {changes:[],blockers:[]}; }`;
    }
    return overrides ? {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`export * from ${JSON.stringify(original.url)};${overrides}`)} : original;
  }});
  ({runTurn}=await import(agent));
});
after(()=>{hooks.deregister();delete globalThis.auditTestSteps;});

function fixture(ambiguous=false,{livePurchase=false}={}) {
  const steps=globalThis.auditTestSteps=[];
  const product={id:'9',productCount:1,productDisplaySku:'SPOON',productSku:'SPOON',productId:'p',customsForm:{declaredValue:2,weight:5},
    ...(livePurchase && {oldQuantity:0})};
  const pkg={id:packageId,packageNumber:'PK1',orderId,shopId:22,platform:'etsy',orderState:'paid',buyerCountry:'GB',productList:[product]};
  const inventory=(ambiguous?['SPOON-red','SPOON-black']:['SPOON']).map((sku,i)=>({id:String(i+100),sku,name:sku}));
  const page=list=>({page:{pageNo:1,totalSize:list.length,list}});
  const api=createReviewApi({loadShopOrders:name=>{
    assert.equal(name,shop.name);
    return livePurchase ? [] : [{orderId,items:[{sku:'SPOON',quantity:1}]}];
  },loadLiveShopOrders:async name=>{
    assert.equal(livePurchase,true);
    assert.equal(name,shop.name);
    steps.push('live Etsy');
    return [{orderId,items:[{sku:'SPOON',quantity:1}]}];
  },transport:async({path,fields})=>{
    switch(path){
      case '/api/userIn.json':return {shopMap:{22:{id:22,name:'TestShop',merchantUserName:'TestShop',platform:'etsy'}}};
      case '/api/package/list.json':return page([pkg]);
      case '/api/package/detail.json':return {parentOrder:structuredClone(pkg)};
      case '/api/dxmCommodityProduct/getProductsOrderPageList.json':return page(inventory.filter(i=>i.sku.includes(fields.searchSelectValue)));
      case '/api/dxmCommodityProduct/addProductRealition.json':
        steps.push('pair');product.dxmCpr={sku:inventory.find(i=>i.id===fields.productId).sku};product.relationCount=Number(fields.orderCount);return;
      case '/api/customsForm/updateCustomForm.json':
        steps.push('save');Object.assign(product.customsForm,{declaredValue:fields.declaredValue,weight:fields.weight});return;
      case '/api/package/audit.json':steps.push('audit');return;
      default:throw Error('unexpected request '+path);
    }
  }});
  const workflow=createReviewWorkflow({makeApi:()=>api,loadSheet:async()=>({rows:[]}),emit:(_id,e)=>{if(e.type==='review-card')steps.push(e.card.packages[0].status);}});
  async function chat(orderAction,text=`开始审核，订单 ${orderId}。`){
    const session={shop,orderAction,history:[{role:'user',id:'turn',text}]};
    const events=[];
    await runTurn({session,settings:{},signal,event:e=>events.push(e),reviewPending:(args,signal)=>{
      assert.deepEqual(args,{shop:shop.name,orderId,packageIds:[packageId],dryRun:false});
      return workflow.reviewShop({...args,signal,boundMerchant:shop.name});
    }});
    assert.equal(events.find(e=>e.type==='tool-result' && e.name==='load_skill')?.data.name,'shipper-audit');
    return events.find(e=>e.type==='tool-result' && e.name==='order_action_step' && e.ok)?.data;
  }
  return {chat,workflow,steps,product,api};
}

test('对话开始审核按所选订单核对 Etsy、配对、保存，卡片确认后才提交',async()=>{
  const {chat,workflow,steps}=fixture();
  const card=await chat();
  assert.equal(card.packages[0].status,'ready');
  assert.deepEqual(steps,['etsy','pair','save','ready']);
  await workflow.confirm(card.cardId,[packageId]);
  assert.deepEqual(steps,['etsy','pair','save','ready','audit','audited']);
});

test('聊天审核 skill 在没有本地快照时仍读取 Etsy 原始数量并准备配对',async()=>{
  const {workflow,steps}=fixture(false,{livePurchase:true});
  const events=[];
  await runTurn({session:{shop,history:[{role:'user',id:'audit-skill',text:`请只预演审核 ${orderId}`}],id:'offline-audit'},
    settings:{},signal,event:e=>events.push(e),reviewPending:(args,deadline)=>{
      assert.deepEqual(args,{orderId,dryRun:true});
      return workflow.reviewShop({...args,shop:shop.name,boundMerchant:shop.name,signal:deadline});
    }});
  assert.equal(events.find(e=>e.type==='tool-result' && e.name==='load_skill').data.name,'shipper-audit');
  const card=events.find(e=>e.type==='tool-result' && e.name==='dxm_review_pending').data;
  assert.equal(card.packages[0].status,'planned');
  assert.equal(card.packages[0].lines[0].quantity,1);
  assert.deepEqual(steps,['live Etsy','planned']);
});

test('从持久化的旧 final 阶段点确认时先准备新卡，不能直接提交',async()=>{
  const {chat,steps}=fixture();
  const card=await chat({action:'audit',stage:'final',askedIn:'previous',envId:shop.envId,orderId,packages:[packageId]},'确认审核');
  assert.equal(card.packages[0].status,'ready');
  assert.deepEqual(steps,['etsy','pair','save','ready']);
});

test('对话待选 SKU 时整包挂起，卡片不能审核',async()=>{
  const {chat,workflow,steps}=fixture(true);
  const card=await chat();
  assert.equal(card.packages[0].lines[0].action,'choose');
  assert.deepEqual(steps,['etsy','pending']);
  await assert.rejects(workflow.confirm(card.cardId,[packageId]),/已保存核对/);
  assert.deepEqual(steps,['etsy','pending']);
});

test('旧批量确认仅准备所选订单，回执等待审核卡确认',async()=>{
  const {workflow,steps}=fixture();
  const {runOrderBatch}=await import('./order-batch.mjs');
  const order={action:'audit',envId:shop.envId,orderId,packages:[packageId],stage:'final',status:'ready'};
  const batch={kind:'batch',action:'audit',stage:'final',orders:[order],askedIn:'previous'};
  const events=[];
  await runOrderBatch({batch,history:[{role:'user',id:'next',text:'确认审核'}],signal,event:e=>events.push(e),
    interpretReview:async()=>({actions:[{type:'approve',orderId}]}),reviewPending:(args,signal)=>workflow.reviewShop({...args,signal})});
  assert.equal(batch.stage,'review-card');
  assert.equal(order.status,'review-card');
  assert.equal(events.find(e=>e.type==='tool-result').data.cardId,order.reviewCardId);
  assert.ok(!events.some(e=>e.text?.includes('已审核')));
  assert.deepEqual(steps,['etsy','pair','save','ready']);
});

test('旧表单、缺少报关保存记录或配对在确认前丢失都不能审核',async()=>{
  const {chat,workflow,steps,api,product}=fixture();
  await assert.rejects(submitPackageForm({},'audit',{packageId}),/卡上确认/);
  await assert.rejects(api.audit(packageId,{dryRun:false}),/缺少.*保存记录/);
  const card=await chat();
  delete product.dxmCpr;
  const refused=await workflow.confirm(card.cardId,[packageId]);
  assert.equal(refused.packages[0].status,'failed');
  assert.match(refused.packages[0].error,/配对/);
  assert.ok(!steps.includes('audit'));
});
