import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvaScheduler } from './canva-scheduler.mjs';

test('三个不同订单同时进入独立工作页，同单后续商品和第四单等待空闲位置', async () => {
  const schedule=createCanvaScheduler(), started=[];
  const gate=Promise.withResolvers();
  const first=id=>schedule(id,null,async slot=>{started.push([id,slot]);await gate.promise;});
  const tasks=['A','A','B','C','D'].map(first);
  assert.deepEqual(started,[['A',0],['B',1],['C',2]]);
  gate.resolve();
  await Promise.all(tasks);
  assert.deepEqual(started.slice(3).map(([id])=>id),['A','D']);
});

test('排队停止不会开始出图，异常释放位置，JPG 下载彼此独占且不阻塞其他订单出图',async()=>{
  const schedule=createCanvaScheduler(), started=[], gate=Promise.withResolvers();
  const job=(id,download=false,signal)=>schedule(id,signal,async()=>{
    started.push(id);
    if(id==='1') {await gate.promise;throw Error('断线');}
  },{download});
  const abort=new AbortController();
  const first=job('1',true);
  const cancelled=job('1',false,abort.signal);
  const download=job('2',true);
  await job('3');
  abort.abort();
  await assert.rejects(cancelled,{name:'AbortError'});
  assert.deepEqual(started,['1','3']);
  gate.resolve();
  await assert.rejects(first,/断线/);
  await download;
  assert.deepEqual(started,['1','3','2']);
});
