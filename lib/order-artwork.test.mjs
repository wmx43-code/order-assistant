import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { artworkItems, ArtworkListingError, canvaVisualVerdict, clearListingMemory, listingOptions, mergeElementTransform, reviewCanvaPreviewPair, showEtsyVerificationPage } from './order-artwork.mjs';

test('审美微调限制字号、间距和位置，保留字体、图案与原文',()=>{
  assert.deepEqual(canvaVisualVerdict({pass:true,adjustment:{text:'wrong'}}),{passed:true});
  const verdict=canvaVisualVerdict({pass:false,issue:'效果图的文字还有些松散',
    adjustment:{textScale:3,gapScale:.1,offsetX:.9,printOffsetY:-.5,font:'other',rotation:90,text:'wrong'}});
  assert.deepEqual(verdict.adjustment,{textScale:1.12,gapScale:.75,offsetX:.035,printOffsetY:-.015});
  assert.match(verdict.warning,/效果图的文字还有些松散.*请查看两页预览/);
  assert.equal(canvaVisualVerdict({pass:false,issue:'仍需确认',adjustment:{textScale:3}},verdict.adjustment).adjustment,undefined);
  assert.match(canvaVisualVerdict({pass:'true'}).warning,/未返回有效结论/);
});

test('视觉模型每轮接收重新核验的两页，微调两次后仍有问题则提示用户确认',async()=>{
  const observed=[];
  const exported=[];
  const initial={captures:['effect 0','engraving 0']};
  const result=await reviewCanvaPreviewPair(initial,async({effect,engraving,round})=>{
    observed.push([effect,engraving]);
    return {pass:false,issue:'间距还需人工确认',adjustment:{gapScale:1-(round+1)*.07}};
  },async adjustment=>{
    exported.push(adjustment);
    return {captures:[`effect ${exported.length}`,`engraving ${exported.length}`]};
  },new AbortController().signal);
  assert.deepEqual(observed,[initial.captures,['effect 1','engraving 1'],['effect 2','engraving 2']]);
  assert.equal(exported.length,2);
  assert.equal(result.visual.rounds,2);
  assert.match(result.visual.warning,/间距还需人工确认.*请查看两页预览/);
  assert.deepEqual(result.proof.captures,observed.at(-1));
});

test('微调数值核验失败时恢复上一个已核验的预览',async()=>{
  const initial={captures:['effect','engraving']};
  const signal=new AbortController().signal;
  const result=await reviewCanvaPreviewPair(initial,async()=>({pass:false,issue:'图案离字太远',adjustment:{gapScale:.78}}),
    async changes=>{if(changes.gapScale)throw Error('超出可刻区域');return initial;},signal);
  assert.equal(result.proof,initial);
  assert.match(result.visual.warning,/已恢复到上一版.*确认是否交付/);
});

const listingUrl = 'https://www.etsy.com/listing/4558458033';
const descriptionSelector = '[data-product-details-description-text-content]';
const alternateDescriptionSelector = '[data-id="description-text"]';
function listingDocument({ text, title = '', selectors = {}, links = [], images = [] } = {}) {
  return {
    readyState: 'complete', title, body: { innerText: text },
    querySelector: selector => selector.split(', ').map(key => selectors[key]).find(Boolean) ?? null,
    querySelectorAll: selector => selector==='a[href]' ? links.map(href=>({ getAttribute: ()=>href })) : images,
    createElement: () => ({ getContext: ()=>({fillRect(){},drawImage(){},fillText(){}}), toDataURL: ()=> 'data:image/jpeg;base64,AA==' }),
  };
}
function listingBrowser({ document, url = listingUrl, status = 200, fetch = assert.fail, responseDoc }, calls) {
  const location = new URL(url);
  return {
    evaluate: async (_ws, expression) => runInNewContext(expression, {
      URL, AbortSignal, location, document, fetch,
      performance:{getEntriesByType:()=>[{responseStatus:status}]},
      DOMParser:class { parseFromString(){ return responseDoc; } },
      createImageBitmap:async()=>({width:240,height:240,close(){}}),
    }),
    alive: async()=>true,
    open: async()=>{ calls.push('open'); return {ws:'test',id:'own'}; },
    close: async(_port,id)=>{ assert.equal(id,'own'); calls.push('close'); },
  };
}

