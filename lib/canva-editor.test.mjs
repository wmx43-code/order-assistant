import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { canvaSourceRequestIsRead, canvasFocusPoints, chooseOrderDesign, createCanvaProof, exportCanvaProofJpegs, focusedCanvasPage, jpgPanel, lockCanvaSourceReadOnly, verifyExportPixels, matchesGraphicInk, matchesProof, optionAt, orderSearchResult, recentOrderDesigns, renderedInscriptionDifferences, verifiedChartGraphic, verifyChartGraphic } from './canva-editor.mjs';
import { canvaWriteExpression } from './canva-write-target.mjs';
import { copyShopArtwork, elementVisualBounds, extractRepeatedSingleSample, isCurrentShopArtwork, shopArtworkDifferences, shopArtworkLayout, shopArtworkLayoutVersion, engravingLayoutWarning } from './canva-layout.mjs';
import { printPageReady } from './canva-print.mjs';
import { canvaPageIndex, canvaProjects, matchesFontLayer, revealDocumentPage, openJpgPanel } from './canva-editor.mjs';
import { CANVA_VERIFICATION_HINT } from './canva-verification.mjs';
import { dedicatedPort } from './dedicated-port.mjs';

const verification={code:'CANVA_VERIFICATION_REQUIRED',message:CANVA_VERIFICATION_HINT};
const canvaTab=(id,url,title='Canva')=>({id,type:'page',url,title,webSocketDebuggerUrl:'ws://127.0.0.1:'+dedicatedPort+'/devtools/page/'+id});
const challengeUrl='https://canva.com/en/help/troubleshoot-cloudflare-error/';
const sourceCard={name:'Demo',projectShop:'Example',url:'https://www.canva.com/design/source/edit'};
const downloadExample=signal=>exportCanvaProofJpegs(
  {designName:'512345',designPath:'/design/test-order/edit',sampleLayout:{expected:[[],[]]}},
  {orderId:'512345'},signal);

function mockCanvaCdp(t,tabs,respond){
  t.mock.method(globalThis,'fetch',async endpoint=>({ok:true,json:async()=>new URL(endpoint).pathname==='/json/version'?
    {webSocketDebuggerUrl:'ws://127.0.0.1:'+dedicatedPort+'/devtools/browser/demo'}:tabs}));
  const original=globalThis.WebSocket;
  t.after(()=>{globalThis.WebSocket=original;});
  const methods=[];
  globalThis.WebSocket=class{
    constructor(){queueMicrotask(()=>this.onopen());}
    close(){}
    send(raw){
      const {id,method,params}=JSON.parse(raw);
      methods.push(method);
      const result=respond(method,params)||{};
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }
  };
  return methods;
}

function challengedDocument(expression,url,title='Canva'){
  const document={title,body:{innerText:'请验证您是真人'},querySelector:()=>null};
  return {result:{value:runInNewContext(expression,{URL,location:new URL(url),document})}};
}

test('现有验证页优先于正常标签，素材搜索、图表和下载都不再开页或操作',async t=>{
  const tabs=[canvaTab('ok',sourceCard.url),canvaTab('help',challengeUrl,'请稍候…')];
  const methods=mockCanvaCdp(t,tabs,assert.fail);
  const signal=new AbortController().signal;
  await assert.rejects(canvaProjects(signal,{},sourceCard.name),verification);
  await assert.rejects(canvaPageIndex(sourceCard,signal,{}),verification);
  await assert.rejects(downloadExample(signal),verification);
  assert.deepEqual(methods,[]);
});

test('现有帮助标签只有正文提示时先只读核实，不重开搜索页',async t=>{
  const tabs=[canvaTab('help',challengeUrl)];
  const methods=mockCanvaCdp(t,tabs,(method,params)=>challengedDocument(params.expression,challengeUrl));
  await assert.rejects(canvaProjects(new AbortController().signal,{},sourceCard.name),verification);
  assert.deepEqual(methods,['Runtime.evaluate']);
});

test('搜索导航遇到验证，保留原标签且不切换到项目列表重试',{timeout:3000},async t=>{
  const tabs=[];
  const methods=mockCanvaCdp(t,tabs,(method,params)=>{
    if(method==='Target.createTarget'){
      tabs.push(canvaTab('search',params.url));
      return {targetId:'search'};
    }
    if(method==='Page.getNavigationHistory')return {entries:[]};
    if(method==='Page.navigate')tabs[0]=canvaTab('search',challengeUrl,'Just a moment...');
  });
  await assert.rejects(canvaProjects(new AbortController().signal,{},sourceCard.name),verification);
  assert.equal(methods.filter(m=>m==='Page.navigate').length,1);
  assert.ok(!methods.includes('Target.closeTarget'));
});

test('只读图表标签打开后出现验证，保留标签且不按加载失败重试',{timeout:3000},async t=>{
  const tabs=[];
  const methods=mockCanvaCdp(t,tabs,(method,params)=>{
    if(method==='Target.createTarget'){
      tabs.push(canvaTab('source',params.url));
      return {targetId:'source'};
    }
    if(method==='Page.navigate')tabs[0]=canvaTab('source',params.url);
    if(method==='Runtime.evaluate')return challengedDocument(params.expression,tabs[0].url);
  });
  await assert.rejects(canvaPageIndex(sourceCard,new AbortController().signal,{}),verification);
  assert.equal(methods.filter(m=>m==='Runtime.evaluate').length,1);
  assert.equal(methods.filter(m=>m==='Target.createTarget').length,1);
  assert.ok(!methods.includes('Target.closeTarget'));
});

test('下载画布跳转验证页面时先暂停，绝不点击分享、提交或重试',{timeout:3000},async t=>{
  const tabs=[canvaTab('order','https://www.canva.com/design/test-order/edit')];
  const methods=mockCanvaCdp(t,tabs,(method,params)=>{
    if(method==='Runtime.evaluate')return challengedDocument(params.expression,challengeUrl);
  });
  await assert.rejects(downloadExample(new AbortController().signal),verification);
  assert.equal(methods.filter(m=>m==='Runtime.evaluate').length,1);
  assert.ok(!methods.some(m=>/^(Input\.|Browser\.|Target\.|Page\.navigate)/.test(m)));
});

test('分享动画和下载面板延迟时只点一次，忽略表单提交按钮',async()=>{
  const visible={getClientRects:()=>[{}]};
  const submit={...visible,type:'submit',ariaLabel:'下载',innerText:'下载',click:assert.fail};
  let menu=false,panel=false,shareClicks=0,downloadClicks=0;
  const share={...visible,innerText:'分享',role:'menuitem',click(){
    shareClicks++;setTimeout(()=>{menu=!menu;},300);
  }};
  const download={...visible,role:'button',innerText:'下载',click(){
    downloadClicks++;setTimeout(()=>{panel=!panel;},300);
  }};
  const type={...visible,role:'combobox',ariaLabel:'文件类型',closest:()=>({})};
  const document={querySelectorAll:()=>[submit,share,...(menu?[download]:[]),...(panel?[type]:[])]};
  const perform=action=>runInNewContext(`(${jpgPanel})(${JSON.stringify(action)},1)`,{document,getComputedStyle:()=>({})});
  await openJpgPanel(perform,assert.fail,new AbortController().signal,1,3500);
  assert.deepEqual([shareClicks,downloadClicks],[1,1]);
  await openJpgPanel(perform,assert.fail,new AbortController().signal,1);
  assert.deepEqual([shareClicks,downloadClicks],[1,1]);
});

test('失去下载菜单可以重新打开一次，保存前校验失败不会被重试掩盖',async()=>{
  let attempts=0;
  const actions=[];
  await openJpgPanel(action=>{
    actions.push(action);
    return action==='menuState'?(attempts?'form':'expanded'):assert.fail(action);
  },()=>{attempts++;},new AbortController().signal,1,10);
  assert.equal(attempts,1);
  assert.ok(actions.every(a=>a==='menuState'));
  await assert.rejects(openJpgPanel(()=>{throw Error('订单标签已切换');},assert.fail,new AbortController().signal,1),/订单标签已切换/);
  await assert.rejects(openJpgPanel(assert.fail,assert.fail,AbortSignal.abort(),1),{name:'AbortError'});
});

