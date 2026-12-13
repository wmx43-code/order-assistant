import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { openStore, sessionBinding } from './store.mjs';
import { boundShopIdentity, shopDispatcher } from './manager.mjs';
import { assertShopBinding, scopedOrderTools, checkActionOrders } from './manager-scope.mjs';

import { runTurn } from './agent/index.mjs';
import { configureShopCacheDir, writeCache } from '../shops/cache.mjs';
import { configureOrderCache } from '../tools/orders-tools.mjs';

const shop = {name:'North', envId:'env-1'};
function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(),'orders-manager-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  mkdirSync(path.join(dir,'sessions'));
  writeFileSync(path.join(dir,'settings.json'),JSON.stringify({workspaceDir:dir}));
  return dir;
}

test('实际 MCP 入口向管家发布派单与管理店铺工具，只读子会话仅发布分配的工具', () => {
  const entry = fileURLToPath(new URL('./agent/scoped-mcp.mjs',import.meta.url));
  for (const tools of [['runShopTask','runShopTasks','getShopMembers','stopShopMember','setShops'],['dxm_order_states','read_file']]) {
    const run = spawnSync(process.execPath,[entry],{env:{...process.env,ORDER_ASSISTANT_TOOLS:JSON.stringify(tools)},
      input:JSON.stringify({id:1,method:'tools/list'})+'\n',encoding:'utf8',timeout:5000,windowsHide:true});
    assert.equal(run.status,0,run.stderr);
    const published = JSON.parse(run.stdout).result.tools;
    assert.deepEqual(published.map(tool=>tool.name).sort(),[...tools].sort());
    const states = published.find(tool=>tool.name === 'dxm_order_states');
    if (states) assert.match(states.description,/displayName.*Etsy.*envId.*同一家店/);
  }
});

test('成员状态读到旧会话的最近回复，已移除的成员不会被派单重新添加', t => {
  const store = openStore(fixture(t));
  const manager = store.createManager({managedShops:[shop.envId]});
  const art = store.createSession({shop,shopRole:'meishu'});
  const support = store.createSession({shop,shopRole:'kefu'});
  art.history.push({role:'assistant',text:'已有一份主图方案',ts:12});
  support.roleUnread = 1;
  const dispatcher = shopDispatcher({store,emit:()=>{},runChild:async()=>assert.fail('不应启动子任务')});
  const rows = dispatcher.members(manager.id,shop);
  assert.deepEqual(rows.map(row=>[row.shopRole,row.status,row.lastResult?.summary]),
    [['meishu','idle','已有一份主图方案'],['kefu','needs-user',undefined]]);
  store.removeRole(art.id);
  assert.throws(()=>dispatcher.dispatch({managerId:manager.id,shop,shopRole:'meishu',text:'继续设计'}),/请先为该店铺添加美术/);
  assert.throws(()=>dispatcher.stopMember(manager.id,shop,'meishu'),/该店铺未添加美术/);
  assert.deepEqual(dispatcher.members(manager.id).map(row=>row.childId),[support.id]);
});

test('管家按当前归属读取任务子会话的订单状态，派单回执不混入其他批次或店铺', async t => {
  const store=openStore(fixture(t));
  const manager=store.createManager({managedShops:[shop.envId]});
  const other=store.createManager({managedShops:['other']});
  const parent=store.createSession({shop,shopRole:'shipper'});
  const create=(dispatchId,orderId)=>store.createTaskSession({parentSession:parent,title:'#'+orderId,
    taskMeta:{dispatchId,orderIds:[orderId],workerLabel:'子助理',status:'waiting',statusText:'待保存 JPG'}});
  const old=create('old','12345');
  let current;
  const router=shopDispatcher({store,emit:()=>{},runChild:async (id,text,signal,ro,context)=>{
    current=create(context.taskId,'12346');
    current.orderAction={stage:'samples',orders:[{orderId:'12346',status:'ready',proofs:[{secret:'do-not-copy'}]}]};
    return '{"kind":"task-dispatch"}';
  }});
  const receipt=await router.dispatch({managerId:manager.id,shop,text:'准备订单'});
  assert.deepEqual(receipt.tasks.map(s=>s.sessionId),[current.id]);
  assert.match(receipt.summary,/已分配 1 个任务/);
  const [member]=router.members(manager.id);
  assert.equal(member.status,'needs-user');
  assert.deepEqual(member.tasks.map(s=>s.sessionId),[old.id,current.id]);
  assert.equal(member.tasks[1].orders[0].status,'ready');
  assert.doesNotMatch(JSON.stringify(member),/do-not-copy/);
  assert.deepEqual(new Set(router.items(manager.id).map(s=>s.childId)),new Set([current.id,old.id]));
  assert.doesNotThrow(()=>router.assertTarget(manager.id,current.id));
  assert.throws(()=>router.assertTarget(other.id,current.id),/不属于/);
  router.permissionState(current.id,true,'permission');
  assert.equal(router.members(manager.id)[0].tasks[1].statusText,'等待授权');
  current.taskParentId='missing';
  assert.throws(()=>router.assertTarget(manager.id,current.id),/不属于/);
  assert.deepEqual(router.members(manager.id)[0].tasks.map(s=>s.sessionId),[old.id]);
});

