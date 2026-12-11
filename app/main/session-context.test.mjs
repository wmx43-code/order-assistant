import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { openStore } from './store.mjs';
import { contextBudget, contextMessages, conversationInput, persistCompaction } from './session-context.mjs';

const system = '桌面助手';
const signal = new AbortController().signal;
const input = (text,role='user') => ({role,text});
function history() {
  return [input('先保留虚构订单 754321，偏好蓝纸。\npassword: example-only\n稍后复核。'),
    {role:'tool',toolResult:{name:'dxm_order_states',ok:true,data:{orders:[{orderId:'754321',state:'待复核'}]}}},
    {role:'assistant',toolCalls:[{name:'read_file',args:{path:'a'}}]},
    ...Array.from({length:12}, (_,i) => input(`记录 ${i} `+'一段记录。'.repeat(55), i%2 ? 'assistant' : 'user')),
    input('保留此原文。')];
}
function options(session, extra={}) {
  return {session,system,signal,budget:4096,commit:(fields,notice)=>persistCompaction(session,fields,notice,()=>{}), ...extra};
}

function setBudget(t, value) {
  const previous = process.env.ORDER_CONTEXT_TOKENS;
  t.after(() => {
    if (previous === undefined) delete process.env.ORDER_CONTEXT_TOKENS;
    else process.env.ORDER_CONTEXT_TOKENS = previous;
  });
  if (value === undefined) delete process.env.ORDER_CONTEXT_TOKENS;
  else process.env.ORDER_CONTEXT_TOKENS = value;
}

test('CLI 请求独立传递本轮原文，摘要和历史附件留在参考块', async () => {
  const session={summary:'旧对话曾确认另一批订单',summarizedUpTo:1,history:[
    input('已压缩的旧记录'),
    {role:'user',text:'看附件',attachments:[{name:'样品.txt'}]},
    input('是否保存这批样品？','assistant'),
    {role:'user',text:'「确认保存 JPG」',attachments:[{name:'本轮补图.png'}]},
  ]};
  const messages=await contextMessages(options(session,{attachmentPath:attachment=>`/fixture/${attachment.name}`}));
  const [context,current]=conversationInput(messages);
  assert.match(context.text,/早期对话摘要（历史记录）/u);
  assert.match(context.text,/样品\.txt/u);
  assert.doesNotMatch(context.text,/确认保存 JPG|本轮补图/u);
  assert.deepEqual(current,{type:'text',text:'「确认保存 JPG」'});
  assert.deepEqual(conversationInput(messages.slice(-1)),[current]);
});

const defaultBudget = 200_000;

test('预算默认 200,000，允许至少 4096 的整数覆盖', t => {
  setBudget(t);
  assert.equal(contextBudget(), defaultBudget);
  for (const invalid of ['invalid', '4095', '4096.5']) {
    process.env.ORDER_CONTEXT_TOKENS = invalid;
    assert.equal(contextBudget(), defaultBudget);
  }
  for (const valid of ['4096', '300000']) {
    process.env.ORDER_CONTEXT_TOKENS = valid;
    assert.equal(contextBudget(), Number(valid));
  }
});

test('200,000 个估算 token 保留全部原文，多一个才压缩，大段 Unicode 可分批总结', async t => {
  setBudget(t);
  // Two message headers cost 16, the fixed overhead 24, and the last message one token.
  const first = '🌱'.repeat(Math.floor((defaultBudget - 41) / 3)) + 'abc'.repeat((defaultBudget - 41) % 3);
  const session = {history:[input(first), input('end')]};
  const opts = options(session, {system:'', budget:undefined, summarize:assert.fail});
  assert.equal((await contextMessages(opts))[1].content, first);
  session.history[0].text += 'x';
  const batches = [];
  const summary = '摘'.repeat(2000);
  const messages = await contextMessages({...opts, summarize:(_instruction, content) => {
    batches.push(content.split('早期记录：\n')[1].trimEnd());
    return summary;
  }});
  assert.ok(batches.length > 1);
  assert.ok(batches.every(part => part.isWellFormed()));
  assert.equal(batches.join(''), `user: ${first}x`);
  assert.equal(session.summary, summary);
  assert.equal(messages.at(-1).content, 'end');
});

