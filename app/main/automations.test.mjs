import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { automationStore,nextRunAt } from './automations.mjs';
import { openStore } from './store.mjs';
import { shopDispatcher } from './manager.mjs';

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(),'automations-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const hourly = {action:'create',title:'检查订单',scope:{shops:['North']},schedule:{kind:'interval',everyHours:1},prompt:'查单'};
const hour = 3600000;

test('一次性预约校验本地日期，暂停再启用保留原定时间，忙碌时延后且重启后不重复',async t=>{
  const dir=fixture(t);
  let time=+new Date(2026,11,7,15,30),calls=0,busy=false;
  const gate=Promise.withResolvers();
  const deps={now:()=>time,getManager:()=>({role:'manager',managedShops:['North']}),busy:()=>busy,
    run:async()=>{calls++;await gate.promise;return '已派单'}};
  const a=automationStore(dir,deps);
  const once={...hourly,schedule:{kind:'once',delayMinutes:1}};
  for(const bad of [{at:'2026-12-07T15:30'},{at:'2027-02-29T10:00'},{at:'2026-12-08T25:00'},{delayMinutes:0},{delayMinutes:'1'},{at:'2026-12-08T09:00',delayMinutes:1}]){
    assert.throws(()=>a.manage('m',{...hourly,schedule:{kind:'once',...bad}}));
  }
  assert.equal(nextRunAt({kind:'once',at:'2026-12-08T09:00'},time),+new Date(2026,11,8,9));
  const {id,scheduledAt}=a.manage('m',once);
  assert.equal(scheduledAt,time+60000);
  time+=30000;
  a.manage('m',{id,action:'disable'});
  assert.equal(a.manage('m',{id,action:'enable'}).nextRunAt,scheduledAt);
  const restored=automationStore(dir,deps);
  await restored.tick();assert.equal(calls,0);
  time=scheduledAt;busy=true;await restored.tick();assert.equal(calls,0);
  busy=false;const running=restored.tick();await restored.tick();assert.equal(calls,1);
  assert.equal(automationStore(dir,deps).manage('m',{action:'list'})[0].enabled,false);
  gate.resolve();await running;
  time+=hour;
  const b=automationStore(dir,deps);await b.tick();
  assert.equal(calls,1);
  const [result]=b.manage('m',{action:'list'});
  assert.deepEqual([result.enabled,result.nextRunAt,result.lastResult.ok],[false,null,true]);
  await assert.rejects(b.runNow(id),/已.*执行/);
  assert.throws(()=>b.manage('m',{id,action:'enable'}),/重新设置/);
  const updated=b.manage('m',{id,action:'update',schedule:once.schedule});
  assert.equal(updated.nextRunAt,time+60000);
  await b.runNow(id);time+=hour;await b.tick();assert.equal(calls,2);
});

test('错过的一次性任务不自动补跑，手动执行仍检查管辖范围且失败不重试',async t=>{
  const dir=fixture(t),manager={role:'manager',managedShops:['North']};
  let time=0;
  const deps={now:()=>time,getManager:()=>manager,run:async()=>assert.fail('不应派单')};
  const a=automationStore(dir,deps);
  const {id}=a.manage('m',{...hourly,schedule:{kind:'once',delayMinutes:1}});
  time=hour;
  const b=automationStore(dir,deps);
  await b.tick();
  assert.match(b.manage('m',{action:'list'})[0].lastResult.summary,/错过/);
  manager.managedShops=['South'];
  assert.match((await b.runNow(id)).summary,/范围/);
  await assert.rejects(b.runNow(id),/已经执行/);
});

test('当地时间 daily / weekly 遇到当天边界时前进，interval 保留分钟',()=>{
  const at = +new Date(2026,11,7,15,30); // Monday
  assert.equal(nextRunAt({kind:'daily',time:'15:31'},at), at+60000);
  assert.equal(nextRunAt({kind:'daily',time:'15:30'},at),+new Date(2026,11,8,15,30));
  assert.equal(nextRunAt({kind:'weekly',days:[1,7],time:'15:30'},at),+new Date(2026,11,13,15,30));
  assert.equal(nextRunAt({kind:'interval',everyHours:2},at),at+2*hour);
  for (const schedule of [{kind:'weekly',days:[0],time:'15:30'},{kind:'daily',time:'25:01'},{kind:'interval',everyHours:0}]) assert.throws(()=>nextRunAt(schedule,at));
});

test('假时钟触发、执行中去重、修改或停用不会被回执覆盖，重启跳过错过的时段',async t=>{
  const dir = fixture(t);
  let time = 0, calls = 0;
  const gate = Promise.withResolvers();
  const m = {role:'manager',managedShops:['North']};
  const deps = {now:()=>time,getManager:()=>m,run:async()=>{calls++;await gate.promise;return '完成';}};
  const a = automationStore(dir,deps);
  const {id} = a.manage('m',hourly);
  time = hour-1; await a.tick();assert.equal(calls,0);
  time++;const running = a.tick();assert.equal(calls,1);
  time += 2*hour; await a.tick();await assert.rejects(a.runNow(id),/执行/);assert.equal(calls,1);
  a.manage('m',{action:'update',id,title:'新名称'});
  a.manage('m',{action:'disable',id});gate.resolve();await running;
  time+=hour; await a.tick();assert.equal(calls,1);
  const [row] = a.manage('m',{action:'list'});
  assert.deepEqual([row.title,row.enabled,row.nextRunAt,row.lastResult],['新名称',false,null,{ok:true,summary:'完成'}]);
  a.manage('m',{action:'enable',id});time+=3*hour;
  const restarted = automationStore(dir,deps);await restarted.tick();assert.equal(calls,1);
  assert.equal(restarted.manage('m',{action:'list'})[0].nextRunAt,time+hour);
  time+=hour;await restarted.tick();assert.equal(calls,2);
});

