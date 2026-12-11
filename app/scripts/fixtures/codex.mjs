// Electron smoke uses the same model discovery, app-server thread and MCP transport as a real turn.
import readline from 'node:readline';
import {spawn} from 'node:child_process';
const args=process.argv.slice(2);
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const threadId='fixture-thread';
async function runTurn(text) {
  if(text.startsWith('[')) text=JSON.parse(text).at(-1).content;
  const config={};
  for(let i=0;i<args.length-1;i++) if(args[i]==='-c') {
    const override=args[++i], split=override.indexOf('=');
    if(override.startsWith('mcp_servers.orders.')) config[override.slice('mcp_servers.orders.'.length,split)]=JSON.parse(override.slice(split+1));
  }
  const env={...process.env};for(const [key,value] of Object.entries(config)) if(key.startsWith('env.')) env[key.slice(4)]=value;
  const mcp=spawn(config.command,config.args,{env,windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=readline.createInterface({input:mcp.stdout})[Symbol.asyncIterator]();
  async function call(id,name) {
    mcp.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name:'write_file',arguments:{path:name+'.txt',content:'harmless'}}})+'\n');
    const {value}=await lines.next();return JSON.parse(value).result;
  }
  try {
    await call(1,text.trim());
    if(!(await call(2,'over-limit')).isError) throw Error('工具上限未生效');
    send({method:'item/completed',params:{threadId,item:{type:'agentMessage',text:'已根据工具结果汇总。'}}});
    send({method:'turn/completed',params:{threadId,turn:{id:'fixture-turn',status:'completed'}}});
  } finally {mcp.stdin.end();}
}
if(args.includes('--version')) console.log('codex 1.0.0');
else if(args[0]==='login') process.exitCode=0;
else if(args[0]==='app-server') {
  for await(const line of readline.createInterface({input:process.stdin})) {
    const msg=JSON.parse(line);
    if(msg.method==='initialize') send({id:msg.id,result:{}});
    if(msg.method==='model/list') send({id:msg.id,result:{data:[{model:'fixture',displayName:'Fixture',isDefault:true},{model:'second',displayName:'Second'}],nextCursor:null}});
    if(msg.method==='thread/start') send({id:msg.id,result:{thread:{id:threadId}}});
    if(msg.method==='turn/start') {
      send({id:msg.id,result:{turn:{id:'fixture-turn',status:'inProgress'}}});
      await runTurn(msg.params.input[0].text);
    }
  }
} else process.exitCode=1;
