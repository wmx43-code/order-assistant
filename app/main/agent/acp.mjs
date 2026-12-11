import { createInterface } from 'node:readline';
import os from 'node:os';
import { startCli, stopCli, cliError } from './cli-process.mjs';
import { effortOptions } from './effort.mjs';
import { conversationInput } from '../session-context.mjs';

// Structured chat launch commands from Orca's ACP launch registry and provider specs.
export const acpArgs = {
  antigravity:['acp'], grok:['agent','stdio'], opencode:['acp'], opencode2:['acp'],
  dsh:['--profile','acp'], copilot:['--acp'], 'cursor-agent':['--disable-auto-update','acp'],
  qwen:['--acp'], 'kiro-cli':['acp','--agent-engine','v3','--auth-method','cli'],
  droid:['exec','--output-format','acp'], auggie:['--acp'], cline:['--acp'], goose:['acp'],
  kilo:['acp'], kimi:['acp'], hermes:['acp'], devin:['acp','--process-model','in-process'],
  codebuddy:['--acp'], qoderclicn:['--acp'], mimo:['acp'], omp:['acp']
};

export function rpcConnection(cli, {cwd, signal, permission, notify, handleRequest, args = acpArgs[cli.id], env = {}}) {
  signal.throwIfAborted();
  const child = startCli(cli, args, {cwd, env});
  const exited = new Promise(resolve => child.once('close', resolve));
  const pending = new Map();
  let sequence = 0, failure, stopping, stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  function close(error = Error(`${cli.name} ACP 会话已关闭`)) {
    if (failure) return;
    failure = error;
    signal.removeEventListener('abort', abort);
    for (const {reject} of pending.values()) reject(error);
    pending.clear();
    stopping = stopCli(child);
  }
  const abort = () => close(signal.reason);
  signal.addEventListener('abort', abort, {once:true});
  child.once('error', close);
  child.once('close', code => close(code ? cliError(cli,stderr) : undefined));
  const send = data => child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...data}) + '\n');
  createInterface({input:child.stdout, crlfDelay:Infinity}).on('line', async line => {
    if (failure || !line.trim()) return;
    try {
      const msg = JSON.parse(line);
      if (!msg.method) {
        const wait = pending.get(msg.id);
        if (!wait) return;
        pending.delete(msg.id);
        if (msg.error) wait.reject(Error(`${cli.name} ${wait.method}: ${msg.error.message}`));
        else wait.resolve(msg.result);
      } else if (msg.id === undefined) notify?.(msg.method, msg.params);
      else if (msg.method === 'session/request_permission') {
        const options = msg.params.options || [];
        let option;
        if (permission && options.some(o => o.kind === 'allow_once')) {
          try { await permission(msg.params.toolCall); option = options.find(o => o.kind === 'allow_once'); }
          catch { option = options.find(o => o.kind === 'reject_once'); }
        }
        if (!failure) send({id:msg.id,result:{outcome:option ? {outcome:'selected',optionId:option.optionId} : {outcome:'cancelled'}}});
      } else {
        const result = await handleRequest?.(msg.method,msg.params);
        if (!failure) send(result === undefined ? {id:msg.id,error:{code:-32601,message:'Method not supported'}} : {id:msg.id,result});
      }
    } catch (error) { close(error); }
  });
  return {exited, notify:(method,params)=>send({method,params}), close: async () => { close(); await Promise.all([exited,stopping]); }, request(method, params) {
    if (failure) return Promise.reject(failure);
    const id = ++sequence;
    return new Promise((resolve,reject) => { pending.set(id,{method,resolve,reject}); send({id,method,params}); });
  }};
}

export async function withAcpSession(cli, options, use) {
  const env = cli.id === 'antigravity' ? {AGY_CLI_DISABLE_AUTO_UPDATE:'true'} : cli.id.startsWith('opencode') ? {OPENCODE_CLIENT:'acp'} : {};
  // The OpenCode server can outlive its client. session/new supplies the actual workspace.
  const cwd=cli.id.startsWith('opencode') ? os.tmpdir() : options.cwd;
  const conn = rpcConnection(cli, {...options, cwd, env:{...env, ...options.env}});
  try {
    const init = await conn.request('initialize',{protocolVersion:1,clientInfo:{name:'desktop-assistant',version:'1.0'},clientCapabilities:{}});
    if (cli.id === 'grok') {
      const methods = init.authMethods?.map(m => m.id) || [];
      const method = process.env.XAI_API_KEY && methods.includes('xai.api_key') ? 'xai.api_key' : methods.includes('cached_token') ? 'cached_token' : '';
      if (method) await conn.request('authenticate',{methodId:method});
    }
    const session = await conn.request('session/new',{cwd:options.cwd,mcpServers:options.servers || []});
    try { return await use(conn,session,init); }
    finally {
      if (!options.signal.aborted && init.agentCapabilities?.sessionCapabilities?.close) {
        await conn.request('session/close',{sessionId:session.sessionId}).catch(()=>{});
      }
    }
  } finally { await conn.close(); }
}

