import { randomUUID } from 'node:crypto';
import { findCachedShop } from '../shops/cache.mjs';
import { resolveShopRole, roleCatalog } from './shop-roles.mjs';
import { isArtTask } from './automations.mjs';
import { stopOrderFlow } from '../tools/order-stop.mjs';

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
  name:'getShopMembers', description:'只读查询所辖成员和所有任务子会话的实时进度、订单号、待确认步骤、错误及最近结果。省略 shop 时查询本管家全部店铺，查询进度无需再次派单。',
  inputSchema:{type:'object',additionalProperties:false,properties:{shop:shopTarget}},
};
export const stopMemberTool = {
  name:'stopShopMember', description:'仅当用户明确要求停止时调用。结束所辖成员运行、排队及等待用户处理的订单流程，包含其子任务。指定 sessionId 则仅停止该会话。保留记录，不确认订单，不撤销已执行的操作。',
  inputSchema:{type:'object',required:['shop','shopRole'],additionalProperties:false,properties:{
    shop:shopTarget,shopRole:roleTarget,
    sessionId:{type:'string',description:'只停止一个任务时填 getShopMembers 返回的 tasks[].sessionId 或成员自身的 childId。'},
  }},
};
export const shopControlTools = [dispatchTool,dispatchBatchTool,membersTool,stopMemberTool];

export const setShopsTool = {
  name:'setShops', description:'用户要求修改本管家负责的店铺时，提交修改后的完整环境 ID 列表。增加店铺时保留原有店铺。',
  inputSchema:{type:'object', required:['managedShops'], additionalProperties:false, properties:{
    managedShops:{type:'array', items:{type:'string'}}
  }}
};

