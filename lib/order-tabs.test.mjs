import test from 'node:test';
import assert from 'node:assert/strict';

const orderId='1234567890';
const orderUrl='https://www.canva.com/design/order-id/edit';
const searchUrl=`https://www.canva.com/projects/search?query=${orderId}`;
const item={listingId:'1000000001',sku:'DEMO-SKU-1',pieces:1,font:1,design:1,text:'Sample'};
const sample={template:'DemoTemplate',examplePage:9,fontPage:21,designPage:81,font:'Demo Font',design:'Demo Icon',canvaFont:1,canvaDesign:1,templateUrl:'https://www.canva.com/design/DADemoSource1/edit'};

for(const existing of [0,1,2]){
  test(`已有 ${existing} 个 Canva 标签，仅补齐资料和制作两个标签`,async t=>{
    const page=(id,url,title)=>({id,url,title,type:'page',webSocketDebuggerUrl:`ws://127.0.0.1:9222/devtools/page/${id}`});
    const tabs=[page('other','https://example.org/','Other')];
    if(existing>=1)tabs.push(page('order',orderUrl,`${orderId}-20×20厘米`));
    if(existing===2)tabs.push(page('search',searchUrl,'Search'));
    const created=[],reads={};
    t.mock.method(globalThis,'fetch',async endpoint=>({ok:true,json:async()=>new URL(endpoint).pathname==='/json/version'?{webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/browser/test'}:tabs}));
    const WebSocketBefore=globalThis.WebSocket;
    globalThis.WebSocket=class{
      constructor(url){this.target=new URL(url).pathname.split('/').at(-1);queueMicrotask(()=>this.onopen());}
      close(){}
      send(raw){
        const {id,method,params}=JSON.parse(raw);let result={};
        if(method==='Target.createTarget'){
          assert.equal(params.background,true);
          const targetId=`new-${created.length+1}`;created.push(targetId);tabs.push(page(targetId,params.url,params.url===orderUrl?`${orderId}-20×20厘米`:'Search'));result={targetId};
        }else if(method==='Runtime.evaluate'){
          const expr=params.expression;
          if(expr.startsWith('(function readOrderSearchPage')){
            reads.search=this.target;
            result={result:{value:{path:'/projects/search',query:orderId,busy:false,text:'',cards:[{title:orderId,url:orderUrl}]}}};
          }
          else if(expr.includes('editorSaveState'))result={result:{value:true}};
          else {reads.production=this.target;result={exceptionDetails:{text:'verified production context'}};}
        }else assert(!['Page.navigate','Target.closeTarget','Page.close','Target.activateTarget','Page.bringToFront'].includes(method),method);
        queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
      }
    };
    t.after(()=>{globalThis.WebSocket=WebSocketBefore;});
    const {createCanvaProof}=await import(`./canva-editor.mjs?slots=${existing}`);
    const templatePage={A:[],B:2000,C:2000};
    const materials={example:{clip:templatePage,layout:{photoCount:1}},font:{name:sample.font,metricsByText:new Map([[item.text,{}]])},design:{name:sample.design}};
    const verified=new Map([[JSON.stringify([item.listingId,sample,item.pieces]),materials]]);
    await assert.rejects(createCanvaProof(sample,item,orderId,new AbortController().signal,undefined,undefined,1,0,verified),/verified production context/);
    assert.equal(created.length,2-existing);
    assert.notEqual(reads.search,reads.production);
    assert.equal(tabs.find(tab=>tab.id===reads.search).url,searchUrl);
    assert.equal(tabs.find(tab=>tab.id===reads.production).url,orderUrl);
  });
}

test('三个订单同时搜索，分别进入独立制作页，不使用用户的标签', {timeout:6000},async t=>{
  const ids=['91001','91002','91003'];
  const urlFor=id=>'https://www.canva.com/design/DA'+id+'/edit';
  const page=(id,url)=>({id,url,type:'page',title:'Canva',webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/page/'+id});
  const tabs=[page('user',sample.templateUrl)];
  const searches=new Map(),drafts=new Map(), allEntered=Promise.withResolvers();
  t.mock.method(globalThis,'fetch',async endpoint=>({ok:true,json:async()=>new URL(endpoint).pathname==='/json/version'
    ?{webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/browser/test'}:tabs}));
  const original=globalThis.WebSocket;
  t.after(()=>{globalThis.WebSocket=original;});
  globalThis.WebSocket=class{
    constructor(url){this.target=new URL(url).pathname.split('/').at(-1);queueMicrotask(()=>this.onopen());}
    close(){}
    send(raw){
      const {id,method,params}=JSON.parse(raw);
      const tab=tabs.find(t=>t.id===this.target);
      const reply=result=>queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
      assert.notEqual(this.target,'user');
      if(method==='Target.createTarget'){
        const targetId='tab'+tabs.length;
        tabs.push(page(targetId,params.url));
        return reply({targetId});
      }
      if(method==='Page.getNavigationHistory')return reply({entries:[]});
      if(method==='Page.navigate')tab.url=params.url;
      if(method==='Runtime.evaluate'){
        if(params.expression.includes('window.__canvaNavToken'))return reply({result:{value:tab.url}});
        const order=new URL(tab.url).searchParams.get('query');
        if(params.expression.startsWith('(function readOrderSearchPage')){
          searches.set(order,tab.id);
          if(searches.size===3)allEntered.resolve();
          return allEntered.promise.then(()=>reply({result:{value:{path:'/projects/search',query:order,busy:false,text:'',cards:[{title:order,url:urlFor(order)}]}}}));
        }
        drafts.set(tab.url,tab.id);
        return reply({exceptionDetails:{text:'stop before writes'}});
      }
      reply({});
    }
  };
  const {createCanvaProof}=await import('./canva-editor.mjs?parallel-tabs');
  const confirmed={...sample,projectShop:'Demo'};
  const materials={font:{name:sample.font,metricsByText:new Map([[item.text,{}]])},design:{name:sample.design}};
  const key=JSON.stringify([item.listingId,item.sku,item.pieces,confirmed.projectShop,sample.templateUrl,sample.template,9,21,81,1,1,null,null,null,null]);
  await Promise.all(ids.map(order=>assert.rejects(createCanvaProof(confirmed,item,order,new AbortController().signal,
    undefined,undefined,1,0,new Map([[key,materials]])),/stop before writes/)));
  assert.deepEqual([...searches.keys()].sort(),ids);
  assert.deepEqual([...drafts.keys()].sort(),ids.map(urlFor));
  assert.equal(new Set([...searches.values(),...drafts.values()]).size,6);
});

test('已有资料设计页保存报错时保留原页并中止出图',async t=>{
  const tab={type:'page',id:'user-design',title:'样例',url:orderUrl,webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/page/user-design'};
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>[tab]}));
  const calls=[];
  const originalSocket=globalThis.WebSocket;
  globalThis.WebSocket=class{
    constructor(){queueMicrotask(()=>this.onopen());}
    close(){}
    send(raw){
      const {id,method,params}=JSON.parse(raw);
      calls.push(method);
      const saveCheck=params.expression?.includes('editorSaveState');
      const result=saveCheck?{result:{value:'failed'}}:{};
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }
  };
  t.after(()=>{globalThis.WebSocket=originalSocket;});
  const {createCanvaProof}=await import('./canva-editor.mjs?save-failure');
  await assert.rejects(createCanvaProof(sample,item,orderId,new AbortController().signal),/Canva 显示保存出错/);
  assert(!calls.some(method=>['Page.navigate','Page.navigateToHistoryEntry','Page.reload','Target.createTarget','Target.closeTarget','Page.close'].includes(method)));
});
