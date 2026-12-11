import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {openStore} from '../main/store.mjs';
import {permissionBroker} from '../main/permissions.mjs';
import {defaultWorkspace, listWorkspace, workspacePath} from '../main/workspace.mjs';
import {localTool} from '../tools/local-tools.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-smoke-'));
try {
  const stateDir = path.join(dir,'state');
  let store = openStore(stateDir);
  const initial = store.getSettings();
  assert.deepEqual(initial.permissions,{mode:'ask',allow:[],deny:[]});
  assert.equal(path.relative(initial.workspaceDir,defaultWorkspace),'');
  const workspaceDir = store.saveSettings({workspaceDir:path.join(dir,'files')}).workspaceDir;
  let events = [], choice = 'allow-always', writes = 0;
  const broker = permissionBroker((_,event) => {
    events.push(event);
    if (event.type === 'permission-request') broker.decide(event.requestId,choice);
  }, 1000, () => store.getSettings(), rule => {
    const p = store.getSettings().permissions;
    store.saveSettings({permissions:{...p,allow:[...p.allow,rule]}});
  });
  const signal = new AbortController().signal;
  const request = (name,cat,detail) => broker.request('session','call',name,cat,name,detail,signal);
  const run = (name,args) => localTool(name,args,(cat,_,detail)=>request(name,cat,detail),signal,{workspaceDir,onWrite:()=>writes++});
  const write = (file, content) => run('write_file',{path:file,content});
  const kinds = () => events.map(e=>e.type);
  const last = () => events.at(-1);

  await write('reports/example.txt','one');
  assert.equal(events[0].detail.suggestedRule,'Write(reports/example.txt)');
  assert.deepEqual(kinds(),['permission-request','permission-decided']);
  assert.equal(last().by,'user');
  store = openStore(stateDir);
  assert.deepEqual(store.getSettings().permissions.allow,['Write(reports/example.txt)']);
  events=[];
  await run('edit_file',{path:'reports/example.txt',oldText:'one',newText:'two'});
  assert.deepEqual(kinds(),['permission-decided']); assert.equal(last().by,'rule');
  assert.equal((await listWorkspace(workspaceDir))[0].name,'reports');
  assert.equal((await listWorkspace(workspaceDir,'reports'))[0].size,3);
  assert.equal(writes,2);

  store.saveSettings({permissions:{mode:'acceptEdits',allow:['Write(reports/**/*.{md,txt})','Shell(echo)','Browser(example.com)'],deny:['Write(reports/deny.*)','Browser(private.example.com)']}});
  await assert.rejects(write('reports/deny.txt','blocked'),/规则已拒绝/);
  assert.equal(last().by,'rule');
  await assert.rejects(fs.readFile(path.join(workspaceDir,'reports','deny.txt')),{code:'ENOENT'});
  await write('reports/subfolder/ok.md','ok'); assert.equal(last().by,'rule');
  await write('new.txt','other'); assert.equal(last().by,'mode');
  events=[]; choice='deny';
  const outside = path.join(dir,'outside.txt');
  await assert.rejects(write(outside,'no'),/拒绝/);
  assert.equal(events[0].detail.suggestedRule,''); assert.equal(last().by,'user');
  await assert.rejects(write('../outside.txt','no'),/工作区/);
  await assert.rejects(fs.readFile(outside),{code:'ENOENT'});
  const link = path.join(workspaceDir,'linked');
  await fs.symlink(stateDir,link,process.platform==='win32'?'junction':'dir');
  await assert.rejects(write('linked/example.md','no'),/工作区/);
  assert.throws(()=>workspacePath(workspaceDir,'linked'),/工作区/);
  assert.throws(()=>workspacePath(workspaceDir,'..'),/工作区/);
  await fs.unlink(link);

  const cmd = await run('run_powershell',{command:'echo hello'});
  assert.equal(path.relative(workspaceDir,cmd.data.cwd),'');
  assert.equal(cmd.data.stdout.trim(),'hello'); assert.equal(last().by,'rule');
  await assert.rejects(request('run_powershell','shell',{command:'echoes',cwd:workspaceDir}),/用户已拒绝/);
  await request('browser_click','browser',{url:'https://www.example.com/a'}); assert.equal(last().by,'rule');
  await request('browser_navigate','browser',{url:'about:blank',destination:'https://www.example.com/'}); assert.equal(last().by,'rule');
  await assert.rejects(request('browser_navigate','browser',{url:'https://example.com',destination:'https://private.example.com'}),/规则已拒绝/);
  await assert.rejects(request('browser_click','browser',{url:'https://notexample.com'}),/用户已拒绝/);
  assert.throws(()=>store.saveSettings({permissions:{mode:'skip',allow:[],deny:[]}}),/模式/);
  assert.throws(()=>store.saveSettings({permissions:{mode:'ask',allow:['Write(../x)'],deny:[]}}),/相对/);
  console.log('PASS 工作区创建、列目录、命令 cwd、相对写入和编辑、越界与 junction、始终允许持久化、deny/allow/mode 优先级、浏览器域名与命令前缀匹配');
} finally { await fs.rm(dir,{recursive:true,force:true}); }
