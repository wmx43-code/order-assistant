import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {generalContext} from '../tools/general-tools.mjs';
import {serial} from '../tools/orders-tools.mjs';
import {orderStates} from '../tools/order-states.mjs';
import {permissionBroker} from '../main/permissions.mjs';
import {chooseModel} from '../main/agent/index.mjs';
import {cdpEval,cdpJson,withCdp} from '../../lib/cdp.mjs';
const signal=new AbortController().signal;
const tool=generalContext(serial);
const allow=async()=>{};
const deny=async()=>{throw Error('用户已拒绝');};
async function checkPermissions() {
  let last;
  const broker=permissionBroker((id,event)=>{last=event;},25);
  const request=signal=>broker.request('session','call','write_file','file','写入文件',{path:'test.txt'},signal);
  const p=request(signal), first=last.requestId; broker.decide(first,'allow'); await p;
  assert.equal(last.decision,'allow');assert.throws(()=>broker.decide(first,'allow'));
  const d=request(signal); broker.decide(last.requestId,'deny');await assert.rejects(d,/拒绝/);
  const a=new AbortController(), stopped=request(a.signal);a.abort();await assert.rejects(stopped,/停止/);
  await assert.rejects(request(signal),/超时/);
}
async function checkLocal(dir) {
  const file=path.join(dir,'example.txt');
  await assert.rejects(tool('write_file',{path:file,content:'first'},signal,deny),/拒绝/);
  await assert.rejects(fs.stat(file),{code:'ENOENT'});
  const add=await tool('write_file',{path:file,content:'first'},signal,allow);assert.match(add.data.diff,/\+ first/);
  await tool('edit_file',{path:file,oldText:'first',newText:'second'},signal,allow);
  assert.equal((await tool('read_file',{path:file},signal)).data.content,'second');
  const edit=()=>tool('edit_file',{path:file,oldText:'second',newText:'third'},signal,async()=>{await fs.writeFile(file,'human edit');});
  await assert.rejects(edit,/变化/);assert.equal(await fs.readFile(file,'utf8'),'human edit');
  assert.equal((await tool('list_dir',{path:dir},signal)).data.entries[0].name,'example.txt');
  assert.deepEqual((await tool('glob',{path:dir,pattern:'*.txt'},signal)).data.matches,['example.txt']);
  assert.equal((await tool('grep',{path:dir,pattern:'human'},signal)).data.matches[0].line,1);
  assert.equal((await tool('run_powershell',{command:'echo harmless',cwd:dir},signal,allow)).data.stdout.trim(),'harmless');
  await assert.rejects(tool('run_powershell',{command:'echo harmless',cwd:dir},signal,deny),/拒绝/);
}
async function checkBrowser() {
  const base='http://127.0.0.1:9222';
  const browser=await cdpJson(9222,'/json/version');
  const {targetId}=await withCdp(browser.webSocketDebuggerUrl,send=>send('Target.createTarget',{url:'about:blank',background:true}));
  const tab=(await cdpJson(9222)).find(t=>t.id===targetId);
  assert.equal(tab.url,'about:blank'); const args={browser:'edge',tabId:tab.id};
  const read=()=>tool('browser_snapshot',args,signal);
  const get=async label=>(await read()).data.elements.find(e=>e.label===label).ref;
  try {
    await withCdp(tab.webSocketDebuggerUrl,send=>send('Page.setWebLifecycleState',{state:'active'}));
    await cdpEval(tab.webSocketDebuggerUrl,`document.body.innerHTML='<input aria-label="note"><input aria-label="secret" type="password"><input aria-label="otp" autocomplete="one-time-code"><input aria-label="card" autocomplete="cc-number"><button id="button">Test</button><select aria-label="choice"><option value="x">X</option><option value="y">Y</option></select>';document.querySelector('button').onclick=()=>document.body.dataset.clicked='1';true`);
    assert.ok((await tool('browser_tabs',{browser:'edge'},signal)).data.tabs.some(t=>t.id===tab.id));
    assert.match((await tool('browser_screenshot',args,signal)).data.dataUrl,/^data:image\/png;base64,iVBOR/);
    let asked=0;
    for(const label of ['secret','otp','card']) await assert.rejects(tool('browser_type',{...args,element:await get(label),value:'invalid'},signal,async()=>{asked++;}),/拦截/);
    assert.equal(asked,0);
    const normal=await get('note');
    await assert.rejects(tool('browser_type',{...args,element:normal,value:'hello'},signal,deny),/拒绝/);
    assert.equal(await cdpEval(tab.webSocketDebuggerUrl,"document.querySelector('input').value"),'');
    await tool('browser_type',{...args,element:normal,value:'hello'},signal,allow);
    assert.equal(await cdpEval(tab.webSocketDebuggerUrl,"document.querySelector('input').value"),'hello');
    await tool('browser_select',{...args,element:await get('choice'),value:'y'},signal,allow);
    assert.equal(await cdpEval(tab.webSocketDebuggerUrl,"document.querySelector('select').value"),'y');
    await tool('browser_press_key',{...args,element:await get('Test'),key:'Enter'},signal,allow);
    assert.equal(await cdpEval(tab.webSocketDebuggerUrl,'document.body.dataset.clicked'),'1');
    await tool('browser_click',{...args,element:await get('Test')},signal,allow);
    await tool('browser_scroll',{...args,amount:20},signal,allow);
    await tool('browser_switch_tab',args,signal,allow);
    assert.equal((await tool('browser_snapshot',{browser:'edge'},signal)).data.url,'about:blank');
    await assert.rejects(tool('browser_click',{...args,element:await get('Test')},signal,async()=>{await cdpEval(tab.webSocketDebuggerUrl,"document.querySelector('button').innerText='Changed'");}),/变化/);
    await cdpEval(tab.webSocketDebuggerUrl,"document.body.insertAdjacentHTML('beforeend','<div data-sitekey=sample></div>')");
    await assert.rejects(tool('browser_click',{...args,element:await get('Changed')},signal,allow),/验证码/);
    await cdpEval(tab.webSocketDebuggerUrl,"document.querySelector('[data-sitekey]').remove()");
    await tool('browser_navigate',{...args,url:'about:blank'},signal,allow);
  } finally {await fetch(base+'/json/close/'+encodeURIComponent(tab.id));}
}
function checkModelMigration() {
  const models=['codex:first','codex:second','antigravity:third'].map(id=>({id,available:true}));
  assert.equal(chooseModel('codex/second',models),'codex:second');
  assert.equal(chooseModel('antigravity-bridge/third',models),'antigravity:third');
  assert.equal(chooseModel('legacy:codex/second',models),'codex:second');
  assert.equal(chooseModel('legacy:antigravity-bridge/third',models),'antigravity:third');
  assert.equal(chooseModel('unknown',models),'codex:first');
}
async function checkStates() {
  const packages=[[{orderState:'allocated_out'},{orderState:'allocated_out'}],[{orderState:'processed',isOverseaWarehose:1}],
    [{orderState:'shipped',commitPlatformStatus:'success'}],[{orderState:'allocated_has',isVoided:1}],[{orderState:'processed'}],[]];
  const {data}=await orderStates(packages.map((_,i)=>({orderId:String(i)})),i=>({packages:packages[i]}),false,signal);
  assert.equal(data.unprocessedCount,3);assert.equal(data.notFoundCount,1);
  assert.deepEqual(data.statusCounts.map(s=>s.label),['运单号申请','运单号申请-海外仓库','待打单-缺货','已交运-发货成功','已搁置']);assert.ok(data.statusCounts.every(s=>s.count===1));
}
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'assistant-general-'));
try {await checkPermissions();await checkLocal(dir);checkModelMigration();await checkStates();await checkBrowser();console.log('PASS 文件、命令、权限单次决定/超时/停止、旧模型迁移、状态分组、Edge 临时页及敏感控件');}
finally {await fs.rm(dir,{recursive:true,force:true});}