test('管家将 Canva 人机验证与素材加载、已停止区分开', t=>{
  const store=openStore(fixture(t));
  const parent=store.createSession({shop,shopRole:'shipper'});
  const router=shopDispatcher({store,emit:()=>{},runChild:assert.fail});
  const order={orderId:'12345',status:'canva-retry'};
  parent.orderAction={kind:'batch',action:'ship',stage:'done',orders:[order]};
  assert.equal(router.taskState(parent).statusText,'素材加载待重试');
  for (const mode of ['artwork','jpg']) {
    order.canvaVerification=mode;
    assert.equal(router.taskState(parent).statusText,'Canva 待验证');
  }
  parent.orderAction.stoppedAt=Date.now();
  assert.equal(router.taskState(parent).statusText,'已停止');
});

test('管家只结束所选子任务，整组停止可释放旧待确认批次后重新派单',async t=>{
  const dir=fixture(t), store=openStore(dir);
  const manager=store.createManager({managedShops:[shop.envId]});
  const other=store.createManager({managedShops:['other']});
  const parent=store.createSession({shop,shopRole:'shipper'});
  parent.orderAction={kind:'batch',action:'ship',stage:'samples',askedIn:'old',orders:[{orderId:'12345',status:'ready',proofs:[{id:'keep'}]}]};
  const child=(orderId,status)=> {
    const s=store.createTaskSession({parentSession:parent,title:'#'+orderId,
      taskMeta:{orderIds:[orderId],status:'waiting'}});
    s.orderAction={action:'ship',kind:'batch',stage:status==='missing-material'?'done':'samples',orders:[{orderId,status}]};
    return s;
  };
  const a=child('12346','missing-material'), b=child('12347','ready');
  let calls=0;
  const router=shopDispatcher({store,emit:()=>{},runChild:async()=>{calls++;return '已重新派单';}});
  assert.equal(router.taskState(a).statusText,'待补素材');
  assert.throws(()=>router.stopMember(other.id,shop,'shipper',b.id),/所辖|不属于|管家/);
  assert.throws(()=>router.stopMember(manager.id,shop,'shipper',other.id),/不属于/);
  const one=await router.stopMember(manager.id,shop,'shipper',a.id);
  assert.deepEqual(one.stoppedTasks,[{sessionId:a.id,orderIds:['12346']}]);
  assert.equal(router.taskState(a).statusText,'已停止');
  assert.equal(router.taskState(b).status,'waiting');
  assert.equal(parent.orderAction.stage,'samples');
  const group=await router.stopMember(manager.id,shop,'shipper');
  assert.deepEqual(group.stoppedTasks.map(t=>t.sessionId),[parent.id,b.id]);
  assert.equal((await router.stopMember(manager.id,shop,'shipper')).stopped,false);
  const saved=openStore(dir).get(parent.id).orderAction;
  assert.equal(saved.stage,'done');
  assert.ok(saved.stoppedAt && !saved.askedIn);
  assert.equal(saved.orders[0].proofs[0].id,'keep');
  assert.equal(calls,0);
  const receipt=await router.dispatch({managerId:manager.id,shop,shopRole:'shipper',text:'准备样品',prepareAction:'ship'});
  assert.equal(receipt.ok,true,receipt.error);
  assert.equal(calls,1);
});

