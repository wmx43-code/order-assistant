import { randomUUID } from 'node:crypto';
import { findCachedShop } from '../shops/cache.mjs';
import { resolveShopRole, roleCatalog } from './shop-roles.mjs';

export const shopAliasInstruction = 'displayName 是带编号的店小秘显示名，name 是 Etsy 店名，envId 是 AdsPower 环境 ID。三者指向同一家店。用户使用任一完整名称或环境 ID 时都按本店处理，向用户回复时优先使用显示名。';

export function boundShopIdentity(shop, displayName) {
  if (!shop) return null;
  if (!displayName) {
    const cached = findCachedShop({envId:shop.envId}).shop;
    if (cached?.shopName?.toLowerCase() === shop.name.toLowerCase()) displayName = cached.displayName;
  }
  return {...shop, displayName:displayName || shop.displayName || shop.name};
}

export function matchesShopName(shop, name) {
  if (typeof name !== 'string' || !name) return false;
  return name === shop.envId || [shop.name, shop.displayName].some(alias =>
    typeof alias === 'string' && alias.toLowerCase() === name.toLowerCase());
}

const shopTarget = { type:'object', additionalProperties:false, required:['name','envId'], properties:{
  name:{type:'string',description:'店铺目录中的 Etsy 店名或店小秘显示名'},
  envId:{type:'string',description:'同一条目录记录的环境 ID'},
} };
const roleTarget = { type:'string', enum:roleCatalog().map(role=>role.id), description:'要指派或控制的店铺成员角色' };
const waitForReceipt = { type:'boolean', description:'默认等待成员回执。只有用户要求后台执行时才传 false，最终回执仍会出现在管家会话。' };
const taskSchema = { type:'object', required:['shop','text'], additionalProperties:false, properties:{
  shop:shopTarget,
  shopRole:{...roleTarget,description:'店铺成员角色。省略时使用发货员。'},
  text:{type:'string',description:'给指定成员的完整任务说明'},
  readOnly:{type:'boolean',description:'纯查询时可传 true。需要准备确认卡、生成图片或写工作区文件时省略。'},
  prepareAction:{type:'string',enum:['audit','ship'],description:'仅发货员：准备审核或制作样品，到用户确认步骤即停。'},
  orderIds:{type:'array',items:{type:'string'},description:'prepareAction 的本店订单号。省略时读取本店相应待办订单。'},
} };
export const dispatchTool = {
  name:'runShopTask', description:'向下属店铺的指定成员派发任务并等待回执。向用户称呼店铺时优先使用 displayName。',
  inputSchema:{...taskSchema,properties:{...taskSchema.properties,waitForReceipt,managerId:{type:'string',description:'当前管家会话 ID，可省略'}}},
};
export const dispatchBatchTool = {
  name:'runShopTasks', description:'在一次调用中并行派发多个下属店铺或角色的任务。按输入顺序分别返回回执。同一成员和订单准备任务按序处理。',
  inputSchema:{type:'object',required:['tasks'],additionalProperties:false,properties:{
    tasks:{type:'array',items:{...taskSchema,required:['shop','shopRole','text']},minItems:1,maxItems:20},waitForReceipt,
  }},
};
export const membersTool = {
  name:'getShopMembers', description:'查看下属店铺已添加成员的空闲、排队、进行中或等待用户确认状态，以及各成员最近的结果。省略 shop 时查看全部下属店铺。',
  inputSchema:{type:'object',additionalProperties:false,properties:{shop:shopTarget}},
};
export const stopMemberTool = {
  name:'stopShopMember', description:'打断指定下属成员进行中或排队的对话任务。仅当用户要求打断时调用。只取消任务及其仍在等待的工具调用。',
  inputSchema:{type:'object',required:['shop','shopRole'],additionalProperties:false,properties:{shop:shopTarget,shopRole:roleTarget}},
};
export const shopControlTools = [dispatchTool,dispatchBatchTool,membersTool,stopMemberTool];

export const setShopsTool = {
  name:'setShops', description:'用户要求修改本管家负责的店铺时，提交修改后的完整环境 ID 列表。增加店铺时保留原有店铺。',
  inputSchema:{type:'object', required:['managedShops'], additionalProperties:false, properties:{
    managedShops:{type:'array', items:{type:'string'}}
  }}
};

