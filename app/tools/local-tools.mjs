import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { validatePath, withinWorkspace } from '../main/workspace.mjs';
const run = promisify(execFile);
const maxText = 64000;
let fileWrites=Promise.resolve();
function commitFile(fn) { const task=fileWrites.then(fn);fileWrites=task.catch(()=>{});return task; }
const dataExt = /\.(?:txt|md|csv|tsv|log)$/i;
const secretPath = /(?:^|[\\/])(?:\.[^\\/]+|AppData|ProgramData|Windows|System32|node_modules|Login Data|Cookies|credentials?(?:\.|[\\/]|$)|secrets?(?:\.|[\\/]|$)|tokens?(?:\.|[\\/]|$))|\.(?:pem|key|pfx|kdbx|sqlite|db)$/i;
const output = data => ({data,summary:data});
function protectedPath(full) {
  const relative=path.relative(os.tmpdir(),full);
  return secretPath.test(!relative.startsWith('..') && !path.isAbsolute(relative) ? relative : full);
}
function localPath(raw) {
  validatePath(raw);
  const full = path.resolve(raw);
  if (full.slice(path.parse(full).root.length).includes(':') || /(?:^|[\\/])(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|[\\/]|$)/i.test(full) || protectedPath(full)) throw Error('该路径受保护');
  return full;
}
async function realDirectory(dir, create) {
  try { return localPath(await fs.realpath(dir)); }
  catch (error) {
    if (!create || error.code !== 'ENOENT' || path.dirname(dir) === dir) throw error;
    // A dangling link is not a missing directory.
    const entry = await fs.lstat(dir).catch(e => { if (e.code !== 'ENOENT') throw e; });
    if (entry) throw Error('路径包含失效链接');
    return path.join(await realDirectory(path.dirname(dir), true), path.basename(dir));
  }
}
async function checked(raw, create=false, workspaceDir) {
  validatePath(raw);
  const relative = workspaceDir && !path.isAbsolute(raw);
  const full = localPath(path.resolve(workspaceDir || '.', raw));
  if (relative && !withinWorkspace(workspaceDir, full)) throw Error('相对路径超出工作区');
  const parent = await realDirectory(path.dirname(full), create);
  const name = path.join(parent,path.basename(full));
  if (relative && !withinWorkspace(workspaceDir, name)) throw Error('相对路径超出工作区');
  try { const info=await fs.lstat(name); if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw Error('仅支持普通文件和目录'); }
  catch (e) { if (!create || e.code!=='ENOENT') throw e; }
  return name;
}
async function text(file) {
  const stat=await fs.stat(file);
  if (!stat.isFile() || stat.size>maxText*4) throw Error('仅可读取最多 64,000 字的文本文件');
  const bytes=await fs.readFile(file);
  if (bytes.includes(0)) throw Error('仅支持 UTF-8 文本');
  const value=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if(value.length>maxText) throw Error('文本超过 64,000 字');
  return value;
}
async function current(file) { try { return await text(file); } catch(e) { if(e.code==='ENOENT') return null; throw e; } }
async function find(name,args,signal,workspaceDir) {
  const root=await checked(args.path || '.',false,workspaceDir);
  if (!args.pattern || args.pattern.length>500) throw Error('请输入 1 至 500 字的查找条件');
  const dirs=[root], matches=[]; let visited=0;
  while (dirs.length) {
    const dir=dirs.pop();
    for (const e of await fs.readdir(dir,{withFileTypes:true})) {
      signal.throwIfAborted();
      if (++visited>10000 || matches.length>=150) return output({kind:'search',path:root,matches,truncated:true});
      const file=path.join(dir,e.name), relative=path.relative(root,file).split(path.sep).join('/');
      if (e.isSymbolicLink() || protectedPath(file)) continue;
      if (e.isDirectory()) dirs.push(file);
      else if (e.isFile()) {
        if(name==='glob') { if(path.matchesGlob(relative,args.pattern) || path.matchesGlob(e.name,args.pattern)) matches.push(relative); }
        else {
          let content; try { content=await text(file); } catch { continue; }
          const rows=content.split(/\r?\n/); for(let i=0;i<rows.length;i++) if(rows[i].includes(args.pattern)) {
            matches.push({path:relative,line:i+1,text:rows[i].slice(0,300)}); if(matches.length>=150) return output({kind:'search',path:root,matches,truncated:true});
          }
        }
      }
    }
  }
  return output({kind:'search',path:root,matches,truncated:false});
}
// Generate the script from supported operations. User/model text is never interpreted as PowerShell.
function shellScript(command) {
  if (/^Get-(Date|Location)$/i.test(command)) return {script:command};
  const echo=command.match(/^(?:echo|Write-Output)\s+([^\r\n]{1,4000})$/i);
  if (echo) {
    const value=echo[1].replace(/^(['"])(.*)\1$/, '$2');
    return {script:'Write-Output $env:ASSISTANT_OUTPUT_TEXT',value};
  }
  throw Error('可运行 Get-Date、Get-Location 或 echo/Write-Output 文本');
}
export async function localTool(name,args,permit,signal,{workspaceDir, onWrite} = {}) {
  if(name==='grep' || name==='glob') return find(name,args,signal,workspaceDir);
  if(name==='run_powershell') {
    const command=args.command.trim(), {script,value=''}=shellScript(command), cwd=await checked(args.cwd || '.',false,workspaceDir);
    await permit('shell','运行本地命令',{command,cwd}); signal.throwIfAborted();
    if (process.platform !== 'win32') {
      const stdout = /^Get-Date$/i.test(command) ? new Date().toString() + '\n'
        : /^Get-Location$/i.test(command) ? cwd + '\n' : value + '\n';
      return output({kind:'command',command,cwd,stdout,stderr:'',exitCode:0});
    }
    const exe=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout,stderr}=await run(exe,['-NoProfile','-NonInteractive','-Command',`[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`],{cwd,signal,env:{...process.env,ASSISTANT_OUTPUT_TEXT:value},timeout:30000,windowsHide:true,maxBuffer:65536});
    return output({kind:'command',command,cwd,stdout,stderr,exitCode:0});
  }
  const writing=name==='write_file' || name==='edit_file';
  const file=await checked(args.path,name==='write_file',workspaceDir);
  if(name==='list_dir') {
    const entries=(await fs.readdir(file,{withFileTypes:true})).filter(e=>!protectedPath(path.join(file,e.name)));
    return output({kind:'directory',path:file,entries:entries.slice(0,500).map(e=>({name:e.name,type:e.isDirectory()?'directory':e.isFile()?'file':'other'})),truncated:entries.length>500});
  }
  if(name==='read_file') return output({kind:'file',path:file,content:await text(file)});
  if (!writing || !dataExt.test(file)) throw Error('文件写入支持 TXT、Markdown、CSV、TSV 和日志文档');
  const before=await current(file);
  let after=args.content;
  if (name==='edit_file') {
    const old=args.oldText;
    if (!old || before===null || before.indexOf(old)<0 || before.indexOf(old)!==before.lastIndexOf(old)) throw Error('原文须在文件中恰好出现一次');
    after=before.replace(old,()=>args.newText);
  }
  if(after.length>maxText || after.includes('\0')) throw Error('仅可写入最多 64,000 字的文本');
  const diff=(before===null?'':before.split('\n').map(l=>'- '+l).join('\n')+'\n')+after.split('\n').map(l=>'+ '+l).join('\n');
  await permit('file',before===null?'新建文件':'修改文件',{path:file,diff});
  signal.throwIfAborted();
  await commitFile(async()=>{
    if(await checked(file,true)!==file || await current(file)!==before) throw Error('文件已变化，请重新确认');
    signal.throwIfAborted();
    if(before===null) {
      await fs.mkdir(path.dirname(file), {recursive:true});
      if (await checked(file,true)!==file) throw Error('文件夹已变化，请重新确认');
      signal.throwIfAborted();
      await fs.writeFile(file,after,{flag:'wx'});
    }
    else {
      const tmp=path.join(path.dirname(file),`.${randomUUID()}.tmp`);
      await fs.writeFile(tmp,after,{flag:'wx'});
      try { signal.throwIfAborted(); await fs.rename(tmp,file); } finally { await fs.rm(tmp,{force:true}); }
    }
  });
  onWrite?.(file);
  const data={kind:'file',path:file,diff,content:after};
  return {data,summary:{path:file,written:true,characters:after.length}};
}