test('Etsy 后台商品页按人机验证、登录、网络、下架和页面结构分别给出处理提示', async t => {
  t.after(clearListingMemory);
  const cases = [
    [{status:403,document:listingDocument({text:'Please verify you are a human'})}, 'challenge', /专用 Edge.*手动.*重试/, true],
    [{status:200,document:listingDocument({text:'Please verify that you are a human'})}, 'challenge', /人机验证/, true],
    [{url:'https://geo.captcha-delivery.com/captcha/',document:listingDocument()}, 'challenge', /人机验证/, true],
    [{status:200,url:'https://www.etsy.com/signin',document:listingDocument()}, 'login', /手动登录.*重试/, true],
    [{status:200,url:'chrome-error://chromewebdata/',document:listingDocument()}, 'network', /连不上 Etsy.*检查网络和代理.*重试/, true],
    [{status:200,document:listingDocument({selectors:{'#main-frame-error':{}}})}, 'network', /连不上 Etsy/, true],
    [{status:404,document:listingDocument()}, 'unavailable', /下架.*停止出图/, false],
    [{status:410,document:listingDocument()}, 'unavailable', /下架.*停止出图/, false],
    [{document:listingDocument({text:'This item is unavailable.'})}, 'unavailable', /下架/, false],
    [{status:503,document:listingDocument()}, 'service', /服务暂时异常.*重试/, true],
    [{url:'https://www.etsy.com/listing/99',document:listingDocument()}, 'unexpected-page', /页面与订单商品不一致/, false],
    [{document:listingDocument({selectors:{[descriptionSelector]:{textContent:'A product'}},links:['/shop/Other']})}, 'wrong-shop', /店铺不一致.*停止出图/, false],
    [{document:listingDocument({selectors:{[descriptionSelector]:{textContent:'A product'}},links:['https://example.com/shop/TestShop']})}, 'shop-missing', /缺少可核实的本店链接/, false],
    [{document:listingDocument({links:['/shop/TestShop']})}, 'description-missing', /缺少可读取的商品描述/, false],
  ];
  for (const [page,reason,message,retryable] of cases) {
    const calls=[];
    const edge=listingBrowser(page,calls);
    await assert.rejects(listingOptions('env','4558458033','TestShop',{skipAds:true,deps:{edge}}),error=>{
      assert.ok(error instanceof ArtworkListingError);
      assert.equal(error.reason,reason);
      assert.equal(error.retryable,retryable);
      assert.match(error.message,message);
      return true;
    });
    assert.deepEqual(calls,['open','close']);
  }
});

test('既有 ADS 标签同源读取遇到验证就停止，DNS 或超时会在备用 Edge 转成网络提示', async () => {
  const calls=[];
  const ads=listingBrowser({
    url:'https://www.etsy.com/',document:listingDocument(),
    fetch:async path=>{ assert.equal(path,'/listing/4558458033'); return {status:403,url:listingUrl,text:async()=>''}; },
    responseDoc:listingDocument({text:'Please verify you are a human'}),
  },calls);
  const readFromAds=(_env,_url,expression)=> ads.evaluate('',expression).then(JSON.parse);
  await assert.rejects(listingOptions('env','4558458033','TestShop',{deps:{readFromAds,edge:{alive:assert.fail}}}), /人机验证.*ADS 浏览器/);
  assert.deepEqual(calls,[]);
  for (const message of ['net::ERR_NAME_NOT_RESOLVED','后台标签页加载超时']) {
    const edge={alive:async()=>true,open:async()=>{throw Error(message);}};
    await assert.rejects(listingOptions('env','4558458033','TestShop',{skipAds:true,deps:{edge}}),/连不上 Etsy.*网络和代理.*重试/);
  }
  const adsNetwork=listingBrowser({url:'https://www.etsy.com/',document:listingDocument(),fetch:async()=>{throw new TypeError('Failed to fetch');}},calls);
  await assert.rejects(listingOptions('env','4558458033','TestShop',{deps:{readFromAds:(_env,_url,expression)=>adsNetwork.evaluate('',expression).then(JSON.parse),edge:{alive:async()=>false}}}),/专用 Edge 未打开.*ADS：.*连不上 Etsy/);
});

