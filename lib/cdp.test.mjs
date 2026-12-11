import assert from 'node:assert/strict';
import test from 'node:test';
import { cdpEval, cdpJson, cdpPageForUrl, closeCreatedTarget, withCdp } from './cdp.mjs';

test('单页导出只读本标签已完成的 GUID，拒绝 ZIP，随后恢复下载设置', async t=>{
  const {downloadPageJpeg}=await import('./cdp.mjs');
  const {writeFile}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const guid='d578aa05-f9bf-4f64-971b-a4056c46487e';
  let browser,dir;
  const policies=[];
  const previous=globalThis.WebSocket;
  globalThis.WebSocket=class {
    constructor(url){if(url.endsWith('/browser/test'))browser=this;queueMicrotask(()=>this.onopen());}
    send(raw){
      const {id,method,params}=JSON.parse(raw);
      if(method==='Browser.setDownloadBehavior'){policies.push(params.behavior);dir=params.downloadPath;}
      const result=method==='Page.getFrameTree'?{frameTree:{frame:{id:'order'}}}:{};
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }
    close(){}
  };
  t.after(()=>{globalThis.WebSocket=previous;});
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/browser/test'})}));
  const tab={id:'order',ws:'ws://127.0.0.1:9222/devtools/page/order'};
  const receive=filename=>downloadPageJpeg(tab,async()=>{
    const event=(method,params)=>browser.onmessage({data:JSON.stringify({method,params})});
    event('Browser.downloadWillBegin',{frameId:'unrelated',guid:'a578aa05-f9bf-4f64-971b-a4056c46487e',suggestedFilename:'other.jpg'});
    event('Browser.downloadWillBegin',{frameId:'order',guid,suggestedFilename:filename});
    await writeFile(join(dir,guid),Buffer.from([1,2,3]));
    event('Browser.downloadProgress',{guid,state:'completed'});
  },new AbortController().signal);
  assert.deepEqual(await receive('order.jpg'),Buffer.from([1,2,3]));
  await assert.rejects(receive('order.zip'),/单页 JPG/);
  assert.deepEqual(policies,['allowAndName','default','allowAndName','default']);
});

test('CDP close operations require a creation receipt from this process and browser', async t=>{
  const browser='ws://127.0.0.1:9222/devtools/browser/test';
  const page=id=>`ws://127.0.0.1:9222/devtools/page/${id}`;
  const calls=[], warnings=[];
  const designUrl='https://www.canva.com/design/designA/edit';
  const tabs=[{type:'page',id:'original',url:designUrl,webSocketDebuggerUrl:page('original')}];
  let sequence=0;
  class Socket {
    constructor(){queueMicrotask(()=>this.onopen());}
    send(raw){
      const {id,method,params}=JSON.parse(raw);
      calls.push({method,params});
      const result=method==='Target.createTarget'?{targetId:`owned-${++sequence}`}:{success:true};
      if (method==='Target.createTarget') {
        tabs.push({type:'page',id:result.targetId,url:params.url,webSocketDebuggerUrl:page(result.targetId)});
      }
      queueMicrotask(()=>{
        if(method==='Fetch.enable')this.onmessage({data:JSON.stringify({method:'Fetch.requestPaused',params:{requestId:'request'}})});
        this.onmessage({data:JSON.stringify({id,result})});
      });
    }
    close(){}
  }
  const nativeSocket=globalThis.WebSocket;
  globalThis.WebSocket=Socket;
  t.after(()=>{globalThis.WebSocket=nativeSocket;});
  t.mock.method(globalThis,'fetch',async endpoint=>{
    if (new URL(endpoint).pathname==='/json') return {ok:true,json:async()=>tabs};
    assert.equal(new URL(endpoint).pathname,'/json/version');
    return {ok:true,json:async()=>({webSocketDebuggerUrl:browser})};
  });
  t.mock.method(console,'warn',message=>warnings.push(message));
  const create=async()=>(await withCdp(browser,send=>send('Target.createTarget',{url:'about:blank',background:true}))).targetId;
  const closeWays=[
    id=>closeCreatedTarget(9222,id),
    id=>withCdp(browser,send=>send('Target.closeTarget',{targetId:id})),
    id=>withCdp(page(id),send=>send('Page.close')),
    id=>cdpEval(page(id),'window.close()'),
    id=>cdpJson(9222,`/json/close/${id}?via=test`),
  ];
  for(const close of closeWays){
    const previous=calls.length;
    await assert.rejects(close('original'),/只能关闭本进程/);
    assert.equal(calls.length,previous,'unowned close reached the browser');
    assert.match(warnings.at(-1),/original/);
    const owned=await create();
    await close(owned);
    assert.deepEqual(calls.at(-1),{method:'Target.closeTarget',params:{targetId:owned}});
    await assert.rejects(close(owned),/只能关闭本进程/);
  }
  const owned=await create();
  await assert.rejects(withCdp(browser.replace('9222','9223'),send=>send('Target.closeTarget',{targetId:owned})),/只能关闭本进程/);
  await assert.rejects(cdpEval(page(owned),'window.opener.close()'),/只能关闭本进程/);
  await cdpEval(page('original'),'String("window.close()")');
  assert.equal(calls.at(-1).method,'Runtime.evaluate');
  await closeCreatedTarget(9222,owned);
  const beforeReuse=calls.length;
  for(const url of [designUrl,`${designUrl}?utm_source=test`]){
    const reused=await cdpPageForUrl(9222,url);
    assert.equal(reused.id,'original');
    await assert.rejects(closeCreatedTarget(9222,reused.id),/只能关闭本进程/);
  }
  assert.equal(calls.length,beforeReuse,'reusing a user tab must not send a browser command');

  const missingUrl='https://www.canva.com/design/designB/edit';
  const [first,second]=await Promise.all([cdpPageForUrl(9222,missingUrl),cdpPageForUrl(9222,missingUrl)]);
  assert.equal(first.id,second.id);
  assert.deepEqual(calls.slice(beforeReuse),[{method:'Target.createTarget',params:{url:missingUrl,background:true}}]);
  await closeCreatedTarget(9222,first.id);

  await withCdp(page('original'),send=>send('Fetch.enable'),8000,(method,params,send)=>{
    assert.equal(method,'Fetch.requestPaused');
    void send('Fetch.failRequest',{...params,errorReason:'BlockedByClient'});
  });
  assert.deepEqual(calls.at(-1),{method:'Fetch.failRequest',params:{requestId:'request',errorReason:'BlockedByClient'}});
});