test('旧版明确取消的批次在加载时移出待办，不重写历史或修改已保存的订单', t=>{
  const dir=fixture(t), store=openStore(dir);
  const manager=store.createManager({managedShops:[shop.envId]});
  const parent=store.createSession({shop,shopRole:'shipper'});
  const make=(reply,ack)=>{
    const task=store.createTaskSession({parentSession:parent,title:'出图',modelId:'auto',
      taskMeta:{orderIds:['11111','22222'],status:'waiting',statusText:'待确认发货'}});
    task.orderAction={kind:'batch',action:'ship',stage:'done',askedIn:'ask',
      orders:['11111','22222'].map(orderId=>({orderId,status:'saved',files:[orderId+'.jpg']}))};
    task.history=[{role:'user',id:'ask',text:'保存 JPG'},{role:'assistant',text:'是否申请运单号？'},
      {role:'user',id:'next',text:reply},{role:'assistant',text:ack,ts:1234}];
    store.save(task);
    return task;
  };
  const canceled=make('取消','已停止本批次操作。');
  const live=make('取消是什么意思','已停止本批次操作。');
  const unrelated=make('取消','未能停止');
  const file=path.join(dir,'sessions',canceled.id+'.json'),before=readFileSync(file);
  const reopened=openStore(dir), current=reopened.get(canceled.id);
  const dispatcher=shopDispatcher({store:reopened,emit:()=>{}});
  assert.equal(dispatcher.taskState(current).statusText,'已停止');
  assert.equal(dispatcher.canStop(current),false);
  assert.equal(current.taskMeta.status,'done');
  assert.deepEqual(current.orderAction.orders,canceled.orderAction.orders);
  assert.equal(current.orderAction.stoppedAt,1234);
  assert.deepEqual(readFileSync(file),before);
  assert.equal(dispatcher.members(manager.id)[0].tasks.filter(t=>t.status==='waiting').length,2);
  for(const s of [live,unrelated])assert.equal(reopened.get(s.id).orderAction.stoppedAt,undefined);
});

test('旧会话可读取，打开会话库保持原有文件内容', t => {
  const dir = fixture(t);
  const legacy = {id:randomUUID(), modelId:'auto', history:[{role:'user',text:'旧消息'}]};
  const file = path.join(dir,'sessions',`${legacy.id}.json`);
  writeFileSync(file,JSON.stringify(legacy));
  const session = openStore(dir).get(legacy.id);
  assert.deepEqual(session.history,legacy.history);
  assert.deepEqual(sessionBinding(session),{role:'chat',shop:null,parentId:null});
  assert.equal(readFileSync(file,'utf8'),JSON.stringify(legacy));
});

test('旧单管家接管已有子会话，只迁移一次；释放与换管家后历史仍在', t => {
  const dir = fixture(t);
  const manager = {id:randomUUID(), role:'manager', modelId:'auto', title:'原管家', history:[]};
  const child = {id:randomUUID(), parentId:manager.id, shop, modelId:'auto', history:[{role:'user',text:'旧对话'}]};
  for (const s of [manager,child]) writeFileSync(path.join(dir,'sessions',`${s.id}.json`),JSON.stringify(s));
  let store = openStore(dir);
  assert.deepEqual(store.listManagers(),[{id:manager.id,title:manager.title,managedShops:[shop.envId],avatar:null}]);
  store.setShops(manager.id,[]);
  store = openStore(dir);
  assert.equal(store.get(child.id).parentId,null);
  assert.deepEqual(store.listManagers()[0].managedShops,[]);
  const next = store.createManager({title:'接班管家', managedShops:[shop.envId]});
  assert.equal(store.createSession({parentId:next.id,shop}).id,child.id);
  assert.equal(openStore(dir).get(child.id).parentId,next.id);
  store.remove(next.id);
  const orphan = openStore(dir).createSession({shop});
  assert.equal(orphan.parentId,null);
  assert.equal(orphan.id,child.id);
  assert.deepEqual(orphan.history,child.history);
});

