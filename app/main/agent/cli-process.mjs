import { spawn, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';

const windows = process.platform === 'win32';
const packages = {codex:'@openai/codex/bin/codex.js'};
export function startCli(cli, args, {cwd=os.tmpdir(), env={}, quiet=false}={}) {
  let bin = cli.path, argv = args;
  const environment = {...process.env, ...env};
  // The desktop host may itself run inside a CLI. Its control sockets and SDK flags belong to that host.
  for (const key of Object.keys(environment)) if (/^(?:CLAUDECODE$|CLAUDE_CODE_|CODEX_INTERNAL_|ELECTRON_RUN_AS_NODE$|NODE_OPTIONS$)/.test(key)) delete environment[key];
  if (!windows) {
    // macOS / Linux 从桌面图标启动时 PATH 极短，补齐 CLI 所在目录与 Homebrew/Node 常用目录，避免 #!/usr/bin/env node 找不到 node。
    const home = os.homedir();
    const extraPath = [
      bin && path.isAbsolute(bin) ? path.dirname(bin) : '',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      path.join(home, '.local', 'bin'),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.volta', 'bin'),
      path.join(home, '.bun', 'bin'),
    ].filter(Boolean);
    const currentPath = String(environment.PATH || '').split(path.delimiter).filter(Boolean);
    environment.PATH = [...new Set([...currentPath, ...extraPath])].join(path.delimiter);
  }
  if (cli.id === 'dsh') {
    for (const key of Object.keys(environment)) if (key.toUpperCase()==='DSH_PERMISSION_MODE') delete environment[key];
  }
  if (windows && /\.(cmd|bat)$/i.test(bin)) {
    const script = packages[cli.id] && path.join(path.dirname(bin), 'node_modules', packages[cli.id]);
    if (script && existsSync(script)) {
      bin = process.execPath; argv = [script, ...args]; environment.ELECTRON_RUN_AS_NODE = '1';
    } else {
      // Windows shim quoting follows Magpie Bridge's platform.mjs (node-cross-spawn).
      if ([bin,...args].some(s=>/[\x00\r\n]/.test(s))) throw Error('Windows 批处理参数包含换行或 NUL');
      const meta=/([()\][%!^"`<>&|;, *?])/g;
      const doubleEscape=/node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i.test(bin);
      const command=[bin.replace(meta,'^$1'), ...args.map(arg=>{
        const quoted='"'+arg.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
        const escaped=quoted.replace(meta,'^$1');
        return doubleEscape ? escaped.replace(meta,'^$1') : escaped;
      })].join(' ');
      argv = ['/d','/v:off','/s','/c','"'+command+'"'];
      bin = path.join(process.env.SystemRoot,'System32','cmd.exe');
    }
  }
  const child = spawn(bin, argv, {cwd, env:environment, windowsHide:true, windowsVerbatimArguments:windows && /\\cmd\.exe$/i.test(bin), detached:!windows, stdio:quiet ? 'ignore' : ['pipe','pipe','pipe']});
  child.stdin?.on('error',()=>{});
  return child;
}
export function stopCli(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode) return;
  if (windows) return new Promise(resolve=>execFile(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'], {windowsHide:true},resolve));
  else { try { process.kill(-child.pid,'SIGKILL'); } catch {} }
}
export async function invokeCli(cli,args,{input='',signal,timeout=20000,onLine,cwd,env}={}) {
  signal?.throwIfAborted();
  const child = startCli(cli,args,{cwd,env});
  const closed = once(child,'close'); closed.catch(()=>{});
  const deadline = AbortSignal.timeout(timeout);
  const stopSignal = signal ? AbortSignal.any([signal,deadline]) : deadline;
  const stop = () => stopCli(child);
  stopSignal.addEventListener('abort',stop,{once:true});
  let output='', stderr='';
  child.stderr.setEncoding('utf8'); child.stderr.on('data',part=>{stderr=(stderr+part).slice(-4096);});
  try {
    if (typeof input === 'function') input(child.stdin);
    else child.stdin.end(input);
    for await (const line of readline.createInterface({input:child.stdout,crlfDelay:Infinity})) {
      if (onLine) {output=(output+line+'\n').slice(-4096);await onLine(line,child.stdin);} else {output+=line+'\n'; if(output.length>4_000_000) throw Error('CLI 输出超过限制');}
    }
    const [code] = await closed;
    stopSignal.throwIfAborted();
    if (code !== 0) throw cliError(cli,stderr+' '+output);
    return output.trim();
  } finally {stopSignal.removeEventListener('abort',stop);stop();}
}
export function cliError(cli,detail) {
  const auth = /not logged in|login required|authentication failed|unauthorized|invalid (?:API.?key|credentials)|sign.?in required|\b401\b/i.test(detail);
  const reason = auth ? '请在终端登录该 CLI 后重新检测' : /quota|rate.limit|429|capacity/i.test(detail) ? '模型额度或服务容量暂不可用' : /CLI was not found/i.test(detail) ? '仅找到启动器，请在终端安装完整 CLI' : '调用失败，请检查所选模型和 CLI 连接';
  return Error(`${cli.name} ${reason}`);
}