test('字体快速选取同时核对原生层类型、字体族和完整样本文字',()=>{
  const font={name:'Daydream',family:'family_0'};
  const layer={'A?':'K',a:{C:{A:['Daydream\n'],C:[{C:'family,0'}]}}};
  assert.equal(matchesFontLayer(layer,font),true);
  assert.equal(matchesFontLayer(layer,{...font,name:'Day'}),false);
  assert.equal(matchesFontLayer(layer,{...font,family:'family_1'}),false);
  assert.equal(matchesFontLayer({...layer,'A?':'H'},font),false);
  assert.equal(matchesFontLayer(null,font),false);
});

test('第五页已添加但未渲染时只滚动到底部，不重复添加或跳错页',()=>{
  const scroller={clientHeight:600,scrollHeight:3200,scrollTop:40};
  let scrolled=0;
  const footer={innerText:'添加页面',parentElement:scroller,scrollIntoView:()=>scrolled++,click:assert.fail};
  const document={querySelectorAll:()=>[footer,{innerText:'2/5'}]};
  const reveal=(n,order=false)=>runInNewContext(`(${revealDocumentPage})(${n},${order})`,{document,getComputedStyle:()=>({overflowY:'auto'})});
  assert.equal(reveal(4),false);
  assert.equal(scrolled,0);
  assert.equal(reveal(5),true);
  assert.equal(scrolled,1);
  assert.equal(scroller.scrollTop,scroller.scrollHeight);
  document.querySelectorAll=()=>[footer,{innerText:'1 / 6'}];
  assert.equal(reveal(5,true),true);
  assert.equal(scroller.scrollTop,2080);
  assert.equal(scrolled,1);
  assert.equal(reveal(7,true),false);
  assert.equal(reveal(1,true),true);
  assert.equal(scroller.scrollTop,0);
});

test('Canva 原生 JPG 只核对正方形，原样保留像素和元数据',async()=>{
  const {verifyPrintJpeg}=await import('./print-jpeg.mjs');
  const raw=Buffer.from('ffd8ffc0000b0802f402f401011100ffda0008010100003f0000ffd9','hex');
  const before=Buffer.from(raw);
  assert.equal(verifyPrintJpeg(raw),raw);
  assert.deepEqual(raw,before);
  raw.writeUInt16BE(1500,7);
  assert.throws(()=>verifyPrintJpeg(raw),/不是正方形/);
  raw.writeUInt16BE(1500,9);
  assert.equal(verifyPrintJpeg(raw),raw);
  assert.throws(()=>verifyPrintJpeg(Buffer.from('PK')),/完整 JPG/);
  assert.equal(isCurrentShopArtwork({sampleLayout:{verified:true,version:7}}),false);
});

test('下载面板保留像素倍率，存在厘米尺寸选项时选择并回读 20 × 20 cm',()=>{
  const visible={getClientRects:()=>[{}]};
  const fields=[],controls=[];
  const form={innerText:'756 × 756 像素',querySelectorAll:s=>s==='input'?fields:controls};
  const type={...visible,ariaLabel:'文件类型',innerText:'JPG',role:'combobox',closest:()=>form};
  const document={querySelectorAll:()=>[type]};
  const check=()=>runInNewContext(`(${jpgPanel})('size',1)`,{document,getComputedStyle:()=>({}),Event});
  fields.push({...visible,ariaLabel:'倍率',value:'1',focus:()=>assert.fail('改动了像素倍率')});
  assert.equal(check(),true);
  form.innerText='15 × 15 cm';assert.equal(check(),false);
  const preset={...visible,tagName:'SELECT',ariaLabel:'尺寸',value:'15',options:[{value:'15',textContent:'15 × 15 cm'},{value:'20',textContent:'20 × 20 cm'}],get selectedOptions(){return this.options.filter(o=>o.value===this.value);},dispatchEvent:()=>{form.innerText='20 × 20 cm';}};
  controls.push(preset);
  assert.equal(check(),false);
  assert.equal(preset.value,'20');assert.equal(check(),true);
});

test('面板提供物理单位和宽高时先选厘米，再设置两边并回读',()=>{
  const visible={getClientRects:()=>[{}]};
  const units={...visible,tagName:'SELECT',ariaLabel:'单位',value:'in',options:['in','cm'].map(value=>({value,textContent:value})),get selectedOptions(){return this.options.filter(o=>o.value===this.value);},dispatchEvent(){}};
  class Input {
    constructor(label){this.ariaLabel=label;this.number='8';}
    get value(){return this.number;}
    set value(n){this.number=n;}
    getClientRects(){return [{}];}
    dispatchEvent(){} blur(){}
  }
  const fields=[new Input('宽度'),new Input('高度')];
  const form={innerText:'',querySelectorAll:s=>s==='input'?fields:[units]};
  const type={...visible,ariaLabel:'File type',innerText:'JPG',role:'combobox',closest:()=>form};
  const document={querySelectorAll:()=>[type]};
  const check=()=>runInNewContext(`(${jpgPanel})('size',1)`,{document,getComputedStyle:()=>({}),HTMLInputElement:Input,Event});
  assert.equal(check(),false);assert.equal(units.value,'cm');
  assert.deepEqual(fields.map(f=>f.value),['8','8']);
  assert.equal(check(),false);assert.equal(check(),false);assert.equal(check(),true);
  assert.deepEqual(fields.map(f=>f.value),['20','20']);
});

test('下载面板遇到本页单选按钮（本页第 N 页）时直接选中并确认下载就绪',()=>{
  const visible={getClientRects:()=>[{}]};
  const currentRadio={...visible,role:'radio',innerText:'本页（第1页）',ariaChecked:'false',click(){this.ariaChecked='true';}};
  const customRadio={...visible,role:'radio',innerText:'自定义',ariaChecked:'false',click(){this.ariaChecked='true';}};
  const submit={...visible,type:'submit',innerText:'下载',disabled:false,ariaDisabled:null,clicked:false,click(){this.clicked=true;}};
  const form={
    innerText:'2,000 × 2,000 像素',
    querySelectorAll:s=>s==='button[role=radio]'?[currentRadio,customRadio]:[],
    querySelector:s=>s==='button[type=submit]'?submit:null,
  };
  const type={...visible,ariaLabel:'文件类型',innerText:'JPG',role:'combobox',closest:()=>form};
  const document={querySelectorAll:()=>[type]};
  const runPanel=(action,page)=>runInNewContext(`(${jpgPanel})(${JSON.stringify(action)},${page})`,{document,getComputedStyle:()=>({}),Event});
  assert.equal(runPanel('custom',1),true);
  assert.equal(currentRadio.ariaChecked,'true');
  assert.equal(runPanel('range',1),true);
  assert.equal(runPanel('ready',1),true);
  assert.equal(runPanel('submit',1),true);
  assert.equal(submit.clicked,true);
});