test('直接打开店铺子会话时从绑定缓存识别本店显示名，拒绝其他店名和环境', async t => {
  const dir = fixture(t);
  configureShopCacheDir(dir);
  t.after(() => configureShopCacheDir(undefined));
  const kitchen = {envId:'env-24',name:'DemoKitchen'};
  const east = {envId:'env-31',name:'EastShop'};
  const kitchenEntry = {envId:kitchen.envId,shopName:kitchen.name,displayName:'SHOP01-Demo'};
  const eastEntry = {envId:east.envId,shopName:east.name,displayName:'NH031-East'};
  writeCache({shops:{kitchen:kitchenEntry,east:eastEntry}},{dir});
  const bound = boundShopIdentity(kitchen);
  assert.equal(bound.displayName,kitchenEntry.displayName);
  for (const alias of [kitchenEntry.displayName,kitchen.name,kitchen.envId]) {
    assert.doesNotThrow(() => assertShopBinding(bound,kitchen.envId,alias));
  }
  for (const alias of [eastEntry.displayName,east.name,east.envId,'SHOP01']) {
    assert.throws(() => assertShopBinding(bound,kitchen.envId,alias), /店铺/);
  }
  assert.throws(() => assertShopBinding(bound,east.envId,kitchenEntry.displayName), /店铺/);
  assert.equal(boundShopIdentity({...kitchen,envId:east.envId}).displayName,kitchen.name);

  // Inspect what the CLI receives on the direct-chat path, where dispatch supplies no displayName.
  const entry = new URL('./agent/index.mjs?shop-alias-test', import.meta.url).href;
  const mocks = {
    './cli-detect.mjs': `export const detectClis = async () => [{id:'test',available:true,models:[{id:'local'}]}]; export function noteCliFailure() {}`,
    './cli.mjs': `export async function runCli({messages,tools,call}) {
      if (tools.includes('runShopTask')) {
        await call('load','load_skill',{name:'manager-dispatch'});
        return call('task', 'runShopTask', JSON.parse(messages.at(-1).content));
      }
      return messages[0].content;
    }`
  };
  const hooks = registerHooks({resolve(spec,ctx,next) {
    if (ctx.parentURL === entry && Object.hasOwn(mocks,spec)) return {url:'data:text/javascript,'+encodeURIComponent(mocks[spec]),shortCircuit:true};
    return next(spec,ctx);
  }});
  t.after(() => hooks.deregister());
  const {runTurn} = await import(entry);
  const system = await runTurn({session:{shop:kitchen,history:[{role:'user',text:'仅查询 SHOP01-Demo 店铺面板当前待处理订单总数'}]},
    settings:{workspaceDir:dir},signal:new AbortController().signal});
  for (const alias of [kitchenEntry.displayName,kitchen.name,kitchen.envId]) assert.ok(system.includes(alias));
  assert.match(system,/displayName.*Etsy.*envId.*同一家店/u);
  assert.ok(!system.includes(eastEntry.displayName));

  const shops = [bound, boundShopIdentity(east)];
  const dispatched = [];
  const dispatchByName = name => runTurn({session:{id:'manager',role:'manager',managedShops:[kitchen.envId],
    history:[{role:'user',text:JSON.stringify({shop:{envId:kitchen.envId,name},text:'查单'})}]}, shops,
    settings:{workspaceDir:dir}, signal:new AbortController().signal, event:()=>{},
    dispatch:async ({shop}) => { dispatched.push(shop); return {ok:true}; }});
  assert.equal((await dispatchByName(kitchenEntry.displayName)).ok,true);
  assert.equal((await dispatchByName(eastEntry.displayName)).ok,false);
  assert.deepEqual(dispatched,[bound]);
});

test('绑定店铺在访问浏览器前拒绝切换环境', async () => {
  assert.throws(() => assertShopBinding(shop,shop.envId,'South'), /店铺/);
  let reads = 0;
  const wrongShop = async () => { reads++; return {envId:shop.envId,shop:{etsyName:'South'}}; };
  const identify = async envId => ({envId,shopName:shop.name});
  const call = scopedOrderTools([],shop,{readStates:wrongShop,readDetail:wrongShop,identify});
  const changed = scopedOrderTools([],shop,{readStates:wrongShop, identify:async envId=>({envId,shopName:'South'})});
  await assert.rejects(changed('dxm_order_states',{}), /店铺/);
  await assert.rejects(call('etsy_list_orders',{envId:'env-2'}), /店铺|环境/);
  assert.equal(reads,0);
  await assert.rejects(call('dxm_order_states',{}), /店铺/);
  await assert.rejects(call('dxm_search_order',{orderId:'12345'}), /店铺/);
  assert.equal(reads,2);
  const state = {main:'待处理',sub:'',label:'待处理'};
  const scoped = scopedOrderTools([],shop,{identify, readDetail:async ({envId,orderId}) => ({envId,orderId,
    shop:{etsyName:shop.name},dxmStatus:state,packages:[{dxmStatus:state}]})});
  const lookup = await scoped('dxm_search_order',{orderId:'12345'});
  assert.equal(lookup.data.found,true);
  assert.equal(lookup.summary.packageCount,1);
  const group = await scoped('dxm_order_states',{orderIds:['12345'],onlyUnprocessed:true});
  assert.equal(group.summary.groupCounts.find(g=>g.label==='待处理').count,1);
});