test('所有增改均校验店铺和管家；店铺转移后执行前重新校验；删除管家不留定时任务',async t=>{
  const dir = fixture(t);const managers = {a:{role:'manager',managedShops:['North']},b:{role:'manager',managedShops:['South']}};
  const invoked = []; const deps = {getManager:id=>managers[id],run:async(r,shops)=>{invoked.push(shops);return r.title;}};
  const a = automationStore(dir,deps),{id}=a.manage('a',hourly);
  for(const action of ['update','enable','disable','delete']) assert.throws(()=>a.manage('b',{action,id,title:'改名'}),/未找到/);
  assert.deepEqual(a.manage('b',{action:'list'}),[]);
  assert.throws(()=>a.manage('b',hourly),/当前管家/);
  assert.throws(()=>a.manage('a',{action:'update',id,scope:{shops:['South']}}),/当前管家/);
  managers.a.managedShops=['Other'];assert.equal((await a.runNow(id)).ok,false);assert.equal(invoked.length,0);
  a.manage('a',{action:'update',id,scope:{shops:'all'}});await a.runNow(id);assert.deepEqual(invoked,[['Other']]);
  a.removeManager('a'); assert.deepEqual(a.manage('a',{action:'list'}),[]);
  const b = a.manage('b',{...hourly,scope:{shops:'all'}});delete managers.b;
  assert.throws(()=>automationStore(dir,deps).owner(b.id),/未找到/);
});

test('真实批量审核准备停在 final，自动化不能推进确认，事项在人工结束后完成',async t=>{
  const dir = fixture(t), store = openStore(dir);
  const manager = store.createManager({managedShops:['North']});
  const shop = {envId:'North',name:'NorthShop'};
  const child = store.createSession({parentId:manager.id,shop});
  const batchURL = new URL('../tools/order-batch.mjs',import.meta.url).href;
  const agentURL = new URL('./agent/index.mjs',import.meta.url).href;
  const hooks = registerHooks({resolve(spec,ctx,next) {
    if (ctx.parentURL === agentURL && spec==='../manager-scope.mjs') {
      const url=next(spec,ctx).url;
      return {url:'data:text/javascript,'+encodeURIComponent(`export * from ${JSON.stringify(url)};export async function checkActionOrders(){return {source:'dxm-shop'};}`),shortCircuit:true};
    }
    if (ctx.parentURL===batchURL && spec==='./order-actions.mjs') {
      const url=next(spec,ctx).url;
      return {url:'data:text/javascript,'+encodeURIComponent(`export * from ${JSON.stringify(url)};export async function orderActionStep(){return {summary:{changes:[]}};}export function submitConfirmedOrder(){throw Error('unexpected submission')}`),shortCircuit:true};
    }
    return next(spec,ctx);
  }});
  t.after(()=>hooks.deregister());
  const {runTurn} = await import(agentURL);
  const events = [], automation = {id:'timer',title:'准备审核'};
  const opts = {session:child,settings:{workspaceDir:dir},event:e=>events.push(e),signal:new AbortController().signal,automation};
  const router = shopDispatcher({store,emit:()=>{},runChild:async (_id,text,_signal,_ro,ctx)=>{
    child.history.push({role:'user',text,id:'request'});
    child.orderAction={kind:'batch',action:ctx.prepareAction,taskId:ctx.taskId,stage:'prepare',orders:[{envId:'North',orderId:'12345',action:'audit',stage:'prepare'}]};
    await runTurn(opts);return events.at(-1).text;
  }});
  const request={managerId:manager.id,shop,text:'准备并同意审核',prepareAction:'audit',orderIds:['12345']};
  const first = await router.dispatch(request,undefined,automation);
  assert.ok(first.ok);assert.equal(child.orderAction.stage,'final');assert.equal(child.orderAction.orders[0].status,'ready');
  assert.equal(router.items(manager.id)[0].status,'needs-user');
  child.history.push({role:'user',id:'again',text:'确认审核'});
  await assert.rejects(runTurn(opts),/等待用户/);
  assert.equal((await router.dispatch(request,undefined,automation)).ok,false);
  for (const stage of ['samples','final']) {
    const ship={...child,orderAction:{...child.orderAction,action:'ship',stage}};
    await assert.rejects(runTurn({...opts,session:ship}),/等待用户/);
  }
  child.history.push({role:'user',id:'stop',text:'取消'});await runTurn({...opts,automation:undefined});
  router.finishChildTurn(child);
  assert.equal(router.items(manager.id).find(r=>r.id===first.taskId).status,'done');
});

test('事项保留排队、运行和待确认，已结束的回执最多二十条',async t=>{
  const store = openStore(fixture(t)), manager=store.createManager({managedShops:['North']});
  const gate = Promise.withResolvers();
  const router = shopDispatcher({store,emit:()=>{},runChild:async(_id,text)=>text==='等待' ? gate.promise : '完成'});
  const dispatch = text=>router.dispatch({managerId:manager.id,shop:{envId:'North',name:'North'},text});
  for (let i=0;i<22;i++) await dispatch('已执行 '+i);
  const running=dispatch('等待'),queued=dispatch('排队');
  const statuses=()=>router.items(manager.id).map(item=>item.status);
  assert.equal(statuses().filter(s=>s==='done').length,20);
  assert.ok(statuses().includes('queued') && statuses().includes('running'));
  const child=[...store.sessions.values()].find(s=>s.shop);
  router.permissionState(child.id,true);assert.ok(statuses().includes('needs-user'));
  gate.resolve('完成');await Promise.all([running,queued]);assert.deepEqual(statuses(),Array(20).fill('done'));
});