test('下载面板在文件类型下拉尚未展开或选项为非 button 元素时仍可稳定选到 JPG',()=>{
  const visible={getClientRects:()=>[{}]};
  let expanded=false;
  let selectedType='PNG';
  const option={...visible,tagName:'DIV',role:'option',innerText:'JPG\n适合分享',click(){selectedType='JPG';expanded=false;}};
  const type={
    ...visible,role:'combobox',ariaLabel:'文件类型',
    get innerText(){return selectedType;},
    get ariaExpanded(){return String(expanded);},
    click(){expanded=!expanded;},
    closest:()=>form,
  };
  const form={innerText:'2,000 × 2,000 像素',querySelectorAll:()=>[],querySelector:()=>null};
  const document={
    querySelectorAll:s=>s==='button'?[type]:s==='[role=option]'?(expanded?[option]:[]):[],
  };
  const runPanel=(action)=>runInNewContext(`(${jpgPanel})(${JSON.stringify(action)},1)`,{document,getComputedStyle:()=>({}),Event});
  // 首次点击 type 展开，下次轮询确认已展开
  assert.equal(runPanel('type'),false);
  assert.equal(runPanel('type'),true);
  // 即便下拉意外关闭，jpg 步骤也会先重新展开再选到 DIV[role=option] 的 JPG
  expanded=false;
  assert.equal(runPanel('jpg'),false);
  assert.equal(expanded,true);
  assert.equal(runPanel('jpg'),true);
  assert.equal(selectedType,'JPG');
});

test('导出检查识别边角纯白但有灰色背景条的 JPG',async()=>{
  const pixels=new Uint8Array(256*256*4).fill(255);
  for(let i=0;i<40;i++)pixels[4*(128*256+110+i)]=0;
  const ctx={drawImage(){},getImageData:()=>({data:pixels})};
  const document={createElement:()=>({getContext:()=>ctx})};
  const check=()=>runInNewContext(`(${verifyExportPixels})('',[{x:.25,y:.25,width:.5,height:.5,rotation:0}],false)`,{
    document,atob,Blob,createImageBitmap:async()=>({close(){}}),
  });
  await check();
  pixels.fill(240,4*256*18,4*256*19);
  await assert.rejects(check(),/不是纯白底/);
});

function photo(id, x, y, width, height, rotation=0){
  return {'A?':'I',A:y,B:x,C:height,D:width,E:rotation,a:{B:{A:{A:id},B:{A:0,B:0,C:height,D:width}}}};
}
const templateText={'A?':'K',A:70,B:490,C:40,D:290,e:290,f:40,E:-8,a:{C:{A:['Shop example\n'],C:[{C:'shop-font',G:'45px',c:'center'},{}]}}};
const template={B:1000,C:1000,A:[photo('product',0,0,980,215,-1),templateText,photo('shop-icon',790,62,36,54,29.56)]};
const orderFont={A:[{a:{C:{C:[{C:'order-font'},{}]}}}]};
const orderIcon={A:[photo('shop-icon',0,0,22,33,5)]};
const spoon={A:[photo('spoon',0,0,56,24,-25)]};
const copy=(adjustment,kind,icon=orderIcon)=>copyShopArtwork(template,orderFont,icon,'Order text',1,{advance:400},adjustment,kind);
const layout=({clip,productLinks,markPairs})=>shopArtworkLayout(clip,productLinks,false,markPairs)[0].children;
const printLayout=({clip,markPairs})=>shopArtworkLayout(clip,[],true,markPairs)[0];
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} differs from ${b}`);

test('后台标签按 Canva 当前页确认焦点，退出文字编辑后可从未遮挡的边角选页',()=>{
  const selector='[id^=accessibility_dom][aria-label="第2页"]';
  const desc={closest:value=>value===selector?{}:null};
  const active={isContentEditable:false,getAttribute:()=> 'selection'};
  const buttons=[{innerText:'1/2'}];
  const document={hasFocus:()=>false,activeElement:active,getElementById:id=>id==='selection'?desc:null,querySelectorAll:s=>s==='button'?buttons:[]};
  const focused=n=>runInNewContext(`(${focusedCanvasPage})(${n})`,{document});
  assert.equal(focused(2),false);
  buttons[0].innerText='2/2';
  assert.equal(focused(2),true);
  assert.equal(focused(1),false);
  active.isContentEditable=true;
  assert.equal(focused(2),false);

  const blank={isContentEditable:false},editor={isContentEditable:true},toolbar={};
  const canvas={scrollIntoView(){},getBoundingClientRect:()=>({left:100,right:500,top:80,bottom:480}),
    contains:node=>[blank,editor].includes(node)};
  const box={querySelector:()=>canvas,querySelectorAll:()=>[page]};
  const page={querySelector:()=>null,parentElement:box};
  document.querySelector=value=>value===selector?page:null;
  document.elementFromPoint=(x,y)=>x===300?editor:y===92?toolbar:blank;
  const candidates=runInNewContext(`(${canvasFocusPoints})(2)`,{document,innerWidth:800,innerHeight:600});
  assert.equal(JSON.stringify(candidates),JSON.stringify([{x:112,y:468},{x:488,y:468}]));

  // When Canva places a transparent hit-test overlay inside `box` (outside `canvas`),
  // both discovery (`canvasFocusPoints(2)`) and explicit verification (`mouse()` calling
  // `canvasFocusPoints(2, [[x, y]])`) must consistently accept points inside canvas bounds
  // while still rejecting buttons/toolbars and points outside the canvas rect.
  const overlay={isContentEditable:false,closest:()=>null};
  const toolbarBtn={isContentEditable:false,closest:sel=>/toolbar|button/.test(sel)?{}:null};
  const overlayCanvas={scrollIntoView(){},getBoundingClientRect:()=>({left:100,right:500,top:80,bottom:480}),contains:()=>false};
  const overlayBox={querySelector:()=>overlayCanvas,querySelectorAll:()=>[overlayPage],contains:node=>[overlay,toolbarBtn].includes(node)};
  const overlayPage={querySelector:()=>null,parentElement:overlayBox};
  const overlayDoc={
    querySelector:v=>v===selector?overlayPage:null,
    elementFromPoint:(x,y)=>y<110?toolbarBtn:overlay,
  };
  const fallbackPts=runInNewContext(`(${canvasFocusPoints})(2)`,{document:overlayDoc,innerWidth:800,innerHeight:600});
  assert.ok(fallbackPts.length>0);
  const verifiedPt=runInNewContext(`(${canvasFocusPoints})(2,${JSON.stringify([[fallbackPts[0].x,fallbackPts[0].y]])})`,{document:overlayDoc,innerWidth:800,innerHeight:600});
  assert.equal(verifiedPt.length,1);
  const rejectedToolbar=runInNewContext(`(${canvasFocusPoints})(2,[[200,90]])`,{document:overlayDoc,innerWidth:800,innerHeight:600});
  assert.equal(rejectedToolbar.length,0);
  const rejectedOutside=runInNewContext(`(${canvasFocusPoints})(2,[[20,200]])`,{document:overlayDoc,innerWidth:800,innerHeight:600});
  assert.equal(rejectedOutside.length,0);

  // Single-page design with Canva canvas application input focused and null aria-activedescendant is accepted for Page 1,
  // while multi-page designs still strictly require aria-activedescendant inside the target page.
  const appInput={tagName:'INPUT',isContentEditable:false,getAttribute:attr=>attr==='role'?'application':null};
  const page1Node={getAttribute:attr=>attr==='aria-label'?'第1页':null};
  const page2Node={getAttribute:attr=>attr==='aria-label'?'第2页':null};
  const singlePageDoc={
    activeElement:appInput,
    getElementById:()=>null,
    querySelectorAll:s=>s==='button'?[]:s.startsWith('[id^=accessibility_dom]')?[page1Node]:[],
  };
  assert.equal(runInNewContext(`(${focusedCanvasPage})(1)`,{document:singlePageDoc}),true);
  assert.equal(runInNewContext(`(${focusedCanvasPage})(2)`,{document:singlePageDoc}),false);
  const multiPageDoc={
    activeElement:appInput,
    getElementById:()=>null,
    querySelectorAll:s=>s==='button'?[{innerText:'1/2'}]:s.startsWith('[id^=accessibility_dom]')?[page1Node,page2Node]:[],
  };
  assert.equal(runInNewContext(`(${focusedCanvasPage})(1)`,{document:multiPageDoc}),false);
  assert.equal(runInNewContext(`(${focusedCanvasPage})(2)`,{document:multiPageDoc}),false);
});

test('matchesProof 兼容弯引号与 Canva 通用图形占位标签，并拦截错图错字错字体',()=>{
  const item={pieces:1,photoCount:1,shapeCount:0,text:"Grandpa's Pizza Friday Cutter"};
  const font={family:'DEMO_FONT_0'};
  const design={name:'Demo Pizza Icon'};
  const basePage={texts:[{value:'Grandpa’s Pizza Friday Cutter',family:'DEMO_FONT_0'}],layerCount:4,images:1,icons:['Demo Pizza Icon']};
  assert.equal(matchesProof(basePage,1,item,font,design),true);
  assert.equal(matchesProof({...basePage,icons:['素材']},1,item,font,design),true);
  assert.equal(matchesProof({...basePage,icons:['']},1,item,font,design),true);
  assert.equal(matchesProof({...basePage,icons:['Demo Pizza Icon']},1,item,font,{name:'图案 1'}),true);
  assert.equal(matchesProof({...basePage,icons:[],images:2},1,item,font,design),true);
  assert.equal(matchesProof({...basePage,icons:['Completely Other Icon']},1,item,font,design),false);
  assert.equal(matchesProof({...basePage,texts:[{value:'Wrong Text',family:'DEMO_FONT_0'}]},1,item,font,design),false);
  assert.equal(matchesProof({...basePage,texts:[{value:"Grandpa's Pizza Friday Cutter",family:'OTHER_FONT'}]},1,item,font,design),false);
  assert.equal(matchesProof({...basePage,images:0,icons:['Demo Pizza Icon']},1,item,font,design),false);
});

test('Canva 写入核对当前标签的设计 ID 和标题，源设计即使用订单号命名也只读',async()=>{
  const orderName='4275274399';
  const sourceKey='canva:edit:source';
  const order={key:'canva:edit:order',name:orderName,sourceKey};
  const error=/素材库和源设计只允许读取和复制/;
  const change=()=>document.mutate();
  assert.throws(()=>canvaWriteExpression(undefined,change),error);
  assert.throws(()=>canvaWriteExpression({...order,key:sourceKey},change),error);
  let changes=0;
  const apply=(target,path,name)=>runInNewContext(`(${canvaWriteExpression(target,change)})()`,{
    URL,location:{href:`https://www.canva.com${path}`},
    document:{querySelector:()=>({value:name}),mutate:()=>{changes++;}},
  });
  assert.throws(()=>apply(order,'/design/source/edit',orderName),error);
  assert.throws(()=>apply(order,'/design/order/edit','DemoTemplate1.0'),error);
  assert.throws(()=>apply(order,'/design/order/edit','Untitled Design'),error);
  assert.throws(()=>apply({...order,naming:true},'/design/source/edit','Untitled Design'),error);
  assert.equal(changes,0);
  apply({...order,naming:true},'/design/order/edit','未命名的设计');
  apply(order,'/design/order/link/edit',orderName);
  assert.equal(changes,2);

  // A stale saved proof can point back to a source template URL.
  await assert.rejects(createCanvaProof({template:'另一个样例',templateUrl:'https://www.canva.com/design/DADemoSource1/edit'},{text:'Order text'},orderName,
    new AbortController().signal,undefined,{designName:orderName,designPath:'/design/DADemoSource1/link/edit'}),error);
  await assert.rejects(exportCanvaProofJpegs(
    {designName:orderName,designPath:'/design/source/edit',sampleLayout:{expected:[[],[]]}},
    {orderId:orderName,templateUrl:'https://www.canva.com/design/source/edit'},new AbortController().signal),error);
});