test('Etsy 验证保留后台标签，只有显式打开时恢复并前置，读成功后只关闭应用标签', async t => {
  t.after(clearListingMemory);
  const id='4558458033', browser='ws://127.0.0.1:9222/devtools/browser/verification';
  const pageWs=target=>`ws://127.0.0.1:9222/devtools/page/${target}`;
  const tabs=[{type:'page',id:'user-tab',url:listingUrl,webSocketDebuggerUrl:pageWs('user-tab')}];
  const calls=[];
  let failure='challenge';
  class Socket {
    constructor(url) { this.url=url; queueMicrotask(()=>this.onopen()); }
    send(message) {
      const {id,method,params}=JSON.parse(message);
      calls.push({method,params,url:this.url});
      let result={};
      if (method==='Target.createTarget') {
        result.targetId='app-etsy';
        tabs.push({type:'page',id:result.targetId,url:params.url,webSocketDebuggerUrl:pageWs(result.targetId)});
      } else if (method==='Browser.getWindowForTarget') {
        result={windowId:7,bounds:{windowState:'minimized'}};
      } else if (method==='Target.closeTarget') {
        const index=tabs.findIndex(tab=>tab.id===params.targetId);
        assert.equal(index,1);
        tabs.splice(index,1);
        result={success:true};
      }
      queueMicrotask(()=>this.onmessage({data:JSON.stringify({id,result})}));
    }
    close() {}
  }
  const nativeWebSocket=globalThis.WebSocket;
  globalThis.WebSocket=Socket;
  t.after(()=>{globalThis.WebSocket=nativeWebSocket;});
  t.mock.method(globalThis,'fetch',async endpoint=>{
    const url=new URL(endpoint);
    assert.equal(url.port,'9222');
    if (url.pathname==='/json') return {ok:true,json:async()=>tabs};
    assert.equal(url.pathname,'/json/version');
    return {ok:true,json:async()=>({webSocketDebuggerUrl:browser})};
  });
  const gallery={description:'Etsy listing',images:[]};
  const edge={evaluate:async (ws,expression)=>{
    assert.equal(ws,pageWs('app-etsy'));
    return expression.startsWith('location.origin') ? 'https://www.etsy.com|complete' : JSON.stringify(failure ? {listingFailure:failure} : gallery);
  }};
  const read=()=>listingOptions('env',id,'TestShop',{verifyInEdge:true,deps:{edge,readFromAds:async()=>null}});
  await assert.rejects(read(),error=>error.requiresVerification && error.listingId===id);
  assert.deepEqual(calls,[{method:'Target.createTarget',params:{url:listingUrl,background:true},url:browser}]);
  failure='login';
  await assert.rejects(read(),error=>error.requiresVerification && error.reason==='login');
  assert.equal(calls.length,1);
  await showEtsyVerificationPage(id);
  assert.deepEqual(calls.slice(1),[
    {method:'Browser.getWindowForTarget',params:{},url:pageWs('app-etsy')},
    {method:'Browser.setWindowBounds',params:{windowId:7,bounds:{windowState:'normal'}},url:pageWs('app-etsy')},
    {method:'Page.bringToFront',params:{},url:pageWs('app-etsy')},
  ]);
  failure=null;
  assert.deepEqual(await read(),gallery);
  assert.deepEqual(calls.at(-1),{method:'Target.closeTarget',params:{targetId:'app-etsy'},url:browser});
  assert.deepEqual(tabs.map(tab=>tab.id),['user-tab']);
  assert.deepEqual(await read(),gallery);
  assert.equal(calls.length,5);
});