export function shopDispatcher({ store, runChild, emit, itemsChanged = ()=>{}, shopInfo = ()=>null,
  isRunning = ()=>false, hasWaves = ()=>false, interrupt = ()=>{}, hasReviewCard = ()=>false, closeReviews = ()=>{} }) {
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
  function owns(manager, session) {
    if (!session?.shop || session.parentId !== manager.id || !manager.managedShops.includes(session.shop.envId)) return false;
    if (!session.taskParentId) return true;
    const parent = store.sessions.get(session.taskParentId);
    return !!parent && !parent.taskParentId && parent.parentId === manager.id &&
      parent.shop?.envId === session.shop.envId && parent.shopRole === session.shopRole;
  }
  function assertTarget(managerId, id) {
    if (!owns(getManager(managerId),store.sessions.get(id))) throw Error('该任务已移除或不属于当前管家，请刷新任务列表');
  }
  function taskState(s) {
    const meta = s.taskMeta;
    const flow = s.orderAction;
    const currentOrders = flow?.stoppedAt || (!s.taskParentId && flow?.stage==='done' && !needsMaterial(flow)) ? [] : flow?.orders || (flow?.orderId ? [flow] : []);
    const orders = currentOrders.map(({orderId,status,stage,error})=>({
      orderId,status,stage,...(error && {error:String(error).slice(0,300)}),
    }));
    const state = (status,statusText)=>({status,statusText,orders});
    if (permissions.has(s.id)) return state('waiting','等待授权');
    if (isRunning(s.id)) return state('running','工作中');
    if (hasReviewCard(s.id)) return state('waiting','待确认审核');
    if (forSession(s.id).some(task=>task.item.status==='queued')) return state('queued','排队中');
    if (flow?.stoppedAt || s.lastTurn?.error==='已停止' && !waitingForUser(s)) return state('done','已停止');
    if (currentOrders.some(o=>o.status==='canva-retry' && o.canvaVerification)) return state('waiting','Canva 待验证');
    if (needsMaterial(flow)) return state('waiting',orders.some(o=>o.status==='canva-retry')?'素材加载待重试':'待补素材');
    if (orders.some(o=>o.status==='shipment-check')) return state('waiting','待补齐核对');
    if (meta?.status === 'queued') return state('queued',meta.statusText || '排队中');
    if (meta?.status === 'failed') return state('failed',meta.statusText || '失败');
    if (meta?.status === 'waiting') return state('waiting',meta.statusText || '待确认');
    if (s.shopRole==='kefu' && s.roleUnread > 0) return state('waiting',s.roleUnread+' 条待核对');
    if (waitingForUser(s)) {
      const stage = orders.find(o=>['ready','saved','inscription','artwork-process','listing-retry','review-card'].includes(o.status))?.status;
      const text = {ready:'待保存 JPG',saved:'待确认发货',inscription:'刻字待确认','artwork-process':'工艺待确认','listing-retry':'等待重试','review-card':'待确认审核'};
      return state('waiting',flow?.action === 'audit' ? '待确认审核' : text[stage] || '待处理');
    }
    if (s.lastTurn?.error) return state('failed','失败');
    if (meta?.status === 'running') return state('failed','运行中断');
    return s.taskParentId ? state('done',meta?.statusText || '已完成') : state('idle','空闲');
  }
  function taskInfo(s) {
    const {status,statusText,orders} = taskState(s);
    return {sessionId:s.id,title:s.title,status,statusText,orders,orderIds:s.taskMeta?.orderIds || orders.map(o=>o.orderId),
      workerLabel:s.taskMeta?.workerLabel,updatedAt:s.taskMeta?.updatedAt || s.lastTurn?.updatedAt || s.createdAt,
      ...(s.lastTurn && {lastResult:{summary:String(s.lastTurn.summary || '').slice(-600),error:s.lastTurn.error}})};
  }
  function needsMaterial(flow) {
    return !flow?.stoppedAt && flow?.orders?.some(o=>['missing-material','canva-retry'].includes(o.status));
  }
  function waitingForUser(child) {
    return (child.orderAction && child.orderAction.stage !== 'done') || needsMaterial(child.orderAction) || hasReviewCard(child.id) ||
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
      if (!isRunning(task.childId)) permissions.delete(task.childId);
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
    if (isArtTask(automation) && (role.id!=='meishu' || readOnly || automation.managerId!==managerId)) throw Error('美术定时任务仅限本管家的美术成员');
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
      // A later timer must not redraw a sample, restart a stopped task or replace an approval.
      const reused = new Map();
      function unassignedOrders(ids) {
        const remaining = new Set(ids);
        for (const s of store.sessions.values()) {
          if (s.taskParentId !== child.id || !owns(manager,s) || s.orderAction?.action !== 'ship') continue;
          if (s.orderAction.stoppedAt) continue;
          if (!isRunning(s.id) && s.orderAction.stage === 'done' && s.taskMeta?.status !== 'waiting' && !needsMaterial(s.orderAction)) continue;
          const matches = (s.orderAction.orders || []).filter(o => remaining.delete(o.orderId)).map(o => o.orderId);
          if (matches.length) reused.set(s.id,matches);
        }
        return [...remaining];
      }
      try {
        taskSignal.throwIfAborted();
        if (child.orderAction && child.orderAction.stage !== 'done') throw Error('该店订单流程正在等待用户处理。可在管家「店铺任务」继续原任务。用户明确要求停止旧任务时，先用 stopShopMember 结束原流程再派单。');
        const queryOnly = readOnly === true || Boolean(automation && !prepareAction && !isArtTask(automation));
        summary = await runChild(child.id, text, taskSignal, queryOnly, {prepareAction,orderIds,taskId,automation,displayName:item.shop.displayName,
          ...(prepareAction === 'ship' && {unassignedOrders})});
        taskSignal.throwIfAborted();
      } catch (err) { error = taskSignal.aborted ? '已停止' : err.message; }
      const tasks = [...store.sessions.values()].filter(s=>s.taskParentId===child.id && owns(manager,s) &&
        (s.taskMeta?.dispatchId===taskId || reused.has(s.id))).map(s=>{
        const info=taskInfo(s), selected=reused.get(s.id);
        if (!selected) return info;
        return {...info,reused:true,orderIds:selected,orders:info.orders.filter(o=>selected.includes(o.orderId))};
      });
      if (tasks.length && !error) {
        const prior = tasks.filter(t=>t.reused).length;
        const assigned = tasks.length - prior;
        const failed = tasks.filter(t=>!t.reused && t.status==='failed').length;
        summary = [assigned && `已分配 ${assigned} 个任务`,prior && `沿用 ${prior} 个原任务`,
          `共 ${tasks.reduce((n,t)=>n+t.orderIds.length,0)} 单`,failed && `${failed} 个任务失败`].filter(Boolean).join('，') +
          '。进度及确认卡可在管家「店铺任务」中查看。';
        if (failed && failed === assigned) error = summary;
      }
      const waiting = tasks.some(t=>t.status==='waiting') || (child.orderAction?.taskId === taskId && child.orderAction.stage !== 'done');
      const receipt = { taskId, childId:child.id, shop:child.shop, shopRole:role.id, roleName:role.name, ok:error === null, summary, error,
        ...(tasks.length && {tasks}),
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
    const subTasks = [...store.sessions.values()].filter(s=>s.taskParentId && owns(manager,s) && (!envId || s.shop.envId===envId));
    return children(manager).filter(child=>envId === undefined || child.shop.envId === envId).map(child=>{
      const tasks = managerTasks.filter(task=>task.childId === child.id);
      const running = isRunning(child.id) || tasks.some(task=>task.item.status === 'running');
      const nested = subTasks.filter(s=>s.taskParentId===child.id).map(taskInfo);
      const status = permissions.has(child.id) || nested.some(t=>t.status==='waiting') ? 'needs-user' :
        running || nested.some(t=>t.status==='running') ? 'running' : waitingForUser(child) ? 'needs-user' :
        tasks.length || nested.some(t=>t.status==='queued') ? 'queued' : 'idle';
      const {id:shopRole,name:roleName} = resolveShopRole(child.shopRole);
      const receipt = manager.history.findLast(m=>m.shopReceipt?.childId === child.id);
      const latest = receipt?.shopReceipt;
      const childResult = lastChildResult(child,running);
      const lastResult = childResult && (!receipt || childResult.updatedAt > receipt.ts) ? childResult : latest && {
        summary:latest.summary, error:latest.error, updatedAt:latest.item?.updatedAt ?? receipt.ts,
      };
      return { childId:child.id, shop:boundShopIdentity(child.shop,shopInfo(child.shop.envId)?.displayName), shopRole, roleName, status,
        orders:taskState(child).orders, tasks:nested, ...(lastResult && {lastResult}) };
    });
  }
  function canStop(s) {
    return isRunning(s.id) || forSession(s.id).length > 0 || hasReviewCard(s.id) ||
      !!(s.orderAction && !s.orderAction.stoppedAt && (s.orderAction.stage !== 'done' || needsMaterial(s.orderAction) || s.taskMeta?.status === 'waiting')) ||
      (s.shopRole === 'shipper' && ['queued','running'].includes(s.taskMeta?.status));
  }
  function stopMember(managerId, shop, shopRole, sessionId) {
    const manager = getManager(managerId);
    if (typeof shopRole !== 'string') throw Error('请指定店铺成员角色');
    const role = resolveShopRole(shopRole);
    const child = findChild(manager,ownedShop(manager,shop),role);
    if (!child) throw Error(`该店铺未添加${role.name}`);
    const family = [child,...[...store.sessions.values()].filter(s=>s.taskParentId===child.id && owns(manager,s))];
    const targets = sessionId === undefined ? family : family.filter(s=>s.id===sessionId);
    if (!targets.length) throw Error('该任务不属于指定店铺成员，请刷新任务列表');
    const group = sessionId === undefined && hasWaves(child.id);
    const selected = targets.filter(s=>canStop(s) || (s===child && group));
    return stopSelected(manager,selected,group).then(stoppedTasks=>({
      ok:true,stopped:stoppedTasks.length>0,childId:child.id,shopRole:role.id,roleName:role.name,stoppedTasks,
    }));
  }
  async function stopSelected(manager,selected,group) {
    // Signal the entire selection before awaiting any worker, including not-yet-started waves.
    const stops = selected.map(s=>{
      for (const task of forSession(s.id)) task.controller.abort();
      if (s.taskMeta?.status==='queued' && s.orderAction) s.orderAction.stoppedAt=Date.now();
      return interrupt(s.id,group && !s.taskParentId);
    });
    await Promise.all(stops);
    const stoppedTasks=[];
    for (const s of selected) {
      if (store.sessions.get(s.id)!==s || !owns(manager,s)) continue;
      if (hasReviewCard(s.id)) await closeReviews(s.id);
      const flow=s.orderAction, now=Date.now();
      const closing=flow && (flow.stage!=='done' || needsMaterial(flow) || s.taskMeta?.status==='waiting');
      const orderIds=closing ? (flow.orders || [flow]).map(o=>o.orderId).filter(Boolean) : [];
      if (closing) stopOrderFlow(flow,now);
      if (s.taskParentId && s.shopRole==='shipper') {
        s.taskMeta={...s.taskMeta,status:'done',statusText:'已停止',updatedAt:now};
      }
      const text = orderIds.length ? `管家已停止本批次操作（${orderIds.map(id=>'#'+id).join('、')}）。已完成的操作和文件保留。` : '管家已停止当前任务。';
      const message={id:randomUUID(),role:'assistant',text,ts:now};
      s.history.push(message);
      s.lastTurn={summary:text,error:closing ? null : '已停止',updatedAt:now};
      store.save(s);
      finishChildTurn(s);
      stoppedTasks.push({sessionId:s.id,orderIds});
      emit(s.id,{type:'managed-stop',message});
    }
    if (stoppedTasks.length) {
      itemsChanged(manager.id);
      emit(null,{type:'sessions-changed'});
    }
    return stoppedTasks;
  }
  function items(managerId) {
    const manager = getManager(managerId);
    const rows = forSession(managerId).map(task=>task.item);
    const dispatched = new Set();
    const addressed = new Set(rows.map(r=>r.childId));
    for (const s of store.sessions.values()) {
      if (!s.taskParentId || !owns(manager,s)) continue;
      if (s.taskMeta?.dispatchId) dispatched.add(s.taskMeta.dispatchId);
      const info = taskInfo(s);
      const role = resolveShopRole(s.shopRole);
      rows.push({id:s.id,childId:s.id,roleName:role.name,shop:s.shop,title:info.orderIds.map(id=>'#'+id).join('、') || s.title,
        status:info.status==='waiting'?'needs-user':info.status,statusText:info.statusText,updatedAt:info.updatedAt,
        ...(s.taskMeta?.automationId && {source:'automation',automationId:s.taskMeta.automationId})});
    }
    for (let i = manager.history.length-1; i>=0; i--) {
      const {shopReceipt:r,ts} = manager.history[i];
      if (!r || pending.has(r.taskId) || dispatched.has(r.taskId) || !manager.managedShops.includes(r.shop?.envId)) continue;
      if (r.tasks?.length || r.summary?.startsWith?.('{"kind":"task-dispatch"')) continue;
      let item = r.item || {id:r.taskId,source:'chat',updatedAt:ts,shop:{...r.shop,displayName:r.shop.name},title:r.error || r.summary,status:r.ok ? 'done' : 'failed'};
      if (item.status === 'needs-user') {
        const flow = store.sessions.get(r.childId)?.orderAction;
        if (flow?.taskId !== item.id || flow.stage === 'done') item = {...item,status:'done'};
      }
      rows.push(item);
      if (item.status==='needs-user') addressed.add(item.childId);
    }
    for (const child of children(manager)) {
      if (addressed.has(child.id)) continue;
      const info=taskInfo(child);
      if (!['waiting','running','queued'].includes(info.status)) continue;
      rows.push({id:child.id,childId:child.id,roleName:resolveShopRole(child.shopRole).name,shop:child.shop,
        title:info.orderIds.map(id=>'#'+id).join('、') || child.title,status:info.status==='waiting'?'needs-user':info.status,
        statusText:info.statusText,updatedAt:info.updatedAt});
    }
    let finished = 0;
    return rows.sort((a,b)=>b.updatedAt-a.updatedAt).filter(row=>!['done','failed'].includes(row.status) || finished++ < 20);
  }
  function finishChildTurn(child) {
    const manager = store.sessions.get(child.parentId);
    if (manager) itemsChanged(manager.id);
    if (child.taskParentId) return;
    const flow = child.orderAction;
    if (!manager || !flow?.taskId) return;
    const receipt = manager.history.findLast(m=>m.shopReceipt?.taskId === flow.taskId)?.shopReceipt;
    if (receipt?.item?.status !== 'needs-user') return;
    if (flow.stoppedAt) {
      receipt.item.status='done';
      receipt.item.statusText='已停止';
    } else if (flow.stage === 'done') receipt.item.status = flow.orders?.some(o=>o.status==='failed') ? 'failed' : 'done';
    receipt.item.updatedAt = Date.now();
    store.save(manager);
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
  return { dispatch, items, members, taskState, assertTarget, stopMember, canStop, finishChildTurn, permissionState,
    needsPermission:id=>permissions.has(id), busy: id => forSession(id).length > 0,
    shopBusy: envId => [...pending.values()].some(task => task.item.shop.envId === envId),
    stop(id) { for (const p of forSession(id)) p.controller.abort(); } };
}