test('Canva 源标签只允许读取请求，挂载页面的 POST 限定在源设计',()=>{
  const endpoint='https://www.canva.com/_ajax/ripple/source/';
  const isRead=(method,url)=>canvaSourceRequestIsRead({method,url},'source');
  assert.equal(isRead('GET',endpoint+'page/1'),true);
  assert.equal(isRead('POST',endpoint+'pagehashes'),true);
  assert.equal(isRead('POST',endpoint+'save'),false);
  assert.equal(isRead('POST',endpoint.replace('/source/','/another/')+'pagehashes'),false);
  assert.equal(isRead('POST',endpoint.replace('www.canva.com','example.com')+'pagehashes'),false);
  assert.equal(isRead('PATCH',endpoint+'pagehashes'),false);
});

test('图案核验拒绝空图层、错素材或重复图层',()=>{
  assert.equal(verifiedChartGraphic('https://www.canva.com/design/DADemoSource1/edit',15,2),null);
  const name='Demo icon illustration';
  const asset='DEMO_ASSET_01';
  const text=(innerText,x,y)=>({innerText,getBoundingClientRect:()=>({x,y,width:25,height:38})});
  const icon={alt:name,getBoundingClientRect:()=>({x:493,y:366,width:102,height:114})};
  const images=[{alt:'smiley'},icon];
  const labels=[text('Design Option',290,110),text('2',391,334),text('8',531,525)];
  const art={querySelectorAll:selector=>selector==='img[alt]'?images:labels};
  const page={querySelector:()=>art,querySelectorAll:()=>[page]};
  const locate=()=>runInNewContext(`(${optionAt})('design',2,15,name)`,{document:{querySelector:()=>page},name});
  assert.equal(JSON.stringify(locate()),JSON.stringify({x:544,y:423,name}));
  images.push({...icon});
  assert.equal(locate(),null);
  const moved={...photo(asset,493,366,102,114,29.56),_:'replacement-layer'};
  assert.doesNotThrow(()=>verifyChartGraphic({A:[moved]},asset));
  assert.throws(()=>verifyChartGraphic({A:[photo('smiley',494,400,91,91)]},asset),/未能唯一核实/);
  assert.throws(()=>verifyChartGraphic({A:[moved,{...moved,_:'duplicate'}]},asset),/未能唯一核实/);
});

test('带透明边的旋转图案按可见图文边界等比放大并居中',()=>{
  const ink={angle:29.56,left:.25,top:.1,width:.61,height:.77};
  const engrave=copyShopArtwork(template,orderFont,orderIcon,'Order text',1,{advance:400},
    {},'engraving',orderIcon.A[0],undefined,ink);
  const {markBounds,children}=printLayout(engrave);
  near(markBounds.x,.5);
  near(markBounds.y,.5);
  near(markBounds.width,.825);
  assert.equal(children[1].rotation,29.56);
  const frameBounds=printLayout({...engrave,markPairs:engrave.markPairs.map(({iconInk,...pair})=>pair)}).markBounds;
  assert.ok(frameBounds.x>.5&&frameBounds.width>markBounds.width);

  const rebased=structuredClone(engrave);
  const [group]=rebased.clip.A;
  group.B=group.D*.04;
  group.D-=group.B;
  group.b=group.D;
  for(const layer of group.c)layer.B-=group.B;
  assert.deepEqual(shopArtworkDifferences([printLayout(engrave)],[printLayout(rebased)]),[]);
  group.B+=rebased.clip.B*.04;
  assert.match(shopArtworkDifferences([printLayout(engrave)],[printLayout(rebased)]).join(),/图文整组 1 X/);
});

test('大尺寸样例的刻字稿在目标画布单位内保留单行所需文本框宽度',()=>{
  const name='Wide Engraving';
  const advance=480;
  const metrics={advance,inkLines:{[name]:{advance,left:0,right:advance-2,ascent:80,descent:20}}};
  const largeTemplate={...template,B:2000,C:2000};
  const proof=copyShopArtwork(largeTemplate,orderFont,orderIcon,name,1,metrics,{},'engraving');
  const {clip}=proof,[group]=clip.A;
  const text=group.c.find(layer=>layer['A?']==='K');
  const fontSize=parseFloat(text.a.C.C[0].G);
  const pasteWidth=Math.min(text.D,clip.B*.8);
  assert.equal(group.b,clip.B);
  assert.equal(group.a,clip.C);
  assert.ok(text.e*pasteWidth/text.D>advance*fontSize/100);
  const {markBounds,pairs}=printLayout(proof);
  near(markBounds.x,.5);
  near(markBounds.width,.825);
  assert.deepEqual(renderedInscriptionDifferences(pairs,[{value:name,lines:1}]),[]);
  assert.match(renderedInscriptionDifferences(pairs,[{value:'Wide\nEngrav\ning',lines:3}]).join(),/渲染行数应为 1，读回 3/u);
});

