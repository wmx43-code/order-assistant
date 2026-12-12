import fs from 'node:fs';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { definitions } from '../../tools/orders-tools.mjs';
import { generalDefinitions } from '../../tools/general-tools.mjs';
import { cliError, invokeCli } from './cli-process.mjs';
import { rpcConnection, runAcp } from './acp.mjs';
import { conversationInput } from '../session-context.mjs';

import { reviewTool } from '../../tools/review-tools.mjs';
import { runApiProvider } from './api-provider.mjs';
function resolveScopedMcp() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const dir of [here, path.resolve(here, '..')]) {
    const candidate = path.join(dir, 'scoped-mcp.mjs');
    const unpacked = candidate.replace(/(^|[\\/])app\.asar([\\/])/i, '$1app.asar.unpacked$2');
    if (fs.existsSync(unpacked)) return unpacked;
    if (fs.existsSync(candidate)) return candidate;
  }
  return fileURLToPath(new URL('./scoped-mcp.mjs', import.meta.url));
}
const scopedMcp = resolveScopedMcp();
const defaultTools=[...definitions,...generalDefinitions,reviewTool].map(t=>t.name);
async function broker(call, signal, maxSteps, names) {
  const nonce=randomUUID(), name='order-assistant-'+randomUUID();
  const pipe=process.platform==='win32'?'\\\\.\\pipe\\'+name:path.join(os.tmpdir(),name+'.sock');
  const sockets=new Set(); let calls=0, comparisons=0;
  const server=net.createServer(socket=>{
    sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});socket.setEncoding('utf8');
    let pending='';
    const receive=async chunk=>{
      pending+=chunk; if(pending.length>800000) return socket.destroy(); if(!pending.includes('\n')) return;
      socket.off('data',receive);
      try {
        const msg=JSON.parse(pending); if(msg.token!==nonce || !names.has(msg.name)) return socket.destroy();
        signal.throwIfAborted();
        if(calls>=maxSteps || msg.name==='compare_order' && comparisons>=3) throw Error('已到本轮工具上限，请立即用已有结果总结。');
        calls++; if(msg.name==='compare_order') comparisons++;
        const result=await call(randomUUID(),msg.name,msg.args); socket.end(JSON.stringify(result));
      } catch(e) {socket.end(JSON.stringify({ok:false,error:e.message}));}
    };
    socket.on('data',receive);
  });
  server.listen(pipe); await once(server,'listening');
  return {env:{ELECTRON_RUN_AS_NODE:'1',ORDER_ASSISTANT_PIPE:pipe,ORDER_ASSISTANT_NONCE:nonce},close(){for(const s of sockets)s.destroy();server.close();}};
}
function json(line) {try {return JSON.parse(line);} catch {return {};}}
async function nativeInput(cli, model, messages, attachmentInput) {
  const input = conversationInput(messages).filter(block => block.text);
  if (!attachmentInput) return input;
  const caps = cli.models.find(m=>m.id===model)?.promptCapabilities || {};
  const blocks = await attachmentInput.blocks(caps,model);
  for (const block of blocks) {
    if (block.type==='image') {
      input.push(cli.id==='claude' ? {type:'image',source:{type:'base64',media_type:block.mimeType,data:block.data}} : {type:'image',url:`data:${block.mimeType};base64,${block.data}`});
    } else if (block.type==='resource') {
      const name = path.basename(fileURLToPath(block.resource.uri));
      input.push({type:'text',text:`[附件: ${name}]\n${block.resource.text}`});
    } else if (block.type==='text') input.push(block);
    // resource_link already has an accompanying text block naming the local path.
  }
  return input;
}
async function runClaude({cli,model,dir,cwd,server,prompt,messages,signal,event,maxSteps,permission,toolNames,restricted,attachmentInput,effort}) {
  const config=path.join(dir,'mcp.json'), system=path.join(dir,'system.txt');
  await writeFile(config,JSON.stringify({mcpServers:server ? {orders:server} : {}}),{mode:0o600});
  await writeFile(system,prompt,{mode:0o600});
  const allowed=[...toolNames].map(t=>'mcp__orders__'+t);
  const args=['-p','--input-format','stream-json','--output-format','stream-json','--verbose','--include-partial-messages','--permission-mode','default','--permission-prompt-tool','stdio','--mcp-config',config,...(allowed.length?['--allowedTools',allowed.join(',')]:[]),'--no-session-persistence','--max-turns',String(maxSteps+2),'--append-system-prompt-file',system];
  if (restricted) args.push('--strict-mcp-config','--tools','');
  if(model!=='default') args.push('--model',model);
  if(effort) args.push('--effort',effort);
  let result,streamed=false,assistant='';
  const blocks=await nativeInput(cli,model,messages,attachmentInput);
  const content=!attachmentInput && blocks.length===1 ? blocks[0].text : blocks;
  const input=stdin=>stdin.write(JSON.stringify({type:'user',message:{role:'user',content},parent_tool_use_id:null})+'\n');
  await invokeCli(cli,args,{cwd,signal,timeout:1200000,input,async onLine(line,stdin) {
    const j=json(line);
    if(j.type==='system' && j.subtype==='api_retry' && Number(j.attempt)>=3) {
      stdin.end();
      throw cliError(cli, `API 连接重试失败（${j.error || j.error_status || 'unknown'}）`);
    }
    if(j.type==='control_request' && j.request?.subtype==='can_use_tool') {
      const req=j.request;
      let response;
      try { await permission({toolCallId:req.tool_use_id,title:req.tool_name,rawInput:req.input}); response={behavior:'allow',updatedInput:req.input}; }
      catch { response={behavior:'deny',message:'用户拒绝了本次操作'}; }
      if (!signal.aborted) stdin.write(JSON.stringify({type:'control_response',response:{subtype:'success',request_id:j.request_id,response}})+'\n');
      return;
    }
    const d=j.event?.delta;
    if(j.type==='stream_event' && d?.type==='text_delta') {streamed=true;event({type:'text-delta',text:d.text});}
    if(j.type==='assistant') assistant=j.message?.content?.filter(c=>c.type==='text').map(c=>c.text).join('') || assistant;
    if(j.type==='result') {result=j;stdin.end();if(j.is_error) throw cliError(cli,j.result || j.subtype);}
  }});
  if(!result) throw Error('Claude 回复提前结束');
  if(!streamed && (result.result || assistant)) event({type:'text-delta',text:result.result || assistant});
}
async function runCodex({cli,model,cwd,server,prompt,messages,signal,event,permission,restricted,attachmentInput,effort}) {
  const input=await nativeInput(cli,model,messages,attachmentInput);
  const args=['app-server','--stdio'];
  const config=server ? {'mcp_servers.orders.command':server.command,'mcp_servers.orders.args':server.args,'mcp_servers.orders.default_tools_approval_mode':'approve','mcp_servers.orders.tool_timeout_sec':660} : {};
  if (restricted) Object.assign(config, {'features.shell_tool':false, 'web_search':'disabled'});
  for(const [key,value] of Object.entries(server?.env || {})) config['mcp_servers.orders.env.'+key]=value;
  for(const [key,value] of Object.entries(config)) args.push('-c',key+'='+JSON.stringify(value));
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(1200000)]);
  let finish, streamed=false;
  const completed=new Promise(resolve=>{finish=resolve;});
  function notify(method,params) {
    if (method==='item/agentMessage/delta' && params.delta) {streamed=true;event({type:'text-delta',text:params.delta});}
    if (method==='item/completed' && params.item?.type==='agentMessage') {
      if(!streamed && params.item.text) event({type:'text-delta',text:params.item.text});
      streamed=false;
    }
    if (method==='turn/completed') finish(params.turn);
  }
  async function handleRequest(method,params) {
    const permissionsRequest=method==='item/permissions/requestApproval';
    const mcpApproval=method==='mcpServer/elicitation/request' && params._meta?.codex_approval_kind==='mcp_tool_call' && !Object.keys(params.requestedSchema?.properties || {}).length;
    if (!permissionsRequest && !mcpApproval && !['item/commandExecution/requestApproval','item/fileChange/requestApproval'].includes(method)) return;
    const title=mcpApproval?'调用 MCP 工具':permissionsRequest?'申请权限':method.includes('commandExecution')?'执行命令':'修改文件';
    let approved=false;
    try {await permission({toolCallId:params.itemId,title,rawInput:params}); approved=true;} catch {}
    if (mcpApproval) return {action:approved?'accept':'decline',content:approved?{}:null};
    if (permissionsRequest) return {permissions:approved ? params.permissions : {},scope:'turn'};
    return {decision:approved?'accept':'decline'};
  }
  const conn=rpcConnection(cli,{cwd,args,signal:deadline,handleRequest,notify});
  try {
    await conn.request('initialize',{clientInfo:{name:'desktop_assistant',version:'1.0'},capabilities:{experimentalApi:true}});
    conn.notify('initialized');
    const {thread}=await conn.request('thread/start',{cwd,model,ephemeral:true,approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'read-only',developerInstructions:prompt});
    await conn.request('turn/start',{threadId:thread.id,input,...(effort && {effort})});
    const turn=await Promise.race([completed,conn.exited.then(()=>null)]);
    deadline.throwIfAborted();
    if(turn?.status!=='completed') throw cliError(cli,turn?.error?.message || '');
  } finally {await conn.close();}
}
let apiToolCatalog;
let shopAliasNote = '';
async function loadApiToolDefs() {
  if (!apiToolCatalog) {
    const [mgr, auto, roles, skills] = await Promise.all([
      import('../manager.mjs'),
      import('../automations.mjs'),
      import('../shop-roles.mjs'),
      import('../skills/index.mjs'),
    ]);
    shopAliasNote = mgr.shopAliasInstruction || '';
    const roleTools = Object.values(roles.shopRoles || {}).flatMap(r => Array.isArray(r.tools) ? r.tools : []);
    apiToolCatalog = [
      ...definitions,
      ...generalDefinitions,
      roles.attachmentImageTool,
      reviewTool,
      ...(mgr.shopControlTools || []),
      mgr.setShopsTool,
      auto.manageAutomationTool,
      ...roleTools,
      skills.loadSkillTool,
      skills.startOrderSkillTool,
      skills.preShipCheckTool,
      skills.refreshLogisticsTool,
      skills.warehouseMoveTool,
    ].filter(Boolean);
  }
  return apiToolCatalog;
}
function serializeMcpTools(defs, names, boundTools) {
  return defs
    .filter(tool => tool?.name && names.has(tool.name))
    .map(tool => {
      if (tool.name === 'dxm_order_states' && boundTools) {
        return {
          name: tool.name,
          description: `读取绑定店铺在店小秘面板里的订单状态和各组数量。${shopAliasNote} 查询本店全部订单时省略 envId 和 orderIds，指定订单时传真实订单号。`,
          inputSchema: tool.inputSchema,
        };
      }
      return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
    });
}
const adapters={claude:runClaude,codex:runCodex};
export async function runCli({cli,model,settings,messages,signal,event,call,cwd,onClose,permission,tools,extraTools = [],attachmentInput,effort}) {
  if (cli?.kind === 'api') {
    const maxSteps = settings?.maxSteps ?? 50;
    const names = new Set(tools ?? [...defaultTools, ...extraTools]);
    const defs = await loadApiToolDefs();
    const toolDefs = defs.filter(t => t?.name && names.has(t.name));
    const prompt = messages[0].content + (!toolDefs.length ? '\n仅根据消息作答。' : '\n需要读写文件、操作网页或查订单时，请调用提供的工具函数。');
    try {
      await runApiProvider({ cli, model, prompt, messages, signal, event, call, maxSteps, toolDefs, attachmentInput });
    } finally {
      onClose();
    }
    return;
  }
  const dir=await mkdtemp(path.join(os.tmpdir(),'desktop-agent-'));let bridge;
  try {
    const maxSteps=settings.maxSteps??50;
    const names = new Set(tools ?? [...defaultTools, ...extraTools]);
    let server;
    if (names.size) {
      const defs = await loadApiToolDefs();
      const toolsFile = path.join(dir, 'tools.json');
      await writeFile(toolsFile, JSON.stringify(serializeMcpTools(defs, names, Boolean(tools))), { mode: 0o600 });
      bridge=await broker(call,signal,maxSteps,names);
      server={command:process.execPath,args:[scopedMcp],env:{...bridge.env,ORDER_ASSISTANT_TOOLS:JSON.stringify([...names]),ORDER_ASSISTANT_TOOLS_FILE:toolsFile,ORDER_BOUND_TOOLS:tools ? '1' : '0'}};
    }
    const adapter=adapters[cli.id] || runAcp;
    const prompt=messages[0].content+(!server ? '\n仅根据消息作答。' : tools ? '\n只使用本轮 orders MCP 服务列出的工具。' : '\n应用工具均在 orders MCP 服务。用户要求应用读写文件、操作网页或查订单时，调用 orders 中对应的工具，由应用展示结果及确认卡片。');
    await adapter({cli,model,dir,cwd:cwd || dir,server,prompt,messages,signal,event,maxSteps,permission,toolNames:names,restricted:!!tools,attachmentInput,effort});
  } finally {onClose();bridge?.close();await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100});}
}