test('ADS 遇到登录只在 Edge 创建验证页，重试读取该标签；网络故障不保留验证标签', async t => {
  t.after(clearListingMemory);
  const id='77', url='https://www.etsy.com/listing/77', log=[];
  const tab={id:'own',ws:'ws',url};
  let adsFailure='login', edgeFailure='network';
  const edge={
    pages:async()=>[tab], alive:async()=>true,
    open:async(port,target)=>{ assert.equal(port,9222); assert.equal(target,url); log.push('open'); return tab; },
    close:async(port,target)=>{ assert.equal(port,9222); assert.equal(target,'own'); log.push('close'); },
    evaluate:async (_ws,expression)=> expression.startsWith('location.origin')
      ? 'https://www.etsy.com|complete'
      : JSON.stringify(edgeFailure ? {listingFailure:edgeFailure} : {description:'Etsy listing'}),
  };
  const read=()=>listingOptions('env',id,'Shop',{verifyInEdge:true,deps:{edge,readFromAds:async()=>{
    log.push('ADS'); return {listingFailure:adsFailure};
  }}});
  adsFailure='network';
  await assert.rejects(read(),error=>!error.requiresVerification && error.reason==='network');
  assert.deepEqual(log,['ADS','open','close']);
  adsFailure='login';
  await assert.rejects(read(),error=>error.requiresVerification && error.reason==='login');
  assert.deepEqual(log,['ADS','open','close','ADS','open']);
  edgeFailure=null;
  assert.deepEqual(await read(),{description:'Etsy listing'});
  assert.deepEqual(log,['ADS','open','close','ADS','open','close']);
});

test('商品详情接受 Etsy 本地化店铺链接和备用描述字段，失败页不进入图册缓存', async t => {
  t.after(clearListingMemory);
  const calls=[];
  const imageUrl='https://i.etsystatic.com/shop/item.jpg';
  const image={ dataset:{index:'0'}, alt:'Product', getAttribute:()=>imageUrl };
  const page={
    url:'https://www.etsy.com/de/listing/4558458033/example',
    document:listingDocument({selectors:{[alternateDescriptionSelector]:{textContent:'Full product description'}},links:['/de/shop/TestShop?ref=l2-about'],images:[image]}),
  };
  const read=fetch=>listingOptions('env','4558458033','TestShop',{skipAds:true,deps:{edge:listingBrowser({...page,fetch},calls)}});
  await assert.rejects(read(async()=>{throw Error('ERR_PROXY_CONNECTION_FAILED');}),/连不上 Etsy 图片服务/);
  const listing=await read(async url=>{assert.equal(url,imageUrl); return { ok:true,blob:async()=>new Blob() };});
  assert.equal(listing.description,'Full product description');
  assert.deepEqual(listing.assets,[[1,'/shop/item.jpg']]);
  assert.deepEqual(calls,['open','close','open','close']);
  assert.equal(await read(assert.fail),listing);
});

test('元素改图保留已选样例属性，后续偏移和缩放按单个元素累积',()=>{
  const first=mergeElementTransform({}, {sample:['position','rotation','size','invalid'],offsetX:-.02,scaleFactor:1.25});
  const second=mergeElementTransform(first,{rotation:-345,offsetX:.01,offsetY:.02,scaleFactor:.8});
  assert.deepEqual(second,{sample:['position','size'],rotation:15,offsetX:-.01,offsetY:.02,scale:1});
  assert.deepEqual(mergeElementTransform(second,{sample:['position','size','rotation']}),{sample:['position','size','rotation']});
  assert.deepEqual(first,{sample:['rotation','position','size'],offsetX:-.02,scale:1.25});
  assert.deepEqual(mergeElementTransform({}, {rotation:'15',offsetY:Infinity,scaleFactor:-2,sample:['fake']}),{});
});

function readItem(personalization, props = []) {
  const packages = [{ productList: [{ productDisplaySku: 'cutter', productUrl: 'https://www.etsy.com/listing/123' }] }];
  const order = { items: [{ sku: 'cutter', personalization, props }] };
  return artworkItems(packages, order)[0];
}

test('个性化说明中的明确字体或图案必须可核实', () => {
  assert.throws(() => readItem('Sample\nIcon: Chef hat'), /design 选择无法辨认/);
  assert.throws(() => readItem('Sample\nFont: F5', [{ label: 'Font Option', value: 'F6' }]), /与定制说明不一致/);
  const item = readItem('Sample\nFont Option: F5\nIcon: D2');
  assert.deepEqual([item.text, item.font, item.design, item.defaults], ['Sample', 5, 2, []]);
});