test('偏置样例生成居中的产品与放大至旧版页宽的刻字稿，保留组内排版',()=>{
  const reference=shopArtworkLayout(template,[['1','0'],['2','0']]);
  const preview=copy();
  const print=copy({},'engraving');
  const effect=layout(preview);
  const {children:engraving,markBounds}=printLayout(print);
  near(effect[0].x+effect[0].width/2,.5);
  near(effect[0].y+effect[0].height/2,.5);
  near(effect[0].width,reference[0].width);
  near(effect[0].height,reference[0].height);
  const scale=engraving[0].width/effect[1].width;
  assert.ok(scale>1);
  for(const [i,mark] of engraving.entries()){
    const applied=effect[i+1];
    for(const field of ['width','height'])near(mark[field],applied[field]*scale);
    near(mark.rotation,applied.rotation);
  }
  near(engraving[1].x-engraving[0].x,(effect[2].x-effect[1].x)*scale);
  near(engraving[1].y-engraving[0].y,(effect[2].y-effect[1].y)*scale);
  const printGroup=print.clip.A[0],previewGroup=preview.clip.A[0];
  near(engraving[0].fontSize/printGroup.b,effect[1].fontSize/previewGroup.b*scale);
  near(printGroup.c[0].e/printGroup.b,previewGroup.c[1].e/previewGroup.b*scale);
  near(printGroup.c[1].a.B.B.C/printGroup.b,previewGroup.c[2].a.B.B.C/previewGroup.b*scale);
  near(markBounds.width,.825);
  near(markBounds.x,.5);
  near(markBounds.y,.5);
  assert.equal(effect[1].alignment,reference[1].alignment);
  assert.equal(effect[1].lines,reference[1].lines);
  assert.equal(effect[1].font,'order-font');
  assert.equal(engraving[0].font,effect[1].font);
  assert.equal(effect[1].text,'Order text');
  assert.equal(effect[2].rotation,29.56);
  assert.equal(template.A[1].a.C.A[0],'Shop example\n');
});

test('短名字以可见字形而非宽文字框计算刻字稿的放大和居中',()=>{
  const source={...template,A:[template.A[0],{...templateText,E:0,e:190},template.A[2]]};
  const width=120;
  const metrics={advance:width,inkLines:{Gavin:{advance:width,left:0,right:width}}};
  const {clip}=copyShopArtwork(source,orderFont,orderIcon,'Gavin',1,metrics,{},'engraving');
  const [group]=clip.A;
  const [text,icon]=group.c;
  const fontSize=parseFloat(text.a.C.C[0].G);
  const textInkWidth=width*fontSize/100*text.D/text.e;
  const left=(text.B+(text.D-textInkWidth)/2)/group.b;
  const right=elementVisualBounds(icon).right/group.b;
  near(right-left,.825);
  near((right+left)/2,.5);
  const {markBounds}=printLayout({clip,markPairs:[{text:'0.0',icon:'0.1',typography:metrics.inkLines}]});
  assert.ok(markBounds.gapRatio>0&&markBounds.gapRatio<.5);
  assert.ok(text.e>width*fontSize/100);
});

test('样例单行时，较长文字和大字宽字体在效果图与刻字稿都保持单行',()=>{
  const text='Wide characters WW and a customer’s long actual engraving, exactly as entered';
  const advance=6100;
  const metrics={advance,split:{lines:['Wide characters','remaining text'],advance:3300},
    inkLines:{[text]:{advance,left:0,right:advance-5,ascent:83,descent:23}}};
  const [effect,print]=['effect','engraving'].map(kind=>copyShopArtwork(template,orderFont,orderIcon,text,1,metrics,{},kind));
  for(const proof of [effect,print]){
    const native=proof.clip.A[0].c.find(layer=>layer['A?']==='K');
    assert.equal(native.a.C.A.length,1);
    assert.equal(native.a.C.A[0],`${text}\n`);
    assert.ok(native.e>advance*parseFloat(native.a.C.C[0].G)/100);
  }
  const {markBounds}=printLayout(print);
  near(markBounds.width,.825);
  near(markBounds.x,.5);
  assert.equal(markBounds.textLines,1);
  assert.ok(markBounds.gapRatio>0);
});

test('长名字的图案跟随字高缩放，回读检查居中、留白及间距',()=>{
  const flat=structuredClone(template);
  flat.A[1].E=0;
  const render=(kind,advance)=>{
    const plan=copyShopArtwork(flat,orderFont,orderIcon,'A long name',1,{advance},{},kind);
    return shopArtworkLayout(plan.clip,plan.productLinks,kind==='engraving',plan.markPairs);
  };
  const pages=[render('effect',1800),render('engraving',1800)];
  const pair=pages[1][0].pairs[0];
  near(pair.x,.5);near(pair.y,.5);
  assert.ok(pair.iconHeight<=1.651*pair.textHeight);
  assert.ok(pair.gapRatio>=.13 && pair.gapRatio<=.37);
  assert.equal(engravingLayoutWarning(pages),null);
  pair.gapRatio=-.02;
  pair.x=.7;
  assert.match(engravingLayoutWarning(pages),/偏心.*间距/);
});

test('买家两行覆盖单行样例，按最长行排版并逐行核对两页',()=>{
  const first='Ava  Rose with wide lettering', second='2026!';
  const text=`${first}\n${second}`;
  const metrics={advance:2350,lineHeight:110,inkLines:{
    [first]:{advance:2100,left:0,right:2100,ascent:79,descent:20},
    [second]:{advance:250,left:0,right:250,ascent:79,descent:20},
  }};
  for(const kind of ['effect','engraving']){
    const make=metrics=>copyShopArtwork(template,orderFont,orderIcon,text,1,metrics,{lineMode:'single'},kind);
    const read=proof=>shopArtworkLayout(proof.clip,proof.productLinks,kind==='engraving',proof.markPairs);
    const proof=make(metrics);
    const [expected]=read(proof);
    const [mark]=expected.pairs;
    const raw=proof.clip.A[0].c.find(layer=>layer['A?']==='K');
    const size=parseFloat(raw.a.C.C[0].G);
    assert.deepEqual(raw.a.C.A,[`${first}\n`,`${second}\n`]);
    assert.ok(raw.e>2100*size/100 && raw.e<2100*size/100*1.2);
    assert.ok(raw.f/size/2>=1.1);
    assert.equal(raw.a.C.C[0].c,'center');
    assert.equal(mark.textLines,2);
    const sameWidth=make({...metrics,advance:9000});
    near(read(sameWidth)[0].pairs[0].textHeight,mark.textHeight);
    if(kind==='engraving'){
      near(mark.x,.5);
      near(mark.y,.5);
      near(mark.width,.825);
    }
    assert.deepEqual(renderedInscriptionDifferences([mark],[{value:text,lines:2}]),[]);
    assert.match(renderedInscriptionDifferences([mark],[{value:`Ava  Rose\nwith wide lettering${second}`,lines:2}]).join(),/第 1、2 行/u);
    assert.match(renderedInscriptionDifferences([mark],[{value:text,lines:3}]).join(),/行数应为 2/u);
    const changed=structuredClone(proof);
    changed.clip.A[0].c.find(layer=>layer['A?']==='K').a.C.A=[`${first} ${second}\n`];
    assert.match(shopArtworkDifferences([expected],read(changed)).join(),/行数：应为 2/u);
  }
});

