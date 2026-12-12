import test from 'node:test';
import assert from 'node:assert/strict';
import { shopDispatcher } from './manager.mjs';
import { managerInboxMethods } from './manager-inbox.mjs';

function fixture() {
  const m={id:'m',role:'manager',managedShops:['north'],history:[{shopReceipt:{taskId:'old',ok:true,summary:'完成'}}]};
  const person=(id,shopRole)=>({id,shopRole,shop:{envId:'north',name:'North'},parentId:'m',history:[]});
  const support=person('k','kefu'), artist=person('a','meishu'), worker=person('s','shipper');
  const other={...person('foreign','kefu'),parentId:'m2'};
  const thread={...support,id:'thread',taskParentId:'k',taskMeta:{kind:'kefu-thread',status:'waiting'}};
  const sessions=new Map([m,support,artist,worker,other,thread].map(s=>[s.id,s]));
  const store={sessions,get:id=>sessions.get(id)};
  const dispatcher=shopDispatcher({store,emit:()=>{},runChild:async()=>{}});
  const cards=['pending','unconfirmed'].map((status,i)=>({conversationId:'100',messageId:'x'+i,status,buyerName:'A',original:'Hello',at:10+i}));
  const drafts=[{id:'design',title:'New',updatedAt:'2026-12-01',status:'draft'},{id:'adopted',status:'approved'}];
  const actions=[];
  const api=managerInboxMethods({store,dispatcher,designs:()=>({designs:drafts}),rolePanel(id,method,payload){
    if (method==='approvalCards') return cards;
    if (method==='snapshot') return {cards};
    actions.push({id,method,payload});
    if (method==='updateDesignStatus') drafts[0].status=payload.status;
    if (method==='dismiss' || method==='agree') cards.splice(cards.findIndex(c=>c.messageId===payload.messageId),1);
    return {ok:true};
  }});
  return {...api,actions,m,worker,cards,drafts,dispatcher,list:()=>api.managerInbox('m')};
}

test('只列出所辖店铺未办事项，不重复列买家子会话，完成、撤销和外店事项不显示',async()=>{
  const {list,worker,dispatcher,managerReview,actions}=fixture();
  worker.orderAction={stage:'final',orderId:'12345'};
  assert.equal(list().length,4);
  assert.equal(list().find(row=>row.childId==='s').title,'#12345');
  worker.orderAction.stage='done';
  dispatcher.permissionState('s',true,'req');
  assert.equal(list().find(row=>row.childId==='s').statusText,'等待授权');
  dispatcher.permissionState('s',false,'req');
  assert.equal(list().length,3);
  const design=list().find(row=>row.kind==='design');
  assert.equal((await managerReview('m','a',design.id,'read')).plan.id,'design');
  await managerReview('m','a',design.id,'approved');
  await assert.rejects(managerReview('m','a',design.id,'archived'),/已处理/);
  assert.equal(list().length,2);
  const reply=list().find(r=>r.statusText==='回复审批');
  const review=list().find(r=>r.statusText==='核对发送结果');
  await assert.rejects(managerReview('m','k',review.id,'agree',{agreed:true,text:'test',revision:0}),/确认/);
  await assert.rejects(managerReview('m','k',reply.id,'agree',{text:'test'}),/确认/);
  await managerReview('m','k',reply.id,'agree',{agreed:true,text:'test',revision:0,conversationId:'other'});
  assert.equal(list().length,1);
  assert.equal(actions[1].payload.conversationId,'100');
  assert.equal(actions[1].payload.messageId,'x0');
  await managerReview('m','k',review.id,'dismiss');
  assert.deepEqual(list(),[]);
});

test('拒绝越权、已变化的方案和回复，不重用过期卡片',async()=>{
  const {list,managerReview,m,drafts,cards,actions}=fixture();
  const plan=list().find(r=>r.kind==='design');
  const reply=list().find(r=>r.statusText==='回复审批');
  await assert.rejects(managerReview('m','foreign',reply.id,'read'),/不属于/);
  await assert.rejects(managerReview('m','a',plan.id,'deleteDesign'),/不支持/);
  drafts[0].updatedAt='2026-12-02';
  cards[0].draftRevision=2;
  await assert.rejects(managerReview('m','a',plan.id,'approved'),/已变化/);
  await assert.rejects(managerReview('m','k',reply.id,'agree',{agreed:true,text:'old',revision:1}),/已变化/);
  m.managedShops=[];
  assert.deepEqual(list(),[]);
  await assert.rejects(managerReview('m','k',reply.id,'dismiss'),/不属于/);
  assert.equal(actions.length,0);
});
