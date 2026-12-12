import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const taskKinds = ['general','art-analysis','art-design'];
export const isArtTask = task => task?.taskKind === 'art-analysis' || task?.taskKind === 'art-design';

// Each selected shop gets its own receipt, even if a different shop is missing its artist.
export async function runArtTask(task, scope, shops, dispatch) {
  if (!isArtTask(task)) throw Error('请指定美术任务类型');
  const results = await Promise.all(scope.map(async envId=>{
    const shop = shops.find(s=>s.envId===envId);
    const label = shop?.displayName || shop?.name || envId;
    try {
      if (!shop) throw Error('找不到对应店铺');
      const receipt = await dispatch({managerId:task.managerId,shop,shopRole:'meishu',text:task.prompt,waitForReceipt:true},
        new AbortController().signal,task);
      if (!receipt.ok) throw Error(receipt.error || '美术任务未完成');
      return {ok:true,text:label+' 已完成'};
    } catch (error) { return {ok:false,text:label+' '+error.message}; }
  }));
  const summary = results.map(r=>r.text).join('，');
  if (results.some(r=>!r.ok)) throw Error(summary);
  return summary;
}

export const manageAutomationTool = {
  name:'manage_automation', description:'管理当前管家的定时任务。修改、启停、删除时先按名称 list 找到 id。',
  inputSchema:{type:'object',required:['action'],additionalProperties:false,properties:{
    action:{type:'string',enum:['create','update','delete','list','enable','disable']}, id:{type:'string'},
    title:{type:'string'}, prompt:{type:'string'}, enabled:{type:'boolean'},
    taskKind:{type:'string',enum:taskKinds,description:'管家常规任务 general，美术趋势分析 art-analysis，美术新设计草稿 art-design'},
    schedule:{type:'object',required:['kind'],properties:{
      kind:{type:'string',enum:['once','daily','weekly','interval'],description:'只执行一次用 once，只有明确要求重复才使用其他类型'},
      at:{type:'string',description:'once 指定本地时间 YYYY-MM-DDTHH:mm，与 delayMinutes 二选一'},
      delayMinutes:{type:'number',exclusiveMinimum:0,description:'once 从现在起延迟的分钟数，例如一分钟后填 1'},
      time:{type:'string',description:'本地时间 HH:MM'},days:{type:'array',items:{type:'integer',minimum:1,maximum:7},description:'1 为周一，7 为周日'},everyHours:{type:'number'}}},
    scope:{type:'object',required:['shops'],properties:{shops:{oneOf:[{const:'all'},{type:'array',items:{type:'string'}}],description:'all 表示本管家的全部店，也可指定本管家店铺的 envId 数组'}}}
  }}
};

export function nextRunAt(schedule, after) {
  const {kind,time,days,everyHours} = schedule || {};
  if (kind === 'once') {
    const {at,delayMinutes} = schedule;
    if ((at === undefined) === (delayMinutes === undefined)) throw Error('一次性任务请指定执行日期时间或延迟分钟数');
    let target;
    if (at !== undefined) {
      const parts = typeof at === 'string' && /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)(?::(\d\d))?$/.exec(at);
      if (!parts) throw Error('请填写本地日期和时间 YYYY-MM-DDTHH:mm');
      const [,year,month,day,hour,minute,second] = parts.map(Number);
      const date = new Date(year,month-1,day,hour,minute,second || 0);
      if (date.getFullYear()!==year || date.getMonth()!==month-1 || date.getDate()!==day ||
          date.getHours()!==hour || date.getMinutes()!==minute || date.getSeconds()!==(second || 0)) throw Error('本地日期或时间无效');
      target = +date;
    } else {
      if (typeof delayMinutes !== 'number') throw Error('请输入有效的延迟分钟数');
      target = after + Math.round(delayMinutes * 60000);
    }
    if (!Number.isFinite(new Date(target).getTime()) || target <= after) throw Error('一次性任务必须指定未来的执行时间');
    return target;
  }
  if (kind === 'interval') {
    const ms = everyHours * 3600000;
    if (typeof everyHours !== 'number' || !Number.isSafeInteger(ms) || ms < 1 || !Number.isFinite(new Date(after + ms).getTime())) throw Error('请输入有效的间隔小时数');
    return after + ms;
  }
  if (!['daily','weekly'].includes(kind) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw Error('请输入有效的本地时间 HH:MM');
  if (kind === 'weekly' && (!Array.isArray(days) || !days.length || days.some(d=>!Number.isInteger(d) || d<1 || d>7))) throw Error('请选择星期一至星期日');
  const [hour,minute] = time.split(':').map(Number);
  const start = new Date(after);
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(start.getFullYear(),start.getMonth(),start.getDate()+offset,hour,minute);
    if (+date > after && (kind === 'daily' || days.includes(date.getDay() || 7))) return +date;
  }
  throw Error('无法计算下次运行时间');
}