test('刻字稿回读核对整组中心、大小、实际字高、图文间距比例和原生字体',()=>{
  const original=copy({},'engraving');
  const {clip}=original;
  const read=artwork=>[printLayout(artwork)];
  const expected=read(original);
  assert.deepEqual(shopArtworkDifferences(expected,read(structuredClone(original))),[]);
  const moved=read(copy({offsetX:.04},'engraving'));
  near(moved[0].markBounds.x,.54);
  assert.deepEqual(moved[0].children.map(l=>l.fontSize),expected[0].children.map(l=>l.fontSize));
  const translation=shopArtworkDifferences(expected,moved).join(' ');
  assert.match(translation,/图文整组 1 X/);
  const changed=read(copy({iconTransform:{offsetY:.04,offsetX:.03,scale:1.3}},'engraving'));
  const differences=shopArtworkDifferences(expected,changed).join(' ');
  assert.match(differences,/图文垂直偏移比例/);
  assert.match(differences,/图文间距比例/);
  assert.match(differences,/字高/);
  const shrunk=structuredClone(original);
  Object.assign(shrunk.clip.A[0],{A:clip.C/4,B:clip.B/4,C:clip.C/2,D:clip.B/2});
  assert.match(shopArtworkDifferences(expected,read(shrunk)).join(' '),/图文整组 1 宽度/);
  const wrongFont=structuredClone(original);
  wrongFont.clip.A[0].c[0].a.C.C[0].C='old-font';
  assert.match(shopArtworkDifferences(expected,read(wrongFont)).join(' '),/字体与订单不同/);
  assert.equal(isCurrentShopArtwork({sampleLayout:{verified:true,version:2}}),false);
  assert.equal(isCurrentShopArtwork({sampleLayout:{verified:true,version:shopArtworkLayoutVersion}}),true);
});

test('不同编号用 Design Option 原始朝向和宽高比，沿样例间距跟在文字之后',()=>{
  const effect=layout(copy({},'effect',spoon));
  const engraving=layout(copy({},'engraving',spoon));
  for(const icon of [effect[2],engraving[1]]){
    assert.equal(icon.rotation,-25);
    near(icon.width/icon.height,56/24);
    assert.equal(icon.asset,'spoon');
  }
  const preview=copy({},'effect',spoon);
  const [group]=shopArtworkLayout(preview.clip,preview.productLinks,false,preview.markPairs);
  near(group.pairs[0].gapRatio,printLayout(copy({},'engraving',spoon)).markBounds.gapRatio);
  assert.ok(group.pairs[0].gapRatio>0);
  assert.ok(group.children[2].x>group.children[1].x);
  assert.equal(layout(copy({iconTransform:{rotationDelta:5}},'effect',spoon))[2].rotation,-20);
  const unrotatedSample={...template,A:[...template.A.slice(0,2),{...template.A[2],E:0}]};
  const fromCatalog=copyShopArtwork(unrotatedSample,orderFont,orderIcon,'Order text',1,{advance:400});
  assert.equal(layout(fromCatalog)[2].rotation,5);
});

test('调整实物照片时按比例移动图文，回读按实物尺寸判定图文位置容差',()=>{
  const original=copy();
  const baseline=layout(original);
  const resized=layout(copy({productScale:1.1,productOffsetX:-.02}));
  near(resized[0].width,baseline[0].width*1.1);
  near(resized[0].x+resized[0].width/2,.48);
  for(const i of [1,2])for(const field of ['x','y','width','height'])near(resized[i].relative[field],baseline[i].relative[field]);
  const actual=structuredClone(original);
  const icon=actual.clip.A[0].c[2];
  icon.A+=4;
  icon.E+=360;
  const groups=plan=>shopArtworkLayout(plan.clip,plan.productLinks,false,plan.markPairs);
  assert.match(shopArtworkDifferences(groups(original),groups(actual)).join(' '),/图文垂直偏移比例/);
  icon.A-=4;
  assert.deepEqual(shopArtworkDifferences(groups(original),groups(actual)),[]);
  const revision=copy({iconTransform:{rotationDelta:5,offsetX:-.02,scale:1.2}});
  const revised=layout(revision);
  assert.deepEqual(revised.slice(0,2),baseline.slice(0,2));
  near(revised[2].rotation,34.56);
  near(revised[2].width,baseline[2].width*1.2);
  near(revised[2].x+revised[2].width/2-baseline[2].x-baseline[2].width/2,-.02);
  const difference=shopArtworkDifferences(groups(original),groups(revision)).join(' ');
  for(const label of ['角度','图案宽度','图案高度'])assert.ok(difference.includes(label));
  assert.throws(()=>copyShopArtwork({...template,A:[...template.A,photo('other-icon',837,61,40,54)]},orderFont,orderIcon,'Order text',1,{advance:400}),/无法唯一核实/);
});

test('保存成图片的图案可以有不同墨色，翻转后不能通过图案核验',()=>{
  const original=Buffer.alloc(16*16,255);
  const converted=Buffer.from(original);
  for(const [row,column,count] of [[4,7,3],[5,6,4],[6,5,5],[7,4,6],[8,4,3],[9,4,2],[10,4,2]]){
    const start=row*16+column;
    original.fill(15,start,start+count);
    converted.fill(95,start,start+count);
  }
  assert.ok(matchesGraphicInk(original,converted));
  assert.equal(matchesGraphicInk(original,Buffer.from(converted).reverse()),false);
  assert.equal(matchesGraphicInk(original,Buffer.alloc(16*16,255)),false);
});

const orderId='4274615245';
const emptyText=`未找到任何关于“${orderId}”的内容。\n请检查是否有拼写错误，或改为浏览所有项目。`;
const page={path:'/projects/search',query:orderId,text:'主要内容',busy:false,cards:[]};
const design={title:orderId,url:'https://www.canva.com/design/DAFirst/token/edit'};

test('Canva 空白、忙碌和旧查询仍需等待，明确空结果允许新建',()=>{
  assert.equal(orderSearchResult(page,orderId),null);
  assert.equal(orderSearchResult({...page,text:emptyText,busy:true},orderId),null);
  assert.equal(orderSearchResult({...page,text:emptyText,query:'4274563743'},orderId),null);
  const cards=orderSearchResult({...page,text:emptyText,cards:[{title:'创建新设计',url:'https://www.canva.com/design/new'}]},orderId);
  assert.deepEqual(cards,[]);
  assert.equal(chooseOrderDesign(cards,orderId),null);
});

test('Canva 登录和网络错误不会被当作找不到订单设计',()=>{
  assert.throws(()=>orderSearchResult({...page,path:'/login'},orderId),/未登录/);
  assert.throws(()=>orderSearchResult({...page,networkError:true},orderId),/加载失败/);
  assert.throws(()=>orderSearchResult({...page,text:'Something went wrong'},orderId),/加载失败/);
});

test('复用唯一同名设计或尚未被搜索索引的已保存设计',()=>{
  const cards=[{title:`${orderId} 副本`,url:'https://www.canva.com/design/DASuffix/edit'},design];
  assert.deepEqual(orderSearchResult({...page,cards},orderId),cards);
  assert.equal(chooseOrderDesign(cards,orderId),design.url);
  assert.equal(chooseOrderDesign([],orderId,'DAFirst'),'https://www.canva.com/design/DAFirst/edit');
});

test('索引尚未收录时等待首页最近设计，并复用同名画布',()=>{
  const home={...page,path:'/',cards:[design]};
  assert.equal(recentOrderDesigns(home),null);
  assert.equal(recentOrderDesigns({...home,text:'继续设计',busy:true}),null);
  const recent=recentOrderDesigns({...home,text:'继续设计'});
  assert.equal(chooseOrderDesign(recent,orderId),design.url);
  assert.deepEqual(recentOrderDesigns({...home,text:'尚无设计',cards:[]}),[]);
});

