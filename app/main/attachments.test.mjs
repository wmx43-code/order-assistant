import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { attachmentStore, maxFileSize } from './attachments.mjs';
import { previousMessages } from './agent/index.mjs';

async function fixture(t,nativeImage) {
  const dir=await mkdtemp(path.join(os.tmpdir(),'chat-files-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {dir,store:attachmentStore(dir,nativeImage)};
}
const input=(name,bytes)=>({name,dataBase64:Buffer.from(bytes).toString('base64')});

test('选择的同名文件和拖入文件分别持久化，重启后可以通过 ID 读取',async t=>{
  const {dir,store}=await fixture(t);
  const source=path.join(dir,'内容.csv');
  await writeFile(source,'first');
  const [picked]=await store.pick([source]);
  const saved=await store.save(input('内容.csv','second'));
  assert.notEqual(picked.id,saved.id);
  assert.deepEqual([saved.mime,saved.kind,saved.size],['text/csv','file',6]);
  await writeFile(source,'changed');
  const reopened=attachmentStore(dir);
  assert.deepEqual(await reopened.resolveAll([picked.id,saved.id]),[picked,saved]);
  assert.equal(await readFile(reopened.location(picked),'utf8'),'first');
  assert.equal(await reopened.preview(saved.id),null);
  assert.deepEqual(await reopened.pick([]),[]);
});

test('IPC 只接受文件名和 ID，拒绝越界大小、数量及损坏的 Base64',async t=>{
  const {store}=await fixture(t);
  for(const name of ['../a','a\\b','C:abc','CON.txt','.', '..', 'x.txt ']) await assert.rejects(store.save(input(name,'x')),/文件名/);
  for(const bad of ['a','=abc','A==A','A===','!!!!','data:image/png;base64,AA==']) await assert.rejects(store.save({name:'a',dataBase64:bad}),/Base64/);
  await assert.rejects(store.resolveAll(['../image.png']),/ID/);
  await assert.rejects(store.resolveAll(Array(11).fill('x')),/10/);
  await assert.rejects(store.pick(Array(11).fill('x')),/10/);
  const exact=await store.save(input('large.bin',Buffer.alloc(maxFileSize)));
  assert.equal(exact.size,maxFileSize);
  assert.equal((await store.resolveAll(Array(10).fill(exact.id))).length,10);
  await assert.rejects(store.save(input('large.bin',Buffer.alloc(maxFileSize+1))),/20 MiB/);
});

test('选择多个文件时后续失败不会留下部分附件',async t=>{
  const {dir,store}=await fixture(t);
  const first=path.join(dir,'first.txt');await writeFile(first,'first');
  await assert.rejects(store.pick([first,path.join(dir,'missing.txt')]));
  assert.deepEqual(await readdir(path.join(dir,'attachments')),[]);
});

test('小文本在能力允许时内嵌，超限文本、其他类型与不支持内嵌的模型使用资源链接',async t=>{
  const {store}=await fixture(t);
  const text=await store.save(input('库 存.csv',Buffer.alloc(200*1024,65)));
  const bigger=await store.save(input('big.txt',Buffer.alloc(200*1024+1)));
  const pdf=await store.save(input('sample.pdf','test'));
  const blocks=await store.promptBlocks([text,bigger,pdf],{embeddedContext:true},'test');
  assert.deepEqual(blocks.map(b=>b.type),['resource','text','resource_link','text','resource_link']);
  assert.equal(blocks[0].resource.text,'A'.repeat(200*1024));
  assert.equal(blocks[0].resource.uri,pathToFileURL(store.location(text)).href);
  const linked=await store.promptBlocks([text],{},'other');
  assert.ok(linked[0].text.includes(store.location(text)));
  assert.equal(linked[1].uri,blocks[0].resource.uri);
});

test('图片检查模型能力，分别限制缩略图和模型输入的长边',async t=>{
  const resizes=[];
  const bitmap={isEmpty:()=>false,getSize:()=>({width:600,height:2600}),resize(options){resizes.push(options);return this;},toPNG:()=>Buffer.from('png'),toDataURL:()=>'data:image/png;base64,cG5n'};
  const {store}=await fixture(t,{createFromBuffer:()=>bitmap});
  const image=await store.save(input('图.png','fixture'));
  await assert.rejects(store.promptBlocks([image],{},'mock'),/当前模型 mock 不支持图片，请换模型/);
  assert.equal(await store.preview(image.id),'data:image/png;base64,cG5n');
  const [,block]=await store.promptBlocks([image],{image:true},'mock');
  assert.deepEqual(block,{type:'image',mimeType:'image/png',data:'cG5n'});
  assert.deepEqual(resizes,[{height:512},{height:2000}]);
});

test('旧附件只进入文字历史，当前纯附件消息保留当前位置',()=>{
  const attachment={id:'synthetic',name:'sample.png'};
  const chat=[{role:'user',text:'',attachments:[attachment]}, {role:'assistant',text:'OK'}, {role:'user',text:'',attachments:[attachment]}];
  const history=previousMessages(chat,()=>'/sample.png');
  assert.deepEqual(history.map(m=>m.content),['[附件: sample.png /sample.png]','OK','']);
  assert.equal(previousMessages(Array(42).fill({role:'user',text:'hello'})).length,42);
});
