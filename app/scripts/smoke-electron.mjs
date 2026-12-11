import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

import { protectDriverOutput } from './verification-output.cjs';

protectDriverOutput();
const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(path.join(os.tmpdir(), 'order-ui-check-'));
const legacy = { id: randomUUID(), title: '旧会话', modelId: 'claude-cli', history: [{ role: 'user', text: '历史消息' }], createdAt: 1 };
const sessionsDir = path.join(dir, 'sessions');
await mkdir(sessionsDir);
const legacyPath = path.join(sessionsDir, `${legacy.id}.json`);
await writeFile(legacyPath, JSON.stringify(legacy));
const shim = path.join(dir,'bin');
const fixtureBin = path.join(shim,'node_modules','@openai','codex','bin');
await mkdir(fixtureBin,{recursive:true});
await copyFile(new URL('./fixtures/codex.mjs',import.meta.url),path.join(fixtureBin,'codex.js'));
await writeFile(path.join(fixtureBin,'package.json'),'{"type":"module"}');
await writeFile(path.join(shim,'codex.cmd'),'@exit /b 1');
await writeFile(path.join(dir,'settings.json'),JSON.stringify({obsoleteField:'legacy-setting',maxSteps:50}));
const expectedUrl = pathToFileURL(path.join(root, 'renderer-orca', 'dist', 'index.html')).href;
const env = { ...process.env, ORDER_SMOKE_DIR: dir, ORDER_ACTION_REHEARSAL: '1', ORDER_ACTION_SHOW_INACTIVE: '0' };
const pathKey = Object.keys(env).find(key=>key.toLowerCase()==='path');
env[pathKey] = shim + path.delimiter + env[pathKey];
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn('cmd.exe', ['/d','/s','/c','npm.cmd start -- --remote-debugging-port=0 --user-data-dir="%ORDER_SMOKE_DIR%"'], { cwd:root, env, windowsVerbatimArguments:true, windowsHide:true, stdio:['ignore','pipe','pipe'] });
const closed = once(child,'close');
let log = '';
child.stdout.on('data',d=>{log=(log+d).slice(-3000);});child.stderr.on('data',d=>{log=(log+d).slice(-3000);});
async function status() {
  const deadline = Date.now() + 25000;
  do {
    if (child.exitCode !== null) break;
    const active = await readFile(path.join(dir,'DevToolsActivePort'),'utf8').catch(()=> '');
    const origin = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1] || active.split(/\r?\n/)[0];
    if (origin) {
      const url = `http://127.0.0.1:${origin}`;
      const targets = await fetch(url+'/json/list').then(r=>r.json()).catch(()=>[]);
      const page = targets.find(p=>p.type==='page' && p.url === expectedUrl);
      if (page) {
        const ready = await command(page.webSocketDebuggerUrl,'Runtime.evaluate',{
          expression:`document.readyState === 'complete' && !!window.agentApi && !!document.querySelector('nav[aria-label="主导航"]')`,
        });
        if (ready.result.value) return {page:page.webSocketDebuggerUrl, browser:(await (await fetch(url+'/json/version')).json()).webSocketDebuggerUrl};
      }
    }
    await delay(150);
  } while (Date.now()<deadline);
  throw Error('Electron 未加载桌面渲染器。'+log);
}
async function command(url, method, params = {}, timeout=8000) {
  const ws = new WebSocket(url), controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(Error(`${method} 超时`)), timeout);
  ws.addEventListener('close',()=>controller.abort(Error(`Electron 调试连接已关闭 (${method})，退出码 ${child.exitCode}`)),{once:true});
  try {
    await once(ws,'open',{signal:controller.signal});
    const response = method==='Browser.close' ? null : once(ws,'message',{signal:controller.signal});
    ws.send(JSON.stringify({id:1,method,params}));
    if (!response) return;
    const [msg]=await response;const result=JSON.parse(msg.data);
    if(result.error)throw Error(result.error.message);return result.result;
  } finally {clearTimeout(timer); ws.close();}
}
async function verify() {
  const a = window.agentApi;
  const style = document.createElement('style');
  style.textContent = ':root { --order-smoke-inline: allowed }';
  document.head.append(style);
  const inlineStyle = getComputedStyle(document.documentElement).getPropertyValue('--order-smoke-inline');
  style.remove();
  if (inlineStyle) throw Error('桌面 CSP 未禁止内联样式表');
  await a.rescanClis();
  const settings = await a.getSettings();
  const models=await a.listModels(), ids=models.map(model=>model.id);
  const first=models.find(m=>m.available)?.id;
  const alternative=models.find(m=>m.available && m.id!==first)?.id || first;
  const {clis}=await a.getStatus();
  if(!Array.isArray(clis) || !models.every(m=>m.id.includes(':') && m.cliName && typeof m.available==='boolean')) throw Error('模型或 CLI 状态契约无效');
  const { id } = await a.createSession({ modelId: 'deepseek/test', title: 'IPC smoke' });
  const currentModel = async () => (await a.listSessions()).find(s => s.id === id).modelId;
  const createdModel = await currentModel();
  await a.setSessionModel(id, alternative);
  const switchedModel = await currentModel();
  await a.setSessionModel(id, 'unsupported');
  const fallbackModel = await currentModel();
  await a.renameSession(id,'IPC rename');
  const sessions = await a.listSessions(), history = await a.getHistory(id);
  await a.deleteSession(id);
  return {ids, first, alternative, createdModel, switchedModel, fallbackModel, methods:Object.keys(a).sort(), settingsKeys:Object.keys(settings).sort(), renamed:sessions.some(s=>s.id===id && s.title==='IPC rename'), emptyHistory:history.length===0, removed:!(await a.listSessions()).some(s=>s.id===id), nodeExposed:typeof require==='function'};
}
// A local fixture requests two operations in one completion. The GUI must approve each
// turn's first action and maxSteps=1 must skip the second and request a plain summary.
async function confirmInWindow(workspaceDir) {
  const a=window.agentApi;
  async function waitFor(fn) {
    const end=Date.now()+8000;
    while(Date.now()<end) { const result=await fn(); if(result) return result; await new Promise(r=>setTimeout(r,30)); }
    throw Error('等待界面状态超时');
  }
  await a.saveSettings({maxSteps:1,workspaceDir});
  const root = await a.listWorkspace();
  if (root.length) throw Error('测试工作区应为空');
  for (const method of ['listWorkspace','openWorkspacePath','revealWorkspacePath']) {
    try { await a[method]('..'); } catch (error) { if (/工作区/.test(error.message)) continue; throw error; }
    throw Error(`${method} 接受了越界路径`);
  }
  const before=new Set((await a.listSessions()).map(s=>s.id));
  document.querySelector('button[aria-label="新建对话"]').click();
  const session=await waitFor(async()=>(await a.listSessions()).find(s=>!before.has(s.id)));
  await waitFor(()=>document.querySelector('.welcome h1')?.textContent.trim()==='新对话');
  await a.setSessionModel(session.id,'codex:fixture');
  const turns=[];
  for(const choice of ['deny','allow']) {
    const events=[];const off=a.onEvent(e=>{if(e.sessionId===session.id) events.push(e);});
    try {
      const input=document.querySelector('textarea[aria-label="消息"]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,choice);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      (await waitFor(()=>document.querySelector('button[aria-label="发送"]:not(:disabled)'))).click();
      const request=await waitFor(()=>events.find(e=>e.type==='permission-request'));
      const card=await waitFor(()=>document.querySelector(`[data-request-id="${request.requestId}"] .perm-btn-${choice}`));
      card.click();await waitFor(()=>events.some(e=>['done','error'].includes(e.type)));
      await waitFor(()=>[...document.querySelectorAll('.markdown')].some(node=>node.textContent.includes('已根据工具结果汇总。')));
      if (choice==='allow') {
        if (!events.some(e=>e.type==='workspace-changed')) throw Error('缺少文件变更事件');
        const [item] = await a.listWorkspace();
        if (item?.name !== 'allow.txt' || item.isDir || item.size !== 8 || !Number.isFinite(item.mtime)) throw Error('文件列表或元数据不符');
      }
      turns.push({choice,decision:events.find(e=>e.type==='permission-decided')?.decision,terminal:events.at(-1).type,calls:events.filter(e=>e.type==='tool-call').length,result:events.find(e=>e.type==='tool-result')?.ok});
    } finally {off();}
  }
  async function permissionTurn(text, expectedBy, expectedDecision) {
    const events=[];
    let decision;
    const off=a.onEvent(e=>{
      if (e.sessionId!==session.id) return;
      events.push(e);
      if(e.type==='permission-request') decision=a.decidePermission(e.requestId,'allow-always');
    });
    try {
      await a.send(session.id,text);
      await waitFor(()=>events.some(e=>['error','done'].includes(e.type)));
      await decision;
      const result=events.find(e=>e.type==='permission-decided');
      if (events.at(-1).type!=='done' || result?.by!==expectedBy || result.decision!==expectedDecision) throw Error(`权限结果错误 ${text}`);
      if (events.some(e=>e.type==='permission-request') !== (expectedBy==='user')) throw Error('确认请求数量不符');
      if (events.some(e=>e.type==='workspace-changed') !== (expectedDecision==='allow')) throw Error('文件变更事件数量不符');
    } finally {off();}
  }
  await permissionTurn('remember','user','allow');
  const {permissions}=await a.getSettings();
  if (!permissions.allow.includes('Write(remember.txt)')) throw Error('持久规则未保存');
  await permissionTurn('remember','rule','allow');
  await a.saveSettings({permissions:{...permissions,mode:'acceptEdits',deny:['Write(blocked.txt)']}});
  await permissionTurn('mode','mode','allow');
  await permissionTurn('blocked','rule','deny');
  return turns;
}
try {
  const target=await status();
  try {
    const result=await command(target.page,'Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(${verify.toString()})()`},70000);
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || 'IPC 异常');
    const value=result.result.value;
    const methods = ['listModels','rescanClis','listSessions','createSession','deleteSession','renameSession','setSessionModel','getHistory','send','stop','decidePermission','onEvent','getStatus','getOrderStates','getOrderDetail','runOrderAction','runOrderActions','runShopTask','automations','browser','shops','manager','managers','openDxmEdge','getSettings','saveSettings','chooseWorkspaceDir','listWorkspace','openWorkspacePath','revealWorkspacePath'].sort();
    const {ids,first:defaultId,alternative,...rest}=value;
    assert.ok(defaultId && ids.includes('codex:fixture'));
    assert.equal(new Set(ids).size,ids.length);
    assert.deepEqual(rest,{createdModel:defaultId,switchedModel:alternative,fallbackModel:defaultId,methods,settingsKeys:['maxSteps','permissions','workspaceDir'],renamed:true,emptyHistory:true,removed:true,nodeExposed:false});
    assert.deepEqual(Object.keys(JSON.parse(await readFile(path.join(dir,'settings.json'), 'utf8'))).sort(),rest.settingsKeys);
    const migrated = JSON.parse(await readFile(legacyPath, 'utf8'));
    assert.deepEqual(migrated, { ...legacy, modelId: defaultId });
    const workspace = path.join(dir, 'files');
    const checks=await command(target.page,'Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(${confirmInWindow.toString()})(${JSON.stringify(workspace)})`},65000);
    if(checks.exceptionDetails) throw Error(checks.exceptionDetails.exception?.description || '确认卡片测试失败');
    assert.deepEqual(checks.result.value,['deny','allow'].map(choice=>({choice,decision:choice,terminal:'done',calls:1,result:choice==='allow'})));
    assert.equal(await readFile(path.join(workspace,'allow.txt'),'utf8'),'harmless');
    for (const name of ['deny','over-limit','blocked']) await assert.rejects(readFile(path.join(workspace,name+'.txt')),{code:'ENOENT'});
    console.log('PASS 真实窗口发送消息、点击拒绝和允许、临时文件副作用、工具上限后总结及 done');
    console.log(`PASS 真实 Electron 窗口、模型清单、会话模型切换与回退、旧会话迁移、${methods.length} 个沙箱桥接方法、工作区路径边界与文件变更事件、会话增删改查、设置字段`);
  } finally { await command(target.browser,'Browser.close').catch(()=>{}); }
} finally {
  if (child.exitCode===null) { await Promise.race([closed,delay(1000)]); if(child.exitCode===null) spawn('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}); }
  await closed;await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:200});
}