export function automationStore(dir,{getManager,run,changed = ()=>{},busy = ()=>false,now = Date.now}) {
  const file = path.join(dir,'automations.json');
  let rows = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : [];
  const active = new Set();
  function save(next,managerId) {
    const tmp = `${file}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600}); fs.renameSync(tmp,file); }
    finally { fs.rmSync(tmp,{force:true}); }
    rows = next;
    if (managerId) changed(managerId);
  }
  function manager(id) {
    const m = getManager(id);
    if (m?.role !== 'manager') throw Error('请选择有效的管家');
    return m;
  }
  function shopsFor(managerId,scope) {
    const owned = manager(managerId).managedShops;
    if (scope?.shops === 'all') return [...owned];
    if (!Array.isArray(scope?.shops) || !scope.shops.length || scope.shops.some(id=>!owned.includes(id))) throw Error('自动化范围只能包含当前管家负责的店铺');
    return [...new Set(scope.shops)];
  }
  function find(id,managerId) {
    const row = rows.find(r=>r.id === id && (managerId === undefined || r.managerId === managerId));
    if (!row) throw Error('未找到此自动化');
    return row;
  }
  function replace(row) { save(rows.map(r=>r.id === row.id ? row : r),row.managerId); return structuredClone(row); }
  function resumeAt(row) {
    if (row.schedule.kind !== 'once') return nextRunAt(row.schedule,now());
    if (row.lastRunAt != null || !(row.scheduledAt > now())) throw Error('请重新设置未来的执行时间');
    return row.scheduledAt;
  }
  function manage(managerId,args) {
    manager(managerId);
    const {action,id} = args;
    if (action === 'list') return structuredClone(rows.filter(r=>r.managerId === managerId));
    const create = action === 'create';
    const old = create ? {id:randomUUID(),managerId,enabled:true,lastRunAt:null,lastResult:null} : find(id,managerId);
    if (action === 'delete') { save(rows.filter(r=>r.id !== id),managerId); return {id}; }
    if (action === 'enable' || action === 'disable') {
      const enabled = action === 'enable';
      if (enabled === old.enabled) return structuredClone(old);
      if (enabled) shopsFor(managerId,old.scope);
      return replace({...old,enabled,nextRunAt:enabled ? resumeAt(old) : null});
    }
    if (!create && action !== 'update') throw Error('无效的自动化操作');
    const row = {...old};
    for (const k of ['title','prompt','scope','schedule','enabled','taskKind']) if (Object.hasOwn(args,k)) row[k] = structuredClone(args[k]);
    if (row.taskKind !== undefined && !taskKinds.includes(row.taskKind)) throw Error('请选择有效的任务类型');
    for (const k of ['title','prompt']) {
      if (typeof row[k] !== 'string' || !row[k].trim() || row[k].length > (k === 'title' ? 120 : 64000)) throw Error('请填写有效的任务名称和内容');
      row[k] = row[k].trim();
    }
    if (typeof row.enabled !== 'boolean') throw Error('无效的启用状态');
    shopsFor(managerId,row.scope);
    if (create || Object.hasOwn(args,'schedule')) {
      const next = nextRunAt(row.schedule,now());
      if (row.schedule.kind === 'once') {
        row.scheduledAt = next;
        row.lastRunAt = row.lastResult = null;
        if (!Object.hasOwn(args,'enabled')) row.enabled = true;
      } else delete row.scheduledAt;
      row.nextRunAt = row.enabled ? next : null;
    } else if (row.enabled !== old.enabled) {
      row.nextRunAt = row.enabled ? resumeAt(row) : null;
    }
    if (!create) return replace(row);
    save([...rows,row],managerId); return structuredClone(row);
  }
  async function runNow(id) {
    const row = find(id);
    if (active.has(id) || busy(row.managerId)) throw Error('该管家已有任务在执行');
    const once = row.schedule.kind === 'once';
    if (once && row.lastRunAt != null) throw Error('一次性任务已经执行过，请重新设置时间');
    active.add(id);
    try {
      const at = now();
      // Claim the single run on disk before starting any shop work.
      replace({...row,lastRunAt:at,lastResult:null,enabled:!once && row.enabled,
        nextRunAt:!once && row.enabled ? nextRunAt(row.schedule,at) : null});
      let result;
      try {
        const shops = shopsFor(row.managerId,row.scope);
        if (!shops.length) throw Error('该管家尚未分配店铺');
        result = {ok:true,summary:await run(structuredClone(row),shops)};
      } catch (e) { result = {ok:false,summary:e.message}; }
      const current = rows.find(r=>r.id === id);
      if (current && current.lastRunAt === at) {
        const next = current.enabled && current.schedule.kind !== 'once' && current.nextRunAt <= now() ? nextRunAt(current.schedule,now()) : current.nextRunAt;
        replace({...current,nextRunAt:next,lastResult:result});
      }
      return result;
    } finally { active.delete(id); }
  }
  function tick() {
    return Promise.all(rows.filter(r=>r.enabled && r.nextRunAt <= now() && !active.has(r.id) && !busy(r.managerId)).map(r=>{
      // Multiple rows can become due in the same tick. Recheck after the previous one starts.
      if (!busy(r.managerId)) return runNow(r.id);
    }));
  }
  const restored = rows.flatMap(r=>{
    if (getManager(r.managerId)?.role !== 'manager') return [];
    if (r.schedule.kind === 'once') {
      if (r.lastRunAt != null && !r.lastResult) return [{...r,enabled:false,nextRunAt:null,lastResult:{ok:false,summary:'上次运行中断，请核对进度，未自动重试'}}];
      if (r.enabled && r.nextRunAt <= now()) return [{...r,enabled:false,nextRunAt:null,lastResult:{ok:false,summary:'已错过执行时间，未执行，可手动运行'}}];
      return [r];
    }
    return [r.enabled && r.nextRunAt <= now() ? {...r,nextRunAt:nextRunAt(r.schedule,now())} : r];
  });
  if (restored.length !== rows.length || restored.some((r,i)=>r !== rows[i])) save(restored);
  return {manage,runNow,tick,owner:id=>find(id).managerId,
    removeManager(id) { if (rows.some(r=>r.managerId === id)) save(rows.filter(r=>r.managerId !== id),id); }};
}
