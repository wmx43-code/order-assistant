import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { pathToFileURL } from 'node:url';
import { listCachedShops, readCache, writeCache } from '../shops/cache.mjs';
import { openStore } from './store.mjs';
import os from 'node:os';
import path from 'node:path';

// Load the production IPC handlers in Node. Only the window and the CLI turn are simulated.
test('管家派单 IPC', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'manager-ipc-'));
  const handlers = new Map();
  const frame = {url:'about:blank'};
  const cacheDir = path.join(dir, 'shop-cache');
  let browserCalls = 0;
  let onEvent = () => {}, managerScript, memberScript, moveOrders;
  let imageCrop = null, imageResize = null;
  let openDialog = async () => ({ canceled: true, filePaths: [] });
  const listeners = new Map();
  const sender = {mainFrame:frame, session:{webRequest:{onHeadersReceived() {}}}, on() {}, setWindowOpenHandler() {}, send(channel,e) {
    onEvent(e);
    listeners.get(channel)?.({},e);
  }};
  const gate = Promise.withResolvers();
  const ready = Promise.withResolvers();
  writeFileSync(path.join(dir,'settings.json'), JSON.stringify({workspaceDir:dir}));
  const cliDetection = {detectClis:async()=>[{id:'local',available:true,models:[{id:'test'}]}],noteCliFailure() {}};
  const mocks = {
    '../scripts/prepare-ui.mjs': { prepareUi: async () => {} },
    '../tools/warehouse-tools.mjs': { moveWarehouseOrders: options=>moveOrders(options) },
    electron:{
      net:{request(){ throw Error('IPC 测试不应访问更新网络'); }},
      app:{requestSingleInstanceLock:()=>true, whenReady:()=>Promise.resolve(), getPath:()=>dir, getVersion:()=>'1.0.0', on() {}},
      Menu:{buildFromTemplate:()=>({}), setApplicationMenu() {}},
      BrowserWindow:class {webContents=sender; once() {} isDestroyed() {return false;} loadFile(file) {frame.url=pathToFileURL(file).href; ready.resolve();}},
      ipcMain:{handle:(channel,handler)=>handlers.set(channel,handler)},
      dialog:{showOpenDialog:(...args)=>openDialog(...args)},
      nativeImage:{createFromBuffer:buffer=>({
        isEmpty:()=>false,
        getSize:()=>({width:1024,height:512}),
        crop(rect) { imageCrop = rect; return this; },
        resize(options) { imageResize = options; return this; },
        toPNG:()=>Buffer.from('avatar-png')
      })},
      shell:{}
    },
    '../shops/index.mjs':{
      listCachedShops,
      detect:async () => { browserCalls++; return {shops:[{readable:true, envId:'East', shopName:'EastShop'}]}; },
      importOrRefresh:async ({envId, dir}) => {
        browserCalls++;
        const {cache} = readCache({dir});
        cache.shops.East = {key:'East', envId, shopName:'EastShop', orders:[]};
        writeCache(cache, {dir});
        return {ok:true};
      }
    },
    './agent/cli-detect.mjs':cliDetection, './cli-detect.mjs':cliDetection,
    './cli.mjs':{
      async runCli({messages,event,tools,call,signal}) {
        if (tools.includes('runShopTask') || tools.includes('manage_automation')) return managerScript({messages,tools,call});
        const text = messages.at(-1).content;
        if (text.startsWith('成员测试：')) return memberScript({text,tools,call,event,signal});
        if (text === '写待审批文件') return call('pending-write','write_file',{path:'pending.md',content:'test'});
        if (text === '等待') { await gate.promise; return; }
        event({type:'text-delta',text:'正在查询'});
        event({type:'tool-call',callId:'c',name:'dxm_order_states',args:{}});
        if (text === '仅数据') event({type:'tool-result',callId:'c',name:'dxm_order_states',ok:true,data:{total:3}});
        else {
          event({type:'tool-result',callId:'c',name:'dxm_order_states',ok:false,error:'读取失败'});
          if (text === '有总结') event({type:'text-delta',text:'已查到三单，另有一单未能核实。'});
        }
      }
    }
  };
  const entry = new URL('./index.mjs', import.meta.url).href;
  const agentEntry = new URL('./agent/index.mjs',import.meta.url).href;
  // Exercise real scheduling, dispatch, grouping, IPC and storage with no live order or Canva access.
  let prepareBatch;
  const scheduledMocks = {
    '../manager-scope.mjs': {checkActionOrders: async()=>({source:'dxm-list'})},
    '../../tools/order-actions.mjs': {inspectOrderListingIds: async order=>{
      order.listingIds = [order.orderId==='10003' ? '10002' : order.orderId];
    }},
    '../../tools/order-batch.mjs': {runOrderBatch: args=>prepareBatch(args)},
  };
  mocks.scheduled = scheduledMocks;
  globalThis.managerIpcMocks = mocks;
  const hooks = registerHooks({resolve(specifier,context,next) {
    if (context.parentURL === agentEntry && Object.hasOwn(scheduledMocks,specifier)) {
      const mod = new URL(specifier,agentEntry).href;
      const [method] = Object.keys(scheduledMocks[specifier]);
      const source = `export * from ${JSON.stringify(mod)}; export const ${method} = globalThis.managerIpcMocks.scheduled[${JSON.stringify(specifier)}].${method};`;
      return {url:'data:text/javascript,'+encodeURIComponent(source), shortCircuit:true};
    }
    if (![entry,agentEntry].includes(context.parentURL) || !Object.hasOwn(mocks,specifier)) return next(specifier,context);
    const source = Object.keys(mocks[specifier]).map(k => `export const ${k} = globalThis.managerIpcMocks[${JSON.stringify(specifier)}].${k};`).join('\n');
    return {url:'data:text/javascript,'+encodeURIComponent(source), shortCircuit:true};
  }});
  t.after(() => { hooks.deregister(); delete globalThis.managerIpcMocks; rmSync(dir,{recursive:true,force:true}); });
  await import(entry);
  await ready.promise;
  const ipc = (name,...args) => handlers.get('agent:'+name)({sender,senderFrame:frame},...args);
  let api;
  runInNewContext(readFileSync(new URL('../preload.cjs',import.meta.url),'utf8'),{require:()=>({
    contextBridge:{exposeInMainWorld:(_,value)=>{api=value;}}, ipcRenderer:{
      invoke:(name,...args)=>handlers.get(name)({sender,senderFrame:frame},...args),
      on:(channel,fn)=>listeners.set(channel,fn),
      removeListener:(channel,fn)=>{ if (listeners.get(channel)===fn) listeners.delete(channel); },
    }
  })});
  const manager = await api.managers.create({title:'北区管家',managedShops:['North','South']});
  assert.equal(manager.ok,true);
  const east = await api.managers.create({title:'东区管家',managedShops:['East']});
  writeCache({shops:{East:{key:'East',envId:'East',shopName:'EastShop',displayName:'NH031-East',orders:[]}}},{dir:path.join(dir,'shop-cache')});
  await t.test('跨管家派单被拒绝，冲突提示使用店铺显示名且不产生部分改动', async () => {
    const expected = {ok:false, conflicts:[{envId:'East',managerId:east.id,managerTitle:'东区管家'}], message:'「NH031-East」已由「东区管家」管理，请先从那边移出'};
    const files = () => readdirSync(path.join(dir,'sessions')).map(name=>[name,readFileSync(path.join(dir,'sessions',name),'utf8')]);
    const before = files();
    assert.throws(()=>ipc('runShopTask',{managerId:east.id,shop:{name:'North',envId:'East'},text:'查询'}),/已导入环境/);
    assert.throws(()=>ipc('runShopTask',{managerId:manager.id,shop:{name:'EastShop',envId:'East'},text:'查询'}),/NH031-East.*东区管家/);
    assert.throws(()=>ipc('runShopTask',{managerId:manager.id,shop:{name:'Free',envId:'Free'},text:'查询'}),/尚未分配/);
    await assert.rejects(ipc('createSession',{parentId:manager.id,shop:{name:'EastShop',envId:'East'}}),/东区管家/);
    assert.deepEqual(await api.managers.setShops(manager.id,['Free','East']),expected);
    assert.deepEqual(await api.managers.create({title:'冲突',managedShops:['Free','East']}),expected);
    assert.deepEqual(await api.managers.list(),[manager,east].map(({ok,...row})=>row));
    assert.deepEqual(files(),before);
  });
  await t.test('管家对话按当前身份管理店铺，收到原文冲突提示，转交后可在同一轮加店并派单', async () => {
    async function turn(script) {
      const end = Promise.withResolvers();
      managerScript = script;
      onEvent = e => { if (e.sessionId === manager.id && ['done','error'].includes(e.type)) end.resolve(e); };
      ipc('send',manager.id,'你也管 NH031');
      const result = await end.promise;
      assert.equal(result.type,'done',result.message);
    }
    const shop = {name:'EastShop',envId:'East'};
    await turn(async ({messages,tools,call}) => {
      assert.deepEqual(tools,['runShopTask','runShopTasks','getShopMembers','stopShopMember','setShops','manage_automation','dxm_review_pending','list_dir','read_file','glob','grep','write_file','edit_file','run_powershell','load_skill']);
      assert.match((await call('unloaded','runShopTask',{shop,text:'查询'})).error,/load_skill/);
      assert.ok((await call('load','load_skill',{name:'manager-dispatch'})).ok);
      assert.match(messages[0].content,/North.*South/);
      assert.match(messages[0].content,/NH031-East/);
      assert.match((await call('1','runShopTask',{shop,text:'查询'})).error,/东区管家/);
      assert.equal((await call('2','setShops',{managedShops:['North','South','East']})).error,'「NH031-East」已由「东区管家」管理，请先从那边移出');
    });
    await api.managers.setShops(east.id,[]);
    await turn(async ({call}) => {
      assert.equal((await call('3','setShops',{managedShops:['North','South','East']})).data.ok,true);
      await call('load','load_skill',{name:'manager-dispatch'});
      assert.equal((await call('4','runShopTask',{shop,text:'仅数据',readOnly:true})).data.ok,true);
    });
    assert.deepEqual((await api.managers.list()).find(s=>s.id===manager.id).managedShops,['North','South','East']);
  });
  await t.test('对话创建、修改和暂停自动化，手动运行仅能向选中店铺派单',async()=>{
    let id;
    const end = Promise.withResolvers();
    onEvent = e=>{ if (e.sessionId === manager.id && ['done','error'].includes(e.type)) end.resolve(e); };
    managerScript = async ({call})=>{
      const manage = args=>call('auto','manage_automation',args);
      const created = await manage({action:'create',title:'盘点',schedule:{kind:'daily',time:'15:00'},scope:{shops:['East']},prompt:'仅数据'});
      id = created.data.id;
      assert.equal((await manage({action:'update',id,schedule:{kind:'daily',time:'16:00'}})).data.schedule.time,'16:00');
      assert.equal((await manage({action:'disable',id})).data.enabled,false);
    };
    ipc('send',manager.id,'定时盘点'); assert.equal((await end.promise).type,'done');
    assert.equal((await api.automations.list(manager.id))[0].id,id);
    managerScript = async ({tools,call})=>{
      assert.deepEqual(tools,['runShopTask']);
      assert.equal((await call('a','manage_automation',{action:'delete',id})).ok,false);
      assert.equal((await call('b','setShops',{managedShops:['East']})).ok,false);
      assert.equal((await call('c','runShopTask',{shop:{envId:'North',name:'North'},text:'查询'})).ok,false);
      assert.equal((await call('d','runShopTask',{shop:{envId:'East',name:'EastShop'},readOnly:true,text:'仅数据'})).data.ok,true);
    };
    assert.equal((await api.automations.runNow(id)).ok,true);
    const [item] = (await api.manager.items(manager.id)).filter(i=>i.automationId===id);
    assert.equal(item.source,'automation'); assert.equal(item.status,'done'); assert.equal(item.shop.displayName,'NH031-East');
    assert.deepEqual(await api.manager.items(east.id),[]);
    assert.equal((await api.automations.list(manager.id))[0].lastResult.ok,true);
    await api.automations.remove(id);
    assert.deepEqual(await api.automations.list(manager.id),[]);
  });
  await t.test('一分钟后只登记一次任务，窗口和对话都能创建，不能在预约轮派单或跨管家回复', async () => {
    const end=Promise.withResolvers();
    onEvent=e=>{if(e.sessionId===manager.id && ['done','error'].includes(e.type))end.resolve(e)};
    managerScript=async ({tools,call,messages})=>{
      assert.deepEqual(tools,['manage_automation']);
      assert.match(messages[0].content,/当前已加载 manager-schedule/);
      const row={action:'create',title:'查单',prompt:'查单',scope:{shops:['North']}};
      assert.equal((await call('early','runShopTask',{text:'查询'})).ok,false);
      assert.equal((await call('bad','manage_automation',{...row,schedule:{kind:'interval',everyHours:1}})).ok,false);
      assert.equal((await call('once','manage_automation',{...row,schedule:{kind:'once',delayMinutes:1}})).ok,true);
    };
    const start=Date.now();
    await api.send(manager.id,'定个计划，一分钟后完成店铺未处理的所有订单');
    const outcome=await end.promise;
    assert.equal(outcome.type,'done',outcome.message);
    const [once]=await api.automations.list(manager.id);
    assert.ok(once.scheduledAt>=start+60000);
    await api.automations.remove(once.id);
    const created=await api.automations.create(manager.id,{schedule:{kind:'once',at:'2099-03-01T09:00'},title:'查看任务',prompt:'查询',scope:{shops:'all'}});
    assert.equal(created.schedule.kind,'once');
    await api.automations.remove(created.id);
    const child=(await api.listSessions()).find(s=>s.shop?.envId==='East' && s.parentId===manager.id);
    assert.ok(child);
    await assert.rejects(api.getHistory(child.id,east.id),/不属于/);
    assert.ok(Array.isArray(await api.getHistory(child.id,manager.id)));
    await assert.rejects(api.send(child.id,'确认',{managerId:east.id}),/不属于/);
  });
  await t.test('并行调用美术和客服、查看各成员状态和结果、仅打断本管家指定成员', {timeout:10000}, async () => {
    const north = {envId:'North',name:'North'};
    const {id:artId} = await api.createSession({shop:north,shopRole:'meishu'});
    const {id:supportId} = await api.createSession({shop:north,shopRole:'kefu'});
    const started = Promise.withResolvers(), unblock = Promise.withResolvers(), approvalShown = Promise.withResolvers();
    const roleTools = new Map();
    async function managerTurn(id,script) {
      const end = Promise.withResolvers();
      onEvent = event=>{
        if (event.sessionId === artId && event.type === 'permission-request') approvalShown.resolve(event);
        if (event.sessionId === id && ['done','error'].includes(event.type)) end.resolve(event);
      };
      managerScript = script;
      await api.send(id,'测试成员控制');
      const outcome = await end.promise;
      assert.equal(outcome.type,'done',outcome.message);
    }
    const task = (shopRole,text,readOnly) => ({shop:north,shopRole,text:`成员测试：${text}`,readOnly});
    memberScript = async ({text,tools,event,call,signal}) => {
      if (text.endsWith('审批')) {
        await call('write','write_file',{path:'manager-check.md',content:'需要用户同意'});
        return;
      }
      if (text.endsWith('用户直聊')) {
        event({type:'text-delta',text:'用户直聊完成'});
        return;
      }
      assert.ok(!tools.includes('run_powershell'));
      if (text.endsWith('发货员')) {
        assert.ok(tools.includes('dxm_order_states'));
        assert.equal((await call('unsafe','dxm_review_pending',{shop:'North'})).ok,false);
      } else {
        roleTools.set(text,tools);
        if (roleTools.size === 2) started.resolve();
        await Promise.race([unblock.promise, new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))]);
      }
      event({type:'text-delta',text:`完成${text}`});
    };
    const other = {envId:'Foreign',name:'ForeignShop'};
    await api.managers.setShops(east.id,['Foreign']);
    const {id:foreignId} = await api.createSession({shop:other,shopRole:'meishu'});
    try {
      await managerTurn(manager.id,async ({call})=>{
        for (const name of ['manager-dispatch','manager-status','manager-stop']) assert.ok((await call(name,'load_skill',{name})).ok);
        const batch = call('batch','runShopTasks',{tasks:[task('meishu','美术'),task('kefu','客服',true),task('shipper','发货员'),{...task('meishu','外店'),shop:other}]});
        try {
          await Promise.race([started.promise, batch.then(()=>assert.fail('美术和客服没有并行启动'))]);
          assert.ok(roleTools.get('成员测试：美术').includes('generate_attachment_image'));
          assert.ok(!roleTools.get('成员测试：美术').includes('meishu_generate_mockup'));
          assert.ok(roleTools.get('成员测试：客服').includes('kefu_recent'));
          assert.ok(!roleTools.get('成员测试：客服').includes('kefu_prepare_reply'));
          const {data:rows} = await call('status','getShopMembers',{shop:north});
          assert.equal(rows.find(r=>r.childId===artId).status,'running');
          assert.equal(rows.find(r=>r.childId===supportId).status,'running');
          assert.equal(rows.find(r=>r.shopRole==='shipper').status,'queued');
          assert.match((await call('foreign-list','getShopMembers',{shop:other})).error,/东区管家/);
          assert.match((await call('foreign-stop','stopShopMember',{shop:other,shopRole:'meishu'})).error,/东区管家/);
          assert.equal((await call('other-manager','getShopMembers',{managerId:east.id})).ok,false);
          assert.equal((await call('stop','stopShopMember',{shop:north,shopRole:'meishu'})).data.stopped,true);
        } finally { unblock.resolve(); }
        const {data:results} = await batch;
        assert.deepEqual(results.map(r=>r.ok),[false,true,true,false]);
        assert.equal(results[0].error,'已停止');
        assert.equal(results[1].childId,supportId);
        assert.match(results[1].summary,/客服/);
        assert.match(results[3].error,/东区管家/);
        const {data:rows} = await call('recent','getShopMembers',{});
        assert.ok(!rows.some(r=>r.childId===foreignId));
        assert.equal(rows.find(r=>r.childId===artId).lastResult.error,'已停止');
        assert.equal(rows.find(r=>r.childId===supportId).status,'idle');
      });
      const completed = Promise.withResolvers();
      onEvent = event=>{ if (event.sessionId === supportId && event.type === 'done') completed.resolve(); };
      await api.send(supportId,'成员测试：用户直聊');
      await completed.promise;
      await managerTurn(manager.id,async ({call})=>{
        await call('load','load_skill',{name:'manager-status'});
        const {data:rows} = await call('recent-direct','getShopMembers',{shop:north});
        assert.equal(rows.find(r=>r.childId===supportId).lastResult.summary,'用户直聊完成');
      });
      await managerTurn(manager.id,async ({call})=>{
        await call('load','load_skill',{name:'manager-dispatch'});
        const background = await call('background','runShopTask',{...task('meishu','审批'),waitForReceipt:false});
        assert.equal(background.data.childId,artId);
        assert.equal(background.data.status,'running');
      });
      assert.equal((await api.listSessions()).find(row=>row.id===manager.id).busy,false);
      const card = await approvalShown.promise;
      assert.ok((await api.manager.inbox(manager.id)).some(row=>row.childId===artId && row.statusText==='等待授权'));
      assert.ok(!(await api.manager.inbox(east.id)).some(row=>row.childId===artId));
      await managerTurn(manager.id,async ({call})=>{
        await call('load','load_skill',{name:'manager-status'});
        await call('load-stop','load_skill',{name:'manager-stop'});
        const {data:rows} = await call('approval-status','getShopMembers',{shop:north});
        assert.equal(rows.find(r=>r.childId===artId).status,'needs-user');
        assert.equal((await call('forged','decidePermission',{requestId:card.requestId,decision:'allow'})).ok,false);
        assert.equal(existsSync(path.join(dir,'North','manager-check.md')),false);
        const {data:stop} = await call('stop-background','stopShopMember',{shop:north,shopRole:'meishu'});
        assert.equal(stop.stopped,true);
      });
      assert.equal(existsSync(path.join(dir,'North','manager-check.md')),false);
      assert.ok(!(await api.manager.inbox(manager.id)).some(row=>row.childId===artId && row.statusText==='等待授权'));
    } finally {
      await api.stop(artId);
      await api.managers.setShops(east.id,[]);
    }
  });
  await t.test('定时分析和新设计直达本店美术，不能补录数据、采纳或生图，缺少成果时不报成功', async t => {
    const {resolveShopRole} = await import('./shop-roles.mjs');
    const artist = resolveShopRole('meishu');
    const tool = name=>artist.tools.find(row=>row.name===name);
    const saved = [];
    t.mock.method(tool('meishu_save_design_plan'),'run',async ({shop,args})=>{
      saved.push([shop.envId,args.status]);
      return {data:{},summary:{ok:true,id:'mock-design'}};
    });
    t.mock.method(tool('meishu_analyze_trends'),'run',async ()=>({data:{},summary:{summary:{daysCovered:2}}}));
    const row = {title:'分析',prompt:'成员测试：趋势',scope:{shops:['North']},schedule:{kind:'daily',time:'06:30'}};
    assert.throws(()=>api.automations.create(manager.id,{...row,taskKind:'other'}),/任务类型/);
    for (const taskKind of ['art-analysis','art-design']) {
      const design = taskKind==='art-design';
      const {id}=await api.automations.create(manager.id,{...row,taskKind});
      memberScript = async ({tools,call,event})=>{
        for (const name of ['run_powershell','write_file','meishu_generate_mockup','meishu_confirm_sku_match','runShopTask'])
          assert.ok(!tools.includes(name));
        assert.equal(tools.includes('meishu_save_design_plan'),design);
        assert.equal((await call('fake','meishu_capture_trend_snapshot',{query:'q',observedItems:[{}]})).ok,false);
        assert.equal((await call('save','meishu_save_design_plan',{status:'approved'})).ok,design);
        if (!design) assert.equal((await call('analyze','meishu_analyze_trends',{})).ok,true);
        event({type:'text-delta',text:'交付完成'});
      };
      const res=await api.automations.runNow(id);
      assert.equal(res.ok,true,res.summary);
      memberScript = async ({event})=>event({type:'text-delta',text:'交付完成'});
      assert.equal((await api.automations.runNow(id)).ok,false);
      await api.automations.remove(id);
    }
    assert.deepEqual(saved,[['North','draft']]);
  });

  const dispatch = (name,text) => ipc('runShopTask',{managerId:manager.id,shop:{name,envId:name},text});

  await t.test('子会话回执优先采用本轮最终回复，无回复时采用最后的工具结果', async () => {
    const final = await dispatch('North','有总结');
    assert.equal(final.ok,true);
    assert.equal(final.summary,'已查到三单，另有一单未能核实。');
    const data = await dispatch('North','仅数据');
    assert.equal(data.ok,true);
    assert.deepEqual(JSON.parse(data.summary),{total:3});
    const failed = await dispatch('North','仅错误');
    assert.equal(failed.ok,false);
    assert.equal(failed.error,'读取失败');
  });

  await t.test('子会话执行或排队时显示为忙，管家仍可接收控制指令', async () => {
    const active = dispatch('North','等待');
    const queued = dispatch('South','仅数据');
    try {
      assert.throws(()=>api.managers.setShops(manager.id,['North']),/等待该店当前派单/);
      const list = await ipc('listSessions');
      const child = list.find(s=>s.shop?.name === 'South');
      assert.equal(list.find(s=>s.id === manager.id).busy,false);
      assert.equal(list.find(s=>s.shop?.name === 'North').busy,true);
      assert.equal(child.busy,true);
      ipc('stop',child.id);
      assert.equal((await queued).error,'已停止');
      assert.equal((await ipc('listSessions')).find(s=>s.id===child.id).busy,false);
    } finally { gate.resolve(); await Promise.all([active,queued]); }
    assert.ok((await ipc('listSessions')).every(s=>!s.busy));
  });

  function watchPermission() {
    const request = Promise.withResolvers(), decided = Promise.withResolvers();
    onEvent = event => {
      if (event.type === 'permission-request') request.resolve(event);
      if (event.type === 'permission-decided') decided.resolve(event);
    };
    return {request:request.promise, decided:decided.promise};
  }

  await t.test('移除店铺时拒绝审批，删除本地缓存和子会话，仍可再次导入', async () => {
    const {cache} = readCache({dir:cacheDir});
    const otherShop = {key:'North',envId:'North',shopName:'North',orders:[{orderId:'11111'}]};
    cache.shops.North = otherShop;
    writeCache(cache,{dir:cacheDir});
    const approval = watchPermission();
    const active = api.runShopTask({managerId:manager.id,shop:{envId:'East',name:'EastShop'},text:'写待审批文件'});
    const card = await approval.request;
    const untrusted = {sender,senderFrame:{url:frame.url}};
    assert.throws(()=>handlers.get('agent:removeShop')(untrusted,'East'),/未知 IPC 来源/);
    await assert.rejects(api.shops.remove(''),/envId 无效/);
    assert.deepEqual(await api.shops.remove('East'),{ok:true});
    assert.equal((await approval.decided).decision,'deny');
    assert.equal((await active).error,'已停止');
    assert.throws(()=>api.decidePermission(card.requestId,'allow'),/已结束/);
    assert.equal(existsSync(path.join(dir,'NH031-East','pending.md')),false);
    assert.deepEqual(readCache({dir:cacheDir}).cache.shops,{North:otherShop});
    const reopened = openStore(dir);
    assert.equal(reopened.sessions.has(card.sessionId),false);
    assert.deepEqual(reopened.get(manager.id).managedShops,['North','South']);
    assert.ok(reopened.listManagers().some(row=>row.id===east.id));
    assert.equal(browserCalls,0);
    assert.deepEqual(await api.shops.detectAndImport('East'),{ok:true});
    assert.equal(browserCalls,2);
    const imported = await api.createSession({shop:{envId:'East',name:'EastShop'}});
    assert.equal(imported.parentId,null);
    assert.notEqual(imported.id,card.sessionId);
  });

  await t.test('管家头像和删除：停止运行和排队的任务，清理管家数据，保留店铺', async () => {
    const source = path.join(dir, 'avatar-source.png');
    writeFileSync(source, Buffer.from('source'));
    openDialog = async () => ({ canceled: false, filePaths: [source] });

    const picked = await api.managers.pickAvatar(manager.id);
    assert.equal(picked.ok, true);
    assert.deepEqual(imageCrop, { x: 256, y: 0, width: 512, height: 512 });
    assert.deepEqual(imageResize, { width: 256, height: 256, quality: 'best' });
    const avatar = path.join(dir, 'avatars', `${manager.id}.png`);
    assert.deepEqual(readFileSync(avatar), Buffer.from('avatar-png'));
    assert.equal(picked.avatar, `data:image/png;base64,${Buffer.from('avatar-png').toString('base64')}`);
    assert.equal((await api.managers.list()).find(row => row.id === manager.id).avatar, picked.avatar);

    openDialog = async () => ({ canceled: true, filePaths: [] });
    assert.deepEqual(await api.managers.pickAvatar(manager.id), { ok: false, cancelled: true });
    assert.equal((await api.managers.list()).find(row => row.id === manager.id).avatar, picked.avatar);

    openDialog = async () => ({ canceled: false, filePaths: [source] });
    assert.deepEqual(await api.managers.clearAvatar(manager.id), { ok: true });
    assert.equal(existsSync(avatar), false);
    assert.equal((await api.managers.list()).find(row => row.id === manager.id).avatar, null);

    await api.managers.pickAvatar(manager.id);
    assert.equal(existsSync(avatar), true);
    const finished = Promise.withResolvers();
    onEvent = e => { if (e.sessionId === manager.id && ['error','done'].includes(e.type)) finished.resolve(e); };
    managerScript = async ({call}) => {
      await call('schedule','manage_automation',{action:'create',title:'盘点',schedule:{kind:'interval',everyHours:24},scope:{shops:'all'},prompt:'查单'});
    };
    api.send(manager.id,'建立定时任务');
    assert.equal((await finished.promise).type,'done');
    assert.equal((await api.automations.list(manager.id)).length,1);
    const approval = watchPermission();
    const active = dispatch('North','写待审批文件');
    const queued = dispatch('South','仅数据');
    const card = await approval.request;
    assert.throws(()=>handlers.get('agent:removeManager')({sender,senderFrame:{}},manager.id),/未知 IPC 来源/);
    assert.throws(()=>api.managers.remove(card.sessionId),/请选择管家/);
    const before = readFileSync(path.join(cacheDir,'shops-cache.json'));
    assert.deepEqual(await api.managers.remove(manager.id),{ok:true});
    assert.equal((await approval.decided).decision,'deny');
    assert.equal((await active).error,'已停止');
    assert.equal((await queued).error,'已停止');
    const reopened = openStore(dir);
    assert.equal(reopened.sessions.has(manager.id),false);
    assert.equal(reopened.get(card.sessionId).parentId,null);
    assert.ok(reopened.get(card.sessionId).history.length > 0);
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir,'automations.json'))),[]);
    assert.deepEqual(readFileSync(path.join(cacheDir,'shops-cache.json')),before);
    assert.equal(browserCalls,2);
    assert.equal(existsSync(avatar), false);
    assert.equal((await api.managers.list()).some(row => row.id === manager.id), false);
  });

  await t.test('订单写失败也在 IPC 发送一次同店变更，演练不发', async () => {
    const session = (await api.listSessions()).find(row => row.shop?.envId === 'East');
    const events = [];
    const unsubscribe = api.onEvent(event => { if (event.type === 'orders-changed') events.push(event); });
    const args = {sessionId:session.id,envId:'East',orderIds:['11111','22222']};
    moveOrders = async ({dryRun,orderIds,recordOrderWrite}) => {
      if (dryRun) return {dryRun:true};
      recordOrderWrite(orderIds[0]);
      recordOrderWrite(orderIds[0]);
      recordOrderWrite(orderIds[1]);
      assert.equal(events.length,0);
      throw Error('第二单写入失败');
    };
    try {
      assert.deepEqual(await api.warehouse.move({...args,dryRun:true}),{dryRun:true});
      assert.deepEqual(events,[]);
      await assert.rejects(api.warehouse.move(args),/第二单写入失败/);
      assert.deepEqual(events,[{type:'orders-changed',sessionId:null,envId:'East',orderIds:args.orderIds}]);
      await api.shops.refresh('East');
      assert.deepEqual(events.at(-1),{type:'orders-changed',sessionId:null,envId:'East',orderIds:[]});
      assert.equal(events.length,2);
    } finally { unsubscribe(); }
  });
  await t.test('定时出图真派单：四单三个子会话，保留审批、原会话和暂停状态',async()=>{
    const shop={envId:'Timer',name:'TimerShop'};
    const owner=await api.managers.create({title:'定时管家',managedShops:[shop.envId]});
    const parent=await api.createSession({shop,shopRole:'shipper',parentId:owner.id});
    const create=schedule=>api.automations.create(owner.id,{title:'出图',prompt:'准备出图',schedule,scope:{shops:[shop.envId]}});
    const once=await create({kind:'once',at:'2099-03-01T09:00'});
    let orderIds=['10001','10002','10003','10004'], receipt;
    managerScript = async ({call})=>{
      const result=await call('prepare','runShopTask',{shop,shopRole:'shipper',text:'准备样品',prepareAction:'ship',orderIds});
      assert.equal(result.ok,true,result.error);
      receipt=result.data;
    };
    const prepared=[];
    prepareBatch=async ({batch,history})=>{
      assert.equal(history.findLast(row=>row.role==='user').automationId,once.id);
      prepared.push(batch.orders.map(o=>o.orderId));
      batch.stage='samples';
      for(const o of batch.orders) o.status='ready';
    };
    const result=await api.automations.runNow(once.id);
    assert.equal(result.ok,true,result.summary);
    const expected=[['10001'],['10002','10003'],['10004']];
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(prepared,expected);
    assert.deepEqual(receipt.tasks.map(t=>t.orderIds),expected);
    const children=async()=>(await api.listSessions()).filter(s=>s.taskParentId===parent.id);
    const tasks=await children();
    assert.equal(tasks.length,3);
    const persisted=openStore(dir);
    assert.equal(persisted.get(parent.id).orderAction.stage,'done');
    for (const task of tasks) {
      assert.equal(task.parentId,owner.id);
      assert.equal(task.taskMeta.dispatchId,receipt.taskId);
      assert.equal(task.taskMeta.status,'waiting');
      assert.equal(persisted.get(task.id).orderAction.stage,'samples');
    }
    assert.deepEqual(new Set((await api.manager.inbox(owner.id)).map(r=>r.childId)),new Set(tasks.map(t=>t.id)));
    const daily=await create({kind:'daily',time:'09:01'});
    orderIds=['10002'];
    assert.equal((await api.automations.runNow(daily.id)).ok,true);
    assert.deepEqual(receipt.tasks.map(t=>[t.reused,t.orderIds]),[[true,['10002']]]);
    assert.equal((await children()).length,3);
    let runs=0;
    prepareBatch=async ({signal})=>{
      ++runs;
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      signal.throwIfAborted();
    };
    orderIds=['10001','20001','20002','20003','20004','20005','20006'];
    assert.equal((await api.automations.runNow(daily.id)).ok,true);
    assert.equal(receipt.tasks.filter(t=>!t.reused).length,6);
    assert.equal(runs,5);
    await api.stop(parent.id);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(runs,5);
    const stopped=(await children()).filter(t=>t.taskMeta.automationId===daily.id);
    assert.equal(stopped.length,6);
    assert.ok(stopped.every(t=>!t.busy && t.taskMeta.statusText==='已停止'));
    assert.equal((await api.automations.runNow(daily.id)).ok,true);
    assert.equal((await children()).length,9);
    assert.equal(runs,5);
    const target=tasks.find(t=>t.taskMeta.orderIds.includes('10002'));
    assert.ok(target.managerState.canStop);
    await assert.rejects(async()=>api.manager.stopTask(owner.id,target.id,true),/只能按成员/);
    const one=await api.manager.stopTask(owner.id,target.id,false);
    assert.deepEqual(one.stoppedTasks.map(s=>s.sessionId),[target.id]);
    const remaining=await api.manager.inbox(owner.id);
    assert.ok(!remaining.some(r=>r.childId===target.id));
    assert.ok(remaining.some(r=>r.childId===tasks.find(t=>t.id!==target.id).id));
    await api.manager.stopTask(owner.id,parent.id,true);
    assert.equal((await api.manager.inbox(owner.id)).length,0);
    orderIds=['10002'];
    prepareBatch=async ({batch})=>{
      batch.stage='done';
      batch.orders[0].status='missing-material';
    };
    assert.equal((await api.automations.runNow(daily.id)).ok,true);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal((await children()).length,10);
    assert.equal((await api.manager.inbox(owner.id))[0].statusText,'待补素材');
    assert.equal((await api.automations.runNow(daily.id)).ok,true);
    assert.equal((await children()).length,10);
    const [{childId}]=await api.manager.inbox(owner.id);
    let retried;
    prepareBatch=async ({batch,retryOrderIds})=>{
      retried=retryOrderIds;
      batch.orders[0].status='ready';
      batch.stage='samples';
    };
    const done=Promise.withResolvers();
    const off=api.onEvent(e=>{
      if(e.sessionId===childId && ['done','error'].includes(e.type))done.resolve(e);
    });
    try {
      await api.send(childId,'#10002 已补素材，重试',{managerId:owner.id});
      const terminal=await done.promise;
      assert.equal(terminal.type,'done',terminal.message);
      assert.deepEqual(retried,['10002']);
      assert.equal((await api.manager.inbox(owner.id))[0].statusText,'待保存 JPG');
    } finally {off();}
    const canceled=Promise.withResolvers();
    const removeListener=api.onEvent(e=>{
      if(e.sessionId===childId && ['done','error'].includes(e.type))canceled.resolve(e);
    });
    try {
      prepareBatch=async()=>assert.fail('取消不能执行出图或提交操作');
      await api.send(childId,'取消',{managerId:owner.id});
      assert.equal((await canceled.promise).type,'done');
      const stopped=(await children()).find(s=>s.id===childId);
      assert.equal(stopped.taskMeta.status,'done');
      assert.equal(stopped.managerState.statusText,'已停止');
      assert.equal(stopped.managerState.canStop,false);
      assert.ok(stopped.orderReview.stopped);
      assert.equal((await api.manager.inbox(owner.id)).length,0);
      assert.ok(openStore(dir).get(childId).orderAction.stoppedAt);
    } finally {removeListener();}
    await api.automations.remove(daily.id);
  });
});
