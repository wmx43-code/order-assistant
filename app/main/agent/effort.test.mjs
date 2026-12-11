import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { chooseEffort, effortFor } from './effort.mjs';
import { claudeCatalog, codexCatalog } from './cli-detect.mjs';
import { sessionEfforts, sessionModels, withEffortOptions } from './acp.mjs';
import { openStore } from '../store.mjs';
import { shopDispatcher } from '../manager.mjs';

test('Claude 和 Codex 的模型目录带出思考程度', () => {
  const claude = claudeCatalog([
    {value:'default',resolvedModel:'m-default',displayName:'Default',supportsEffort:true,supportedEffortLevels:['low','medium','high','xhigh','max']},
    {value:'plain',displayName:'Plain',supportsEffort:false},
    {value:'disabled',disabled:true,supportsEffort:true,supportedEffortLevels:['high']},
  ]);
  assert.deepEqual(claude.map(m=>m.id),['default','m-default','plain']);
  assert.deepEqual(claude[0].efforts,[{id:'low',label:'低'},{id:'medium',label:'中'},{id:'high',label:'高'},{id:'xhigh',label:'极高'},{id:'max',label:'最高'}]);
  assert.deepEqual(claude[1].efforts,claude[0].efforts);
  assert.equal(claude[2].efforts,undefined);

  const codex = codexCatalog([
    {model:'gpt-x',displayName:'X',isDefault:true,inputModalities:['text','image'],supportedReasoningEfforts:[{reasoningEffort:'low',description:'fast'},{reasoningEffort:'ultra',description:'delegate'}],defaultReasoningEffort:'ultra'},
    {model:'gpt-y',displayName:'Y',isDefault:false,supportedReasoningEfforts:[],defaultReasoningEffort:'low'},
  ]);
  assert.deepEqual(codex.map(m=>m.id),['gpt-x','gpt-y']);
  assert.deepEqual(codex[0].efforts.map(o=>o.id),['low','ultra']);
  assert.equal(codex[0].defaultEffort,'ultra');
  assert.equal(codex[0].image,true);
  assert.equal(codex[0].recommended,true);
  assert.equal(codex[1].efforts,undefined);
});

test('ACP 会话从 thought_level 读取档位，模型自带档位优先', () => {
  const session = {
    configOptions: [
      {id:'model',category:'model',currentValue:'m1',options:[{value:'m1',name:'M1'},{value:'m2',name:'M2'}]},
      {id:'thought_level',category:'thought_level',currentValue:'high',options:[{value:'low',name:'Low'},{value:'medium',name:'Medium'},{value:'high',name:'High'},{value:'xhigh',name:'Extra'}]},
    ],
    models: {currentModelId:'m1',availableModels:[
      {modelId:'m1',_meta:{reasoningEffort:'medium',reasoningEfforts:[{id:'low',label:'Low'},{id:'medium',label:'Medium'},{id:'high',label:'High'}]}},
      {modelId:'m2',_meta:{reasoningEffort:'high',reasoningEfforts:[{id:'high',label:'High'},{id:'low',label:'Low'}]}},
    ]},
  };
  const models = sessionModels(session);
  assert.deepEqual(models.map(m=>m.id),['m1','m2']);
  assert.deepEqual(models[0].efforts.map(o=>o.id),['low','medium','high']);
  assert.equal(models[0].defaultEffort,'medium');
  assert.equal(models[1].defaultEffort,'high');
  assert.deepEqual(sessionEfforts(session),{efforts:[{id:'low',label:'低'},{id:'medium',label:'中'},{id:'high',label:'高'},{id:'xhigh',label:'极高'}],defaultEffort:'high'});

  // 模型没有自带档位时（Antigravity 的档位独立于模型），用会话级 thought_level。
  const fallback = withEffortOptions([{id:'gemini',label:'Gemini'}], session);
  assert.deepEqual(fallback[0].efforts,sessionEfforts(session).efforts);
  assert.equal(fallback[0].defaultEffort,'high');
  // 模型自带档位时不覆盖。
  const own = [{id:'grok',label:'Grok',efforts:[{id:'low',label:'低'}],defaultEffort:'low'}];
  assert.deepEqual(withEffortOptions(own, session), own);
  assert.deepEqual(withEffortOptions([{id:'plain',label:'Plain'}], {configOptions:[]}), [{id:'plain',label:'Plain'}]);
});

test('chooseEffort 只接受当前模型声明的档位', () => {
  const model = {efforts:[{id:'low',label:'低'},{id:'high',label:'高'}]};
  assert.equal(chooseEffort(model,'high'),'high');
  assert.throws(()=>chooseEffort(model,'max'),/该思考程度不适用于当前模型/);
  assert.throws(()=>chooseEffort({},'high'),/当前模型不支持调整思考程度/);
  assert.equal(effortFor(model,'low'),'low');
  assert.equal(effortFor(model,'max'),undefined);
  assert.equal(effortFor(undefined,'low'),undefined);
});