const scoopProduct = {
  productDisplaySku: 'TKCOOK-CS', productUrl: 'https://www.etsy.com/listing/4571863048', quantity: 6,
};

function readScoop({ personalization, props = [], note, buyerNotes, product = scoopProduct }, options) {
  const order = { note, buyerNotes, items: [{ sku: product.productDisplaySku, personalization, props }] };
  return artworkItems([{ productList: [product] }], order, options)[0];
}

const selections = ({ text, font, design, defaults }) => [text, font, design, defaults];

test('刻字语义的编号列表在 Etsy 和店小秘拆分字体、图案和原样文字', () => {
  const options = { numberedInscription: true, includeInscriptionReview: true };
  const personalization = "1. 5 2. 2 3. Eric' Scooper";
  const etsy = readScoop({ personalization }, options);
  const [dxm] = artworkItems([{productList:[{...scoopProduct,attrList:[{pName:'Personalization',pValue:personalization}]}]}], undefined, options);
  for (const item of [etsy, dxm]) {
    assert.deepEqual(selections(item), ["Eric' Scooper", 5, 2, []]);
    assert.deepEqual(item.inscriptionReview, { inputs:[{label:'personalization',value:personalization}], issues:[], limits:{font:12,design:15} });
  }
  assert.equal(readScoop({ personalization }).text, personalization);
  assert.deepEqual(selections(readScoop({props:[{label:'Name',value:'1.5，2.3，3. F1\n2026'}]}, options)), ['F1\n2026', 5, 3, []]);
  assert.deepEqual(selections(readScoop({note:'1.5\n2.2\n3. A'}, options)), ['A', 5, 2, []]);
});

test('审查数据保留冲突、超出图表的编号及原文，供出图前追问', () => {
  const item = readScoop({ personalization:'1. 13 2. 2 3. T', props:[{label:'Design',value:'3'}] },
    {numberedInscription:true,includeInscriptionReview:true});
  assert.deepEqual(selections(item), ['T', 13, 3, []]);
  assert.deepEqual(item.inscriptionReview.issues, ['font 13 超出已核实图表范围（1–12）','商品的 design 选项与定制说明不一致']);
});

test('冰淇淋勺订单认出 F1 D2 并保留实际刻字换行，Etsy 和店小秘来源一致', () => {
  const personalization = 'F1 D2 AMLER \r\n              2026';
  const fromEtsy = readScoop({ personalization });
  const [fromDxm] = artworkItems([{
    productList: [{ ...scoopProduct, attrList: [{ pName: 'Personalization', pValue: personalization }] }],
  }]);
  for (const item of [fromEtsy, fromDxm]) {
    assert.deepEqual(selections(item), ['AMLER\n2026', 1, 2, []]);
  }
});

test('在定制文字字段、商品备注或可对应单个商品行的买家备注中识别独立选项', () => {
  const field = readScoop({ props: [{ label: 'Your Text', value: 'f 1 / D#2 AMLER\n\n2026' }] });
  const combined = readScoop({ props: [{ label: 'Text & Font', value: 'Font1 (Design 2) AMLER\n2026' }] });
  const note = readScoop({ personalization: 'AMLER f:1\n2026 D-2' });
  const orderNote = readScoop({ note: 'F1 D2 AMLER\n2026' });
  const optionNote = readScoop({ note: 'Font:1 / Design:2', props: [{ label: 'Your Text', value: 'AMLER\n2026' }] });
  const placement = readScoop({
    personalization: 'F1 AMLER\n2026\nI would like the writing: AMLER, 2026, then Design 2 under centre',
  });
  assert.deepEqual(selections(field), ['AMLER\n\n2026', 1, 2, []]);
  for (const item of [combined, note, orderNote, optionNote, placement]) {
    assert.deepEqual(selections(item), ['AMLER\n2026', 1, 2, []]);
  }
  assert.equal(placement.layout, 'icon-on-first-line');
});

