import net from 'node:net';
import readline from 'node:readline';
import { definitions } from './orders-tools.mjs';
import { generalDefinitions } from './general-tools.mjs';
const tools=[...definitions,...generalDefinitions];

// MCP stdio 进程仅转发到本次会话的主进程。队列、浏览器访问和完整结果都留在主进程。
async function call(name, args) {
  const socket=net.createConnection(process.env.ORDER_ASSISTANT_PIPE);
  try {
    socket.setTimeout(660000,()=>socket.destroy(Error('工具调用超时')));
    socket.write(JSON.stringify({token:process.env.ORDER_ASSISTANT_NONCE,name,args})+'\n');
    socket.setEncoding('utf8');
    let raw=''; for await (const chunk of socket) raw+=chunk;
    return JSON.parse(raw);
  } finally { socket.destroy(); }
}
async function dispatch(req) {
  if(req.method==='initialize') return {protocolVersion:req.params?.protocolVersion || '2024-11-05',capabilities:{tools:{}},serverInfo:{name:'order-assistant',version:'1.0.0'}};
  if(req.method==='ping') return {};
  if(req.method==='tools/list') return {tools};
  if(req.method==='tools/call') {
    const result=await call(req.params.name,req.params.arguments || {});
    const {images=[],...response}=result;
    const content=[{type:'text',text:JSON.stringify(response)},...images.map(image=>({type:'image',...image}))];
    return {content,isError:result.ok===false};
  }
  throw Object.assign(Error('Unknown method'),{code:-32601});
}
for await (const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})) {
  let req;
  try { req=JSON.parse(line); if(req.id===undefined) continue;
    const result=await dispatch(req); process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result})+'\n');
  } catch(e) { process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req?.id ?? null,error:{code:e.code || -32603,message:e.message}})+'\n'); }
}