test('面板已核实的本店订单可以出图，同环境换店和混入外店订单均拒绝', async () => {
  const signal = new AbortController().signal;
  const panel = {envId:shop.envId,shop:{etsyName:shop.name},orders:[{orderId:'12345'}]};
  const selected = [{envId:shop.envId,orderId:'12345'}];
  let reads = 0;
  const deps = {identify:async envId=>({envId,shopName:shop.name}), readStates:async()=>{reads++;return panel;}};
  await checkActionOrders(shop,selected,signal,deps);
  assert.equal(reads,1);
  await assert.rejects(checkActionOrders(shop,[...selected,{envId:shop.envId,orderId:'56789'}],signal,deps), /订单/);
  await assert.rejects(checkActionOrders(shop,selected,signal,{...deps, identify:async envId=>({envId,shopName:'South'})}), /店铺/);
  assert.equal(reads,2);
});

test('批量校验失败后仍可取消并恢复管家派单', async t => {
  const dir = fixture(t), store = openStore(dir);
  const manager = store.createSession({role:'manager',managedShops:[shop.envId]});
  const child = store.createSession({parentId:manager.id,shop});
  child.orderAction = {kind:'batch',action:'audit',stage:'prepare',orders:[{orderId:'12345',envId:'env-2'}]};
  const events = [];
  const turn = text => {
    child.history.push({role:'user',text});
    return runTurn({session:child,settings:{workspaceDir:dir},signal:new AbortController().signal,event:e=>events.push(e)});
  };
  await assert.rejects(turn('开始批量审核，订单 12345。'),/绑定店铺/);
  const router = shopDispatcher({store,emit:()=>{},runChild:async()=>'已查询'});
  const dispatch = () => router.dispatch({managerId:manager.id,shop,text:'查询'});
  assert.match((await dispatch()).error,/等待用户/);
  await turn('取消！');
  assert.match(events.at(-1).text,/已停止/);
  assert.equal((await dispatch()).summary,'已查询');
});

test('Etsy 混店快照按本店订单分页和计数，外店详情与混店写入仍拒绝', async t => {
  const dir = fixture(t);
  configureOrderCache(dir);
  t.after(()=>configureOrderCache(undefined));
  const orders = ['99999','12345','23456'].map(orderId=>({orderId,items:[]}));
  const panel = {envId:shop.envId,shop:{etsyName:shop.name},orders:orders.slice(1)};
  writeCache({shops:{[shop.envId]:{envId:shop.envId,shopName:shop.name,orders,snapshot:{complete:true}}}}, {dir});
  const deps = {identify:async envId=>({envId,shopName:shop.name}),readStates:async()=>panel};
  const call = scopedOrderTools([],shop,deps);
  const ids = rows => rows.map(o=>o.orderId);
  const all = await call('etsy_list_orders',{});
  assert.deepEqual(ids(all.data.orders),['12345','23456']);
  assert.deepEqual(ids(all.summary.orders),['12345','23456']);
  const first = await call('etsy_list_orders',{limit:1});
  assert.equal(first.data.actualCount,2);
  assert.equal(first.summary.count,2);
  assert.deepEqual(ids(first.data.orders),['12345']);
  assert.equal(first.summary.nextOffset,1);
  const last = await call('etsy_list_orders',{offset:first.summary.nextOffset,limit:1});
  assert.deepEqual(ids(last.summary.orders),['23456']);
  assert.equal(last.summary.nextOffset,null);
  await assert.rejects(call('etsy_get_order',{orderId:'99999'}),/绑定店铺/);
  await assert.rejects(checkActionOrders(shop,orders,new AbortController().signal,deps),/其他店铺/);
  panel.orders = [];
  const empty = await call('etsy_list_orders',{});
  assert.equal(empty.data.actualCount,0);
  assert.deepEqual(empty.summary.orders,[]);
  assert.equal(empty.summary.nextOffset,null);
  await assert.rejects(call('etsy_list_orders',{limit:0}),/参数/);
});