test('压缩通常保留剩余预算的 55%，为较长的最近四条留空间', async () => {
  for (const [tokensPerRow, count, retained] of [[4096, 49, 26], [36_000, 6, 4], [45_000, 5, 3]]) {
    const history = Array.from({length:count}, (_, i) => input(String(i).padStart(3 * (tokensPerRow - 8), ' ')));
    const session = {history};
    const messages = await contextMessages(options(session, {system:'', budget:defaultBudget, summarize:() => '摘要'}));
    assert.equal(session.summarizedUpTo, count - retained);
    assert.deepEqual(messages.slice(2).map(m => m.content), history.slice(count - retained, count).map(m => m.text));
  }
});

test('预算内的短记录超过四十条也全部发给模型',async()=>{
  const session={history:Array.from({length:65},(_,i)=>input(String(i)))};
  const result=await contextMessages(options(session,{summarize:assert.fail}));
  assert.deepEqual(result.slice(1).map(m=>m.content),session.history.map(m=>m.text));
  assert.equal(session.summary,undefined);
});

test('超预算合并早期订单和决定，持久记录和广播内容相同，重开后复用摘要',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'context-store-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({workspaceDir:path.join(dir,'workspace')}));
  const store=openStore(dir), session=store.createSession({role:'chat',modelId:'codex:gpt-6.2-sol'});
  session.history=history();
  session.history[0].permissionDecisions=[{tool:'write_file',action:'修改清单',decision:'deny'},{tool:'shell',action:'检查目录',decision:'allow'}];
  const original=structuredClone(session.history), requests=[];
  const shop={displayName:'甲店',name:'ExampleShop',envId:'test-env'};
  let sent;
  const messages=await contextMessages(options(session,{shop,
    summarize:(instruction,content)=>{
      assert.match(instruction,/历史批准/); requests.push(content);
      return '订单 754321 待复核，偏好蓝纸。\n密码: must-not-persist';
    },
    commit(fields,notice){
      persistCompaction(session,fields,notice,store.save);
      sent={type:'compacted',sessionId:session.id,message:notice};
      const disk=JSON.parse(fs.readFileSync(path.join(dir,'sessions',session.id+'.json')));
      assert.deepEqual(disk.history.at(-1),sent.message);
    }}));
  const source=requests.join('\n');
  for(const value of ['甲店','ExampleShop','test-env','754321','待复核','deny','allow','稍后复核']) assert.ok(source.includes(value),value);
  assert.doesNotMatch(source,/example-only/);assert.doesNotMatch(session.summary,/must-not-persist/);
  assert.match(messages[1].content,/蓝纸/);assert.equal(messages.at(-1).content,'保留此原文。');
  assert.ok(!messages.some(m=>m.content===original[0].text));assert.deepEqual(session.history.slice(0,-1),original);
  assert.equal(sent.message.kind,'compacted');assert.equal(sent.message.role,'notice');assert.match(sent.message.id,/^[\da-f-]{36}$/);assert.ok(Number.isSafeInteger(sent.message.at));
  const restored=openStore(dir).get(session.id);assert.equal(restored.summary,session.summary);assert.equal(restored.summarizedUpTo,session.summarizedUpTo);
  assert.deepEqual(restored.history.at(-1),sent.message);restored.history.push(input('继续'));
  const next=await contextMessages(options(restored,{summarize:assert.fail}));
  assert.ok(next[1].content.includes(session.summary));assert.equal(next.at(-1).content,'继续');assert.ok(!next.some(m=>m.content===sent.message.text));
});

test('再次超预算只合并旧摘要和游标之后的记录',async()=>{
  const session={summary:'早先的偏好为蓝纸',summarizedUpTo:1,history:[input('这条原文已经总结'),...history()]};
  const calls=[];
  await contextMessages(options(session,{summarize:(_i,content)=>{calls.push(content);return '蓝纸，新订单 754321';}}));
  assert.match(calls[0],/早先的偏好为蓝纸/);assert.doesNotMatch(calls.join('\n'),/这条原文已经总结/);
  assert.ok(session.summarizedUpTo>1);assert.equal(session.summary,'蓝纸，新订单 754321');
});