test('同一个设计的重复链接不算重名，多个同名设计要求人工确认',()=>{
  const same={...design,url:'https://www.canva.com/design/DAFirst/edit'};
  assert.equal(chooseOrderDesign([design,same],orderId),same.url);
  const other={...design,url:'https://www.canva.com/design/DAOther/edit'};
  assert.throws(()=>chooseOrderDesign([design,other],orderId,'DAFirst'),/找到 2 个/);
  assert.throws(()=>chooseOrderDesign([design,{...design,url:'https://www.canva.com/design/invalid/view'}],orderId),/无法核实设计链接/);
});

test('optionAt 忽略表格细线并优先命中真实独立图标 img[alt]',()=>{
  const makeRect=(x,y,width,height)=>({x,y,width,height,left:x,top:y,right:x+width,bottom:y+height});
  const root={lang:'en',style:{width:'800px',height:'800px'},getBoundingClientRect:()=>makeRect(0,0,800,800)};
  const heading={innerText:'Design Option',getBoundingClientRect:()=>makeRect(250,40,300,30),closest:()=>root};
  const num3={innerText:'3',getBoundingClientRect:()=>makeRect(380,260,20,24),closest:()=>root};
  const thinGridLine={tagName:'DIV',alt:'',innerText:'',style:{},querySelector:()=>null,getBoundingClientRect:()=>makeRect(350,250,80,2)};
  const emptyCellBox={tagName:'DIV',alt:'',innerText:'',style:{},querySelector:()=>null,getBoundingClientRect:()=>makeRect(350,210,80,44)};
  const realIcon={tagName:'IMG',alt:'Demo Whisk Icon',innerText:'',style:{},querySelector:()=>null,getBoundingClientRect:()=>makeRect(355,175,70,70)};
  root.querySelectorAll=sel=>sel.includes('img[alt]')?[thinGridLine,emptyCellBox,realIcon]:[];
  const art={querySelectorAll:sel=>sel.includes('font-family')?[heading,num3]:[]};
  const pageNode={querySelector:()=>art,querySelectorAll:()=>[pageNode]};
  const found=runInNewContext(`(${optionAt})('design',3,10)`,{document:{querySelector:()=>pageNode}});
  assert.equal(found?.name,'Demo Whisk Icon');
  // 只有细线时返回 null，不误判为图标
  root.querySelectorAll=sel=>sel.includes('img[alt]')?[thinGridLine]:[];
  const onlyLine=runInNewContext(`(${optionAt})('design',3,10)`,{document:{querySelector:()=>pageNode}});
  assert.equal(onlyLine,null);
});

test('编号紧靠行分隔线时按整列方向选图，2 号披萨不会变成 7 号房子',()=>{
  const rect=(x,y,w,h)=>({x,y,width:w,height:h,right:x+w,bottom:y+h});
  const root={lang:'en',style:{width:'640px',height:'640px'},getBoundingClientRect:()=>rect(0,0,640,640)};
  const labels=[2,7,12,17].map((n,i)=>({innerText:String(n),closest:()=>root,getBoundingClientRect:()=>rect(185,210+i*134,14,20)}));
  const icons=['Pizza','House','Flower','Star'].map((alt,i)=>({tagName:'IMG',alt,style:{},querySelector:()=>null,
    getBoundingClientRect:()=>rect(148,110+i*134,88,70)}));
  root.querySelectorAll=()=>icons;
  const page={querySelector:()=>({querySelectorAll:()=>labels}),querySelectorAll:()=>[page]};
  const find=n=>runInNewContext(`(${optionAt})('design',${n},82)`,{document:{querySelector:()=>page}});
  assert.equal(find(2).name,'Pizza');
  assert.equal(find(7).name,'House');
  icons.splice(1,1);
  assert.equal(find(7),null);
});

test('素材库只读保护拦截拖动、方向键微调、剪切粘贴、WebSocket 和 sendBeacon，同时放行复制与页码跳转',()=>{
  const listeners=new Map();
  class FakeSocket {}
  const ctx={
    WebSocket:FakeSocket,
    DOMException,
    navigator:{sendBeacon:()=>true},
    addEventListener(type,fn){(listeners.get(type)||listeners.set(type,[]).get(type)).push(fn);},
  };
  ctx.globalThis=ctx;
  runInNewContext(`(${lockCanvaSourceReadOnly})()`,ctx);
  assert.throws(()=>new ctx.WebSocket('wss://www.canva.com'),/read-only/);
  assert.equal(ctx.navigator.sendBeacon('https://www.canva.com/save','x'),false);
  const dispatch=(type,props={})=>{
    let prevented=false,stopped=false;
    const ev={...props,preventDefault(){prevented=true;},stopImmediatePropagation(){stopped=true;}};
    for(const fn of listeners.get(type)||[])fn(ev);
    return {prevented,stopped};
  };
  // 按住鼠标拖动被拦截，普通移动不拦截
  assert.equal(dispatch('pointermove',{buttons:1}).prevented,true);
  assert.equal(dispatch('mousemove',{buttons:1}).prevented,true);
  assert.equal(dispatch('pointermove',{buttons:0}).prevented,false);
  // 拖拽、剪切、粘贴被拦截
  assert.equal(dispatch('dragstart').prevented,true);
  assert.equal(dispatch('cut').prevented,true);
  assert.equal(dispatch('paste').prevented,true);
  // 画布方向键和删除键被拦截，转至页面输入框正常放行
  assert.equal(dispatch('keydown',{key:'ArrowRight',target:{tagName:'DIV'}}).prevented,true);
  assert.equal(dispatch('keydown',{key:'Backspace',target:{tagName:'DIV'}}).prevented,true);
  assert.equal(dispatch('keydown',{key:'Backspace',target:{tagName:'INPUT',getAttribute:()=>'转至页面'}}).prevented,false);
});

test('optionAt 兼容横向编号列表、数字在上方与多种编号格式（如 Design 3 / #3 / 3.）',()=>{
  const makeRect=(x,y,width,height)=>({x,y,width,height,left:x,top:y,right:x+width,bottom:y+height});
  const root={lang:'en',style:{width:'800px',height:'800px'},getBoundingClientRect:()=>makeRect(0,0,800,800)};
  const num1={innerText:'1.',getBoundingClientRect:()=>makeRect(80,100,24,24),closest:()=>root};
  const num2={innerText:'2.',getBoundingClientRect:()=>makeRect(80,200,24,24),closest:()=>root};
  const num3={innerText:'Design 3',getBoundingClientRect:()=>makeRect(80,300,60,24),closest:()=>root};
  const iconRight={tagName:'IMG',alt:'Horizontal Icon',innerText:'',style:{},querySelector:()=>null,getBoundingClientRect:()=>makeRect(160,282,60,60)};
  const previous={...iconRight,alt:'Prior row',getBoundingClientRect:()=>makeRect(80,90,60,60)};
  root.querySelectorAll=sel=>sel.includes('img[alt]')?[previous,iconRight]:[];
  // 无显式标题，依靠 >=3 个编号项识别横向列表
  const art={querySelectorAll:sel=>sel.includes('font-family')?[num1,num2,num3]:[]};
  const pageNode={querySelector:()=>art,querySelectorAll:()=>[pageNode]};
  const rightHit=runInNewContext(`(${optionAt})('design',3,10)`,{document:{querySelector:()=>pageNode}});
  assert.equal(rightHit?.name,'Horizontal Icon');
  // 数字在图标上方
  const iconBelow={tagName:'IMG',alt:'Below Icon',innerText:'',style:{},querySelector:()=>null,getBoundingClientRect:()=>makeRect(80,340,60,60)};
  root.querySelectorAll=sel=>sel.includes('img[alt]')?[iconBelow]:[];
  const belowHit=runInNewContext(`(${optionAt})('design',3,10)`,{document:{querySelector:()=>pageNode}});
  assert.equal(belowHit?.name,'Below Icon');
});

