import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import path from 'node:path';
import os from 'node:os';
import { openStore, sessionBinding } from './store.mjs';
import { roleCatalog, rolePanelMethods, resolveShopRole } from './shop-roles.mjs';

const shop = {envId:'shop-a', name:'Studio'};
function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'order-roles-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  mkdirSync(path.join(dir,'sessions'));
  writeFileSync(path.join(dir,'settings.json'),JSON.stringify({workspaceDir:dir}));
  return dir;
}

test('原店铺历史、模型与进行中订单完整归到原 ID 的发货员；同店每个角色各有一个独立会话', t => {
  const dir = fixture(t);
  const old = {id:randomUUID(),shop,modelId:'auto',effort:'high',history:[{role:'user',text:'之前的消息'}],orderAction:{stage:'prepare'}};
  const filename = path.join(dir,'sessions',`${old.id}.json`);
  writeFileSync(filename,JSON.stringify(old));
  const store = openStore(dir);
  store.ensureShippers([shop], 'auto');
  for (const role of roleCatalog()) {
    const s = store.createSession({shop,shopRole:role.id});
    assert.equal(s.id,store.createSession({shop,shopRole:role.id}).id);
    assert.equal(sessionBinding(s).shopRole,role.id);
    if (role.id === 'shipper') {
      assert.equal(s.id,old.id);
      assert.deepEqual([s.orderAction,s.effort,s.history],[old.orderAction,old.effort,old.history]);
      assert.equal(readFileSync(filename,'utf8'),JSON.stringify(old));
    } else { assert.deepEqual(s.history,[]); s.history.push({role:'user',text:role.name}); store.save(s); }
  }
  const reopened = openStore(dir);
  assert.equal(reopened.sessions.size,3);
  for (const r of roleCatalog().slice(1)) assert.deepEqual(reopened.createSession({shop,shopRole:r.id}).history,[{role:'user',text:r.name}]);
  assert.throws(()=>store.createSession({shop,shopRole:'other'}),/未知/);
  assert.throws(()=>store.createSession({shop:{...shop,name:'Other'},shopRole:'meishu'}),/绑定/);
});

test('默认发货员、移除至零、重启和显式重新添加', t => {
  const dir = fixture(t), store = openStore(dir);
  store.ensureShippers([shop], 'auto');
  const original = store.createSession({shop});
  store.removeRole(original.id);
  const reopened = openStore(dir);
  reopened.ensureShippers([shop], 'auto');
  assert.equal(reopened.sessions.size,0);
  assert.throws(()=>reopened.createSession({shop}),/添加发货员/);
  const kefu = reopened.createSession({shop,shopRole:'kefu'});
  reopened.createSession({shop,shopRole:'meishu'});
  reopened.removeRole(kefu.id);
  const added = reopened.createSession({shop,shopRole:'shipper'});
  assert.notEqual(added.id,original.id);
  assert.equal(reopened.createSession({shop}).id,added.id);
  assert.equal(openStore(dir).sessions.size,2);
});

test('客服、美术可以自由聊天、使用工作区工具，订单审核仍限发货员', async t => {
  const entry = new URL('./agent/index.mjs?role-isolation', import.meta.url).href;
  const mocks = {
    './cli-detect.mjs': `export const detectClis = async () => [{id:'test',available:true,models:[{id:'local'}]}]; export function noteCliFailure() {}`,
    './cli.mjs': `export async function runCli({messages,tools,call}) { return {messages,tools,denied:await call('1','order_action_step',{})}; }`,
  };
  const hooks = registerHooks({resolve(spec,ctx,next) {
    if (ctx.parentURL === entry && Object.hasOwn(mocks,spec)) return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(mocks[spec])};
    return next(spec,ctx);
  }});
  t.after(() => hooks.deregister());
  const {runTurn} = await import(entry), dir = fixture(t);
  for (const id of ['kefu','meishu']) {
    const role = resolveShopRole(id);
    const session = {id:randomUUID(),shop,shopRole:id,history:[{role:'user',text:'开始审核，订单 12345678。'}]};
    const result = await runTurn({session,shopDisplayName:'示例店',settings:{workspaceDir:dir},signal:new AbortController().signal,event() {}});
    assert.equal(session.orderAction,undefined);
    const imageTools = id === 'meishu' ? ['generate_attachment_image'] : [];
    assert.deepEqual(result.tools,[...role.tools.map(tool=>tool.name),'list_dir','read_file','glob','grep','write_file','edit_file','run_powershell',...imageTools,'load_skill']);
    assert.match(result.messages[0].content,/以用户当前这句话为准/);
    assert.equal(result.denied.ok,false);
    assert.match(result.messages[0].content,new RegExp(role.name));
    assert.doesNotMatch(result.messages[0].content,/dxm_review_pending/);
  }
});

test('角色面板按会话分派、消息只推送到本角色，未读数可恢复', t => {
  const store = openStore(fixture(t)), events = [];
  const role = resolveShopRole('kefu'), register = role.registerIpc;
  t.after(() => { role.registerIpc = register; });
  let notify;
  role.registerIpc = api => { notify = api.notify; api.handle('read', ({shop}) => shop.envId); };
  const kefu = store.createSession({shop,shopRole:'kefu'}), shipper = store.createSession({shop});
  const api = rolePanelMethods(store,(...args)=> events.push(args));
  assert.equal(api.rolePanel(kefu.id,'read'),shop.envId);
  assert.throws(()=>api.rolePanel(shipper.id,'read'),/未提供/);
  notify(shipper.id,{},4);
  notify(kefu.id,{kind:'message'},2);
  assert.deepEqual(events,[[kefu.id,{type:'shop-role-update',data:{kind:'message'},unread:2}]]);
  assert.equal(sessionBinding(kefu).unread,2);
});

test('发货员下的任务子智能体独立持久保存，删除任务不影响发货员本体', t => {
  const dir = fixture(t), store = openStore(dir);
  const shipper = store.createSession({shop, shopRole:'shipper', modelId:'codex:gpt-5'});
  const task1 = store.createTaskSession({
    parentSession: shipper,
    modelId: 'codex:gpt-5',
    title: '#10001 等 2 单',
    taskMeta: { workerLabel: '子助理 1', cliName: 'Codex', orderIds: ['10001', '10002'], status: 'running' },
  });
  const task2 = store.createTaskSession({
    parentSession: shipper,
    modelId: 'claude:sonnet',
    title: '#10003',
    taskMeta: { workerLabel: '子助理 2', cliName: 'Claude Code', orderIds: ['10003'], status: 'waiting' },
  });
  assert.notEqual(task1.id, shipper.id);
  assert.notEqual(task1.id, task2.id);
  assert.equal(task1.taskParentId, shipper.id);
  assert.equal(sessionBinding(task1).taskParentId, shipper.id);
  assert.equal(sessionBinding(task1).taskMeta?.cliName, 'Codex');
  // 再次请求主发货员仍返回主发货员，不会被任务子智能体覆盖
  assert.equal(store.createSession({shop, shopRole:'shipper'}).id, shipper.id);
  // 删除一个任务子智能体不会把主发货员标记为已移除
  store.removeRole(task1.id);
  const reopened = openStore(dir);
  assert.equal(reopened.sessions.has(task1.id), false);
  assert.equal(reopened.sessions.has(task2.id), true);
  assert.equal(reopened.sessions.has(shipper.id), true);
  assert.equal(reopened.createSession({shop, shopRole:'shipper'}).id, shipper.id);
});