test('总结或落盘失败沿用旧摘要与最近原文，下一轮重试',async()=>{
  for(const failure of ['model','save']) {
    const session={id:'example',summary:'已记下买家偏好',summarizedUpTo:1,history:[input('very old'),...history()]};
    const before=structuredClone(session);const logs=[];
    const result=await contextMessages(options(session,{log:text=>logs.push(text),
      summarize:()=>{if(failure==='model')throw Error('temporary');return '新摘要';},
      commit:(fields,notice)=>persistCompaction(session,fields,notice,()=>{throw Error('disk');})}));
    assert.deepEqual(session,before);assert.equal(logs.length,1);assert.match(result[1].content,/已记下买家偏好/);
    assert.equal(result.at(-1).content,'保留此原文。');assert.ok(result.length < session.history.length);
    await contextMessages(options(session,{summarize:()=> '重试成功'}));assert.equal(session.summary,'重试成功');
  }
});

test('普通、管家与店铺共用同模型总结，自动化仅发送当前任务，附件只在正式请求传入',async t=>{
  setBudget(t, '4096');
  const entry=new URL('./agent/index.mjs',import.meta.url).href;
  const calls=[];
  globalThis.recordContextCall=async args=>{
    calls.push(args);
    if (args.tools?.length===0 && !args.attachmentInput) args.event({type:'text-delta',text:'虚构订单 754321，使用蓝纸。'});
  };
  const mocks={'./cli.mjs':'export const runCli=globalThis.recordContextCall;',
    './cli-detect.mjs':`export const detectClis=async()=>[{id:'mock',available:true,models:[{id:'selected'}]}];export function noteCliFailure(){}`};
  const hooks=registerHooks({resolve(spec,ctx,next){
    return ctx.parentURL===entry && mocks[spec] ? {url:'data:text/javascript,'+encodeURIComponent(mocks[spec]),shortCircuit:true} : next(spec,ctx);
  }});
  t.after(()=>{hooks.deregister();delete globalThis.recordContextCall;});
  const {runTurn}=await import(entry);
  for(const binding of [{role:'chat'},{role:'manager',managedShops:['A']},{role:'chat',shop:{envId:'A',name:'Alpha'}}]){
    calls.length=0;
    const session={...binding,modelId:'mock:selected',history:[...history(),...history(),...history(),...history()]};
    session.history[0].attachments=[{id:'old',name:'old.csv'}];
    session.history.at(-1).attachments=[{id:'new',name:'new.csv'}];
    const attachmentInput={blocks:async()=>[]};
    const opts={session,signal,settings:{},event:()=>{},shopDisplayName:'甲店',attachmentInput,attachmentPath:a=>`/fixture/${a.name}`,
      commitCompaction:(fields,notice)=>persistCompaction(session,fields,notice,()=>{})};
    await runTurn(opts);
    const normal=calls.at(-1), summaries=calls.slice(0,-1);
    assert.ok(summaries.length);assert.equal(normal.attachmentInput,attachmentInput);
    for(const call of summaries){assert.deepEqual(call.tools,[]);assert.equal(call.model,normal.model);assert.equal(call.cli,normal.cli);assert.equal(call.attachmentInput,undefined);assert.equal(call.call,undefined);}
    assert.match(summaries[0].messages[1].content,/old\.csv/);assert.doesNotMatch(normal.messages.at(-1).content,/new\.csv/);assert.match(normal.messages[1].content,/使用蓝纸/);
    calls.length=0;session.history.push(input('本次自动化'));await runTurn({...opts,attachmentInput:undefined,automation:{id:'timer'}});
    assert.equal(calls.length,1);assert.deepEqual(calls[0].messages.slice(1),[{role:'user',content:'本次自动化'}]);
  }
});

test('取消总结不保存也不继续发送；多批旧历史保留首尾信息',async()=>{
  const ac=new AbortController(),session={history:history()};
  await assert.rejects(contextMessages(options(session,{signal:ac.signal,summarize:()=>{ac.abort();return '已结束';}})),{name:'AbortError'});
  assert.ok(!session.summary);
  session.history.unshift(input('开始'+'x'.repeat(22000)+'结束'));
  const parts=[];const messages=await contextMessages(options(session,{summarize:(_i,content)=>{parts.push(content);return '阶段摘要';}}));
  assert.ok(parts.length>1);assert.match(parts[0],/开始/);assert.ok(parts.some(p=>p.includes('结束')));assert.match(parts[1],/旧摘要：阶段摘要/);
  assert.equal(messages.at(-1).content,'保留此原文。');assert.equal(session.history.filter(m=>m.kind==='compacted').length,1);
});