test('刻字读法保留真实换行，识别逐行标签和明确写明按斜杠分行的备注', () => {
  const options = { numberedInscription: true, includeInscriptionReview: true };
  const exact = 'Ava  Rose\n2026!';
  const inputs = [
    { personalization: '1.5 2.2 3. Ava  Rose\r\n2026!' },
    { personalization: 'Line1: Ava  Rose / Line 2: 2026!' },
    { personalization: '第一行：Ava  Rose\n第二行 2026!' },
    { props: [{ label: 'Line 1', value: 'Ava  Rose' }, { label: 'Line 2', value: '2026!' }] },
    { props: [{ label: 'Text', value: 'Ava  Rose / 2026!' }], note: 'Please separate the two lines at /.' },
    { personalization: 'Ava  Rose / 2026! (Please split into two lines at /)' },
    { note: '请按斜杠分成两行：Ava  Rose / 2026!' },
    { note: '第一行：Ava  Rose，第二行：2026!' },
    { note: 'Line 1: Ava  Rose / Line 2: 2026! / Happy birthday', buyerNotes: ['Line 1: Ava  Rose / Line 2: 2026!'] },
  ];
  for (const input of inputs) {
    const item = readScoop(input, options);
    assert.equal(item.text, exact, JSON.stringify(input));
    assert.deepEqual(item.inscriptionReview.issues, [], JSON.stringify(input));
    assert.equal(item.inscriptionReview.lineRequests, undefined, JSON.stringify(input));
  }
  const ambiguous = readScoop({ personalization: 'Ava / Rose' }, options);
  assert.equal(ambiguous.text, 'Ava / Rose');
  assert.match(ambiguous.inscriptionReview.issues.join(), /斜杠.*请确认/u);
  const literal = readScoop({ personalization: 'Ava / Rose', note: 'Keep the slash.' }, options);
  assert.equal(literal.text, 'Ava / Rose');
  assert.deepEqual(literal.inscriptionReview.issues, []);
  assert.equal(readScoop({ personalization: 'Ava\n10/12/2026' }, options).text, 'Ava\n10/12/2026');
});

test('保留超出当前图表的编号、连续字母数字及无图表可核实的缩写', () => {
  const text = 'DF2024 F150 Af1 D2avis F1-Jane 麦D2 F1.5\nD16\nF150';
  const literal = readScoop({ personalization: text });
  const valid = readScoop({ personalization: `Font12 D15\n${text}` });
  const whisk = readScoop({ personalization: 'F1 D16 Elsa', product: {
    ...scoopProduct, productDisplaySku: 'TKCOOK-W', productUrl: 'https://www.etsy.com/listing/4560489572',
  } });
  assert.deepEqual(selections(literal), [text, 1, 1, ['Font', 'Design']]);
  assert.deepEqual(selections(valid), [text, 12, 15, []]);
  assert.deepEqual(selections(whisk), ['Elsa', 1, 16, []]);
  assert.deepEqual(selections(readItem('Visit D2\nF150')), ['Visit D2\nF150', 1, 1, ['Font', 'Design']]);
});

test('独立缩写和商品的已选字体或图案冲突时报告原错误', () => {
  assert.throws(() => readScoop({ personalization: 'F1 D2 AMLER', props: [{ label: 'Design Option', value: '3' }] }),
    /design 选项与定制说明不一致/);
  assert.throws(() => readScoop({ props: [{ label: 'Font', value: '2' }, { label: 'Name', value: 'F1 AMLER' }] }),
    /font 选项与定制说明不一致/);
  assert.throws(() => readScoop({ personalization: 'F1 AMLER D1 D2' }), /定制说明包含多个 design 选择/);
  assert.throws(() => readScoop({ personalization: 'AMLER\nFont: D2' }), /font 选择无法辨认/);
});