export function shopDispatcher({ store, runChild, emit, itemsChanged = ()=>{}, shopInfo = ()=>null,
  isRunning = ()=>false, interrupt = ()=>{}, hasReviewCard = ()=>false }) {
  const queue = [], active = new Set(), pending = new Map(), permissions = new Map();
  const forSession = id => [...pending.values()].filter(p => id === undefined || p.managerId === id || p.childId === id);
  const children = manager => [...store.sessions.values()].filter(s => s.shop && !s.taskParentId && s.parentId === manager.id && manager.managedShops.includes(s.shop.envId));
  function getManager(id) {
    const manager = store.get(id);
    if (manager.role !== 'manager') throw Error('请选择管家会话');
    return manager;
  }
  function ownedShop(manager, shop) {
    if (typeof shop?.envId !== 'string' || !shop.envId.trim() || typeof shop.name !== 'string' || !shop.name.trim()) throw Error('请指定店铺名称及环境');
    shop = {envId:shop.envId.trim(),name:shop.name.trim()};
    if (!manager.managedShops.includes(shop.envId)) {
      const owner = [...store.sessions.values()].find(s => s.role === 'manager' && s.managedShops.includes(shop.envId));
      const label = shopInfo(shop.envId)?.displayName || shop.name;
      throw Error(owner ? `「${label}」归「${owner.title}」管理` : `「${label}」尚未分配给管家`);
    }
    const catalogEntry = shopInfo(shop.envId);
    const knownName = catalogEntry?.name || children(manager).find(child => child.shop.envId === shop.envId)?.shop.name;
    if (knownName && !matchesShopName({...shop,name:knownName,displayName:catalogEntry?.displayName},shop.name)) throw Error('店铺名称与已导入环境或绑定店铺不符');
    return {envId:shop.envId,name:knownName || shop.name};
  }
  function findChild(manager, shop, role) {
    return children(manager).find(child=>child.shop.envId === shop.envId && child.shopRole === role.id);
  }
  function waitingForUser(child) {
    return (child.orderAction && child.orderAction.stage !== 'done') || hasReviewCard(child.id) ||
      resolveShopRole(child.shopRole).awaitingUser?.(child);
  }
  function lastChildResult(child, running) {
    if (child.lastTurn) return child.lastTurn;
    // Older sessions lack a saved turn result. Skip the current turn's progress messages.
    const end = running ? child.history.findLastIndex(message=>message.role === 'user') : child.history.length;
    for (let i = end-1; i>=0; i--) {
      const message = child.history[i];
      if (message.role === 'assistant' && message.text?.trim()) return {summary:message.text,error:null,updatedAt:message.ts ?? child.createdAt ?? 0};
    }
  }
  function execute(task) {
    task.signal.removeEventListener('abort',task.cancelQueued);
    task.item.status = 'running'; task.item.updatedAt = Date.now(); itemsChanged(task.managerId);
    task.run().finally(() => {
      active.delete(task);
      pending.delete(task.id);
      itemsChanged(task.managerId);
      pump();
    }).then(task.resolve, task.reject);
  }
  function pump() {
    while (queue.length && active.size < 2) {
      const running = [...active];
      if (running.some(task=>task.exclusive)) return;
      const barrier = queue.findIndex(task=>task.exclusive);
      const candidates = barrier > 0 ? queue.slice(0,barrier) : queue;
      const index = barrier === 0 ? (active.size ? -1 : 0) : candidates.findIndex(next=>!running.some(task=>task.childId === next.childId));
      if (index < 0) return;
      const [next] = queue.splice(index,1);
      active.add(next);
      execute(next);
    }
  }
  function dispatch({ managerId, shop, shopRole, text, readOnly = false, prepareAction, orderIds, waitForReceipt = true } = {}, signal, automation) {
    const manager = getManager(managerId);
    if (typeof text !== 'string' || !text.trim() || text.length > 64000) throw Error('请输入 1 到 64000 字的任务说明');
    signal?.throwIfAborted();
    if (typeof waitForReceipt !== 'boolean' || (!waitForReceipt && automation)) throw Error('无效的回执等待设置');
    if (readOnly && prepareAction) throw Error('只读派单不能启动订单操作');
    if (prepareAction !== undefined && !['audit','ship'].includes(prepareAction)) throw Error('无效的订单准备操作');
    if (orderIds !== undefined && (!prepareAction || !Array.isArray(orderIds) || !orderIds.length || orderIds.some(id=>typeof id !== 'string' || !/^\d{5,30}$/.test(id)))) throw Error('请指定有效的本店订单号');
    const role = resolveShopRole(shopRole);
    if (prepareAction && role.id !== 'shipper') throw Error('订单准备任务只能交给发货员');
    shop = ownedShop(manager,shop);
    let child = findChild(manager,shop,role);
    if (!child && role.id === 'shipper') child = store.createSession({role:'chat',parentId:managerId,shop,modelId:manager.modelId});
    if (!child) throw Error(`请先为该店铺添加${role.name}`);
    // 店铺子会话未单独选择档位时，沿用管家当前的思考程度。
    if (!child.effort && manager.effort && child.modelId === manager.modelId) { child.effort = manager.effort; store.save(child); }
    const taskId = randomUUID();
    const item = {id:taskId,childId:child.id,shopRole:role.id,roleName:role.name,shop:{...child.shop,displayName:shopInfo(shop.envId)?.displayName || child.shop.name},
      title:automation?.title || text,status:'queued',updatedAt:Date.now(),source:automation ? 'automation' : 'chat',...(automation && {automationId:automation.id})};
    const controller = new AbortController();
    const taskSignal = signal && waitForReceipt ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    async function run() {
      let summary = '', error = null;
      try {
        taskSignal.throwIfAborted();
        if (child.orderAction && child.orderAction.stage !== 'done') throw Error('该店订单流程正在等待用户处理，请先在子会话中完成确认');
        summary = await runChild(child.id, text, taskSignal, readOnly === true || Boolean(automation && !prepareAction), {prepareAction,orderIds,taskId,automation,displayName:item.shop.displayName});
        taskSignal.throwIfAborted();
      } catch (err) { error = taskSignal.aborted ? '已停止' : err.message; }
      const waiting = child.orderAction?.taskId === taskId && child.orderAction.stage !== 'done';
      const receipt = { taskId, childId:child.id, shop:child.shop, shopRole:role.id, roleName:role.name, ok:error === null, summary, error,
        item:{...item,updatedAt:Date.now(),status:error ? 'failed' : waiting ? 'needs-user' : 'done'} };
      const message = { id:randomUUID(), ts:Date.now(), role:'assistant', shopReceipt:receipt,
        text:`${item.shop.displayName} · ${role.name} · ${receipt.ok ? '回执' : '任务失败'}\n${error || summary}` };
      if (!store.sessions.has(managerId)) return receipt;
      manager.history.push(message);
      store.save(manager);
      emit(managerId, { type:'shop-receipt', message });
      return receipt;
    }
    const completion = new Promise((resolve,reject) => {
      const exclusive = Boolean(prepareAction) || (readOnly !== true && (shopRole === undefined || Boolean(automation)));
      const task = {id:taskId, managerId, item, childId:child.id, exclusive, controller, signal:taskSignal, run, resolve, reject};
      task.cancelQueued = () => {
        const index = queue.indexOf(task);
        if (index < 0) return;
        queue.splice(index,1);
        execute(task); // Persist the stopped receipt without waiting for another shop's permission card.
      };
      taskSignal.addEventListener('abort',task.cancelQueued,{once:true});
      queue.push(task);
      pending.set(taskId, task);
      itemsChanged(managerId);
      pump();
    });
    if (waitForReceipt) return completion;
    void completion.catch(error=>console.warn('保存店铺任务回执失败',error.message));
    return {ok:true,taskId,childId:child.id,shop:item.shop,shopRole:role.id,roleName:role.name,status:item.status};
  }
  function members(managerId, shop) {
    const manager = getManager(managerId);
    const envId = shop === undefined ? undefined : ownedShop(manager,shop).envId;
    const managerTasks = forSession(managerId);
    return children(manager).filter(child=>envId === undefined || child.shop.envId === envId).map(child=>{
      const tasks = managerTasks.filter(task=>task.childId === child.id);
      const running = isRunning(child.id) || tasks.some(task=>task.item.status === 'running');
      const status = permissions.has(child.id) ? 'needs-user' : running ? 'running' : waitingForUser(child) ? 'needs-user' : tasks.length ? 'queued' : 'idle';
      const {id:shopRole,name:roleName} = resolveShopRole(child.shopRole);
      const receipt = manager.history.findLast(m=>m.shopReceipt?.childId === child.id);
      const latest = receipt?.shopReceipt;
      const childResult = lastChildResult(child,running);
      const lastResult = childResult && (!receipt || childResult.updatedAt > receipt.ts) ? childResult : latest && {
        summary:latest.summary, error:latest.error, updatedAt:latest.item?.updatedAt ?? receipt.ts,
      };
      return { childId:child.id, shop:boundShopIdentity(child.shop,shopInfo(child.shop.envId)?.displayName), shopRole, roleName, status,
        ...(lastResult && {lastResult}) };
    });
  }
  function stopMember(managerId, shop, shopRole) {
    const manager = getManager(managerId);
    if (typeof shopRole !== 'string') throw Error('请指定店铺成员角色');
    const role = resolveShopRole(shopRole);
    const child = findChild(manager,ownedShop(manager,shop),role);
    if (!child) throw Error(`该店铺未添加${role.name}`);
    const tasks = forSession(child.id);
    const stopped = isRunning(child.id) || tasks.length > 0;
    for (const task of tasks) task.controller.abort();
    if (stopped) interrupt(child.id);
    return {ok:true,stopped,childId:child.id,shopRole:role.id,roleName:role.name};
  }
  function items(managerId) {
    const manager = getManager(managerId);
    const rows = forSession(managerId).map(task=>task.item);
    for (let i = manager.history.length-1; i>=0; i--) {
      const {shopReceipt:r,ts} = manager.history[i];
      if (!r || pending.has(r.taskId)) continue;
      let item = r.item || {id:r.taskId,source:'chat',updatedAt:ts,shop:{...r.shop,displayName:r.shop.name},title:r.error || r.summary,status:r.ok ? 'done' : 'failed'};
      if (item.status === 'needs-user') {
        const flow = store.sessions.get(r.childId)?.orderAction;
        if (flow?.taskId !== item.id || flow.stage === 'done') item = {...item,status:'done'};
      }
      rows.push(item);
    }
    let finished = 0;
    return rows.sort((a,b)=>b.updatedAt-a.updatedAt).filter(row=>!['done','failed'].includes(row.status) || finished++ < 20);
  }
  function finishChildTurn(child) {
    const manager = store.sessions.get(child.parentId);
    const flow = child.orderAction;
    if (!manager || !flow?.taskId) return;
    const receipt = manager.history.findLast(m=>m.shopReceipt?.taskId === flow.taskId)?.shopReceipt;
    if (receipt?.item?.status !== 'needs-user') return;
    if (flow.stage === 'done') receipt.item.status = flow.orders?.some(o=>o.status==='failed') ? 'failed' : 'done';
    receipt.item.updatedAt = Date.now();
    store.save(manager);
    itemsChanged(manager.id);
  }
  function permissionState(childId,waiting,requestId) {
    const requests = permissions.get(childId) || new Set();
    if (waiting) requests.add(requestId); else if (!requests.delete(requestId)) return;
    if (requests.size) permissions.set(childId,requests); else permissions.delete(childId);
    const task = [...active].find(t=>t.childId === childId);
    if (!task) return;
    task.item.status = requests.size ? 'needs-user' : 'running';
    task.item.updatedAt = Date.now(); itemsChanged(task.managerId);
  }
  return { dispatch, items, members, stopMember, finishChildTurn, permissionState, busy: id => forSession(id).length > 0,
    shopBusy: envId => [...pending.values()].some(task => task.item.shop.envId === envId),
    stop(id) { for (const p of forSession(id)) p.controller.abort(); } };
}