test('jpgPanel 在 Canva 折叠为已选中的「自定义 (3)」时通过切换「全部」重新展开范围框以选择第 4 页',()=>{
  const visibleRects=()=>[{width:80,height:24}];
  const clicks=[];
  let rangeMounted=false;
  const rangeInput={
    ariaLabel:'自定义页面范围',value:'1–4',getClientRects:visibleRects,
    focus(){},blur(){},dispatchEvent(){},
  };
  const allRadio={
    role:'radio',ariaChecked:'false',innerText:'全部',getClientRects:visibleRects,
    click(){ clicks.push('all'); allRadio.ariaChecked='true'; customRadio.ariaChecked='false'; rangeMounted=false; },
  };
  const currentRadio={
    role:'radio',ariaChecked:'false',innerText:'本页（第1页）',getClientRects:visibleRects,
    click(){ clicks.push('current'); },
  };
  const customRadio={
    role:'radio',ariaChecked:'true',innerText:'自定义\n(\n\n3\n\n)',getClientRects:visibleRects,
    click(){
      clicks.push('custom');
      if(customRadio.ariaChecked!=='true'){
        allRadio.ariaChecked='false';
        customRadio.ariaChecked='true';
        rangeMounted=true;
      }
    },
  };
  const typeCombo={role:'combobox',ariaLabel:'文件类型',innerText:'JPG',ariaExpanded:'false',getClientRects:visibleRects,closest:()=>form,click(){}};
  const submitBtn={type:'submit',innerText:'下载',disabled:false,ariaDisabled:'false',getClientRects:visibleRects,click(){ clicks.push('submit'); }};
  const form={
    innerText:'文件类型 JPG\n选择页面\n全部 本页（第1页） 自定义 (3)',
    querySelector:sel=>sel.includes('自定义页面范围')?(rangeMounted?rangeInput:null):sel==='button[type=submit]'?submitBtn:null,
    querySelectorAll:sel=>sel==='button[role=radio]'?[allRadio,currentRadio,customRadio]:[],
  };
  const document={
    querySelector:()=>null,
    querySelectorAll:sel=>sel==='button'?[typeCombo]:[],
  };
  const call=(action,page)=>runInNewContext(`(${jpgPanel})(${JSON.stringify(action)},${page})`,{
    document,
    getComputedStyle:()=>({visibility:'visible'}),
    HTMLInputElement:{prototype:{}},
    Event:class{constructor(t){this.type=t;}},
  });
  // 目标就是第 3 页时，已折叠的「自定义 (3)」直接确认通过
  assert.equal(call('custom',3),true);
  assert.equal(call('range',3),true);
  assert.equal(call('ready',3),true);
  // 目标是第 4 页时，第 1 步先点「全部」取消折叠的「自定义 (3)」，第 2 步再点「自定义」成功挂载输入框
  assert.equal(call('custom',4),false);
  assert.deepEqual(clicks,['all']);
  assert.equal(call('custom',4),true);
  assert.deepEqual(clicks,['all','custom']);
});

test('0 图标纯文字实物样例页支持自动补入买家图标并生成效果图与刻字稿，且不污染图标层元数据',()=>{
  const textOnlyTemplate={B:1000,C:1000,A:[photo('scoop',100,360,800,280,0),{'A?':'K',A:480,B:480,C:36,D:320,e:320,f:36,E:0,_:{textOnly:true},T:'text-prop',F:0.25,a:{C:{A:['Gary’s Ice Cream scooper\n'],C:[{C:'shop-font',G:'32px',c:'center'},{}]}}} ]};
  const iconWithMeta={A:[{...photo('shop-icon',0,0,22,33,5),F:0.1}]};
  const effect=copyShopArtwork(textOnlyTemplate,orderFont,iconWithMeta,'Sweet Mom',1,{advance:400},{},'effect');
  const print=copyShopArtwork(textOnlyTemplate,orderFont,iconWithMeta,'Sweet Mom',1,{advance:400},{},'engraving');
  // Effect page contains [product, text, inserted icon] keeping icon's own image-layer metadata (never copying K-layer _/T/F)
  assert.equal(effect.clip.A[0].c.length,3);
  assert.equal(effect.clip.A[0].c[2].a?.B?.A?.A,'shop-icon');
  assert.equal(effect.clip.A[0].c[2]._,undefined);
  assert.equal(effect.clip.A[0].c[2].T,undefined);
  assert.equal(effect.clip.A[0].c[2].F,0.1);
  // Engraving page contains [text, inserted icon] with opaque F=0
  assert.equal(print.clip.A[0].c.length,2);
  assert.equal(print.clip.A[0].c[1]._,undefined);
  assert.equal(print.clip.A[0].c[1].T,undefined);
  assert.equal(print.clip.A[0].c[1].F,0);
  const effectLayout=shopArtworkLayout(effect.clip,effect.productLinks,false,effect.markPairs);
  const printLayoutResult=shopArtworkLayout(print.clip,[],true,print.markPairs);
  assert.deepEqual(shopArtworkDifferences(effectLayout,effectLayout),[]);
  assert.deepEqual(shopArtworkDifferences(printLayoutResult,printLayoutResult),[]);
});

test('多排堆叠同款单件样例页自动提取单排样本，但不误拆多件套装',()=>{
  const makeRow=(y,name,iconId,photoId='pizza-cutter')=>[
    photo(photoId,50,y,900,140,0),
    {'A?':'K',A:y+52,B:520,C:34,D:240,e:240,f:34,E:0,a:{C:{A:[`${name}\n`],C:[{C:'shop-font',G:'30px',c:'center'},{}]}}},
    photo(iconId,770,y+48,38,38,0),
  ];
  const stackedSheet={B:1000,C:1000,A:[
    ...makeRow(20,'Paul’s Pizzeria','slice-1'),
    ...makeRow(180,'Tommy’s Pizza','slice-2'),
    ...makeRow(340,'Patenonkel Sebastian','heart-1'),
  ]};
  const extracted=extractRepeatedSingleSample(stackedSheet);
  assert.deepEqual(extracted,{indices:[0,1,2],photoAsset:'pizza-cutter',iconAsset:'slice-1'});
  // 3-piece BBQ set with 3 distinct product photos must NOT be collapsed into a single-row sample
  const bbqSet={B:1000,C:1000,A:[
    ...makeRow(40,'Dad BBQ','flame-1','spatula'),
    ...makeRow(340,'Dad BBQ','flame-2','tongs'),
    ...makeRow(640,'Dad BBQ','flame-3','fork'),
  ]};
  assert.equal(extractRepeatedSingleSample(bbqSet),null);
});

test('printPageReady 同时识别矢量 SVG 图标，不再因纯矢量图案超时',()=>{
  const rect={width:100,height:40};
  const img={tagName:'IMG',complete:true,naturalWidth:400,getBoundingClientRect:()=>rect,parentElement:null};
  const svg={tagName:'SVG',getBoundingClientRect:()=>({width:36,height:36}),parentElement:{closest:()=>null},querySelector:sel=>sel.includes('path')?{}:null};
  const textP={innerText:'Paul’s Pizzeria',getBoundingClientRect:()=>rect,parentElement:null};
  const art={
    style:{width:'1000px',height:'1000px'},
    parentElement:null,
    querySelectorAll:sel=>sel.includes('svg')?[img,svg]:sel.includes('font-family')?[textP]:[],
  };
  const box={
    parentElement:null,
    querySelector:sel=>sel.includes('[lang]')?art:null,
    querySelectorAll:sel=>sel.includes('accessibility_dom')?[pageNode]:[],
  };
  const pageNode={parentElement:box,querySelector:()=>null};
  img.parentElement=art;svg.parentElement.parentElement=art;textP.parentElement=art;
  const document={querySelector:()=>pageNode};
  const ok=runInNewContext(`(${printPageReady})(10,2,'')`,{document,getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'})});
  assert.equal(ok,true);
});