test('SHOP02 两行同 SKU 订单识别 Name、Font Style、Design Option 且不被 Color/Font Color/电话干扰', () => {
  const row1Props = [
    { label: 'Color', value: 'Red' },
    { label: 'Name', value: 'Carlie Ann' },
    { label: 'Font Style', value: 'Font 12' },
    { label: 'Design Option', value: 'Design 10' },
    { label: 'Font Color', value: 'Black' },
    { label: 'Your Phone Number (For Shipping Only)', value: '518378-1534' },
  ];
  const row2Props = [
    { label: 'Color', value: 'Dark green' },
    { label: 'Name', value: 'Ava Rose' },
    { label: 'Font Style', value: 'Font 12' },
    { label: 'Design Option', value: 'Design 16' },
    { label: 'Font Color', value: 'Black' },
    { label: 'Your Phone Number (For Shipping Only)', value: '518378-1534' },
  ];
  const toAttrList = props => props.map(({ label, value }) => ({ pName: label, pValue: value }));
  const url = 'https://www.etsy.com/listing/1888888888';

  // 按 transactionId 对应两行
  const byTx = artworkItems(
    [{
      productList: [
        { productDisplaySku: 'BNCUP-20', productUrl: url, transactionId: '5340723650', attrList: toAttrList(row1Props) },
        { productDisplaySku: 'BNCUP-20', productUrl: url, transactionId: '5340723648', attrList: toAttrList(row2Props) },
      ],
    }],
    {
      items: [
        { transactionId: '5340723650', sku: 'BNCUP-20', personalization: null, props: row1Props },
        { transactionId: '5340723648', sku: 'BNCUP-20', personalization: null, props: row2Props },
      ],
    },
  );
  assert.deepEqual(
    byTx.map(i => [i.transactionId, i.text, i.font, i.design, i.defaults]),
    [
      ['5340723650', 'Carlie Ann', 12, 10, []],
      ['5340723648', 'Ava Rose', 12, 16, []],
    ],
  );

  // 无 transactionId 且顺序相反时，仍按属性分别对应到各自的文字、字体和图案
  const byProps = artworkItems(
    [{
      productList: [
        { productDisplaySku: 'BNCUP-20', productUrl: url, attrList: toAttrList(row2Props) },
        { productDisplaySku: 'BNCUP-20', productUrl: url, attrList: toAttrList(row1Props) },
      ],
    }],
    {
      items: [
        { transactionId: '5340723650', sku: 'BNCUP-20', personalization: null, props: row1Props },
        { transactionId: '5340723648', sku: 'BNCUP-20', personalization: null, props: row2Props },
      ],
    },
  );
  assert.deepEqual(
    byProps.map(i => [i.transactionId, i.text, i.font, i.design, i.defaults]),
    [
      ['5340723648', 'Ava Rose', 12, 16, []],
      ['5340723650', 'Carlie Ann', 12, 10, []],
    ],
  );

  // 仅靠店小秘 attrList（不传 order）时也能正确识别
  const dxmOnly = artworkItems([{
    productList: [
      { productDisplaySku: 'BNCUP-20', productUrl: url, attrList: toAttrList(row1Props) },
      { productDisplaySku: 'BNCUP-20', productUrl: url, attrList: toAttrList(row2Props) },
    ],
  }]);
  assert.deepEqual(
    dxmOnly.map(i => [i.text, i.font, i.design, i.defaults]),
    [
      ['Carlie Ann', 12, 10, []],
      ['Ava Rose', 12, 16, []],
    ],
  );
});

test('常见定制文字、字体、图案字段名（不分大小写）均可识别，颜色和电话不误判', () => {
  const textLabels = [
    'Name', 'NAMES', 'Your Name', 'Custom Name', 'Personalized Name',
    'Text', 'your text', 'CUSTOM TEXT', 'Initials', 'Monogram', 'Wording',
  ];
  for (const label of textLabels) {
    const item = readItem(null, [
      { label, value: 'Alice' },
      { label: 'Font Color', value: 'Black' },
      { label: 'Color', value: 'Pink' },
      { label: 'Your Phone Number (For Shipping Only)', value: '1234567890' },
    ]);
    assert.deepEqual([item.text, item.font, item.design, item.defaults], ['Alice', 1, 1, ['Font', 'Design']], `label=${label}`);
  }

  for (const fontLabel of ['Font', 'Font Style', 'Font Option', 'Font Choice', 'Fonts', 'FONT STYLE']) {
    for (const designLabel of ['Design', 'Design Option', 'Design Style', 'Select the design', 'DESIGN STYLE']) {
      const item = readItem(null, [
        { label: 'Custom Name', value: 'Bob' },
        { label: fontLabel, value: 'Font 7' },
        { label: designLabel, value: 'Design 4' },
        { label: 'Font Color', value: 'Gold' },
      ]);
      assert.deepEqual([item.text, item.font, item.design, item.defaults], ['Bob', 7, 4, []], `${fontLabel}/${designLabel}`);
    }
  }

  // 只有颜色、字体颜色和电话时，不能把它们当成定制文字
  assert.throws(
    () => readItem(null, [
      { label: 'Color', value: 'Red' },
      { label: 'Font Color', value: 'Black' },
      { label: 'Font Style', value: 'Font 12' },
      { label: 'Design Style', value: 'Design 10' },
      { label: 'Your Phone Number (For Shipping Only)', value: '518378-1534' },
    ]),
    /没有可辨认的客户定制文字/,
  );
});