test('两个管家合计最多同时查询两家店，待确认写任务全局独占执行', async t => {
  const store = openStore(fixture(t));
  const managers = [store.createManager({managedShops:['env0','env2','env4']}), store.createManager({managedShops:['env1','env3']})];
  const started = [], releases = [];
  const router = shopDispatcher({store, emit:()=>{}, runChild:async (_id,text,_signal,readOnly) => {
    started.push([text,readOnly]);
    await new Promise(resolve => releases.push(resolve));
    return text;
  }});
  const jobs = [true,true,true,false,true].map((readOnly,i) => router.dispatch({managerId:managers[i % 2].id,shop:{name:`店${i}`,envId:`env${i}`},text:String(i),readOnly}));
  const tick = () => new Promise(resolve=>setImmediate(resolve));
  assert.equal(started.length,2);
  releases.shift()(); await tick(); assert.equal(started.length,3);
  releases.shift()(); await tick(); assert.equal(started.length,3);
  releases.shift()(); await tick(); assert.deepEqual(started.at(-1),['3',false]);
  releases.shift()(); await tick(); assert.deepEqual(started.at(-1),['4',true]);
  releases.shift()(); await Promise.all(jobs);
});

test('并发派单按序处理，复用同店子会话，成功与失败回执均可重启读取', async t => {
  const dir = fixture(t), store = openStore(dir);
  const manager = store.createSession({role:'manager',modelId:'auto',managedShops:[shop.envId,'env-2','env-3']});
  const seen = [], events = [];
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  const router = shopDispatcher({ store, emit:(_,event)=>events.push(event), shopInfo:envId=>envId === shop.envId ? {displayName:'SHOP01-North'} : null, runChild:async(id,text) => {
    seen.push(id);
    if (text === '第一个') await barrier;
    if (text === '失败') throw Error('读取失败');
    return '已查询';
  } });
  const send = (shop, text) => router.dispatch({managerId:manager.id,shop,text});
  const first = send(shop,'第一个');
  const second = send({name:'South',envId:'env-2'},'失败');
  const third = send(shop,'再次');
  const cancelledShop = {name:'Cancelled',envId:'env-3'};
  const cancelled = send(cancelledShop,'取消排队');
  const queuedChild = store.createSession({parentId:manager.id,shop:cancelledShop});
  router.stop(queuedChild.id);
  const stopped = await cancelled;
  assert.equal(stopped.error,'已停止');
  assert.equal(router.busy(queuedChild.id),false);
  assert.equal(seen.length,1);
  release();
  const receipts = await Promise.all([first,second,third]);
  assert.equal(seen[0],seen[2]);
  assert.notEqual(seen[0],seen[1]);
  assert.deepEqual(receipts.map(r=>r.ok),[true,false,true]);
  assert.equal(receipts[1].error,'读取失败');
  assert.deepEqual(openStore(dir).get(manager.id).history.map(m=>m.shopReceipt),[stopped,...receipts]);
  assert.deepEqual(events.map(e=>e.type),Array(4).fill('shop-receipt'));
  assert.match(manager.history.at(-1).text,/^SHOP01-North · 发货员 · 回执/u);
  const child = store.get(seen[0]);
  assert.throws(()=>router.dispatch({managerId:child.id,shop,text:'子会话再派单'}),/管家/);
  assert.throws(()=>send({...shop,envId:'env-2'},'切换环境'),/店铺名称与已导入环境或绑定店铺不符/);
  child.orderAction = {stage:'sample'};
  assert.match((await send(shop,'同意')).error,/用户/);
  assert.equal(seen.length,3);
  store.remove(manager.id);
  const nextManager = store.createSession({role:'manager',managedShops:[shop.envId]});
  const adopted = store.createSession({parentId:nextManager.id,shop});
  assert.equal(adopted.id,child.id);
  assert.equal(openStore(dir).get(child.id).parentId,nextManager.id);
});
