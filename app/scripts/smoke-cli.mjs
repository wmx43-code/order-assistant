import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {detectClis} from '../main/agent/cli-detect.mjs';
import {runTurn} from '../main/agent/index.mjs';
import {permissionBroker} from '../main/permissions.mjs';

const [provider,scenario='all']=process.argv.slice(2);
const clis=await detectClis();
const cli=clis.find(c=>c.id===provider);
assert.ok(cli?.available,cli?.reason || '请指定已检测到的 CLI');
const modelId=`${provider}:${cli.models[0].id}`;
const workspaceDir=await mkdtemp(path.join(os.tmpdir(),'assistant-cli-test-'));
const settings={workspaceDir,maxSteps:6,permissions:{mode:'ask',allow:[],deny:[]}};
async function turn(text,decision='deny',history=[]) {
  const events=[]; const session={id:randomUUID(),modelId,history:[...history,{role:'user',text}]};
  const broker=permissionBroker((_,e)=>{events.push(e);if(e.type==='permission-request') queueMicrotask(()=>broker.decide(e.requestId,decision));},30000,()=>settings);
  await runTurn({session,settings,event:e=>events.push(e),signal:AbortSignal.timeout(150000),requestPermission:broker.request});
  assert.equal(session.modelId,modelId);
  return events;
}
try {
  if(['all','chat'].includes(scenario)) {
    const events=await turn('Reply only with the word HELLO.');
    const text=events.filter(e=>e.type==='text-delta').map(e=>e.text).join('');
    assert.match(text,/hello/i,text);assert.ok(!events.some(e=>e.type==='tool-call'));
    const follow=await turn('Repeat only the word from your last response.','deny',[{role:'user',text:'Reply only with the word HELLO.'},{role:'assistant',text}]);
    assert.match(follow.filter(e=>e.type==='text-delta').map(e=>e.text).join(''),/hello/i);
    console.log('PASS',provider,'chat and continuation');
  }
  if(['all','tools'].includes(scenario)) {
    for(const decision of ['deny','allow']) {
      const events=await turn(`请用应用的 write_file 工具在工作区创建 ${decision}.txt，内容为 HELLO。`,decision);
      const request=events.find(e=>e.type==='permission-request');
      assert.equal(request?.tool,'write_file',JSON.stringify(events.filter(e=>e.type==='text-delta').map(e=>e.text)));
      assert.equal(events.find(e=>e.type==='permission-decided')?.decision,decision);
      const file=path.join(workspaceDir,decision+'.txt');
      if(decision==='allow') assert.equal((await readFile(file,'utf8')).trim(),'HELLO');else await assert.rejects(readFile(file),{code:'ENOENT'});
      console.log('PASS',provider,'MCP write',decision);
    }
  }
  if(['all','stop'].includes(scenario)) {
    const controller=new AbortController(), events=[];
    const broker=permissionBroker((_,e)=>{events.push(e);if(e.type==='permission-request') controller.abort();},30000,()=>settings);
    const session={id:randomUUID(),modelId,history:[{role:'user',text:'请用 write_file 工具在工作区创建 stop.txt，内容为 HELLO。'}]};
    await assert.rejects(runTurn({session,settings,event:e=>events.push(e),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]),requestPermission:broker.request}),{name:'AbortError'});
    assert.equal(events.find(e=>e.type==='permission-decided')?.by,'stop');
    await assert.rejects(readFile(path.join(workspaceDir,'stop.txt')),{code:'ENOENT'});
    console.log('PASS',provider,'stop pending write');
  }
  if(['all','order'].includes(scenario)) {
    const events=await turn('把 ADS 里第一单去店小秘找一下');
    const calls=events.filter(e=>e.type==='tool-call').map(e=>e.name);
    assert.ok(calls.includes('etsy_list_orders') && calls.indexOf('compare_order')>calls.indexOf('etsy_list_orders'),JSON.stringify(calls));
    assert.ok(calls.every(name=>['ads_list_envs','etsy_list_orders','etsy_get_order','compare_order','dxm_status','dxm_search_order'].includes(name)),JSON.stringify(calls));
    assert.ok(!events.some(e=>e.type==='permission-request'));
    assert.equal(events.find(e=>e.type==='tool-result' && e.name==='compare_order')?.data?.found,true);
    assert.ok(events.some(e=>e.type==='text-delta' && e.text.trim()));console.log('PASS',provider,'MCP order comparison');
  }
} finally {await rm(workspaceDir,{recursive:true,force:true});}