test('合并字段「Your Text And Font」拆出文字和字体，拆不清楚时报错给人工核对', () => {
  // SHOP02 订单 4272936629 实际字段
  const real = readItem(null, [
    { label: 'Customization', value: 'Customized' },
    { label: 'Color', value: 'White' },
    { label: 'Your Text And Font', value: 'Birdie Juice Font 1' },
    { label: 'Font Color', value: 'Black' },
    { label: 'Select the design', value: 'Design 2' },
    { label: 'Your Phone Number (For Shipping Only)', value: '61407430765' },
  ]);
  assert.deepEqual([real.text, real.font, real.design, real.defaults], ['Birdie Juice', 1, 2, []]);

  // 其他常见合并字段名与分隔写法
  assert.deepEqual(
    (() => {
      const i = readItem(null, [{ label: 'Name & Font', value: 'Birdie Juice, Font 12' }, { label: 'Design Style', value: '3' }]);
      return [i.text, i.font, i.design, i.defaults];
    })(),
    ['Birdie Juice', 12, 3, []],
  );
  assert.deepEqual(
    (() => {
      const i = readItem(null, [{ label: 'Text / Font Style', value: 'Fontaine - Font #5' }]);
      return [i.text, i.font, i.defaults];
    })(),
    ['Fontaine', 5, ['Design']],
  );
  assert.deepEqual(
    (() => {
      const i = readItem(null, [{ label: 'Your Text And Font', value: 'Birdie Juice (Font 4)' }]);
      return [i.text, i.font];
    })(),
    ['Birdie Juice', 4],
  );

  // 拆不清楚的必须报错，不能猜
  for (const bad of [
    'Birdie Juice',
    'Font 1',
    'Birdie Juice Font 1 Font 2',
    'Birdie Juice Font ABC',
    'Font 1 Birdie Juice',
    'Birdie Juice 1',
    'Birdie Juice Font 0',
    'Birdie Juice Font 1, Design 2',
  ]) {
    assert.throws(
      () => readItem(null, [{ label: 'Your Text And Font', value: bad }]),
      /无法拆分文字和字体/,
      `expected throw for "${bad}"`,
    );
  }
});

test('新识别的字段与个性化说明或彼此冲突时仍报错', () => {
  assert.throws(
    () => readItem('Font: F5', [{ label: 'Name', value: 'Carlie Ann' }, { label: 'Font Style', value: 'Font 12' }]),
    /font 选项与定制说明不一致/,
  );
  assert.throws(
    () => readItem('Design Style: Design 3', [{ label: 'Name', value: 'Carlie Ann' }, { label: 'Design Style', value: 'Design 10' }]),
    /design 选项与定制说明不一致/,
  );
  assert.throws(
    () => readItem('Font: 5', [{ label: 'Your Text And Font', value: 'Birdie Juice Font 1' }]),
    /font 选项与定制说明不一致/,
  );
  assert.throws(
    () => readItem(null, [
      { label: 'Your Text And Font', value: 'Birdie Juice Font 1' },
      { label: 'Font Style', value: 'Font 12' },
    ]),
    /多个不一致的 font 选项/,
  );
  // 一致时正常通过
  const ok = readItem('Font: 1\nDesign: 2', [
    { label: 'Your Text And Font', value: 'Birdie Juice Font 1' },
    { label: 'Select the design', value: 'Design 2' },
  ]);
  assert.deepEqual([ok.text, ok.font, ok.design, ok.defaults], ['Birdie Juice', 1, 2, []]);
});
