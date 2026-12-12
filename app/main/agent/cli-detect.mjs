import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { invokeCli, startCli, stopCli } from './cli-process.mjs';
import { acpArgs, sessionModels, withAcpSession, withEffortOptions } from './acp.mjs';
import { effortOptions } from './effort.mjs';
import { apiProvidersAsClis, readConnectorsConfig } from './connectors.mjs';

// The installed TUI and its launcher may have different names. Keep model IDs independent of install paths.
const candidates = [
  ['codex','Codex'], ['antigravity','Antigravity CLI','agy'], ['claude','Claude Code'], ['grok','Grok Build'],
  ['copilot','GitHub Copilot CLI'], ['cursor-agent','Cursor Agent'], ['opencode','OpenCode'], ['opencode2','OpenCode 2'],
  ['qwen','Qwen Code'], ['kiro-cli','Kiro'], ['droid','Droid'], ['amp','Amp'], ['goose','Goose'], ['aider','Aider'],
  ['kimi','Kimi','kimi','kimi-code'], ['pi','Pi'], ['cline','Cline'], ['kilo','Kilo Code'], ['crush','Crush'],
  ['vibe','Mistral Vibe','vibe','mistral-vibe'], ['codebuddy','CodeBuddy','codebuddy','cbc'], ['qodercli','Qoder','qodercli','qoder'],
  ['qoderclicn','Qoder China','qoderclicn','qodercn'], ['dsh','DSH','dsh'], ['hermes','Hermes'],
  ['openclaw','OpenClaw'], ['codebuff','Codebuff'], ['devin','Devin'], ['auggie','Augment'], ['acli','Rovo Dev'],
  ['omp','Oh My Pi'], ['traecli','Trae CLI'], ['mcode','MiniMax Code'], ['reasonix','Reasonix'], ['jcode','Jcode'],
  ['freebuff','Freebuff'], ['ante','Ante'], ['autohand','AutoHand'], ['openclaude','OpenClaude'], ['muse','Muse'],
  ['zcode','ZCode'], ['mimo','MiMo'], ['prime-agent','Prime Agent'], ['command-code','Command Code'], ['cn','Continue']
];
function searchDirs() {
  const home = os.homedir();
  const dirs = [...(process.env.PATH || '').split(path.delimiter), ...['.local/bin','.cargo/bin','.opencode/bin','.grok/bin','.antigravity/bin'].map(p => path.resolve(home,p))];
  const extraDirs = (process.env.ORDER_CLI_EXTRA_DIRS || '').split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32') {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA,'npm'));
    for (const root of [...extraDirs, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA,'Programs')].filter(Boolean)) {
      dirs.push(root);
      try {
        for (const entry of fs.readdirSync(root,{withFileTypes:true})) if (entry.isDirectory()) {
          dirs.push(path.join(root,entry.name,'bin'));
          if (extraDirs.includes(root) || /antigravity/i.test(entry.name)) dirs.push(path.join(root,entry.name));
        }
      } catch {}
    }
  } else {
    dirs.push(
      ...extraDirs,
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.fnm', 'current', 'bin'),
      path.join(home, 'Library', 'pnpm'),
      '/Applications/Antigravity.app/Contents/Resources/app/bin',
    );
    // macOS GUI 应用默认不继承 nvm / fnm 的 shell PATH，补充最新已安装 Node 版本的 bin 目录。
    try {
      const nvmDir = path.join(home, '.nvm', 'versions', 'node');
      const versions = fs.readdirSync(nvmDir, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => e.name)
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      for (const v of versions.slice(0, 3)) dirs.push(path.join(nvmDir, v, 'bin'));
    } catch {}
    // macOS Claude Desktop 内置 claude-code 可执行文件目录
    try {
      const claudeRoot = path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code');
      const versions = fs.readdirSync(claudeRoot, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => path.join(claudeRoot, e.name))
        .sort((a, b) => path.basename(b).localeCompare(path.basename(a), 'en', { numeric: true }));
      for (const ver of versions.slice(0, 3)) {
        dirs.push(ver);
        for (const sub of fs.readdirSync(ver, { withFileTypes: true }).filter(e => e.isDirectory())) {
          dirs.push(path.join(ver, sub.name));
        }
      }
    } catch {}
  }
  return [...new Set(dirs.map(p => p.replace(/^"|"$/g,'')).filter(p => path.isAbsolute(p)))];
}
function locate(dirs, commands) {
  for (const name of commands) for (const dir of dirs) for (const ext of process.platform==='win32' ? ['.exe','.cmd','.bat'] : ['']) {
    const file=path.join(dir,name+ext);
    try { if (fs.statSync(file).isFile()) {fs.accessSync(file,fs.constants.X_OK); return file;} } catch {}
  }
  return '';
}
function codexNative(shim) {
  const cpu = {x64:'x86_64', arm64:'aarch64'}[process.arch];
  if (!cpu) return '';
  const root = path.join(path.dirname(shim),'node_modules','@openai','codex');
  const entry = path.join(root,'bin','codex.js');
  if (!fs.existsSync(entry)) return '';
  const roots = [root];
  try {
    const pkg = createRequire(entry).resolve(`@openai/codex-win32-${process.arch}/package.json`);
    roots.unshift(path.dirname(pkg));
  } catch { /* Older npm packages put vendor directly under the main package. */ }
  const target = `${cpu}-pc-windows-msvc`;
  return locate(roots.flatMap(dir => ['bin','codex'].map(sub => path.join(dir,'vendor',target,sub))), ['codex']);
}
function desktopClaude() {
  if (!process.env.LOCALAPPDATA) return '';
  const dirs = dir => {
    try { return fs.readdirSync(dir,{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>path.join(dir,e.name)); }
    catch { return []; }
  };
  const versions = [];
  for (const name of ['Claude-Data','Claude-3p']) {
    const root = path.join(process.env.LOCALAPPDATA,name);
    for (const profile of [root,...dirs(root)]) {
      for (const version of dirs(path.join(profile,'claude-code'))) versions.push(version);
    }
  }
  versions.sort((a,b)=>path.basename(b).localeCompare(path.basename(a),'en',{numeric:true}));
  for (const version of versions) {
    const exe = locate(dirs(version),['claude']);
    if (exe) return exe;
  }
  return '';
}
function nativeLauncher(id, bin) {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(bin)) return bin;
  if (id === 'codex') return codexNative(bin) || bin;
  if (id === 'claude') {
    // This desktop launcher selects the versioned binary and starts it with a visible console.
    const launcher = path.join(path.dirname(bin),'claude-launcher','launcher.js');
    if (fs.existsSync(launcher) && /claude-launcher[\\/]launcher\.js/i.test(fs.readFileSync(bin,'utf8'))) {
      return desktopClaude() || bin;
    }
  }
  return bin;
}
async function authenticated(cli, args) {
  const child=startCli(cli,args,{quiet:true});
  try { const [code]=await once(child,'close',{signal:AbortSignal.timeout(15000)}); return code===0; }
  finally { stopCli(child); }
}
export function codexCatalog(rows) {
  return rows.map(row => {
    const efforts=effortOptions(row.supportedReasoningEfforts, o=>o.reasoningEffort);
    const current=String(row.defaultReasoningEffort ?? '').trim();
    return {id:row.model||row.id,label:row.displayName||row.id,recommended:row.isDefault, image:row.inputModalities?.includes('image') === true,
      ...(efforts.length && {efforts}), ...(efforts.length && current && efforts.some(o=>o.id===current) && {defaultEffort:current})};
  }).sort((a,b)=>Number(b.recommended)-Number(a.recommended));
}
async function codexModels(cli) {
  const child=startCli(cli,['app-server','--stdio']);
  const closed=once(child,'close');closed.catch(()=>{});child.stderr.resume();
  const timer=setTimeout(()=>stopCli(child),18000); const rows=[];
  const write=message=>child.stdin.write(JSON.stringify(message)+'\n');
  const page=cursor=>write({id:2,method:'model/list',params:{limit:100,includeHidden:true,cursor}});
  try {
    write({id:1,method:'initialize',params:{clientInfo:{name:'desktop_assistant',version:'1.0'},capabilities:{experimentalApi:true}}});
    for await (const line of readline.createInterface({input:child.stdout,crlfDelay:Infinity})) {
      const msg=JSON.parse(line); if(msg.error) throw Error('Codex 模型目录不可用');
      if (msg.id===1) {write({method:'initialized'});page(null);}
      if (msg.id!==2) continue;
      rows.push(...msg.result.data);
      if (!msg.result.nextCursor) return codexCatalog(rows);
      page(msg.result.nextCursor);
    }
    throw Error('Codex 模型目录未返回');
  } finally {clearTimeout(timer);stopCli(child);}
}
export function claudeCatalog(rows) {
  return rows.filter(row=>!row.disabled).flatMap(row=>{
    const id=row.value || 'default';
    const label=row.displayName || id;
    const efforts=row.supportsEffort ? effortOptions(row.supportedEffortLevels, level=>level) : [];
    const extra={...(efforts.length && {efforts})};
    const models=[{id,label:row.resolvedModel && id!=='default' && label===row.resolvedModel && id!==label ? `${id} (${label})` : label,...extra}];
    if(row.resolvedModel && row.resolvedModel!==id) models.push({id:row.resolvedModel,label:row.resolvedModel,...extra});
    return models;
  });
}
async function claudeModels(cli) {
  const flags=['-p','--no-session-persistence','--verbose','--input-format','stream-json','--output-format','stream-json'];
  for (const subtype of ['list_models','initialize']) {
    const input=JSON.stringify({type:'control_request',request_id:'catalog',request:{subtype}})+'\n';
    const raw=await invokeCli(cli,flags,{input});
    const result=raw.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line)).find(m=>m.type==='control_response' && m.response?.subtype==='success')?.response?.response?.models;
    if (!result?.length) continue;
    return claudeCatalog(result);
  }
  throw Error('Claude Code 未返回模型目录');
}
async function acpModels(cli) {
  const options={cwd:os.tmpdir(),signal:AbortSignal.timeout(45000)};
  let dir;
  try {
    if(cli.id==='dsh') {
      dir=await fs.promises.mkdtemp(path.join(os.tmpdir(),'dsh-catalog-'));
      const patch=path.join(dir,'listing.json');
      const sessions=path.join(dir,'sessions');
      await fs.promises.mkdir(sessions,{mode:0o700});
      await fs.promises.writeFile(patch,JSON.stringify([{id:'session-persistence-jsonl',config:{root:sessions}},{id:'session-query-sqlite',disabled:true}]),{mode:0o600});
      options.cwd=dir;
      options.args=[...acpArgs.dsh,'--patch',patch];
    }
    return await withAcpSession(cli,options,(_conn,session,init)=>{
      const caps=init.agentCapabilities?.promptCapabilities;
      cli.promptCapabilities={image:caps?.image === true,embeddedContext:caps?.embeddedContext === true};
      return withEffortOptions(sessionModels(session), session);
    });
  } finally { if(dir) await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:4}); }
}
async function inspect([id,name],bin) {
  const cli={id,name,path:bin,version:'',available:false,reason:'',models:[]};
  if (!bin) return {...cli,reason:'未检测到 Antigravity CLI（agy）'};
  try {
    cli.path=nativeLauncher(id,bin);
    const version=id==='hermes' ? '' : await invokeCli(cli,['--version'],{timeout:12000});
    cli.version=version.match(/\d+\.\d+\.\d+(?:[-+][\w.-]+)?/)?.[0] || version.split(/\r?\n/)[0];
    let models=[];
    if(id==='codex' || id==='claude') {
      const codex=id==='codex';
      models=await (codex ? codexModels(cli) : claudeModels(cli));
      if(!await authenticated(cli,codex ? ['login','status'] : ['auth','status'])) cli.reason='请在终端登录该 CLI 后重新检测';
    } else if (acpArgs[id]) {
      models=await acpModels(cli);
      if (!models.length) models=[{id:'default',label:'CLI 默认模型'}];
    } else {
      cli.available=true;
      cli.reason='该 CLI 在 Orca 中使用交互式终端';
      return cli;
    }
    const seen=new Set();
    for (const {id,label,image,efforts,defaultEffort} of models) if(typeof id==='string' && id && !seen.has(id)) {
      seen.add(id);
      const nativeCaps = cli.id==='codex' || cli.id==='claude' ? {image:cli.id==='claude' || image === true,embeddedContext:true} : null;
      cli.models.push({id,label,...(nativeCaps && {promptCapabilities:nativeCaps}),...(efforts?.length && {efforts}),...(defaultEffort && {defaultEffort})});
    }
    if (!cli.models.length && !cli.reason) cli.reason='CLI 未返回可用模型';
    cli.available=!cli.reason;
  } catch(e) {cli.reason=e.name==='TimeoutError'?'CLI 检测超时，请在终端检查后重新检测':e.message;}
  return cli;
}
let cached, pending;
export function detectClis(refresh=false,{cachedOnly=false}={}) {
  if (cachedOnly) return Promise.resolve(cached?.clis ?? []);
  if (pending) return pending;
  if (!refresh && cached && Date.now()-cached.at<300000) return Promise.resolve(cached.clis);
  pending=(async()=>{
    const dirs=searchDirs();
    const { cliOverrides } = readConnectorsConfig();
    const entries=candidates.map(([id,name,...commands])=>{
      const custom=cliOverrides?.[id]?.customPath;
      const found=(custom && path.isAbsolute(custom) && fs.statSync(custom,{throwIfNoEntry:false})?.isFile())
        ? custom
        : locate(dirs,commands.length ? commands : [id]);
      return [[id,name],found];
    });
    const agy=entries.find(([[id]])=>id==='antigravity');
    const explicit=process.env.AGY_PATH;
    if (!agy[1] && explicit && path.isAbsolute(explicit) && fs.statSync(explicit,{throwIfNoEntry:false})?.isFile()) agy[1]=explicit;
    if (!agy[1]) {
      const local=process.env.LOCALAPPDATA;
      const extra=[path.join(os.homedir(),'.gemini','bin')];
      if (local) extra.push(path.join(local,'agy','bin'),path.join(local,'magpie-agy-cli'));
      else extra.push(path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(),'.local','share'),'magpie-agy-cli'));
      agy[1]=locate(extra,['agy']);
    }
    const openCode=entries.find(([[id]])=>id==='opencode');
    if (!openCode[1] && process.env.LOCALAPPDATA) openCode[1]=locate([path.join(process.env.LOCALAPPDATA,'Programs','ai.opencode.desktop','resources')],['opencode-cli']);
    const agent=locate(dirs,['agent']);
    if(agent) {
      const version=await invokeCli({id:'agent',path:agent,name:'Agent'},['--version']).catch(()=> '');
      const id=/grok/i.test(version)?'grok':/cursor/i.test(version)?'cursor-agent':null;
      if(id) entries.find(([[key]])=>key===id)[1] ||= agent;
    }
    const detected=await Promise.all(entries.filter(([[id],bin])=>bin || id==='antigravity').map(([entry,bin])=>inspect(entry,bin)));
    const clis=[...detected, ...apiProvidersAsClis()];
    cached={at:Date.now(),clis}; return clis;
  })().finally(()=>{pending=null;});
  return pending;
}
export function noteCliFailure(id,reason) {const cli=cached?.clis.find(c=>c.id===id); if(cli) {cli.available=false;cli.reason=reason;}}