test('会话的思考程度写入会话文件并在重开后保留', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'effort-session-'));
  try {
    writeFileSync(path.join(dir,'settings.json'),JSON.stringify({workspaceDir:dir}));
    const store = openStore(dir);
    const session = store.createSession({modelId:'claude:default',title:'测试'});
    session.effort = 'xhigh';
    store.save(session);
    assert.equal(openStore(dir).get(session.id).effort,'xhigh');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

// 用模拟的 CLI 传输验证启动参数：Claude 走 --effort，Codex 走 turn/start.effort。
test('runCli 把思考程度传给 Claude 和 Codex', async t => {
  const cliUrl = new URL('./cli.mjs',import.meta.url).href;
  const calls = {claude:[],codex:[]};
  globalThis.effortMocks = {
    './cli-process.mjs': {
      invokeCli: async (cli,args,{onLine}) => {
        calls.claude.push({cli,args});
        const stdin = {write(){},end(){}};
        if (onLine) await onLine(JSON.stringify({type:'result',result:'OK'}),stdin);
        return '';
      },
      cliError: (cli,detail) => Error(`${cli.name}: ${detail}`),
    },
    './acp.mjs': {
      runAcp: async () => { throw Error('不应使用 ACP'); },
      rpcConnection: (cli,options) => {
        const requests = [];
        calls.codex.push({cli,options,requests});
        return {
          exited: new Promise(()=>{}),
          close: async () => {},
          notify: (method,params) => options.notify?.(method,params),
          request: (method,params) => {
            requests.push({method,params});
            if (method === 'initialize') return {};
            if (method === 'thread/start') return {thread:{id:'thread-1'}};
            if (method === 'turn/start') {
              options.notify('turn/completed',{turn:{status:'completed'}});
              return {turn:{id:'turn-1',status:'inProgress'}};
            }
            return {};
          },
        };
      },
    },
  };
  const hooks = registerHooks({resolve(specifier,context,next) {
    if (context.parentURL !== cliUrl || !Object.hasOwn(globalThis.effortMocks,specifier)) return next(specifier,context);
    const source = Object.keys(globalThis.effortMocks[specifier]).map(k => `export const ${k} = globalThis.effortMocks[${JSON.stringify(specifier)}].${k};`).join('\n');
    return {url:'data:text/javascript,'+encodeURIComponent(source),shortCircuit:true};
  }});
  const dir = mkdtempSync(path.join(os.tmpdir(),'effort-run-'));
  t.after(() => { hooks.deregister(); delete globalThis.effortMocks; rmSync(dir,{recursive:true,force:true}); });
  const {runCli} = await import(cliUrl);
  const base = {settings:{},messages:[{role:'system',content:'system'},{role:'user',content:'hello'}],
    signal:new AbortController().signal,event:()=>{},permission:()=>{throw Error('无需权限');},tools:[],cwd:dir,onClose:()=>{}};

  const claudeCli = {id:'claude',name:'Claude Code',models:[{id:'m',label:'M',efforts:[{id:'high',label:'高'}]}]};
  await runCli({...base,cli:claudeCli,model:'m',effort:'high'});
  assert.equal(calls.claude.length,1);
  const args = calls.claude[0].args;
  assert.equal(args[args.indexOf('--effort')+1],'high');
  await runCli({...base,cli:claudeCli,model:'m'});
  assert.equal(calls.claude[1].args.includes('--effort'),false);

  const codexCli = {id:'codex',name:'Codex',models:[{id:'gpt',label:'GPT',efforts:[{id:'ultra',label:'极限'}]}]};
  await runCli({...base,cli:codexCli,model:'gpt',effort:'ultra'});
  const first = calls.codex[0].requests.find(request=>request.method==='turn/start');
  assert.equal(first.params.effort,'ultra');
  assert.deepEqual(first.params.input,[{type:'text',text:'hello'}]);
  await runCli({...base,cli:codexCli,model:'gpt'});
  const second = calls.codex[1].requests.find(request=>request.method==='turn/start');
  assert.equal('effort' in second.params,false);
});

test('店铺子会话默认沿用管家的思考程度', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(),'effort-manager-'));
  try {
    writeFileSync(path.join(dir,'settings.json'),JSON.stringify({workspaceDir:dir}));
    const store = openStore(dir);
    const manager = store.createSession({role:'manager',managedShops:['env-1']});
    manager.effort = 'high';
    store.save(manager);
    const router = shopDispatcher({store,emit:()=>{},runChild:async()=>'已查询'});
    const receipt = await router.dispatch({managerId:manager.id,shop:{name:'North',envId:'env-1'},text:'查询'});
    assert.equal(receipt.ok,true);
    assert.equal(store.get(receipt.childId).effort,'high');
    // 子会话自己选过档位时保持自己的选择。
    const child = store.get(receipt.childId);
    child.effort = 'low';
    store.save(child);
    await router.dispatch({managerId:manager.id,shop:{name:'North',envId:'env-1'},text:'再查询'});
    assert.equal(store.get(receipt.childId).effort,'low');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