function modelConfig(session) {
  return session.configOptions?.find(o => o.category === 'model' || o.id === 'model');
}
function modelRow(id, label, meta = {}) {
  const efforts = effortOptions(meta?.reasoningEfforts);
  const current = String(meta?.reasoningEffort ?? '').trim();
  return {id,label,...(efforts.length && {efforts}),...(efforts.length && current && efforts.some(o=>o.id===current) && {defaultEffort:current})};
}
export function sessionModels(session) {
  const config = modelConfig(session);
  const options = (config?.options || []).flatMap(o => o.options || [o]);
  const current = config?.currentValue || session.models?.currentModelId;
  const meta = new Map((session.models?.availableModels || []).map(row => [row.modelId, row._meta || {}]));
  const models = options.length ? options.map(o => modelRow(o.value, o.name || o.value, meta.get(o.value))) : (session.models?.availableModels || []).map(o => modelRow(o.modelId, o.name || o.modelId, o._meta));
  return models.filter(row=>row.id).sort((a,b)=>Number(b.id===current)-Number(a.id===current));
}
// ACP 用类别为 thought_level 的会话配置表示思考程度（如 Antigravity 的 thought_level、Grok 的 reasoning_effort）。
export function thoughtConfig(session) {
  return session.configOptions?.find(o => o.category === 'thought_level');
}
export function sessionEfforts(session) {
  const config = thoughtConfig(session);
  const efforts = effortOptions((config?.options || []).flatMap(o => o.options || [o]));
  const current = String(config?.currentValue ?? '').trim();
  return {efforts, ...(current && efforts.some(o=>o.id===current) && {defaultEffort:current})};
}
// 模型自带档位时优先用模型的；否则用会话级 thought_level（Antigravity 等档位独立于模型）。
export function withEffortOptions(models, session) {
  const {efforts, defaultEffort} = sessionEfforts(session);
  if (!efforts.length) return models;
  return models.map(model => {
    const own = Array.isArray(model.efforts) && model.efforts.length ? model.efforts : null;
    const list = own || efforts;
    const fallback = !model.defaultEffort && defaultEffort && list.some(o=>o.id===defaultEffort) ? defaultEffort : undefined;
    return {...model, ...(!own && {efforts}), ...(model.defaultEffort || fallback ? {defaultEffort:model.defaultEffort || fallback} : {})};
  });
}
export async function runAcp({cli, model, cwd, server, messages, prompt, signal, event, permission, toolNames, attachmentInput, effort}) {
  const servers = server ? [{name:'orders',command:server.command,args:server.args,env:Object.entries(server.env).map(([name,value])=>({name,value}))}] : [];
  let text = false;
  function notify(method, params) {
    const update = params?.update;
    if (method === 'session/update' && update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' && update.content.text) {
      text = true; event({type:'text-delta',text:update.content.text});
    }
  }
  const deadline = AbortSignal.any([signal,AbortSignal.timeout(1200000)]);
  function requestPermission(tool) {
    const input = tool.rawInput;
    // These dialects ask twice for our MCP calls. The orders server itself requests the app's decision.
    if (cli.id === 'antigravity' && tool.name === 'call_mcp_tool' && input?.ServerName === 'orders' && toolNames.has(input.ToolName)) return;
    if (cli.id === 'grok' && tool._meta?.['x.ai/tool']?.name === 'use_tool' && input?.variant === 'UseTool' && input.tool_name?.startsWith('orders__') && toolNames.has(input.tool_name.slice('orders__'.length))) return;
    return permission(tool);
  }
  await withAcpSession(cli,{cwd,signal:deadline,servers,notify,permission:requestPermission},async (conn,session,init) => {
    const sessionId = session.sessionId, config = modelConfig(session);
    if (model !== 'default' && model !== (config?.currentValue || session.models?.currentModelId)) {
      if (config) await conn.request('session/set_config_option',{sessionId,configId:config.id,value:model});
      else await conn.request('session/set_model',{sessionId,modelId:model});
    }
    // 模型切换后重新应用会话选择的思考程度；设置失败只记录日志，本轮改用默认档位。
    const thought = thoughtConfig(session);
    if (effort && (thought?.options || []).flatMap(o => o.options || [o]).some(o => String(o.value ?? o.id) === effort)) {
      try { await conn.request('session/set_config_option',{sessionId,configId:thought.id,value:effort}); }
      catch (error) { console.warn(`设置思考程度 ${effort} 失败，使用默认档位（${error.message}）`); }
    }
    const input = conversationInput(messages).filter(block => block.text);
    const blocks = attachmentInput ? await attachmentInput.blocks(init.agentCapabilities?.promptCapabilities || {},model) : [];
    deadline.throwIfAborted();
    const result = await conn.request('session/prompt',{sessionId,prompt:[{type:'text',text:prompt},...input,...blocks]});
    if (result?.stopReason === 'refusal' || !text) throw Error(`${cli.name} 未返回回复（${result?.stopReason || '会话中断'}）`);
  });
}
