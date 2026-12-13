import { createHash } from 'node:crypto';
import { debuglog } from 'node:util';
const traceProof=debuglog('canva-proof');
import { setTimeout as delay } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createCanvaScheduler } from './canva-scheduler.mjs';
import { dedicatedPort } from './dedicated-port.mjs';
import { createCanvaTabCleanup } from './canva-tab-cleanup.mjs';
import { collectGridTiles, readGridTiles } from './canva-grid.mjs';
import { createBackgroundPage, closeCreatedTarget, cdpPages, cdpEval, withCdp, evalResult, downloadPageJpeg } from './cdp.mjs';
import { pageKey } from './page-url.mjs';
import { canvaWriteExpression } from './canva-write-target.mjs';
import { CANVA_VERIFICATION_EXPRESSION, CANVA_VERIFICATION_QUICK_EXPRESSION, canvaVerificationError, isCanvaVerificationError, isCanvaVerificationPage, rethrowCanvaVerification } from './canva-verification.mjs';
import { isCanvaLoadError, missingShopCanvaMaterial, resolveShopCanvaPages, shopCanvaPageContent, shopCanvaPageFeatures, shopCanvaPageMismatch, shopCanvaPageSignature } from './shop-canva-project.mjs';
import { copySelection, pasteSelection, templateLayout, engravingBoxes, extractRepeatedSingleSample, copyShopArtwork, shopArtworkLayout, shopArtworkDifferences, shopArtworkLayoutVersion, engravingLayoutWarning } from './canva-layout.mjs';
import { verifyPrintJpeg } from './print-jpeg.mjs';
import { printPageReady } from './canva-print.mjs';
import { reviewCanvaPreviewPair } from './order-artwork.mjs';
import { configuredCanvaExample } from './listing-artwork.mjs';
import { chartGalleryIndices, discoveryCandidates, sameChartOption, sameGalleryPhoto } from './canva-discovery.mjs';

const host = 'www.canva.com';
// Check both Canva origins before narrowing to usable editor tabs. A challenge
// can replace a design or redirect to a localized help page on the bare domain.
async function checkedTabs(probeExisting=true){
  const tabs=await cdpPages(dedicatedPort);
  if(tabs.some(isCanvaVerificationPage))throw canvaVerificationError();
  if(!probeExisting)return tabs;
  // Only probe landing/help pages on entry. Active designs have their own
  // guard in run(), and navigation polling uses its existing CDP connection.
  const help=[],landing=[];
  for(const tab of tabs){
    const url=URL.parse(tab.url);
    if(!['https://www.canva.com','https://canva.com'].includes(url?.origin)||url.username||url.password)continue;
    const ws=URL.parse(tab.ws);
    if(!tab.id||!ws||ws.protocol!=='ws:'||ws.username||ws.password||ws.hash||ws.search||!['localhost','127.0.0.1','[::1]'].includes(ws.hostname)||
      Number(ws.port)!==dedicatedPort||ws.pathname!=='/devtools/page/'+tab.id)continue;
    const path=url.pathname.replace(/^\/[a-z]{2}(?:[-_][a-z]{2,4})*(?=\/)/i,'');
    if(/^\/help\/troubleshoot-cloudflare-error\/?$/i.test(path))help.push(tab);
    else if(/^\/(?:(?:your-)?projects\/?|login\/?)?$/.test(path))landing.push(tab);
  }
  const targets=[...help,...landing].slice(0,4);
  for(let i=0;i<targets.length;i+=2){
    const checks=await Promise.all(targets.slice(i,i+2).map(tab=>cdpEval(tab.ws,CANVA_VERIFICATION_EXPRESSION,900).catch(()=>false)));
    if(checks.includes(true))throw canvaVerificationError();
  }
  return tabs;
}
const pages = async (probeExisting=false) => (await checkedTabs(probeExisting)).filter(t=>t.url.startsWith(`https://${host}/`)&&!/^\/(?:[^/]+\/)?help\//i.test(new URL(t.url).pathname));
const workTabs={reference:null,production:null,shopSearch:null,shopProduction:null};
const tabCleanup=createCanvaTabCleanup();
const preservedDrafts=new Map();
const pendingOrderDesigns=new Map();
const orderTitle=/^\d{5,30}\s*[-–]\s*20\s*×\s*20\s*(?:厘米|cm)/i;
const disconnectedCanvaTab = error => /CDP (?:标签页连接已(?:中断|关闭)|无法连接标签页)|WebSocket is not open|后台标签页已关闭/i.test(error.message);
const lastSaved=new Map();
// Protected read-only targets and unresponsive editors must never be borrowed
// as legacy work tabs. A stale editor may still be loading in the browser.
const excludedTabs=new Set();
const dirtyTabs=new Set();
function markDirty(tab){
  if(tab){lastSaved.delete(tab.id);dirtyTabs.add(tab.id);}
}
function editorSaveState(){
  // A confirmed missing-design page has no editor document to save.
  if(!document.querySelector('[id^=accessibility_dom]')&&/错误：404|Error: 404/i.test(document.body.innerText)&&/该链接无效|invalid link/i.test(document.body.innerText))return true;
  const labels=[];
  for(const el of document.querySelectorAll('button[aria-label], [role=status], [role=alert], [role=dialog]')){
    const label=el.matches('button')?el.ariaLabel:`${el.ariaLabel||''} ${el.textContent||''}`;
    if(/保存|sav/i.test(label)&&el.getClientRects().length)labels.push(label);
  }
  if(labels.some(s=>/保存出错|无法保存|save error|couldn.t save|unable to save/i.test(s)))return 'failed';
  if(labels.some(s=>/未保存|尚未保存|正在保存|unsaved|saving changes/i.test(s)))return false;
  if(!labels.some(s=>/^(已保存所有更改|所有更改已保存|all changes saved|all changes are saved)\s*$/i.test(s.trim())))return false;
  const ev=new Event('beforeunload',{cancelable:true});
  window.dispatchEvent(ev);
  return !ev.defaultPrevented;
}
async function waitForSaved(tab,signal,minStableMs=1000,timeoutMs=15000){
  const saved=lastSaved.get(tab.id);
  const effectiveMs=(saved&&pageKey(tab.url)===pageKey(saved.url)&&Date.now()-saved.at<15000)?0:minStableMs;
  const check=async()=>{
    let savedSince=0;
    let lastResume=Date.now();
    return wait(async()=>{
      if(Date.now()-lastResume>=4000){
        lastResume=Date.now();
        await resume(tab).catch(()=>{});
      }
      const saved=await run(tab,editorSaveState).catch(error=>{
        if(disconnectedCanvaTab(error))throw error;
        return false;
      });
      if(saved==='failed')throw Error('Canva 显示保存出错，制作标签保留在当前设计');
      if(!saved){savedSince=0;return false;}
      savedSince ||= Date.now();
      return Date.now()-savedSince>=effectiveMs;
    },'Canva 尚未确认已保存所有更改，制作标签保留在当前设计',signal,timeoutMs);
  };
  try { await (protocolFor(tab)?check():backgroundEditor(tab,check,Math.max(timeoutMs+15000,30000))); }
  catch(error){
    preservedDrafts.set(tab.id,tab.url);
    throw error;
  }
  const liveUrl=(await pages()).find(p=>p.id===tab.id)?.url||tab.url;
  dirtyTabs.delete(tab.id);
  lastSaved.set(tab.id,{url:liveUrl,at:Date.now()});
}
async function navigateBackground(tab,move,isReady,message,signal,timeoutMs=25000){
  const deadline=Date.now()+timeoutMs;
  const token=`nav_${Date.now()}_${Math.random()}`;
  let navigated=false;
  while(Date.now()<deadline){
    signal?.throwIfAborted();
    const live=(await checkedTabs(false)).find(t=>t.id===tab.id);
    if(!live)throw Error('Canva 后台标签页已关闭');
    if(!navigated&&pageKey(live.url)!==pageKey(tab.url))throw Error('Canva 标签已切换，请重试');
    const remaining=Math.max(1500,deadline-Date.now());
    try{
      const reached=await withCdp(live.ws,async s=>{
        await s('Page.setWebLifecycleState',{state:'active'});
        await s('Emulation.setFocusEmulationEnabled',{enabled:true});
        await s('Emulation.setDeviceMetricsOverride',{width:1440,height:900,mobile:false,deviceScaleFactor:1});
        try{
          if(!navigated){
            const blocked=await s('Runtime.evaluate',{expression:`${CANVA_VERIFICATION_EXPRESSION} || (window.__canvaNavToken=${JSON.stringify(token)})`,returnByValue:true}).then(evalResult).catch(()=>null);
            if(blocked===true)throw canvaVerificationError();
            navigated=true;
            const navPromise=s(...move);
            navPromise.catch(()=>{});
            const nav=await Promise.race([navPromise,delay(1500).then(()=>null)]).catch(error=>{
              if(error.code!=='CDP_TIMEOUT'&&!/中断|关闭/.test(error.message))throw error;
              return null;
            });
            if(nav?.errorText)throw Error(`Canva 导航失败：${nav.errorText}`);
          }
          while(Date.now()<deadline){
            signal?.throwIfAborted();
            const current=(await checkedTabs(false)).find(t=>t.id===tab.id);
            if(current&&/^https:\/\/(?:www\.)?canva\.com\//i.test(current.url)){
              const committed=await s('Runtime.evaluate',{expression:`${CANVA_VERIFICATION_EXPRESSION} || (window.__canvaNavToken!==${JSON.stringify(token)}&&location.href)`,returnByValue:true}).then(evalResult).catch(()=>null);
              if(committed===true)throw canvaVerificationError();
              if(current.url.startsWith(`https://${host}/`)&&isReady(current)&&typeof committed==='string'&&isReady({url:committed}))return {...current,url:committed};
            }
            await delay(140,undefined,{signal});
          }
          return null;
        }finally{
          await s('Emulation.clearDeviceMetricsOverride').catch(()=>{});
          await s('Emulation.setFocusEmulationEnabled',{enabled:false}).catch(()=>{});
        }
      },remaining);
      if(reached)return reached;
    }catch(error){
      signal?.throwIfAborted();
      if(error.message.startsWith('Canva 导航失败'))throw error;
      if(error.code!=='CDP_TIMEOUT'&&!/中断|关闭|无法连接/.test(error.message))throw error;
      await delay(150,undefined,{signal});
    }
  }
  const last=(await pages()).find(t=>t.id===tab.id);
  if(last&&isReady(last))return last;
  throw Error(message);
}
let tabSlotLock=Promise.resolve();
function withTabSlotLock(fn){
  const next=tabSlotLock.then(fn,fn);
  tabSlotLock=next.catch(()=>{});
  return next;
}
async function canvaPage(url,signal,role='reference') {
  const creating=url.includes('/design/editor/shell?create=');
  const shopTab=role.startsWith('shop');
  const production=role==='production'||role.startsWith('shopProduction');
  const matches=raw=>url.endsWith('/projects')?new URL(raw).pathname==='/projects':pageKey(raw)===pageKey(url);
  const picked=await withTabSlotLock(async()=>{
    const open=await pages(true);
    signal?.throwIfAborted();
    for(const [id,url] of preservedDrafts){
      const live=open.find(t=>t.id===id);
      if(!live||pageKey(live.url)!==pageKey(url)){preservedDrafts.delete(id);continue;}
      if(!production||creating||!matches(url))continue;
      if(await backgroundEditor(live,()=>run(live,editorSaveState),6000).catch(error=>{rethrowCanvaVerification(error);return false;})===true)preservedDrafts.delete(id);
    }
    if(production&&!creating&&[...preservedDrafts.values()].some(matches))throw Error('此设计在保留的 Canva 标签中有未保存修改，请先确认保存状态');
    // Keep any still-unsaved tab untouched in the browser instead of poisoning unrelated orders on the same slot.
    if(preservedDrafts.has(workTabs[role]))workTabs[role]=null;
    // Shop-project orders use separate background tabs that the application owns.
    let tab=open.find(t=>t.id===workTabs[role]);
    if(!shopTab){
      const owned=new Set(Object.entries(workTabs).filter(([key])=>key.startsWith('shop')).map(([,id])=>id));
      const legacy=open.filter(t=>!owned.has(t.id)&&!excludedTabs.has(t.id));
      const other=production?'reference':'production';
      if(legacy.length===1&&!tab&&!workTabs[other]&&!production&&orderTitle.test(legacy[0].title))workTabs.production=legacy[0].id;
      const candidates=legacy.filter(t=>t.id!==workTabs[other]&&!preservedDrafts.has(t.id));
      tab=tab||candidates.find(t=>!creating&&matches(t.url))||
        candidates.find(t=>production===orderTitle.test(t.title))||candidates[0];
      if(!tab&&legacy.length>=2&&!preservedDrafts.size)throw Error('请先确认 Canva 工作标签中的设计已保存');
    }
    // Only reserve the target under the slot lock. Remote navigation can take
    // many seconds and should never block unrelated orders.
    if(!tab){
      tab=await createBackgroundPage(dedicatedPort,shopTab?'about:blank':creating?`https://${host}/`:url);
      tabCleanup.created(tab.id);
      if(isCanvaVerificationPage(tab))throw canvaVerificationError();
    }
    workTabs[role]=tab.id;
    return {tab,ready:!creating&&matches(tab.url)};
  });
  if(picked.ready){
    if(production&&orderTitle.test(picked.tab.title))await waitForSaved(picked.tab,signal,0);
    return tabCleanup.arrived(picked.tab);
  }
  const tab=picked.tab;
  signal?.throwIfAborted();
  if(pageKey(tab.url)?.startsWith('canva:edit:'))await waitForSaved(tab,signal);
  const prevKey=pageKey(tab.url);
  const history=await send(tab,'Page.getNavigationHistory').catch(()=>({entries:[]}));
  const entry=!creating&&!url.includes('/projects/search?')&&history.entries.findLast(e=>matches(e.url));
  const move=entry?['Page.navigateToHistoryEntry',{entryId:entry.id}]:['Page.navigate',{url}];
  const ready=current=>creating?(pageKey(current.url)?.startsWith('canva:edit:')&&pageKey(current.url)!==prevKey):matches(current.url);
  return tabCleanup.arrived(await navigateBackground(tab,move,ready,creating?'Canva 后台画布未就绪':'Canva 后台标签未到达指定页面',signal,creating?25000:20000));
}

export async function cleanupDownloadedCanva(orderId,designPath) {
  // 清理与工作页分配互斥，不影响已经保存的 JPG 或订单状态。
  await withTabSlotLock(()=>tabCleanup.clean({
    orderId,designPath,slots:workTabs,pages,
    protectedTab:id=>dirtyTabs.has(id)||preservedDrafts.has(id)||excludedTabs.has(id),
    saved:async tab=>(await run(tab,editorSaveState))===true,
    close:async tab=>{
      const current=await run(tab,()=>({url:location.href,visible:document.visibilityState==='visible'}));
      if(current.url!==tab.url||current.visible)return false;
      const closed=await closeCreatedTarget(dedicatedPort,tab.id);
      if(closed.success===false)return false;
      lastSaved.delete(tab.id);
      return true;
    },
  })).catch(error=>traceProof('Canva tab cleanup: %s',error.message));
}
const editorConnection=new AsyncLocalStorage();
function protocolFor(t){const connection=editorConnection.getStore();return connection?.ws===t.ws?connection.protocol:null;}
function checkEditorPause(){
  const error=editorConnection.getStore()?.verificationError;
  if(error)throw error;
}
async function run(t,fn,...args){
  checkEditorPause();
  // Guard the operation in the very same document and CDP call. Inspect title
  // and visible challenge widgets every time, but throttle layout-heavy innerText.
  const protocol=protocolFor(t), connection=protocol&&editorConnection.getStore();
  const readText=!connection?.checkedAt||Date.now()-connection.checkedAt>=500;
  if(connection&&readText)connection.checkedAt=Date.now();
  const check=readText?CANVA_VERIFICATION_EXPRESSION:CANVA_VERIFICATION_QUICK_EXPRESSION;
  const expression=`${check} ? {canvaVerificationRequired:true} : (${fn})(${args.map(a=>JSON.stringify(a)).join(',')})`;
  const start=traceProof.enabled&&performance.now();
  const result=protocol?await protocol('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}).then(evalResult):await cdpEval(t.ws,expression,9000,true);
  if(start&&performance.now()-start>750)traceProof('evaluate %s %dms',fn.name||String(fn).slice(0,55),Math.round(performance.now()-start));
  if(result?.canvaVerificationRequired===true){
    const error=canvaVerificationError();
    // Local best-effort fallbacks must not issue input or turn a challenge into
    // a missing layer. Scope the pause to this connection so manual retry works.
    if(connection)connection.verificationError=error;
    throw error;
  }
  return result;
}
// Use a separate capture session. Capturing through the editor's emulation session can
// stall its compositor until the next frame and return stale tiles at print resolution.
async function captureSurface(t,params,{settle=false}={}){
  checkEditorPause();
  const protocol=protocolFor(t);
  const capture=()=>protocol
    ? protocol('Page.captureScreenshot',{captureBeyondViewport:false,...params})
    : withCdp(t.ws,s=>s('Page.captureScreenshot',{captureBeyondViewport:false,...params}),4000);
  const first=capture();
  const pending=Symbol();
  const result=await Promise.race([first.catch(()=>pending),delay(350,pending)]);
  if(result!==pending)return result;
  // Hidden Windows targets occasionally defer the first frame until another capture requests a redraw.
  const captures=[first,capture()];
  try { return await Promise.any(captures); }
  catch { throw Error('Canva 后台画布截图超时'); }
  finally { if(settle)await Promise.allSettled(captures); }
}
async function send(t,method,params={}) {
  checkEditorPause();
  if(t?.readOnlySource&&method==='Input.dispatchMouseEvent'&&params?.type==='mouseMoved'){
    throw Error('Canva 素材库只允许查看和复制，禁止移动或拖动元素');
  }
  const start=performance.now();
  try {const protocol=protocolFor(t);return await (protocol?protocol(method,params):withCdp(t.ws,s=>s(method,params)));}
  catch(error) { throw new Error(`Canva ${method}：${error.message}`,{cause:error}); }
  finally{if(traceProof.enabled&&performance.now()-start>750)traceProof('%s %dms',method,Math.round(performance.now()-start));}
}
const resume = t => send(t,'Page.setWebLifecycleState',{state:'active'});
async function wait(read, message, signal, ms=12000) {
  const until=Date.now()+ms;
  do { signal?.throwIfAborted(); checkEditorPause(); const r=await read(); checkEditorPause(); if(r)return r; await delay(120,undefined,{signal}); } while(Date.now()<until);
  throw Error(message);
}
async function withHome(work,signal) {
  return tabCleanup.using(['shopHome'],()=>readHome(work,signal));
}
async function readHome(work,signal) {
  signal?.throwIfAborted();
  const tab=await canvaPage(`https://${host}/`,signal,'shopHome');
  await resume(tab);
  await wait(()=>run(tab,()=>{
    if(/\/login\b/.test(location.pathname))throw Error('请在专用浏览器登录 Canva');
    return !!document.querySelector('a[href*="/design/"][href*="/edit"]:not([href*="/design/new"]):not([aria-label^="创建新"]):not([aria-label^="Create a new"])');
  }),'Canva 项目列表未就绪，请在专用浏览器确认登录',signal,20000);
  return work(tab);
}
const shopProjectSearchCache=new Map();
const shopProjectCacheTtl=900000;
function formatProjectCards(found){
  const names=new Map();
  for(const card of found.values())names.set(card.name,(names.get(card.name)||0)+1);
  return [...found.values()].map(card=>({...card,label:names.get(card.name)>1?`${card.name} (${pageKey(card.url).split(':').at(-1)})`:card.name}));
}
const searchProjects=createCanvaScheduler(1);
export function canvaProjects(signal,item,sourceName) {
  return searchProjects('library',signal,()=>tabCleanup.using(['shopSearch'],()=>listCanvaProjects(signal,item,sourceName)));
}
async function listCanvaProjects(signal,item,sourceName) {
  const normalizedSource=sourceName?String(sourceName).trim():'';
  const matchesSource=name=>!normalizedSource||name.trim().toLowerCase()===normalizedSource.toLowerCase();
  if(normalizedSource){
    const cacheKey=normalizedSource.toLowerCase();
    const cached=shopProjectSearchCache.get(cacheKey);
    if(cached&&Date.now()-cached.at<shopProjectCacheTtl&&cached.cards.length){
      await checkedTabs();
      return cached.cards.map(c=>({...c}));
    }
    const cards=await (async()=>{
      // Direct /projects/search finds named shop templates in ~2-3s instead of scrolling all projects.
      const searchUrl=`https://${host}/projects/search?query=${encodeURIComponent(normalizedSource)}`;
      const tab=await canvaPage(searchUrl,signal,'shopSearch');
      const found=new Map();
      try{
        const matched=await backgroundEditor(tab,async()=>{
          let confirmedEmpty=false;
          const read=async()=>orderSearchResult(await run(tab,readOrderSearchPage),normalizedSource);
          const initial=await wait(async()=>{
            const result=await read();
            const empty=result?.length===0;
            const ready=result?.length||(empty&&confirmedEmpty);
            confirmedEmpty=empty;
            return ready&&result;
          },'Canva 项目搜索超时',signal,30000);
          return initial;
        },33000);
        for(const {title,url} of matched||[]){
          const name=String(title||'').split('\n')[0].trim();
          const key=pageKey(url);
          if(name&&matchesSource(name)&&key?.startsWith('canva:edit:')&&!/^\d{5,}(?:-\d+)?$/.test(name)){
            found.set(key,{name,url});
          }
        }
      }catch(error){
        signal?.throwIfAborted();
        rethrowCanvaVerification(error);
        if(isCanvaLoadError(error)||/未登录|登录 Canva/.test(error.message))throw error;
      }
      if(found.size){
        const cards=formatProjectCards(found);
        shopProjectSearchCache.set(cacheKey,{at:Date.now(),cards});
        return cards;
      }
      return [];
    })();
    if(cards.length)return cards.map(c=>({...c}));
  }
  // Fallback (and unconfigured shops): always use owned background tab so user's open Canva source tabs are untouched.
  const library=`https://${host}/projects`;
  const tab=await canvaPage(library,signal,'shopSearch');
  await resume(tab);
  const input='input[type="search"]';
  const found=new Map();
  const collect=async selector=>{
    const cards=await run(tab,selector=>[...document.querySelectorAll(selector)].map(a=>({name:(a.ariaLabel||a.innerText).split('\n')[0].trim(),url:a.href})),selector);
    for(const {name,url} of cards){
      const key=pageKey(url);
      if(name && matchesSource(name) && key?.startsWith('canva:edit:') && !/^\d{5,}(?:-\d+)?$/.test(name))found.set(key,{name,url});
    }
  };
  await wait(()=>run(tab,selector=>!!document.querySelector(selector),input).catch(error=>{rethrowCanvaVerification(error);return false;}),'Canva 项目搜索尚未就绪',signal,18000);
  const words=(item?.title||'').split(/[,|，:：]/u)[0].replace(/\b(?:personalized|personalised|custom|engraved|wooden|handle|stainless|steel|with|for|a|an|the)\b/gi,' ').trim().split(/\s+/u).filter(Boolean);
  const queries=normalizedSource?[normalizedSource]:[...new Set([words.join(' '),...words.filter(w=>w.length>3),item?.sku].filter(Boolean))];
  await backgroundEditor(tab,async()=>{
    for(const query of queries){
      signal?.throwIfAborted();
      await run(tab,selector=>{const e=document.querySelector(selector);e.focus();e.select();},input);
      await typeControl(tab,input,query);
      // Suggestions update asynchronously and can initially show the previous query's results.
      await wait(()=>run(tab,q=>document.querySelector('input[type="search"]')?.value===q&&[...document.querySelectorAll('[role=option]')].some(e=>e.innerText.includes(q)),query),'Canva 未响应项目搜索',signal,3500).catch(error=>{
        signal?.throwIfAborted();
        if(error.message!=='Canva 未响应项目搜索')throw error;
      });
      await delay(600,undefined,{signal});
      await collect('a[role=option][href*="/design/"]');
      if(found.size)break;
    }
    await key(tab,'Escape');
    if(normalizedSource&&found.size)return;
    // Bounded scroll through All Projects so huge accounts never hang.
    const top=await run(tab,()=>window.scrollY);
    const scrollDeadline=Date.now()+8000;
    try{
      let stable=0,steps=0;
      await collect('main a[href*="/design/"]');
      while(stable<2&&steps<6&&Date.now()<scrollDeadline&&!(normalizedSource&&found.size)){
        signal?.throwIfAborted();
        steps++;
        const before=await run(tab,()=>{const h=document.documentElement.scrollHeight;window.scrollTo({top:h,behavior:'instant'});return h;});
        await collect('main a[href*="/design/"]');
        if(normalizedSource&&found.size)break;
        const grew=await wait(()=>run(tab,h=>document.documentElement.scrollHeight!==h,before),'列表页尾',signal,900).catch(error=>{signal?.throwIfAborted();if(error.message!=='列表页尾')throw error;return false;});
        stable=grew?0:stable+1;
      }
      await collect('main a[href*="/design/"]');
    }finally{await run(tab,y=>window.scrollTo({top:y,behavior:'instant'}),top);}
  });
  const cards=formatProjectCards(found);
  if(normalizedSource&&cards.length){
    shopProjectSearchCache.set(normalizedSource.toLowerCase(),{at:Date.now(),cards});
  }
  return cards;
}
async function pressKey(t,key,ctrl=false) {
  if(t?.readOnlySource&&!(key==='Escape'&&!ctrl)&&!(key==='a'&&ctrl)&&!(key==='Enter'&&!ctrl)){
    throw Error('Canva 素材库只允许查看和复制，禁止按键修改或移动元素');
  }
  const code=key.length===1?`Key${key.toUpperCase()}`:key;
  const vk={Enter:13,Escape:27,Backspace:8,a:65}[key];
  const modifiers=ctrl?(process.platform==='darwin'?4:2):0;
  for(const type of ['keyDown','keyUp']) await send(t,'Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk,modifiers});
}
function key(t,key,ctrl=false) {
  if(!(key==='Escape'&&!ctrl)&&!(key==='a'&&ctrl))throw Error('Canva 读取只允许选取和取消选取');
  return pressKey(t,key,ctrl);
}
function writeOrder(tab,action,...args) {
  if(tab?.readOnlySource)throw Error('Canva 素材库只允许读取和复制，禁止写入');
  return run(tab,canvaWriteExpression(tab.writeTarget,action),...args);
}
async function typeControl(tab,selector,text,{commit=false,write=false}={}) {
  const assertFocused=async()=>{
    const check=s=>document.activeElement?.matches(s);
    const focused=await (write?writeOrder(tab,check,selector):run(tab,check,selector));
    if(!focused)throw Error('Canva 输入框失去焦点，已停止输入');
  };
  await assertFocused();
  await send(tab,'Input.insertText',{text});
  if(commit){await assertFocused();await pressKey(tab,'Enter');}
}
async function mouse(t,p,number) {
  if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.y)||!(await run(t,canvasFocusPoints,number,[[p.x,p.y]])).length){
    throw Error(`Canva 第 ${number} 页选取位置不在当前画布内`);
  }
  const click=async s=>{
    // Send one stationary click. No movement event is needed to select a source layer.
    await s('Input.dispatchMouseEvent',{type:'mousePressed',x:p.x,y:p.y,button:'left',buttons:1,clickCount:1});
    await s('Input.dispatchMouseEvent',{type:'mouseReleased',x:p.x,y:p.y,button:'left',buttons:0,clickCount:1});
  };
  const protocol=protocolFor(t);await (protocol?click(protocol):withCdp(t.ws,click));
}
const editorViewport={width:1440,height:900,mobile:false,deviceScaleFactor:1};
const artworkSaveTimeout=35000;

async function waitForArtworkSave(tab,signal){
  // A capture session can leave the hidden tab in the compact layout without a save indicator.
  await send(tab,'Emulation.setDeviceMetricsOverride',editorViewport);
  await waitForSaved(tab,signal,300,artworkSaveTimeout);
}

async function useEditorConnection(tab,protocol,work) {
  const connection={ws:tab.ws,protocol};
  // Only this DevTools target receives editor input. The OS foreground window and cursor are untouched.
  await protocol('Emulation.setFocusEmulationEnabled',{enabled:true});
  try {
    await protocol('Emulation.setDeviceMetricsOverride',editorViewport);
    return await editorConnection.run(connection,work);
  } finally {
    // A disconnected target cannot restore emulation. Keep the original editor error.
    await protocol('Emulation.clearDeviceMetricsOverride').catch(()=>{});
    await protocol('Emulation.setFocusEmulationEnabled',{enabled:false}).catch(()=>{});
    if(connection.verificationError)throw connection.verificationError;
  }
}

async function backgroundEditor(tab,work,timeoutMs=150000) {
  await resume(tab);
  return withCdp(tab.ws,protocol=>useEditorConnection(tab,protocol,work),timeoutMs);
}
export function canvaSourceRequestIsRead({method,url},designId) {
  if(['GET','HEAD','OPTIONS'].includes(method))return true;
  const request=new URL(url);
  // This endpoint retrieves the page hashes needed to mount the source editor.
  return method==='POST'&&request.origin===`https://${host}`&&request.pathname===`/_ajax/ripple/${designId}/pagehashes`;
}

export function lockCanvaSourceReadOnly(){
  const Socket=globalThis.WebSocket;
  if(Socket){
    Object.defineProperty(globalThis,'WebSocket',{
      value:new Proxy(Socket,{construct(){throw new DOMException('Canva source is read-only','SecurityError');}}),
      writable:false,configurable:false,
    });
  }
  if(globalThis.navigator&&typeof globalThis.navigator.sendBeacon==='function'){
    try{Object.defineProperty(globalThis.navigator,'sendBeacon',{value:()=>false,configurable:true});}catch{}
  }
  const block=e=>{e.preventDefault?.();e.stopImmediatePropagation?.();};
  const isNavInput=el=>el?.tagName==='INPUT'&&/转至页面|Go to page/i.test(el.getAttribute?.('aria-label')||'');
  if(typeof globalThis.addEventListener==='function'){
    for(const type of ['pointermove','mousemove']){
      globalThis.addEventListener(type,e=>{if(e.buttons)block(e);},true);
    }
    for(const type of ['dragstart','drag','drop','cut','paste']){
      globalThis.addEventListener(type,block,true);
    }
    globalThis.addEventListener('keydown',e=>{
      if(isNavInput(e.target))return;
      if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Backspace','Delete'].includes(e.key))block(e);
    },true);
  }
}

async function withReadOnlyCanvaSource(url,signal,work) {
  signal?.throwIfAborted();
  const [site,mode,designId]=pageKey(url)?.split(':')||[];
  if(site!=='canva'||mode!=='edit'||!designId)throw Error('Canva 样例地址无效');
  await checkedTabs();
  signal?.throwIfAborted();
  const port=dedicatedPort;
  const tab=await createBackgroundPage(port,'about:blank');
  excludedTabs.add(tab.id);
  const source={...tab,url,readOnlySource:true};
  let closed=false, keepOpen=false;
  const close=async()=>{closed=(await closeCreatedTarget(port,tab.id)).success!==false;};
  const guard=(method,params,protocol)=>{
    if(method!=='Fetch.requestPaused')return;
    const {requestId,request}=params;
    const read=canvaSourceRequestIsRead(request,designId);
    if(!read)traceProof('blocked source request %s %s',request.method,new URL(request.url).pathname);
    const result=read?protocol('Fetch.continueRequest',{requestId}):protocol('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'});
    void result.catch(error=>traceProof('source request interception: %s',error.message));
  };
  try {
    return await withCdp(tab.ws,async protocol=>{
      try {
        // Block Canva's live save socket, beacons, and any drag/move/edit input before its script starts.
        // HTTP requests run through a read allowlist for the lifetime of this owned target.
        await protocol('Page.enable');
        await protocol('Page.addScriptToEvaluateOnNewDocument',{source:`if(location.origin==='https://www.canva.com' && location.pathname.startsWith('/design/'))(${lockCanvaSourceReadOnly})()`});
        await protocol('Network.setBypassServiceWorker',{bypass:true});
        await protocol('Fetch.enable',{patterns:[{urlPattern:`https://${host}/*`}]});
        await protocol('Page.setWebLifecycleState',{state:'active'});
        return await useEditorConnection(source,protocol,async()=>{
          const {errorText}=await protocol('Page.navigate',{url});
          if(errorText)throw Error(`Canva 样例无法打开：${errorText}`);
          const ready=async()=>{
            const state=await run(source,()=>({url:location.href,ready:!!document.querySelector('[id^=accessibility_dom][aria-label^="第"]')})).catch(()=>null);
            return state?.ready&&pageKey(state.url)===pageKey(url);
          };
          await wait(ready,'Canva 模板编辑器未就绪',signal,45000);
          return work(source);
        });
      } catch(error){
        keepOpen=isCanvaVerificationError(error);
        throw error;
      } finally { if(!keepOpen)await close().catch(()=>{}); }
    },180000,guard);
  } finally {
    if(!closed&&!keepOpen)await close().catch(()=>{});
    if(closed)excludedTabs.delete(tab.id);
  }
}

function editorPageCount(){
  const nav=document.querySelector('[data-surface="page-navigator"] [role=list]');
  const counter=[...document.querySelectorAll('button')].map(b=>b.innerText.trim().match(/^(\d+)\s*\/\s*(\d+)$/)).find(Boolean);
  const a11y=Math.max(0,...[...document.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]')].map(e=>Number(e.ariaLabel.match(/^第(\d+)页$/)?.[1])||0));
  return Number(counter?.[2])||Math.max(nav?.children.length||0,a11y,document.querySelectorAll('input[aria-label="页面标题"],input[aria-label="Page title"]').length);
}
async function withCanvaTemplate(name,signal,url,work) {
  signal?.throwIfAborted();
  if(!url){
    const existing=(await pages()).find(t=>pageKey(t.url)?.startsWith('canva:edit:')&&t.title===`${name}-Multi-design`);
    url=existing?.url||await withHome(async start=>{
      const found=await wait(()=>run(start,name=>[...document.querySelectorAll('a[href*="/design/"][href*="/edit"]:not([href*="/design/new"]):not([aria-label^="创建新"]):not([aria-label^="Create a new"])')].find(a=>(a.ariaLabel||a.innerText).trim()===name)?.href,name),`Canva 项目中找不到模板「${name}」`,signal,10000);
      if(!pageKey(found)?.startsWith('canva:edit:'))throw Error(`Canva 项目中找不到模板「${name}」`);
      return found;
    },signal);
  }
  return withReadOnlyCanvaSource(url,signal,work);
}
// An order uses equal-sized pages. The footer stays mounted even when the
// target page is virtualized. Scroll near it, then verify the actual canvas.
export function revealDocumentPage(n,order=false) {
  const buttons=[...document.querySelectorAll('button')];
  const counter=buttons.map(b=>b.innerText.trim().match(/^(\d+)\s*\/\s*(\d+)$/)).find(Boolean);
  const total=Number(counter?.[2]);
  if(!total||n<1||n>total||(!order&&n!==total))return false;
  const footer=buttons.findLast(b=>/^(添加页面|Add page)$/i.test(b.innerText.trim()));
  if(!footer)return false;
  if(n===total)footer.scrollIntoView({block:'end',inline:'nearest',behavior:'instant'});
  let parent=footer.parentElement;
  while(parent){
    if(parent.scrollHeight>parent.clientHeight+40 && parent.clientHeight>100 &&
       /auto|scroll|overlay/.test(getComputedStyle(parent).overflowY)){
      parent.scrollTop=n===total?parent.scrollHeight:(parent.scrollHeight-parent.clientHeight)*(n-1)/(total-1);
      return true;
    }
    parent=parent.parentElement;
  }
  return n===total;
}

async function gotoPage(tab,num,signal,force=false) {
  await resume(tab);
  const atPage=async()=>{
    if(!await run(tab,proofPage,num,'mount'))return false;
    if(!force)return true;
    return run(tab,n=>{const current=[...document.querySelectorAll('button')].map(b=>b.innerText.trim().match(/^(\d+)\s*\/\s*\d+$/)).find(Boolean);return !current||Number(current[1])===n;},num);
  };
  if(await atPage())return;
  if(await run(tab,revealDocumentPage,num,!!tab.writeTarget)){
    for(let attempt=0;attempt<12;attempt++) {
      if(await atPage())return;
      if(attempt===4&&await run(tab,editorPageCount)===num){
        // Native scrolling also wakes up a throttled background compositor.
        await send(tab,'Input.dispatchMouseEvent',{type:'mouseWheel',x:720,y:460,deltaX:0,deltaY:2400});
      }
      await delay(100,undefined,{signal});
    }
  }
  const thumbnail=await run(tab,n=>{
    const button=document.querySelector(`[data-surface="page-navigator"] [data-role="timeline-scene"][aria-label="第 ${n} 页"]`);
    if(!button)return false;
    button.click();return true;
  },num);
  if(thumbnail){await wait(atPage,`Canva 未切换至第 ${num} 页`,signal,5000);return;}
  // The compact editor omits the page counter. Scroll its canvas list to mount a page.
  await run(tab,n=>{
    const pages=[...document.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]')];
    let scroller=pages[0];
    while(scroller&&!(scroller.scrollHeight>scroller.clientHeight+40&&scroller.clientHeight>100&&/auto|scroll/.test(getComputedStyle(scroller).overflowY)))scroller=scroller.parentElement;
    if(scroller&&pages.length){const current=Number(pages[0].ariaLabel.match(/\d+/)?.[0]);scroller.scrollTop+=(n-current)*scroller.clientHeight;}
  },num);
  if(await atPage())return;
  await wait(()=>run(tab,()=>{
    const input=document.querySelector('input[aria-label="转至页面"]');
    if(input){input.focus();input.select();return true;}
    [...document.querySelectorAll('button')].find(b=>/^\d+\s*\/\s*\d+$/.test(b.innerText.trim()))?.click();
    return false;
  }),`Canva 找不到页码选择器，无法定位第 ${num} 页`,signal,12000);
  await typeControl(tab,'input[aria-label="转至页面"]',String(num),{commit:true});
  await wait(()=>run(tab,n=>!!document.querySelector(`[id^=accessibility_dom][aria-label="第${n}页"]`),num),`Canva 未切换至第 ${num} 页`,signal,10000);
}
// Number 2 on this chart was verified against the original grid and editable sample.
// The graphic can be recognized by its Canva media ID even if its layer is moved or replaced.
export function verifiedChartGraphic(_templateUrl,_chartPage,_number) {
  return null;
}

// Match unregistered options across vertical grid cards, horizontal lists, and top-labeled charts.
export function optionAt(kind,number,page,verifiedName) {
  let box=document.querySelector(`[id^=accessibility_dom][aria-label="第${page}页"]`),art;
  while(box && !(art=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  if(!art || box.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]').length!==1)return null;
  const nodes=[...art.querySelectorAll('p[style*="font-family"]')].filter(p=>p.getBoundingClientRect().width>1);
  const prefix=kind==='font'?'font|style|F':'design|style|icon|pattern|D';
  const labelPattern=n=>new RegExp(`^(?:(?:${prefix})\\s*[-.#:]?\\s*|#)?0?${n}[.)]?$`,'i');
  const headingRe=kind==='font'
    ? /font\s*(?:option|style|choice)?|lettering|typeface|字体|字形/i
    : /design\s*(?:option|style|choice)?|icon|graphic|symbol|pattern|motif|图案|图标|款式/i;
  const numberedCount=nodes.filter(e=>/^(?:(?:font|design|style|icon|pattern|[FD])\s*[-.#:]?\s*|#)?0?\d{1,2}[.)]?$/i.test(e.innerText.trim())).length;
  const heading=nodes.some(e=>headingRe.test(e.innerText)) || numberedCount>=3;
  if(!heading)return null;
  const matches=nodes.filter(e=>labelPattern(number).test(e.innerText.trim()));
  if(matches.length!==1)return null;
  const [label]=matches;
  if(kind==='design'&&verifiedName){
    const images=[...art.querySelectorAll('img[alt]')].filter(img=>img.alt===verifiedName);
    if(images.length!==1)return null;
    const r=images[0].getBoundingClientRect();
    if(r.width<=1||r.height<=1)return null;
    return {x:r.x+r.width/2,y:r.y+r.height/2,name:verifiedName};
  }
  const r=label.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
  let root=label.closest('[style*="touch-action"]');
  while(root && !(root.lang && root.style.width && root.style.height))root=root.parentElement;
  if(!root)return null;
  const rootRect=root.getBoundingClientRect();
  const rootW=rootRect.width, rootH=rootRect.height;
  // A number sits close to the border between rows. Infer the label side from
  // the outermost rows of its column, not whichever neighbouring icon is taller.
  const column=nodes.filter(e=>/^(?:(?:font|design|style|icon|pattern|[FD])\s*[-.#:]?\s*|#)?\d{1,3}[.)]?$/i.test(e.innerText.trim()))
    .map(e=>e.getBoundingClientRect()).filter(b=>Math.abs(b.x+b.width/2-x)<Math.max(12,r.width*.6))
    .map(b=>b.y+b.height/2).sort((a,b)=>a-b);
  const candidates=kind==='font'
    ? nodes.filter(e=>e!==label && /^[\p{L}][\p{L}\s'’&.-]{1,32}$/u.test(e.innerText.trim()) && !/\b(?:option|options|font|fonts|design|designs|style|styles|choice|choices|icon|icons)\b/i.test(e.innerText))
    : [...root.querySelectorAll('img[alt], [role=presentation][style*="width:"][style*="touch-action"]')].filter(e=>!e.querySelector('p'));
  const sized=list=>list.map(e=>({e,r:e.getBoundingClientRect()})).filter(c=>c.r.width>6&&c.r.height>6&&c.r.width<rootW*.65&&c.r.height<rootH*.65);
  const byDist=list=>list.sort((a,b)=>Math.hypot(a.r.x+a.r.width/2-x,a.r.y+a.r.height/2-y)-Math.hypot(b.r.x+b.r.width/2-x,b.r.y+b.r.height/2-y));
  const pickFrom=list=>{
    const items=sized(list);
    if(column.length>1) {
      const pitch=(column.at(-1)-column[0])/(column.length-1);
      const sameColumn=items.filter(({r:b})=>Math.abs(b.x+b.width/2-x)<Math.max(b.width*.55,18));
      const inRow=(row,side)=>sameColumn.filter(({r:b})=>{
        const dy=(b.y+b.height/2-row)*side;
        return dy>r.height*.35 && dy<pitch*.86;
      });
      const top=inRow(column[0],-1).length>0;
      const bottom=inRow(column.at(-1),1).length>0;
      if(top!==bottom) return byDist(inRow(y,top?-1:1))[0]||null;
    }
    // 1) Standard card layout: sample directly above the number label
    const above=byDist(items.filter(c=>Math.abs(c.r.x+c.r.width/2-x)<Math.max(c.r.width*.55,18)&&c.r.y+c.r.height/2<y));
    // 2) Horizontal list layout: sample to the right of the number on the same row
    const right=byDist(items.filter(c=>Math.abs(c.r.y+c.r.height/2-y)<Math.max(c.r.height*.6,r.height*1.2,16)&&c.r.x+c.r.width/2>r.right&&(c.r.x-r.right)<rootW*.35));
    // 3) Top-labeled layout: sample directly below the number
    const below=byDist(items.filter(c=>Math.abs(c.r.x+c.r.width/2-x)<Math.max(c.r.width*.55,18)&&c.r.y+c.r.height/2>y&&(c.r.y-r.bottom)<rootH*.25));
    return byDist([above[0],right[0],below[0]].filter(Boolean))[0]||null;
  };
  const c=kind==='design'
    ? (pickFrom(candidates.filter(e=>e.tagName==='IMG'&&e.alt)) || pickFrom(candidates.filter(e=>!(e.tagName==='IMG'&&e.alt))))
    : pickFrom(candidates);
  if(!c)return null;
  const cx=c.r.x+c.r.width/2,cy=c.r.y+c.r.height/2;
  const image=kind==='design'&&[...root.querySelectorAll('img[alt]')].find(img=>{
    const b=img.getBoundingClientRect();return img.alt&&b.width<rootW*.65&&cx>=b.left&&cx<=b.right&&cy>=b.top&&cy<=b.bottom;
  });
  return {x:cx,y:cy,relative:{x:(cx-rootRect.x)/rootW,y:(cy-rootRect.y)/rootH,
    label:{x:(x-rootRect.x)/rootW,y:(y-rootRect.y)/rootH}},
    name:c.e.alt||c.e.querySelector('img[alt]')?.alt||image?.alt||c.e.innerText.trim()||`图案 ${number}`,family:c.e.style.fontFamily?.split(',')[0]||null};
}
// Measure the registered graphic within its rotated frame, excluding transparent padding.
async function readChartGraphicInk(page,name,icon) {
  let box=document.querySelector(`[id^=accessibility_dom][aria-label="第${page}页"]`),art;
  while(box&&!(art=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  const image=[...art?.querySelectorAll('img[alt]')??[]].find(img=>img.alt===name);
  if(!image)return null;
  const bitmap=new Image();bitmap.crossOrigin='anonymous';bitmap.src=image.currentSrc||image.src;
  await bitmap.decode();
  const crop=icon.a.B.B,angle=icon.E??0,radians=angle*Math.PI/180;
  const cos=Math.abs(Math.cos(radians)),sin=Math.abs(Math.sin(radians));
  const width=icon.D*cos+icon.C*sin,height=icon.D*sin+icon.C*cos;
  const side=512,centre=side/2,scale=side/Math.max(width,height);
  const w=icon.D*scale,h=icon.C*scale;
  const canvas=document.createElement('canvas');canvas.width=canvas.height=side;
  const ctx=canvas.getContext('2d',{willReadFrequently:true});
  ctx.fillStyle='white';ctx.fillRect(0,0,side,side);
  ctx.translate(centre,centre);ctx.rotate(radians);
  ctx.beginPath();ctx.rect(-w/2,-h/2,w,h);ctx.clip();
  ctx.drawImage(bitmap,-w/2+(crop.B??0)*scale,-h/2+(crop.A??0)*scale,crop.D*scale,crop.C*scale);
  const pixels=ctx.getImageData(0,0,side,side).data;
  let left=side,top=side,right=0,bottom=0;
  for(let y=0;y<side;y++)for(let x=0;x<side;x++){
    const i=(y*side+x)*4;
    if(Math.max(pixels[i],pixels[i+1],pixels[i+2])>145)continue;
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x+1);bottom=Math.max(bottom,y+1);
  }
  if(right<=left||bottom<=top)return null;
  return {angle,left:.5+(left-centre)/(width*scale),top:.5+(top-centre)/(height*scale),
    width:(right-left)/(width*scale),height:(bottom-top)/(height*scale)};
}

// The BBQ chart shows a background-removed sheet. Copying its native crop into a
// different design resolves the opaque original, so retain the displayed alpha channel.
async function readChartCutout(point,icon,page) {
  const crop=icon.a.B.B;
  let box=document.querySelector(`[id^=accessibility_dom][aria-label="第${page}页"]`),art;
  while(box && !(art=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  if(!art)return null;
  const images=[...art.querySelectorAll('img')].filter(img=>{
    const r=img.getBoundingClientRect();
    return img.complete && img.naturalWidth && Math.abs(img.width/img.height-crop.D/crop.C)<.01 && r.left<=point.x && r.right>=point.x && r.top<=point.y && r.bottom>=point.y;
  });
  for(const image of images){
    try{
      const source=new Image();source.crossOrigin='anonymous';source.src=image.currentSrc||image.src;await source.decode();
      const scale=source.width/crop.D,canvas=document.createElement('canvas');
      canvas.width=Math.round(icon.D*scale);canvas.height=Math.round(icon.C*source.height/crop.C);
      const ctx=canvas.getContext('2d');
      ctx.drawImage(source,-(crop.B||0)*scale,-(crop.A||0)*source.height/crop.C,icon.D*scale,icon.C*source.height/crop.C,0,0,canvas.width,canvas.height);
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      if(pixels[3]>16||!pixels.some((v,i)=>i%4===3&&v>200))continue;
      let left=canvas.width, top=canvas.height, right=0, bottom=0;
      for(let i=3;i<pixels.length;i+=4){
        if(pixels[i]<64)continue;
        const x=(i-3)/4%canvas.width, y=Math.floor((i-3)/4/canvas.width);
        left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x+1);bottom=Math.max(bottom,y+1);
      }
      return {png:canvas.toDataURL('image/png').split(',')[1],ink:{left:left/canvas.width,top:top/canvas.height,width:(right-left)/canvas.width,height:(bottom-top)/canvas.height}};
    }catch{}
  }
  return null;
}
function singlePizzaLayout(clip,layout){
  const [photo,text,icon]=clip.A;
  if(photo?.['A?']!=='I'||text?.['A?']!=='K'||icon?.['A?']!=='I'||clip.B!==clip.C||layout.photoCount!==7)throw Error('样例行已变化，无法核实实物与刻字位置');
  clip.A=[photo,text,icon];
  layout.rows=layout.rows.slice(0,1);
  layout.parts=1;layout.photoCount=1;
}
async function copySamplePage(tab,page,signal) {
  return wait(async()=>{
    await focusCanvasPage(tab,page,signal);
    await key(tab,'a',true);
    try { return await run(tab,copySelection).catch(()=>null); }
    finally { await key(tab,'Escape'); }
  },'无法读取可编辑的实物刻字样例',signal,5000);
}
async function readShopSample(tab,page,sample,signal,clip) {
  clip ??= await copySamplePage(tab,page,signal);
  const elements=sample.indices.map(index=>clip.A[index]);
  const [photo,second,third]=elements;
  const badPhoto = clip.B!==clip.C || photo?.['A?']!=='I' || photo.a?.B?.A?.A!==sample.photoAsset;
  const badMark = sample.groupedMark
    ? (second?.['A?']!=='H' || !Array.isArray(second.c))
    : (second?.['A?']!=='K' || (sample.iconAsset ? (third?.['A?']!=='I' || third.a?.B?.A?.A!==sample.iconAsset) : false));
  if (badPhoto || badMark) {
    throw Error('样例的实物图片、刻字或图案图层已变化');
  }
  clip.A=elements;
  const boxes=engravingBoxes(clip);
  if (boxes.length!==1 || !boxes[0].product) throw Error('无法核实样例的实物和刻字位置');
  return {page,clip,layout:{parts:1,photoCount:1}};
}

const nativeFontFamily = layer => layer?.a?.C?.C?.find(style=>typeof style.C==='string')?.C.replace(',', '_');

async function sampleTypography(layers) {
  const ctx=document.createElement('canvas').getContext('2d');
  const samples={};
  for(const layer of layers.flatMap(layer=>layer.c??[layer]).filter(layer=>layer['A?']==='K')){
    const style=layer.a.C.C.find(style=>typeof style.C==='string');
    const family=style.C.replace(',', '_');
    const lines=layer.a.C.A.map(line=>line.replace(/\n$/u,''));
    ctx.font=`100px ${family}`;
    ctx.fontKerning=style.q==='none'?'none':'normal';
    await document.fonts.load(ctx.font,lines.join(' '));
    samples[JSON.stringify([style.C,lines])]=Object.fromEntries(lines.map(line=>{
      const m=ctx.measureText(line);
      return [line,{advance:m.width,left:-m.actualBoundingBoxLeft,right:m.actualBoundingBoxRight,
        ascent:m.actualBoundingBoxAscent,descent:m.actualBoundingBoxDescent,
        fontAscent:m.fontBoundingBoxAscent,fontDescent:m.fontBoundingBoxDescent}];
    }));
  }
  return samples;
}

async function copyWithRetry(tab, select, signal, ms = 4000) {
  return wait(async () => {
    try {
      await select();
      await delay(80, undefined, { signal });
      return await run(tab, copySelection);
    } catch (error) {
      signal?.throwIfAborted();
      return null;
    }
  }, 'Canva 未提供所选素材的原生副本', signal, ms);
}

export function matchesFontLayer(layer,option) {
  return layer?.['A?']==='K' && !!option.family && nativeFontFamily(layer)===option.family &&
    !!option.name && layer.a?.C?.A?.join('').trim()===option.name;
}

async function copyVerifiedFont(tab,page,option,signal) {
  // An overlapping heading can intercept canvas clicks. Select all and copy the
  // one native text layer whose text and font match the numbered font sample.
  const matchLayers=clip=>clip?.A?clip.A.flatMap(layer=>layer['A?']==='H'&&Array.isArray(layer.c)?layer.c:[layer])
    .filter(layer=>matchesFontLayer(layer,option)):[];
  try {
    let clip=await copyWithRetry(tab,async()=>{
      await focusCanvasPage(tab,page,signal);
      await key(tab,'a',true);
    },signal,4000).catch(()=>null);
    let matches=matchLayers(clip);
    if(matches.length!==1&&Number.isFinite(option.x)&&Number.isFinite(option.y)){
      clip=await copyWithRetry(tab,async()=>{
        await key(tab,'Escape');
        await mouse(tab,option,page);
      },signal,4500);
      matches=matchLayers(clip);
    }
    if(matches.length!==1)throw Error(`字体表中未能唯一核实该编号的原生文字图层（匹配 ${matches.length} 项）`);
    return {...clip,A:matches};
  } finally {
    await key(tab,'Escape').catch(()=>{});
  }
}

export function verifyChartGraphic(clip,asset) {
  const [layer]=clip.A??[];
  if(clip.A?.length!==1||layer?.['A?']!=='I'||layer.a?.B?.A?.A!==asset){
    throw Error('图案表中未能唯一核实该编号的原生图案图层');
  }
}

async function readExample(t,item,signal,confirmed,texts=[item.text],previous=null) {
  const missing=(detail,error)=>confirmed?.projectShop
    ? missingShopCanvaMaterial(confirmed,item,detail,error) : error;
  const options=previous?{font:structuredClone(previous.font),design:structuredClone(previous.design)}:{};
  let example=previous?structuredClone(previous.example):null;
  const fontOnly=!!previous;
  const order=fontOnly ? [confirmed.fontPage] : (confirmed ? [...new Set([confirmed.examplePage,confirmed.fontPage,confirmed.designPage])] : Array.from({length:await run(t,editorPageCount)},(_,i)=>i+1));
  for(const page of order) {
    if(!fontOnly&&example&&options.font&&options.design)break;
    try {
      await gotoPage(t,page,signal,!!confirmed?.projectShop);
      if(confirmed?.projectShop)await run(t,proofPage,page,'mount');
    } catch(error) {
      signal?.throwIfAborted();
      const detail=page===confirmed?.examplePage?'实物刻字样例页':page===confirmed?.fontPage?'字体表':'图案表';
      throw missing(detail,error);
    }
    if(!example&&(!confirmed||page===confirmed.examplePage)) {
      try {
        if(confirmed?.sample)example=await readShopSample(t,page,confirmed.sample,signal);
        else {
          const cutterRows=confirmed?.cutterRows===true;
          const expectedPieces=cutterRows?7:(confirmed?.parts||item.pieces);
          let layout=await run(t,templateLayout,expectedPieces,page);
          let clip;
        if(!layout && confirmed?.projectShop && expectedPieces===1 && !cutterRows) {
            clip=await copySamplePage(t,page,signal);
          const sample=extractRepeatedSingleSample(clip);
          if(sample) example=await readShopSample(t,page,sample,signal,clip);
            else layout=await run(t,templateLayout,expectedPieces,page);
        }
          if(layout) {
            clip ??= await copySamplePage(t,page,signal);
            if(cutterRows)singlePizzaLayout(clip,layout);
            example={page,layout,clip};
          }
        }
        if(example)example.typography=await run(t,sampleTypography,example.clip.A);
      } catch(error) {
        signal?.throwIfAborted();throw missing('实物刻字样例页',error);
      }
    }
    for(const kind of (fontOnly?['font']:['font','design'])) {
      if(!fontOnly&&options[kind]||confirmed&&page!==confirmed[`${kind}Page`])continue;
      const graphic=kind==='design'&&verifiedChartGraphic(confirmed?.templateUrl,confirmed?.pageReferences?.design.number??page,item.design);
      const readOption=()=>run(t,optionAt,kind,item[kind],page,graphic?.name);
      const label=`${kind==='font'?'字体表':'图案表'} ${item[kind]} 号素材`;
      const copyMaterial=()=>run(t,copySelection).catch(async()=>{
        return copyWithRetry(t,()=>mouse(t,found,page),signal,4500);
      }).catch(error=>{
        signal?.throwIfAborted();throw missing(label,error);
      });
      const genericDesignName=name=>!name||/^(?:图案\s*\d+|素材|图形|graphic|element|image|icon)$/i.test(String(name).trim());
      const matchesDesignName=name=>!confirmed?.design||genericDesignName(confirmed.design)||genericDesignName(name)||name===confirmed.design;
      const found=confirmed ? await wait(async()=>{
        const value=await readOption();
        return value && (kind!=='design'||matchesDesignName(value.name)) ? value : null;
      },`无法核实第 ${page} 页的 ${kind} ${item[kind]}`,signal,12000).catch(error=>{
        signal?.throwIfAborted();throw missing(label,error);
      }) : await readOption();
      if(!found)continue;
      if(kind==='font') {
        const verified=confirmed?.fontSelection;
        if(verified&&verified.family!==found.family)throw missing(label,Error('编号对应的字体族已变化'));
        let verifiedClip,directSelection=false;
        if(verified||confirmed?.projectShop){
          // Prefer the numbered layer even on a repeat order. An overlay or a
          // group can intercept that click, so keep the full-page fallback.
          const selected=await mouse(t,found,page).then(()=>run(t,copySelection)).catch(()=>null);
          signal.throwIfAborted();
          if(selected?.A?.length===1&&matchesFontLayer(selected.A[0],found)){
            verifiedClip=selected;
            directSelection=true;
          }
          else {
            try { verifiedClip=await copyVerifiedFont(t,page,found,signal); }
            catch(error){signal.throwIfAborted();throw missing(label,error);}
          }
        }else await mouse(t,found,page);
        const sampleCounts=[...new Set((example?.clip.A??[]).flatMap(layer=>layer.c??[layer])
          .filter(layer=>layer['A?']==='K').map(layer=>layer.a.C.A.length).filter(count=>count>2))];
        const measured=await wait(()=>run(t,async(family,texts,expected,verifiedName,sampleText,sampleCounts)=>{
          const name=verifiedName||document.querySelector('button[aria-label*="当前字体"],button[aria-label*="Current font"]')?.innerText?.trim();
          if(!name||(expected&&name!==expected))return null;
          const ctx=document.createElement('canvas').getContext('2d');ctx.font=`100px ${family}`;
          await document.fonts.load(ctx.font,texts.join(' '));
          const sample=[...document.querySelectorAll('p[style*="font-family"]')].find(p=>p.style.fontFamily.split(',')[0]===family&&p.innerText.trim()===sampleText&&p.getBoundingClientRect().width>1);
          const frame=sample?.closest('[role=presentation][style*="width:"]');
          if(!frame)return null;
          const rect=sample.getBoundingClientRect(),css=getComputedStyle(sample),lineHeight=parseFloat(css.lineHeight);
          const lineCentre=(rect.top-frame.getBoundingClientRect().top)*lineHeight/rect.height+lineHeight/2;
          // Position the visible letters on the handle centre even for scripts with unusually tall font metrics.
          return texts.map(text=>{
          // Some script fonts add a swash-width of kerning before an apostrophe.
          ctx.fontKerning='normal';
          const compactQuotes=[...text.matchAll(/(.)['’]/gu)].some(([pair,left])=>ctx.measureText(pair).width-ctx.measureText(left).width-ctx.measureText(pair.slice(left.length)).width>20);
          if(compactQuotes)ctx.fontKerning='none';
          const advance=value=>ctx.measureText(value).width;
          const m=ctx.measureText(text);
          const inkCentre=lineCentre*100/parseFloat(css.fontSize)+(m.fontBoundingBoxAscent-m.fontBoundingBoxDescent-m.actualBoundingBoxAscent+m.actualBoundingBoxDescent)/2;
          const lines=text.split(/\r\n?|\n/u);
          const explicitLines=lines.length>1?{lines,advance:Math.max(...lines.map(advance))}:null;
          const splits={};
          if(!explicitLines){
            const words=[...text.matchAll(/\S+/gu)].map(word=>word.index);
            const graphemes=()=>[...new Intl.Segmenter().segment(text)].filter(part=>part.segment.trim()).map(part=>part.index);
            for(const count of [2,...sampleCounts]){
              const offsets=words.length>=count?words:graphemes();
              if(offsets.length<count)continue;
              const section=(from,to)=>text.slice(offsets[from],offsets[to]).trimEnd();
              const wrapped=[];
              let start=0;
              for(let left=count;left>1;left--){
                let low=start+1,high=offsets.length-left+1,best=low,bestWidth=Infinity;
                while(low<=high){
                  const at=Math.floor((low+high)/2);
                  const first=advance(section(start,at));
                  const rest=advance(section(at))/(left-1);
                  const width=Math.max(first,rest);
                  if(width<bestWidth){best=at;bestWidth=width;}
                  if(first<rest)low=at+1;else high=at-1;
                }
                wrapped.push(section(start,best));
                start=best;
              }
              wrapped.push(section(start));
              splits[count]={lines:wrapped,advance:Math.max(...wrapped.map(advance))};
            }
          }
          const caps=ctx.measureText(text.match(/\p{Lu}/gu)?.join('')||'H');
          const charWidth=m.width/Math.max(1,Array.from(text).length);
          const inkLines=Object.fromEntries([...new Set([text,...lines,...Object.values(splits).flatMap(split=>split.lines)])].map(line=>{
            const m=ctx.measureText(line);
            return [line,{advance:m.width,left:-m.actualBoundingBoxLeft,right:m.actualBoundingBoxRight,
              ascent:m.actualBoundingBoxAscent,descent:m.actualBoundingBoxDescent,
              fontAscent:m.fontBoundingBoxAscent,fontDescent:m.fontBoundingBoxDescent}];
          }));
          return {name,advance:m.width,compactQuotes,explicitLines,split:splits[2],splits,capHeight:caps.actualBoundingBoxAscent+caps.actualBoundingBoxDescent,charWidth,inkHeight:m.actualBoundingBoxAscent+m.actualBoundingBoxDescent,lineHeight:m.fontBoundingBoxAscent+m.fontBoundingBoxDescent,inkCentre,inkLines};
          });
        },found.family,texts,confirmed?.font||'',verified?.name || (verifiedClip && (confirmed?.font || (!directSelection&&found.family))) || '',found.name,sampleCounts),'无法确认模板字体名称或度量',signal).catch(error=>{
          signal?.throwIfAborted();throw missing(label,error);
        });
        if(fontOnly){
          for(const [i,text] of texts.entries())options.font.metricsByText.set(text,measured[i]);
        }else{
          const clip=verifiedClip||await copyMaterial();
          if(clip.A?.length===1&&clip.A[0]['A?']==='K') {
            if(confirmed?.projectShop&&nativeFontFamily(clip.A[0])!==found.family)throw missing(label,Error('字体表选中图层与编号字体不符'));
            options.font={clip,metricsByText:new Map(texts.map((text,i)=>[text,measured[i]])),name:measured[0].name,family:found.family};
          }
        }
      } else {
        await mouse(t,found,page);
        const asset=graphic?.asset || confirmed?.designAsset;
        let clip;
        if(asset){
          try {
            clip=await run(t,copySelection).catch(()=>null);
            if(clip?.A?.length!==1 || clip.A[0]['A?']!=='I'){
              // Do not search the whole page for a previously known asset:
              // it may now be under another number.
              clip=await copyWithRetry(t,async()=>{
                await key(t,'Escape');
                const current=await readOption();
                if(!current||!matchesDesignName(current.name))throw Error('图案已变更');
                await mouse(t,current,page);
              },signal);
            }
            verifyChartGraphic(clip,asset);
          } catch(error){signal?.throwIfAborted();throw missing(label,error);}
        } else {
          clip=await copyMaterial();
        }
        if(clip.A?.length===1&&clip.A[0]['A?']==='I') {
          const icon=clip.A[0];
          const cutout=icon.a?.B?.I ? await wait(()=>run(t,readChartCutout,found,icon,page),'Canva 图案的透明背景未加载',signal,15000) : null;
          const ink=graphic?await wait(()=>run(t,readChartGraphicInk,page,found.name,icon),'Canva 图案的可见边界尚未加载',signal,5000):null;
          const name=asset && confirmed?.design && genericDesignName(found.name) ? confirmed.design : found.name;
          options.design={clip,name,cutout,ink};
        } else if(confirmed?.projectShop) {
          throw missing(label,Error(`第 ${page} 页该编号未选中独立图案图层，请核对表格和分组`));
        }
      }
    }
  }
  if(!example)throw missing('实物刻字样例页',Error(`Canva 模板中未找到与 ${item.pieces} 件商品匹配的实物刻字样例`));
  if(!options.font||!options.design) {
    const detail=!options.font?`字体表 ${item.font} 号素材`:`图案表 ${item.design} 号素材`;
    throw missing(detail,Error('Canva 模板缺少相应编号的字体或图案'));
  }
  return {example,...options};
}

async function withShopCanvaTemplate(confirmed,item,signal,work) {
  const expected=pageKey(confirmed.templateUrl);
  if(!expected?.startsWith('canva:edit:'))throw missingShopCanvaMaterial(confirmed,item,'可核实的设计地址');
  for(let attempt=0;;attempt++) {
    signal?.throwIfAborted();
    try {
      return await withReadOnlyCanvaSource(confirmed.templateUrl,signal,async tab=>{
        // The compact editor sometimes omits the page counter. Explicit pages
        // are mounted and verified individually, without needing the deck size.
        if(!confirmed.pageReferences && [confirmed.examplePage,confirmed.fontPage,confirmed.designPage]
          .every(n=>Number.isSafeInteger(n)&&n>0))return work(tab);
        const total=await wait(async()=>{
          const state=await run(tab,()=>({url:location.href,
            ready:!!document.querySelector('[id^=accessibility_dom][aria-label^="第"]'),
            total:[...document.querySelectorAll('button')].map(b=>b.innerText.trim().match(/^\d+\s*\/\s*(\d+)$/)).find(Boolean)?.[1],
          }));
          return state.ready&&pageKey(state.url)===expected&&Number(state.total);
        },'Canva 店铺设计的完整页数未就绪',signal,35000);
        return work(tab,total);
      });
    } catch(error) {
      signal?.throwIfAborted();
      if(!isCanvaLoadError(error))throw error;
      if(attempt){
        error.canvaReadRetried=true;
        throw error;
      }
      await delay(800,undefined,{signal});
    }
  }
}

async function locateShopCanvaExample(tab,confirmed,item,total,signal) {
  if(!confirmed.pageReferences)return confirmed;
  const references=Object.values(confirmed.pageReferences);
  return resolveShopCanvaPages(confirmed,item,total,async (number,recheck)=>{
    await gotoPage(tab,number,signal,true);
    const observe=async()=>{
      const content=await run(tab,shopCanvaPageContent,number);
      return {features:shopCanvaPageFeatures(content),signature:shopCanvaPageSignature(content),assets:content?.images||[]};
    };
    let page=await observe();
    const candidates=recheck ? [recheck] : references.filter(reference=>
      !shopCanvaPageMismatch(reference,{...page,assets:reference.assets}));
    if(candidates.length&&!candidates.some(reference=>!shopCanvaPageMismatch(reference,page))) {
      const unsettled='Canva 页面特征尚未全部加载';
      await wait(async()=>{
        page=await observe();return candidates.some(reference=>!shopCanvaPageMismatch(reference,page));
      },unsettled,signal,1500).catch(error=>{
        signal?.throwIfAborted();
        if(error.message!==unsettled)throw error;
      });
    }
    traceProof('shop source page %d %s',number,page.signature);
    return page;
  },signal);
}

async function withCanvaReference(source,item,signal,work) {
  if(source.projectShop)return withShopCanvaTemplate(source,item,signal,work);
  return withCanvaTemplate(source.template,signal,source.templateUrl,async tab=>work(tab,await run(tab,editorPageCount)));
}

const proofMaterialKey=(confirmed,item)=>JSON.stringify(!confirmed.projectShop ? [item.listingId,confirmed,item.pieces] : [
  item.listingId,item.sku,item.pieces,confirmed.projectShop,confirmed.templateUrl,confirmed.template,
  confirmed.examplePage,confirmed.fontPage,confirmed.designPage,confirmed.canvaFont,confirmed.canvaDesign,
  confirmed.sample,confirmed.parts,confirmed.cutterRows,confirmed.pageReferences,
]);

export async function readShopCanvaExample(confirmed,item,signal,withImage=false,{cache,texts=[item.text]}={}) {
  const numbered={...item,font:confirmed.canvaFont,design:confirmed.canvaDesign};
  const cached=cache?.get(proofMaterialKey(confirmed,item));
  if(!withImage && cached && texts.every(text=>cached.font.metricsByText.has(text))){
    await checkedTabs();
    return {...confirmed};
  }
  return withShopCanvaTemplate(confirmed,item,signal,async (tab,total)=>{
    const located=await locateShopCanvaExample(tab,confirmed,item,total,signal);
    const materials=await readExample(tab,numbered,signal,located,texts);
    const verified={...located,font:materials.font.name,design:materials.design.name,
      fontSelection:{name:materials.font.name,family:materials.font.family},
      designAsset:materials.design.clip.A[0].a?.B?.A?.A};
    const dataUrl=withImage?await originalPageImage(tab,located.examplePage,signal):undefined;
    cache?.set(proofMaterialKey(verified,item),materials);
    return {...verified,dataUrl};
  });
}

async function newPrintDesign(signal,role) {
  // This is the navigation emitted by Canva's 20 cm custom-size form.
  const url=`https://${host}/design/editor/shell?create=&width=20&height=20&units=cm&ui=e30`;
  // Creation can succeed before the response arrives. Never replay a creation navigation.
  try{return await canvaPage(url,signal,role);}
  catch(error){
    signal?.throwIfAborted();
    rethrowCanvaVerification(error);
    throw Object.assign(Error(`Canva 新画布状态待核实：${error.message}`,{cause:error}),{code:'CANVA_CREATION_UNCERTAIN'});
  }
}
function proofPage(number,scroll=false,printId,slot=0) {
  const page=document.querySelector(`[id^=accessibility_dom][aria-label="第${number}页"]`);
  let container=page,canvas;
  while(container && !(canvas=container.querySelector('[lang][style*="width:"][style*="height:"]')))container=container.parentElement;
  if(!canvas||container.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]').length!==1)return null;
  if(printId){
    // Paint only the artwork. On short editor windows the fixed zoom toolbar can cover the live page.
    const side=Math.floor(Math.min(640,slot===0?innerWidth:innerWidth/2,innerHeight));
    const sheet=document.createElement('div'),art=canvas.cloneNode(true);
    sheet.id=printId;
    sheet.style.cssText=`position:fixed;inset:0 auto auto ${slot*side}px;width:${side}px;height:${side}px;overflow:hidden;background:white;z-index:2147483647;pointer-events:none;`;
    Object.assign(art.style,{position:'absolute',left:'0',top:'0',transformOrigin:'top left',transform:`scale(${side/parseFloat(canvas.style.width)})`});
    const originals=canvas.querySelectorAll('canvas');
    art.querySelectorAll('canvas').forEach((copy,i)=>copy.getContext('2d')?.drawImage(originals[i],0,0));
    sheet.append(art);document.body.append(sheet);
    return {clip:{x:0,y:0,width:side,height:side}};
  }
  if(scroll)canvas.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
  if(scroll==='mount')return true;
  const {x,y,width,height}=canvas.getBoundingClientRect();
  const layers=[...page.querySelectorAll('[aria-roledescription]')];
  const blocks=new Map();
  for(const p of canvas.querySelectorAll('p[style*="font-family"]')){
    const frame=p.closest('[role=presentation][style*="width:"]')||p;
    const value=p.innerText;
    const lineHeight=parseFloat(getComputedStyle(p).lineHeight);
    const lines=Math.max(value.split('\n').length,lineHeight>0?Math.floor(p.offsetHeight/lineHeight+.2):0);
    const block=blocks.get(frame);
    if(!block){
      let top=Infinity,bottom=-Infinity,left=Infinity,right=-Infinity;
      for(const line of frame.querySelectorAll('p[style*="font-family"]')){
        if(!line.innerText.trim())continue;
        const rng=document.createRange();
        rng.selectNodeContents(line);
        const b=rng.getBoundingClientRect();
        if(b.width>1&&b.height>1){top=Math.min(top,b.top);bottom=Math.max(bottom,b.bottom);left=Math.min(left,b.left);right=Math.max(right,b.right);}
      }
      const r=Number.isFinite(top)?{top,height:bottom-top,left,right}:frame.getBoundingClientRect();
      blocks.set(frame,{value,lines,family:p.style.fontFamily.split(',')[0].trim().replace(/^["']|["']$/gu,''),left:(r.left-x)/width,right:(r.right-x)/width,cy:(r.top+r.height/2-y)/height});
    }else{
      block.value+='\n'+value;
      block.lines+=lines;
    }
  }
  const loadedFonts=new Set([...document.fonts].filter(face=>face.status==='loaded').map(face=>face.family.replace(/["']/gu,'')));
  const texts=[...blocks.values()].map(text=>({...text,fontLoaded:loadedFonts.has(text.family)}));
  const isImageRole=role=>role==='图片'||role==='Image';
  const isIconRole=role=>role==='图形'||role==='Graphic';
  return {clip:{x,y,width,height},texts,layerCount:layers.length,images:layers.filter(l=>isImageRole(l.ariaRoleDescription)).length,icons:layers.filter(l=>isIconRole(l.ariaRoleDescription)).map(e=>e.ariaLabel||'')};
}
export function renderedInscriptionDifferences(expected,texts=[]){
  const wantCounts=expected.map(pair=>pair.textLines).sort();
  const gotCounts=texts.map(text=>text.lines).sort();
  if(wantCounts.join()!==gotCounts.join())return [`渲染行数应为 ${wantCounts.join('、')}，读回 ${gotCounts.join('、')||'无'}`];
  const normalize=value=>value.replace(/\xA0/gu,' ');
  const wanted=expected.map(pair=>normalize(pair.text)).sort();
  const actual=texts.map(text=>normalize(text.value)).sort();
  return wanted.flatMap((text,i)=>{
    const read=actual[i].split('\n');
    const wrongLines=text.split('\n').flatMap((line,j)=>line===read[j]?[]:[j+1]);
    return wrongLines.length?[`刻字 ${i+1} 的渲染文字在第 ${wrongLines.join('、')} 行与要求不一致`]:[];
  });
}
function normalizeProofText(value) {
  return String(value).replace(/[\u2018\u2019]/gu,'\'').replace(/[\u201C\u201D]/gu,'"').replace(/\s/gu,'');
}
function matchesText(value,expected) {
  return typeof value==='string' && typeof expected==='string' && normalizeProofText(value)===normalizeProofText(expected);
}
function matchesIconName(actual,expected) {
  const got=String(actual??'').trim();
  const want=String(expected??'').trim();
  if(!want||/^图案\s*\d+$/u.test(want))return true;
  if(!got||/^(?:素材|图形|element|graphic)$/i.test(got))return true;
  return got.toLowerCase()===want.toLowerCase();
}
export function matchesProof(page,number,item,font,design,count=number===1?item.pieces:1,checkInventory=true) {
  if(!page||page.texts.length!==count||page.texts.some(p=>!matchesText(p.value,item.text) || p.family!==font.family))return false;
  const photoCount=number===1?item.photoCount:0;
  const shapes=number===1?(item.shapeCount||0):0;
  const expectedLayers=photoCount+shapes+2*count;
  if(checkInventory&&reviewedProducts[item.listingId]&&page.layerCount!==expectedLayers&&page.layerCount!==expectedLayers+1)return false;
  // On reload Canva sometimes presents a pasted graphic as an image in its accessibility tree.
  if(page.icons.length===0)return page.images===photoCount+count;
  return page.images+page.icons.length===photoCount+count&&page.icons.length<=count&&page.icons.every(name=>matchesIconName(name,design?.name));
}
function describeProofMismatch(page,number,item,font,design,count=number===1?item.pieces:1) {
  if(!page)return '未读到画布节点';
  if(page.layerCount===0)return '粘贴后画布仍为空（0 图层）';
  const photoCount=number===1?item.photoCount:0;
  const parts=[];
  if(page.texts.length!==count)parts.push(`文字数 ${page.texts.length}/${count}`);
  else {
    const badText=page.texts.find(p=>!matchesText(p.value,item.text));
    if(badText)parts.push(`文字为「${badText.value}」非「${item.text}」`);
    const badFont=page.texts.find(p=>p.family!==font.family);
    if(badFont)parts.push(`字体族为 ${badFont.family} 非 ${font.family}`);
  }
  if(page.icons.length===0){
    if(page.images!==photoCount+count)parts.push(`图片数 ${page.images}/${photoCount+count}`);
  }else{
    if(page.images+page.icons.length!==photoCount+count)parts.push(`图+图形数 ${page.images}+${page.icons.length}/${photoCount+count}`);
    const badIcon=page.icons.find(name=>!matchesIconName(name,design?.name));
    if(badIcon!==undefined)parts.push(`图形为「${badIcon}」非「${design?.name||''}」`);
  }
  return parts.length?parts.join('，'):`图层数 ${page.layerCount}`;
}

// Uploaded cutouts lose their graphic name when Canva reloads a design. Compare
// their visible ink with the reviewed chart sample before retaining those layers.
async function chartImageInks(number,name,ratio) {
  let box=document.querySelector(`[id^=accessibility_dom][aria-label="第${number}页"]`),canvas;
  while(box&&!(canvas=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  if(!canvas)return [];
  const pixels=document.createElement('canvas');pixels.width=pixels.height=16;
  const ctx=pixels.getContext('2d',{willReadFrequently:true});ctx.imageSmoothingQuality='high';
  const all=[...canvas.querySelectorAll('img')].filter(image=>image.naturalHeight);
  let images=all.filter(image=>name?image.alt===name:Math.abs(image.naturalWidth/image.naturalHeight-ratio)<=.05);
  if(!images.length&&name&&Number.isFinite(ratio)){
    images=all.filter(image=>Math.abs(image.naturalWidth/image.naturalHeight-ratio)<=.05);
  }
  const sampleImage=async image=>{
    const readPixels=src=>{
      ctx.fillStyle='white';ctx.fillRect(0,0,16,16);ctx.drawImage(src,0,0,16,16);
      const data=ctx.getImageData(0,0,16,16).data;
      const gray=Array.from({length:256},(_,i)=>data[i*4]);
      return {ratio:image.naturalWidth/image.naturalHeight,sample:btoa(String.fromCharCode(...gray))};
    };
    const loadAnon=async url=>{
      const bitmap=new Image();bitmap.crossOrigin='anonymous';bitmap.src=url;
      await bitmap.decode();
      return readPixels(bitmap);
    };
    const url=image.currentSrc||image.src;
    try{return await loadAnon(url);}
    catch{
      if(/^https?:\/\//i.test(url)){
        const sep=url.includes('?')?'&':'?';
        try{return await loadAnon(`${url}${sep}_cb=${Date.now()}`);}catch{}
      }
      try{return readPixels(image);}catch{return null;}
    }
  };
  const results=await Promise.all((name?images.slice(0,1):images).map(sampleImage));
  return results.filter(Boolean);
}
export function matchesGraphicInk(reference,actual){
  if(reference.length!==actual.length)return false;
  let deviation=0,ink=0,overlap=0,union=0;
  let sumA=0,sumB=0;
  for(let i=0;i<reference.length;i++){
    if(actual[i]<=230||reference[i]<=230){
      ink++;
      deviation+=Math.abs(reference[i]-actual[i]);
    }
    const expectedDark=reference[i]<215,actualDark=actual[i]<215;
    if(expectedDark&&actualDark)overlap++;
    if(expectedDark||actualDark)union++;
    sumA+=255-reference[i];
    sumB+=255-actual[i];
  }
  // Canva may bake the graphic into an image at a different scale with lighter or darker strokes.
  // Compare ink intensity, overlap, and scale-invariant correlation at the same coordinates.
  if((ink>12&&deviation/ink<22)||(union>12&&overlap/union>=.86))return true;
  if(union>12&&overlap/union>=.72){
    const meanA=sumA/reference.length,meanB=sumB/actual.length;
    let num=0,denA=0,denB=0;
    for(let i=0;i<reference.length;i++){
      const da=(255-reference[i])-meanA,db=(255-actual[i])-meanB;
      num+=da*db;denA+=da*da;denB+=db*db;
    }
    const corr=denA>0&&denB>0?num/Math.sqrt(denA*denB):0;
    if(corr>=.82)return true;
  }
  return false;
}
async function matchesImageInk(draft,page,expected,count,signal){
  if(!expected)return false;
  const reference=Buffer.from(expected.sample,'base64');
  const check=async()=>{
    const inks=await run(draft,chartImageInks,page,null,expected.ratio).catch(()=>[]);
    return inks.filter(({sample})=>matchesGraphicInk(reference,Buffer.from(sample,'base64'))).length===count;
  };
  if(await check())return true;
  return wait(check,'图案墨迹核验超时',signal,4000).catch(()=>false);
}

async function originalPageImage(tab,page,signal,{checkEmpty=false}={}) {
  const sheet=crypto.randomUUID();
  await gotoPage(tab,page,signal);
  try {
    let emptySince=0;
    const frame=await wait(async()=>{
      const view=await run(tab,proofPage,page,true);
      if(!view||!await run(tab,printPageReady,page,view.images+view.icons.length,'')){
        emptySince=0;
        return null;
      }
      if(!view.layerCount){
        // An intentionally empty source page is allowed only while indexing.
        // Verify its own mounted editor and capture it, never invent a tile.
        if(!checkEmpty||!tab.readOnlySource||view.texts.length)return null;
        emptySince ||= Date.now();
        if(Date.now()-emptySince<2000)return null;
      }
      return run(tab,proofPage,page,false,sheet);
    },`Canva 第 ${page} 页原稿没有可识别的元素`,signal,12000);
    await wait(()=>run(tab,id=>{
      const el=document.getElementById(id);
      return el && document.fonts.status==='loaded' && [...el.querySelectorAll('img')].every(i=>i.complete&&i.naturalWidth>0);
    },sheet),`Canva 第 ${page} 页原稿的图片或字体尚未就绪`,signal,10000);
    const {data}=await captureSurface(tab,{format:'jpeg',quality:88,clip:{...frame.clip,scale:1}},{settle:true});
    // A clipped capture can resize the hidden editor. Restore its controls after both capture requests finish.
    await send(tab,'Emulation.setDeviceMetricsOverride',editorViewport);
    return `data:image/jpeg;base64,${data}`;
  } finally {await run(tab,id=>document.getElementById(id)?.remove(),sheet);}
}

// Product mappings are loaded dynamically per shop from userData via configureCanvaMatches.
const reviewedProducts = {};
const reviewedLayouts = {};
const matchedProducts=new Map();
export function listingChartExample(item,card,config,manifest) {
  return configuredCanvaExample(item,card,config,matchedProducts,manifest);
}
const productKey=item=>[item.listingId,item.pieces,item.font,item.design].join('-');
let saveMapping;
let orderDesignIndex=new Map();
export function configureCanvaMatches(entries,save,index=new Map()){
  matchedProducts.clear();saveMapping=save;orderDesignIndex=index;
  for(const [key,value] of entries){
    if(value&&/^[\w-]+$/.test(value.designId)&&typeof value.template==='string'&&value.pages?.length===3&&value.pages.every(n=>Number.isSafeInteger(n)&&n>0)&&Number.isSafeInteger(value.canvaFont)&&Number.isSafeInteger(value.canvaDesign)&&typeof value.font==='string'&&typeof value.design==='string')matchedProducts.set(key,value);
  }
}
// Each entry was compared with this listing's Etsy chart. The same option number on
// another listing can refer to a different font, icon, or Canva chart page.
const pizzaChoices = {
  5: {font:'Roller Coaster Serif',family:'YAEu9mJo9tw_0'},
  6: {font:'Noto Serif Ethiopic Condensed',family:'YAFdF5M2l5M_0'},
};
// 图册图片集合（不计顺序）。同一商品重新上架成新 listing 时图片和字体/图案表不变，只是编号和顺序可能不同。
export function galleryAssetSet(listing){
  if(!listing?.assets?.length)return null;
  return createHash('sha256').update(JSON.stringify(listing.assets.map(([,asset])=>asset).sort())).digest('hex');
}
// 已核实商品的另一个 listing：SKU、件数相同且整套图册图片一致，才沿用同一 Canva 样例。
function siblingProduct(item,gallery){
  if(!item.galleryAssets)return null;
  for(const [listingId,v] of Object.entries(reviewedProducts)){
    if(listingId!==item.listingId&&v.sku===item.sku&&v.pieces===item.pieces&&v.assetSets?.includes(item.galleryAssets))
      return {...v,gallery:gallery??item.galleryHash,additionalGalleries:[]};
  }
  return null;
}
// Etsy 与 Canva 字体/图案表编号一致的商品：买家选其他编号时沿用同一样例页，按编号在 Canva 表里读取。
function withChoices(base,item){
  if(!base?.sameNumbers||base.etsyFont===item.font&&(base.etsyDesign??1)===item.design)return base;
  if(!Number.isSafeInteger(item.font)||!Number.isSafeInteger(item.design))return base;
  return {...base,etsyFont:item.font,canvaFont:item.font,etsyDesign:item.design,canvaDesign:item.design,font:null,design:null,family:null};
}
function productMapping(item,gallery=item.galleryHash,sourceKey){
  const matchesSource=entry=>entry&&(!sourceKey||`canva:edit:${entry.designId}`===sourceKey);
  const saved=matchedProducts.get(productKey(item));
  let base=withChoices(reviewedProducts[item.listingId]||siblingProduct(item,gallery),item);
  // A persisted match can predate a correction to this exact listing chart.
  if(matchesSource(base)&&base.sku===item.sku&&base.pieces===item.pieces&&base.etsyFont===item.font&&(base.etsyDesign??1)===item.design&&
    (gallery==null||base.gallery===gallery||base.additionalGalleries?.includes(gallery))&&(!sourceKey||base.font&&base.design))return base;
  if(matchesSource(saved)&&saved.sku===item.sku&&(gallery===undefined||gallery===saved.gallery))return saved;
  return sourceKey?null:base;
}
export function rememberCanvaExample(item,gallery,preview,example){
  const designId=pageKey(preview.templateUrl)?.split(':')[2];
  if(!designId||!gallery)return;
  const {template,font,design,canvaFont,canvaDesign,sample,fontSelection}=example;
  const entry={template,font,design,canvaFont,canvaDesign,designId,gallery,sku:item.sku,pieces:item.pieces,etsyFont:item.font,etsyDesign:item.design,pages:[example.examplePage,example.fontPage,example.designPage],
    ...(sample&&{sample}),...(fontSelection&&{family:fontSelection.family}),
    ...(example.projectShop&&{projectShop:example.projectShop}),...(example.designAsset&&{designAsset:example.designAsset})};
  matchedProducts.set(productKey(item),entry);saveMapping?.(productKey(item),entry);
}
export function reviewedGallery(item,hash) {
  const v=productMapping(item,hash);
  if(!v||item.sku!==v.sku||item.pieces!==v.pieces||item.font!==v.etsyFont||item.design!==(v.etsyDesign??1))return null;
  if(hash!==undefined&&hash!==v.gallery&&!v.additionalGalleries?.includes(hash))return null;
  return v.gallery;
}
export function reviewedProductExample(item,sourceUrl) {
  const sourceKey=sourceUrl&&pageKey(sourceUrl);
  if(sourceUrl&&(!item.galleryHash||!sourceKey?.startsWith('canva:edit:')))return null;
  const v=productMapping(item,item.galleryHash,sourceKey);
  if(!v || v.sku!==item.sku || v.pieces!==item.pieces || v.etsyFont!==item.font || (v.etsyDesign??1)!==item.design)return null;
  if(item.galleryHash!=null&&item.galleryHash!==v.gallery&&!v.additionalGalleries?.includes(item.galleryHash))return null;
  return {...mappedExample(v),...(sourceKey&&v.family&&{fontSelection:{name:v.font,family:v.family}}),...(v.sample&&{sample:v.sample}),
    ...(v.designAsset&&{designAsset:v.designAsset})};
}
export function reviewedListingPages(item,sourceUrl) {
  if(!item?.listingId)return null;
  const sourceKey=sourceUrl&&pageKey(sourceUrl);
  const candidates=[...matchedProducts.entries()].filter(([key,v])=>
    key.startsWith(item.listingId+'-') &&
    v && Array.isArray(v.pages) && v.pages.length===3 &&
    v.pages.every(n=>Number.isSafeInteger(n)&&n>0) &&
    (!item.sku || !v.sku || v.sku===item.sku) &&
    (!sourceKey || `canva:edit:${v.designId}`===sourceKey)
  ).map(([,v])=>v);
  const exact=candidates.find(v=>
    (item.galleryHash && (v.gallery===item.galleryHash || v.additionalGalleries?.includes(item.galleryHash)))
  ) || (!item.galleryHash && candidates.find(v=>v.pieces===item.pieces));
  if(!exact)return null;
  const [examplePage,fontPage,designPage]=exact.pages;
  return {template:exact.template,templateUrl:`https://${host}/design/${exact.designId}/edit`,examplePage,fontPage,designPage};
}
function mappedExample(v){
  const [examplePage,fontPage,designPage]=v.pages;
  return {template:v.template,examplePage,fontPage,designPage,font:v.font,design:v.design,canvaFont:v.canvaFont,canvaDesign:v.canvaDesign??1,templateUrl:`https://${host}/design/${v.designId}/edit`,...(v.cutterRows?{cutterRows:true}:{})};
}
export async function reviewedExample(item,gallery,signal,withImage=true) {
  const v=productMapping(item,gallery);
  if(!gallery||!reviewedGallery(item,gallery))return null;
  const example=mappedExample(v);
  if(withImage){
    example.dataUrl=await withCanvaTemplate(v.template,signal,example.templateUrl,tab=>originalPageImage(tab,example.examplePage,signal));
  }
  return example;
}

async function canvaGridThumbnails(tab,total,signal,progress) {
  await wait(()=>run(tab,()=>{
    const grid=document.querySelector('button[aria-label="网格视图"],button[aria-label="Grid view"]');
    if(!grid)return false;
    grid.click();return true;
  }),'Canva 页面网格视图未就绪',signal,5000);
  const pages=await collectGridTiles(total,(known,move)=>run(tab,readGridTiles,known,move),signal);
  const missing=pages.flatMap((url,i)=>url?[]:[i+1]);
  if(!missing.length)return pages;
  const problem=()=>Error(`Canva 页面网格只加载了 ${pages.filter(Boolean).length} / ${total} 页，未读到第 ${pages.flatMap((url,i)=>url?[]:[i+1]).join('、')} 页`);
  // Only a small number of gaps may be filled individually. A broken grid
  // must not turn into a long sequence of full-resolution page reads.
  if(missing.length>4)throw problem();
  progress?.(`Canva 正在从原稿补读第 ${missing.join('、')} 页。`);
  await run(tab,n=>{
    const tile=[...document.querySelectorAll('button[aria-label]')].find(b=>
      b.ariaLabel.replace(/\s+/g,'')===`第${n}页`||b.ariaLabel===`Page ${n}`);
    tile?.click();
  },missing[0]);
  await delay(800,undefined,{signal});
  await run(tab,()=>document.querySelector('button[aria-label="关闭网格视图"],button[aria-label="Close grid view"]')?.click());
  try{
    await wait(()=>run(tab,()=>!!document.querySelector('button[aria-label="网格视图"],button[aria-label="Grid view"]')),'Canva 编辑器未就绪',signal,5000);
    // Let grid selection finish before trying to scroll the canvas ourselves.
    for(let i=0;i<12;i++){
      if(await run(tab,proofPage,missing[0],'mount'))break;
      await delay(150,undefined,{signal});
    }
    for(const page of missing)pages[page-1]=await originalPageImage(tab,page,signal,{checkEmpty:true});
  }catch(error){
    signal?.throwIfAborted();
    throw Error(problem().message,{cause:error});
  }
  return pages;
}

const CANVA_INDEX_TTL_MS = 15 * 60 * 1000;
const canvaIndexCache = new Map();
const canvaIndexInFlight = new Map();

export function clearCanvaPageIndexCache(cards) {
  if(cards){
    for(const card of cards) {
      const key=pageKey(card.url)||String(card.name||'');
      canvaIndexCache.delete(key);
      canvaIndexInFlight.delete(key);
      shopProjectSearchCache.delete(String(card.name||'').trim().toLowerCase());
    }
    return;
  }
  shopProjectSearchCache.clear();
  canvaIndexCache.clear();
  canvaIndexInFlight.clear();
}

export async function canvaPageIndex(card,signal,item,{fresh=false,progress}={}) {
  const cacheKey = pageKey(card?.url) || String(card?.name || '');
  if (cacheKey) {
    const cached = canvaIndexCache.get(cacheKey);
    if (fresh) canvaIndexCache.delete(cacheKey);
    if (!fresh && cached && (Date.now() - cached.at) < CANVA_INDEX_TTL_MS) {
      await checkedTabs();
      return { total: cached.total, images: [...cached.images] };
    }
    const inflight = canvaIndexInFlight.get(cacheKey);
    if (inflight) {
      try {
        const res = await inflight;
        signal?.throwIfAborted();
        return { total: res.total, images: [...res.images] };
      } catch(error) {
        signal?.throwIfAborted();
        // Stopping the owner of a shared read must not cancel its siblings.
        if(error.name!=='AbortError')throw error;
      }
    }
  }
  const job = withCanvaReference({template:card.name,templateUrl:card.url,projectShop:card.projectShop},item,signal,async(tab,total)=>{
    const pages=card.projectShop?await canvaGridThumbnails(tab,total,signal,progress):[];
    if(!card.projectShop)for(let page=1;page<=total;page++){
      signal?.throwIfAborted();
      pages.push(await originalPageImage(tab,page,signal));
    }
    // Render 4x4 contact sheets at 224x224 JPEG 0.80 in parallel: crisp enough for icons/fonts while keeping total payload compact.
    const slices=[];
    for(let i=0;i<total;i+=16)slices.push({urls:pages.slice(i,i+16),start:i});
    let decoded=0;
    const images=await Promise.all(slices.map(({urls,start})=>run(tab,async(batchUrls,batchStart)=>{
      const cols=4,size=224,labelH=28,cell=size+labelH,canvas=document.createElement('canvas');
      canvas.width=size*cols;canvas.height=cell*Math.ceil(batchUrls.length/cols);
      const ctx=canvas.getContext('2d');ctx.fillStyle='#f8fafc';ctx.fillRect(0,0,canvas.width,canvas.height);
      await Promise.all(batchUrls.map(async(url,idx)=>{
        let img;
        for(let attempt=0;attempt<3;attempt++){
          img=new Image();img.crossOrigin='anonymous';img.src=url;
          try {
            await img.decode();
            if(img.complete&&img.naturalWidth>24&&img.naturalHeight>24)break;
          } catch {}
          if(attempt===2)throw Error(`Canva 第 ${batchStart+idx+1} 页缩略图解码失败，已停止选图`);
          await new Promise(resolve=>setTimeout(resolve,350*(attempt+1)));
        }
        const x=(idx%cols)*size,y=Math.floor(idx/cols)*cell;
        ctx.fillStyle='#ffffff';ctx.fillRect(x+2,y+2,size-4,size-4);
        ctx.drawImage(img,x+2,y+2,size-4,size-4);
        ctx.strokeStyle='#cbd5e1';ctx.lineWidth=1;ctx.strokeRect(x+2,y+2,size-4,size-4);
        ctx.fillStyle='#0f172a';ctx.font='bold 16px sans-serif';ctx.fillText(`第 ${batchStart+idx+1} 页`,x+8,y+size+20);
      }));
      return canvas.toDataURL('image/jpeg',.80);
    },urls,start).then(data=>{
      decoded+=urls.length;
      progress?.(`Canva 已解码 ${decoded}/${total} 页缩略图。`);
      return data;
    })));
    return {total,images};
  }).catch(error=>{
    signal?.throwIfAborted();
    if(/页面网格|缩略图解码失败/.test(error.message))error.code='CANVA_GRID_INCOMPLETE';
    throw error;
  });
  if (cacheKey) canvaIndexInFlight.set(cacheKey, job);
  try {
    const result = await job;
    if (cacheKey && canvaIndexInFlight.get(cacheKey)===job && result?.images?.length) {
      canvaIndexCache.set(cacheKey, { total: result.total, images: [...result.images], at: Date.now() });
    }
    return result;
  } finally {
    if (cacheKey && canvaIndexInFlight.get(cacheKey) === job) canvaIndexInFlight.delete(cacheKey);
  }
}

// A gallery may contain a dimensioned photo using the same underlying product
// asset as a multi-row white proof. Require that link, not just a similar SKU.
export async function discoverShopExample(card,item,listing,signal,{cache,texts=[item.text],progress,pins}={}) {
  if(!card?.projectShop||item.pieces!==1||!listing?.images?.length||!chartGalleryIndices(listing))return null;
  const index=await canvaPageIndex(card,signal,item,{fresh:true,progress});
  const candidates=await discoveryCandidates(listing,index);
  if(!candidates?.photos.length||!candidates.samples.length||!candidates.font.length||!candidates.design.length)return null;
  for(const [group,pin] of [['font',pins?.fontPage],['design',pins?.designPage],['samples',pins?.examplePage]]){
    if(candidates[group].includes(pin))candidates[group]=[pin,...candidates[group].filter(n=>n!==pin)];
  }
  const source={template:card.name,templateUrl:card.url,projectShop:card.projectShop};
  return withShopCanvaTemplate(source,item,signal,async(tab,total)=>{
    if(total!==index.total)throw Error('Canva 素材库页数在比对期间变化，请重新读取');
    const assets=new Set();
    for(const {page,index:photo} of candidates.photos){
      await gotoPage(tab,page,signal,true);
      const content=await run(tab,shopCanvaPageContent,page);
      if(!content?.text.some(([s])=>/\b(?:size|dimensions?)\b|尺寸/i.test(s)))continue;
      if(!await sameGalleryPhoto(listing,photo,await originalPageImage(tab,page,signal)))continue;
      const clip=await copySamplePage(tab,page,signal);
      for(const layer of clip.A.flatMap(e=>e['A?']==='H'?e.c:[e])){
        if(layer['A?']==='I'&&layer.a?.B?.A?.A)assets.add(layer.a.B.A.A);
      }
    }
    if(!assets.size)return null;
    let sample,examplePage;
    for(const page of candidates.samples){
      await gotoPage(tab,page,signal,true);
      const content=await run(tab,shopCanvaPageContent,page);
      if(!content?.text.length)continue;
      const clip=await copySamplePage(tab,page,signal);
      const selected=extractRepeatedSingleSample(clip);
      if(!selected||!assets.has(selected.photoAsset))continue;
      sample=selected;examplePage=page;break;
    }
    if(!sample)return null;
    progress?.(`第 ${examplePage} 页白底样例与 Etsy 尺寸图使用同一实物图片，正在核对字体和图案原图。`);
    const confirmed={...source,sample,examplePage,canvaFont:item.font,canvaDesign:item.design,nativeLayout:true};
    for(const kind of ['font','design']){
      for(const page of candidates[kind]){
        await gotoPage(tab,page,signal,true);
        const option=await run(tab,optionAt,kind,item[kind],page);
        if(!option?.relative)continue;
        if(!await sameChartOption(listing,kind,await originalPageImage(tab,page,signal),option.relative))continue;
        confirmed[kind+'Page']=page;break;
      }
      if(!confirmed[kind+'Page'])return null;
    }
    const materials=await readExample(tab,item,signal,confirmed,texts);
    const {font,design}=materials;
    const verified={...confirmed,font:font.name,design:design.name,fontSelection:{name:font.name,family:font.family},designAsset:design.clip.A[0].a?.B?.A?.A};
    if(!verified.designAsset||!verified.fontSelection.family)return null;
    cache?.set(proofMaterialKey(verified,item),materials);
    progress?.(`已核实《${card.name}》样例 ${examplePage}、字体表 ${verified.fontPage}、图案表 ${verified.designPage} 的原生图层。`);
    return verified;
  });
}

export async function previewCanvaExample(template,item,signal,templateUrl,selected,{projectShop,sample,fontSelections}={}) {
  return withCanvaReference({template,templateUrl,projectShop,examplePage:selected?.examplePage,
    fontPage:selected?.fontPage,designPage:selected?.designPage},item,signal,async(tab,total)=>{
    let example;
    const charts={};
    const hints=template==='BBQ'?[4,10,9]:template==='蛋糕四件套'?[7,4,9]:[];
    for(const page of new Set(selected?[selected.examplePage,selected.fontPage,selected.designPage]:[...hints.filter(n=>n<=total),...Array.from({length:total},(_,i)=>i+1)])) {
      if(example&&charts.font&&charts.design)break;
      await gotoPage(tab,page,signal,!!projectShop);
      if(!example&&(!selected||selected.examplePage===page)) {
        if(sample){
          const layout=await readShopSample(tab,page,sample,signal);
          if(layout)example={examplePage:page,dataUrl:await originalPageImage(tab,page,signal),sample};
        }else{
          let detectedPieces=item.pieces;
          let layout=await run(tab,templateLayout,detectedPieces,page);
          let autoSample=null;
          if(!layout&&selected&&selected.examplePage===page){
            const textCount=await run(tab,n=>{
              const p=document.querySelector(`[id^=accessibility_dom][aria-label="第${n}页"]`);
              if(!p)return 0;
              return [...p.querySelectorAll('[aria-roledescription]')].filter(el=>['文字素材','Text'].includes(el.ariaRoleDescription)).length;
            },page).catch(()=>0);
            // If the order item is 1 piece but the example page stacks multiple identical 1-piece samples
            // (e.g., 6 or 7 Pizza Cutters on one page), extract one clean row as `sample` instead of treating
            // the whole sheet as an N-piece set.
            if(detectedPieces===1&&textCount>=2&&textCount<=20){
              if(projectShop)await run(tab,proofPage,page,'mount').catch(()=>{});
              const clip=await wait(async()=>{
                await focusCanvasPage(tab,page,signal);
                await key(tab,'a',true);
                try { return await run(tab,copySelection).catch(()=>null); }
                finally { await key(tab,'Escape'); }
              },'无法读取可编辑的实物刻字样例',signal,5000).catch(()=>null);
              autoSample=extractRepeatedSingleSample(clip);
            }
            if(!autoSample&&textCount>=1&&textCount<=12&&textCount!==detectedPieces){
              // Vision model explicitly selected this example page; auto-adapt when the product has
              // multiple engraving zones (e.g. 3-piece BBQ set or 2-sided tong) that SKU regex missed.
              layout=await run(tab,templateLayout,textCount,page);
              if(layout)detectedPieces=textCount;
            }
          }
          if(autoSample)example={examplePage:page,dataUrl:await originalPageImage(tab,page,signal),sample:autoSample};
          else if(layout)example={examplePage:page,dataUrl:await originalPageImage(tab,page,signal),...(detectedPieces!==item.pieces&&{detectedPieces})};
        }
      }
      for(const kind of ['font','design']) {
        if(charts[kind]||(selected&&selected[`${kind}Page`]!==page))continue;
        const probes=[...new Set([1,item?.[kind],2,13,21].filter(n=>Number.isInteger(n)&&n>0))];
        let hasChart=false;
        for(const probe of probes){
          if(await run(tab,optionAt,kind,probe,page)){hasChart=true;break;}
        }
        if(hasChart)charts[kind]={page,dataUrl:await originalPageImage(tab,page,signal)};
      }
    }
    if(!example||!charts.font||!charts.design){
      if(selected){
        const ok=[], bad=[];
        if(example)ok.push(`examplePage=${selected.examplePage} 已通过实物校验`);
        else bad.push(`第 ${selected.examplePage} 页不是 ${item.pieces} 件实物的可编辑纯白底刻字样例页`);
        if(charts.font)ok.push(`fontPage=${selected.fontPage} 已通过字体表校验`);
        else bad.push(`第 ${selected.fontPage} 页未检测到可编辑的字体表`);
        if(charts.design)ok.push(`designPage=${selected.designPage} 已通过图案表校验`);
        else bad.push(`第 ${selected.designPage} 页未检测到可编辑的图案表`);
        const prefix=ok.length?`${ok.join('、')}；但`:'';
        throw Error(`「${template}」${prefix}${bad.join('，')}。请保留已通过的页码，只更换未通过的页码后重试`);
      }
      if(!example)throw Error(`「${template}」没有找到 ${item.pieces} 件实物的对应刻字样例`);
      throw Error('Canva 模板缺少可用于比对的字体或图案表');
    }
    return {...example,template,templateUrl,charts,...(projectShop&&{projectShop}),...(fontSelections&&{fontSelections})};
  });
}

export async function resolveCanvaOptions(preview,fontNumber,designNumber,signal,item) {
  return withCanvaReference(preview,item,signal,async tab=>{
    await gotoPage(tab,preview.charts.font.page,signal,!!preview.projectShop);
    const sample=await wait(()=>run(tab,optionAt,'font',fontNumber,preview.charts.font.page),`Canva 字体表中找不到 ${fontNumber} 号样字`,signal,5000);
    const verified=preview.fontSelections?.[fontNumber];
    let font;
    if(verified&&verified.family===sample.family){
      await copyVerifiedFont(tab,preview.charts.font.page,sample,signal);
      font=verified.name;
    }else{
      await mouse(tab,sample,preview.charts.font.page);
      font=await wait(()=>run(tab,()=>document.querySelector('button[aria-label*="当前字体"]')?.innerText?.trim()),'无法确认样字的字体名称',signal);
      if(preview.projectShop){
        const clip=await run(tab,copySelection).catch(()=>copyWithRetry(tab,()=>mouse(tab,sample,preview.charts.font.page),signal,4000));
        if(clip.A.length!==1||nativeFontFamily(clip.A[0])!==sample.family)throw Error(`Canva 未能核实字体表 ${fontNumber} 号的原生文字图层`);
      }
    }
    const designPage=preview.charts.design.page;
    await gotoPage(tab,designPage,signal,!!preview.projectShop);
    const graphic=verifiedChartGraphic(preview.templateUrl,designPage,designNumber);
    let icon=await wait(()=>run(tab,optionAt,'design',designNumber,designPage,graphic?.name),`Canva 图案表中找不到 ${designNumber} 号图案`,signal,8000);
    // Give lazy-mounted img[alt] one brief tick to hydrate a real name instead of generic fallback.
    if(!graphic&&/^图案\s*\d+$/.test(icon.name||'')){
      await delay(250,undefined,{signal});
      const refreshed=await run(tab,optionAt,'design',designNumber,designPage).catch(()=>null);
      if(refreshed?.name&&!/^图案\s*\d+$/.test(refreshed.name))icon=refreshed;
    }
    let designAsset=null;
    if(graphic || preview.projectShop){
      await mouse(tab,icon,designPage);
      const iconClip=await run(tab,copySelection).catch(()=>copyWithRetry(tab,()=>mouse(tab,icon,designPage),signal,4000));
      if(graphic)verifyChartGraphic(iconClip,graphic.asset);
      else if(iconClip?.A?.length!==1||iconClip.A[0]?.['A?']!=='I'){
        throw Error(`Canva 第 ${designPage} 页的 ${designNumber} 号不是可复制的独立图案素材（可能是整图/格线），请传 {template,examplePage,fontPage,designPage} 换另一张可编辑的 Design Option 页`);
      }
      designAsset=iconClip?.A?.[0]?.a?.B?.A?.A||null;
    }
    return {font,design:icon.name,canvaFont:fontNumber,canvaDesign:designNumber,
      ...(designAsset&&{designAsset}),
      ...(preview.projectShop&&{fontSelection:{name:font,family:sample.family}})};
  });
}

async function nameDesign(tab,name,signal) {
  const selector='input[aria-label="设计名称"],input[aria-label="Design name"]';
  const pending={...tab,writeTarget:{...tab.writeTarget,naming:true}};
  markDirty(tab);
  // Same sequence as the original working flow: focus and select in one step, then type and Enter.
  await wait(()=>writeOrder(pending,s=>{const e=document.querySelector(s);if(!e)return false;e.focus();e.select();return true;},selector),'找不到 Canva 设计名称',signal);
  await send(tab,'Input.insertText',{text:name});await pressKey(tab,'Enter');
  // Canva can take a while to commit the new name in a background tab.
  await wait(()=>run(tab,(s,name)=>document.querySelector(s)?.value===name||document.title.startsWith(`${name}-`),selector,name),'Canva 未保存订单设计名',signal,40000);
}
export function focusedCanvasPage(number){
  const active=document.activeElement;
  if(active?.isContentEditable)return false;
  const buttons=document.querySelectorAll?.('button');
  const current=buttons?[...buttons].map(b=>b.innerText?.trim().match(/^(\d+)\s*\/\s*(\d+)$/)).find(Boolean):null;
  if(current&&Number(current[1])!==number)return false;
  const selected=document.getElementById(active?.getAttribute('aria-activedescendant'));
  if(selected?.closest(`[id^=accessibility_dom][aria-label="第${number}页"]`))return true;
  // On a single-page design (e.g. freshly created or cleared via Backspace), Canva can focus its
  // application canvas input while keeping aria-activedescendant null. Multi-page designs still
  // strictly require aria-activedescendant inside the target page to prevent cross-page pastes.
  if(number===1&&!selected&&active?.tagName==='INPUT'&&active.getAttribute?.('role')==='application'&&(!current||Number(current[2])===1)){
    const pages=document.querySelectorAll?.('[id^=accessibility_dom][aria-label^="第"]');
    if(pages?.length===1&&pages[0].getAttribute?.('aria-label')==='第1页')return true;
  }
  return false;
}

const pasteProofSelection=`(number,clip)=>{
  if(!(${focusedCanvasPage})(number))throw Error('Canva 粘贴前未能核实当前订单页');
  (${pasteSelection})(clip);
}`;

async function deleteOrderSelection(tab,number) {
  if(!await writeOrder(tab,focusedCanvasPage,number))throw Error(`无法核实要替换的订单画布第 ${number} 页`);
  await pressKey(tab,'Backspace');
}

export function canvasFocusPoints(number,points){
  const page=document.querySelector(`[id^=accessibility_dom][aria-label="第${number}页"]`);
  let box=page,canvas;
  while(box&&!(canvas=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  if(!canvas||box.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]').length!==1)return [];
  const explicit=Boolean(points);
  let r=canvas.getBoundingClientRect();
  let left=0,right=0,top=0,bottom=0;
  if(!explicit){
    if(r.bottom<=40||r.top>=innerHeight-40||r.right<=40||r.left>=innerWidth-40){
      canvas.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      r=canvas.getBoundingClientRect();
    }
    // The selection toolbar and inline text editor can cover the centre of the canvas.
    left=Math.max(0,r.left);right=Math.min(innerWidth,r.right);
    top=Math.max(0,r.top);bottom=Math.min(innerHeight,r.bottom);
    if(right-left<24||bottom-top<24)return [];
    points=[[left+12,top+12],[right-12,top+12],[left+12,bottom-12],[right-12,bottom-12],[(left+right)/2,(top+bottom)/2]];
  }
  const withinRect=(x,y)=>x>=r.left+1&&x<=r.right-1&&y>=r.top+1&&y<=r.bottom-1;
  const hitInOverlay=(x,y,hit)=>Boolean(hit&&!hit.isContentEditable&&withinRect(x,y)&&box.contains?.(hit)&&!hit.closest?.('button,[role=menu],[role=dialog],[role=toolbar]'));
  const primary=points.flatMap(([x,y])=>{
    const hit=document.elementFromPoint(x,y);
    return (canvas.contains(hit)&&!hit.isContentEditable)||(explicit&&hitInOverlay(x,y,hit))?[{x,y}]:[];
  });
  if(primary.length||explicit||right-left<120||bottom-top<120)return primary;
  const fallback=[[left+48,bottom-48],[right-48,bottom-48],[left+48,top+48],[right-48,top+48]];
  return fallback.flatMap(([x,y])=>{
    const hit=document.elementFromPoint(x,y);
    const inPage=hit&&(canvas.contains(hit)||hitInOverlay(x,y,hit));
    return inPage&&!hit.isContentEditable?[{x,y}]:[];
  });
}

function canvasPageViewport(number){
  const page=document.querySelector(`[id^=accessibility_dom][aria-label="第${number}页"]`);
  let box=page,canvas;
  while(box&&!(canvas=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  if(!canvas||box.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]').length!==1)return null;
  const r=canvas.getBoundingClientRect();
  return {top:Math.round(r.top),left:Math.round(r.left),inView:r.bottom>40&&r.top<innerHeight-40&&r.right>40&&r.left<innerWidth-40};
}

function focusDiagnostic(){
  const active=document.activeElement;
  const btns=[...document.querySelectorAll('button')].map(b=>b.innerText?.trim()).filter(t=>/^\d+\s*\/\s*\d+$/.test(t));
  return {
    editing:Boolean(active?.isContentEditable),
    isCanvasInput:active?.tagName==='INPUT'&&active.getAttribute?.('role')==='application',
    inChrome:Boolean(active?.closest?.('[role=menubar],[role=menu],[role=toolbar]')||active?.tagName==='BUTTON'),
    tag:active?.tagName||null,
    role:active?.getAttribute?.('role')||null,
    ad:active?.getAttribute?.('aria-activedescendant')||null,
    btns,
  };
}

async function focusCanvasPage(draft,number,signal){
  const initialState=await run(draft,focusDiagnostic).catch(()=>null);
  if(initialState?.editing){
    await key(draft,'Escape');
  }
  if(initialState?.inChrome){
    await run(draft,()=>document.activeElement?.blur?.()).catch(()=>{});
  }
  if(!await run(draft,proofPage,number,'mount'))await gotoPage(draft,number,signal,true);
  let nextClick=0,attempt=0,clicked=false,lastPos=null,stable=0,lastState=initialState;
  try{
    await wait(async()=>{
      // A freshly added page can report accessibility focus while Canva still pastes into
      // the previous page and runs a smooth-scroll animation. Wait for the target canvas
      // position to settle, click it, and verify both accessibility focus and page counter.
      if((clicked || (number===1 && stable>=2))&&await run(draft,focusedCanvasPage,number))return true;
      lastState=await run(draft,focusDiagnostic).catch(()=>lastState);
      if(lastState?.editing){
        await key(draft,'Escape');
        nextClick=Date.now()+250;
        return false;
      }
      const pos=await run(draft,canvasPageViewport,number);
      if(pos?.inView&&lastPos&&Math.abs(pos.top-lastPos.top)<=2&&Math.abs(pos.left-lastPos.left)<=2){
        stable++;
      }else{
        stable=0;
        if(!pos?.inView)await run(draft,proofPage,number,'mount');
      }
      lastPos=pos;
      if(stable<2||Date.now()<nextClick)return false;
      if(number===1&&await run(draft,focusedCanvasPage,number))return true;
      if(lastState?.inChrome){
        await run(draft,()=>document.activeElement?.blur?.()).catch(()=>{});
      }
      // If repeated canvas clicks still left focus outside the page, tap the page thumbnail
      // (if present) or focus Canva's application input directly BEFORE computing canvas points
      // so the click coordinates never go stale across a scroll/animation.
      if(attempt>0&&attempt%3===0){
        await run(draft,n=>{
          const thumb=document.querySelector(`[data-surface="page-navigator"] [data-role="timeline-scene"][aria-label="第 ${n} 页"]`);
          if(thumb){thumb.click();return;}
          document.querySelector('input[role="application"]')?.focus?.();
        },number).catch(()=>{});
        await delay(120,undefined,{signal});
        if(await run(draft,focusedCanvasPage,number))return true;
      }
      const points=await run(draft,canvasFocusPoints,number);
      if(!points.length){
        // Only press Escape when an actual overlay is obstructing the canvas points.
        if(!lastState?.isCanvasInput)await key(draft,'Escape');
        nextClick=Date.now()+250;
        return false;
      }
      try {
        await mouse(draft,points[attempt++%points.length],number);
      } catch (error) {
        if (/选取位置不在当前画布内/.test(error?.message||'')) {
          stable=0;
          nextClick=Date.now()+250;
          return false;
        }
        throw error;
      }
      clicked=true;
      nextClick=Date.now()+280;
      return false;
    },`Canva 尚未聚焦第 ${number} 页画布`,signal,20000);
  }catch(error){
    if(error.message===`Canva 尚未聚焦第 ${number} 页画布`&&lastState){
      const detail=`active=${lastState.tag||'none'}${lastState.role?`[${lastState.role}]`:''}, ad=${lastState.ad||'null'}, pages=${lastState.btns?.join(',')||'none'}`;
      throw Error(`${error.message}（${detail}）`,{cause:error});
    }
    throw error;
  }
}
async function placeProofPage(draft,number,artwork,item,font,design,signal,prevMatch=null) {
  const kind=number%2?1:2;
  const page=await wait(()=>run(draft,proofPage,number,false),`找不到样品第 ${number} 页`,signal);
  await focusCanvasPage(draft,number,signal);
  let previous;
  if(page.layerCount){
    const count=page.texts.length;
    if((!prevMatch||page.texts.every(t=>matchesText(t.value,item.text)))&&page.texts.length&&
      page.texts.every(t=>matchesText(t.value,page.texts[0].value)&&t.family===page.texts[0].family)){
      prevMatch={text:page.texts[0].value,family:page.texts[0].family,design:page.icons[0]||null};
    }
    const prevItem=prevMatch?{...item,text:prevMatch.text}:item;
    const prevFont=prevMatch?{...font,family:prevMatch.family}:font;
    const prevDesign=prevMatch?{...design,name:prevMatch.design}:design;
    const partialIcon=kind===2&&count===0&&page.layerCount===1&&page.images===1&&design.cutout;
    const perGroup=kind===1?item.pieces:1,copies=count/perGroup;
    const knownCounts=kind===1?[item.photoCount,item.legacyPhotoCount]:[0];
    const knownGroups=Number.isInteger(copies)&&copies>=1&&knownCounts.some(n=>matchesProof(page,kind,{...prevItem,photoCount:n*copies},prevFont,prevDesign,count,false));
    if(!partialIcon&&!knownGroups)throw Error(`订单设计第 ${number} 页已有其他内容，请检查后再调整`);
    await key(draft,'a',true);
    const selected=await run(draft,copySelection);
    const group=selected.A?.[0];
    const icon=design.clip.A[0];
    const sameDesign=!prevMatch||prevMatch.design===design.name;
    const iconAsset=icon.a?.B?.A?.A;
    const ratios=[icon.D/icon.C,...artwork.A[0].c.filter(e=>e.a?.B?.A?.A===iconAsset).map(e=>e.D/e.C)];
    // Canva may assign a new media id when it saves graphics pasted into another design.
    const matchesGroup=g=>{
      if(g?.['A?']!=='H'||!Array.isArray(g.c))return false;
      const lengths=kind===1?[artwork.A[0].c.length,item.legacyChildCount]:[2];
      const media=g.c.filter(e=>e['A?']==='I'&&e.a?.B?.A?.A);
      const icons=media.filter(e=>!sameDesign||e.a.B.A.A===iconAsset||ratios.some(ratio=>Math.abs(e.D/e.C-ratio)<.01));
      const iconOk=sameDesign?icons.length===perGroup&&new Set(icons.map(e=>e.a.B.A.A)).size===1:icons.length>=perGroup;
      if(copies>1&&kind===1){
        const expectedMedia=artwork.A[0].c.filter(e=>e['A?']==='I'&&e.a?.B?.A?.A!==icon.a?.B?.A?.A).map(e=>e.a?.B?.A?.A).sort();
        const actualMedia=media.filter(e=>!icons.includes(e)).map(e=>e.a.B.A.A).sort();
        if(!sameDesign||JSON.stringify(actualMedia)!==JSON.stringify(expectedMedia))return false;
      }
      // Canva can render automatic wraps inside a single native paragraph. The
      // old page is replaceable when both readings agree with its text and font.
      return lengths.includes(g.c.length)&&iconOk&&g.c.filter(e=>e['A?']==='K'&&
        nativeFontFamily(e)===prevFont.family&&matchesText(e.a?.C?.A?.join('').trimEnd(),prevItem.text)).length===perGroup;
    };
    const orphan=partialIcon&&group?.['A?']==='I'&&Math.abs(group.D/group.C-icon.D/icon.C)<.001&&await run(draft,async(n,png)=>{
      let box=document.querySelector(`[id^=accessibility_dom][aria-label="第${n}页"]`),canvas;
      while(box&&!(canvas=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
      const source=canvas?.querySelector('img');if(!source)return false;
      const sample=async url=>{const im=new Image();im.crossOrigin='anonymous';im.src=url;await im.decode();const c=document.createElement('canvas');c.width=c.height=40;const ctx=c.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,40,40);ctx.drawImage(im,0,0,40,40);return ctx.getImageData(0,0,40,40).data;};
      const [a,b]=await Promise.all([sample(source.currentSrc||source.src),sample('data:image/png;base64,'+png)]);
      let diff=0,ink=0;for(let i=0;i<a.length;i+=4){if(a[i]<210||b[i]<210){ink++;diff+=Math.abs(a[i]-b[i]);}}
      return ink>20&&diff/ink<18;
    },number,design.cutout.png);
    const flat=copies===1&&Array.isArray(selected.A)&&selected.A.every(e=>e['A?']!=='H')&&matchesGroup({'A?':'H',c:selected.A});
    const nonIconPhotos=artwork.A[0].c.filter(e=>e['A?']==='I'&&e!==icon&&e.a?.B?.A?.A!==icon.a?.B?.A?.A);
    const samePhotos=nonIconPhotos.every(photo=>selected.A?.some(e=>e.a?.B?.A?.A===photo.a?.B?.A?.A));
    if(!(orphan&&selected.A?.length===1)&&!(selected.A?.length===copies&&selected.A.every(matchesGroup))&&!(flat&&samePhotos))throw Error(`第 ${number} 页无法核实原样品图层（组 ${selected.A?.length}，刻字 ${count}）`);
    previous=selected;
    signal.throwIfAborted();
    markDirty(draft);
    await deleteOrderSelection(draft,number);
  }
  try {
    if(previous){
      await wait(async()=>(await run(draft,proofPage,number))?.layerCount===0,'原样品图层未更新',signal);
      // Removing the last group can reset the active page.
      await focusCanvasPage(draft,number,signal);
    }
    markDirty(draft);
    await writeOrder(draft,pasteProofSelection,number,artwork);
    let lastPage=null,pastedAt=Date.now(),pasteRetries=0;
    try{
      await wait(async()=>{
        lastPage=await run(draft,proofPage,number);
        if(matchesProof(lastPage,kind,item,font,design))return true;
        // Canva occasionally ignores a synthetic paste right after clearing a page.
        if((lastPage?.layerCount??0)===0&&pasteRetries<2&&Date.now()-pastedAt>=2500){
          pasteRetries++;
          await focusCanvasPage(draft,number,signal);
          await writeOrder(draft,pasteProofSelection,number,artwork);
          pastedAt=Date.now();
        }
        return false;
      },`第 ${number} 页的文字、图案或产品图层未匹配`,signal,20000);
    }catch(error){
      if(error.message===`第 ${number} 页的文字、图案或产品图层未匹配`){
        throw Error(`${error.message}（${describeProofMismatch(lastPage,kind,item,font,design)}）`,{cause:error});
      }
      throw error;
    }
  }catch(error){
    if(previous&&!signal.aborted&&(await run(draft,proofPage,number))?.layerCount===0){
      await focusCanvasPage(draft,number,signal);
      await writeOrder(draft,pasteProofSelection,number,previous);
    }
    throw error;
  }
  await key(draft,'Escape');
}

async function pasteCutout(draft,data,signal,number) {
  const page=await wait(()=>run(draft,proofPage,number,false),`找不到样品第 ${number} 页`,signal);
  await focusCanvasPage(draft,number,signal);
  markDirty(draft);
  await writeOrder(draft,`(number,encoded)=>{
    if(!(${focusedCanvasPage})(number))throw Error('Canva 粘贴前未能核实当前订单页');
    const png=new File([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],'BBQ-1.png',{type:'image/png'});
    const data=new DataTransfer();data.items.add(png);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  }`,number,data);
  await wait(async()=>(await run(draft,proofPage,number))?.images===page.images+1,'Canva 透明图案尚未加载',signal,20000);
  if(!page.layerCount)await key(draft,'a',true);
  const inserted=await run(draft,copySelection);
  const id=inserted.A?.length===1&&inserted.A[0]['A?']==='I'&&inserted.A[0]._;
  if(!id)throw Error('无法核实已粘贴的透明图案');
  try{
    await waitForSaved(draft,signal);
    const clip=await run(draft,copySelection);
    if(clip.A?.length!==1||clip.A[0]._!==id||!clip.A[0].a?.B?.A?.A)throw Error('无法核实已保存的透明素材');
    return clip;
  }finally{
    const selected=await run(draft,copySelection);
    if(selected.A?.length!==1||selected.A[0]._!==id)throw Error('透明图案的选区已改变，请在设计中检查');
    await deleteOrderSelection(draft,number);
    await wait(async()=>(await run(draft,proofPage,number))?.layerCount===page.layerCount,'Canva 透明图案尚未就绪',signal);
  }
}
const orderSearchUrl=id=>`https://${host}/projects/search?query=${encodeURIComponent(id)}`;
const orderSearchTimeout = 30000;
const orderSearchTimeoutMessage = 'Canva 订单号搜索超时，请确认 Canva 搜索页已加载后重试';

function readOrderSearchPage(){
  const main=document.querySelector('main');
  return {
    path:location.pathname,
    query:new URL(location.href).searchParams.get('query'),
    busy:!!main?.matches('[aria-busy="true"]')||!!main?.querySelector('[aria-busy="true"], [role="progressbar"]'),
    text:main?.innerText||'',
    cards:[...main?.querySelectorAll('a[href*="/design/"]')||[]].map(a=>({
      title:(a.getAttribute('aria-label')||a.innerText).trim(),
      url:a.href,
    })),
    networkError:!!document.querySelector('#main-frame-error, .neterror'),
  };
}

export function orderSearchResult(page,orderId){
  if(!page)return null;
  if(/^\/login(?:\/|$)/.test(page.path))throw Error('Canva 未登录，请在专用浏览器登录后重试');
  if(page.networkError)throw Error('Canva 搜索页加载失败，请检查网络后重试');
  if(page.path!=='/projects/search'||page.query!==orderId||page.busy)return null;
  if(/错误：\s*404|error:\s*404|出了点问题|something went wrong|加载失败|couldn.t load/i.test(page.text))throw Error('Canva 搜索页加载失败，请检查网络后重试');
  const cards=page.cards.filter(({title,url})=>title&&!/\/design\/new(?:[/?#]|$)/.test(url)&&!/^(?:创建新|create a new)/i.test(title));
  if(cards.length)return cards;
  if(/未找到任何|没有找到|找不到任何|无搜索结果|暂无结果|没有匹配|未找到相关|0\s*个结果|no (?:matching )?results|(?:couldn|didn)[’']t find|nothing found/i.test(page.text))return [];
  return null;
}

export function chooseOrderDesign(cards,orderId,indexed){
  const exact=cards.filter(card=>card.title===orderId);
  const designs=new Map();
  for(const card of exact){
    const key=pageKey(card.url);
    if(!key?.startsWith('canva:edit:'))throw Error(`Canva 有名为 ${orderId} 的设计，无法核实设计链接`);
    designs.set(key,card.url);
  }
  if(designs.size>1)throw Error(`Canva 找到 ${designs.size} 个名为 ${orderId} 的设计，请核对要使用的设计，将其他设计改名后重试`);
  if(designs.size===1)return designs.values().next().value;
  // The editor verifies the title again, including newly saved designs missing from search.
  if(!indexed)return null;
  if(!/^[\w-]+$/.test(indexed))throw Error('已记录的订单设计编号无效');
  return `https://${host}/design/${indexed}/edit`;
}

export function recentOrderDesigns(page){
  if(!page||!/^\/(?:(?:your-)?projects\/?)?$/.test(page.path)||page.busy)return null;
  const cards=page.cards.filter(card=>card.title&&pageKey(card.url)?.startsWith('canva:edit:'));
  if(cards.length&&(page.path!=='/'||/继续设计|最近设计|最近编辑|continue designing|recent designs/i.test(page.text)))return cards;
  return /尚无设计|没有任何设计|no designs yet/i.test(page.text)?[]:null;
}

async function findOrderDesign(orderId,signal,role,onProgress){
  const tab=await canvaPage(orderSearchUrl(orderId),signal,role);
  let found, searchTimedOut=false;
  try{
    found=await backgroundEditor(tab,async()=>{
      let confirmedEmpty=false;
      const read=async()=>orderSearchResult(await run(tab,readOrderSearchPage),orderId);
      const initial=await wait(async()=>{
        const result=await read();
        const empty=result?.length===0;
        const ready=result?.length||(empty&&confirmedEmpty);
        confirmedEmpty=empty;
        return ready&&result;
      },orderSearchTimeoutMessage,signal,orderSearchTimeout-2000);
      // Longer result lists can lazy-load. Repeated links to the same design count once.
      const collected=new Map(initial.map(card=>[card.url,card]));
      if(initial.length>=12){
        for(let i=0;i<10;i++){
          await run(tab,()=>[...document.querySelectorAll('main a[href*="/design/"]')].at(-1)?.scrollIntoView({block:'end',behavior:'instant'}));
          const more=await wait(async()=>{
            const rows=await read();
            return rows?.some(card=>!collected.has(card.url))&&rows;
          },'项目列表末尾',signal,1500).catch(error=>{if(error.message!=='项目列表末尾')throw error;return null;});
          if(!more)break;
          for(const card of more)collected.set(card.url,card);
        }
      }
      return chooseOrderDesign([...collected.values()],orderId);
    },orderSearchTimeout);
  }catch(error){
    signal?.throwIfAborted();
    if(error.code==='CDP_TIMEOUT'||error.message===orderSearchTimeoutMessage){
      searchTimedOut=true;
    }else{
      throw error;
    }
  }
  if(found)return found;
  const indexed=orderDesignIndex.get(orderId);
  if(indexed){
    if(searchTimedOut)onProgress?.(`Canva 搜索超时，改用已记录的订单设计 ${orderId}。`);
    return chooseOrderDesign([],orderId,indexed);
  }

  // Canva's search index can lag behind the recently edited designs on the home page.
  onProgress?.(searchTimedOut ? `Canva 搜索超时，正在核对最近设计 ${orderId}。` : `Canva 搜索未返回 ${orderId}，正在核对最近设计。`);
  const home=await canvaPage(`https://${host}/`,signal,role);
  const recentTimeoutMessage='Canva 最近设计加载超时，暂时无法确认是否已有订单设计，请重试';
  try{
    const recent=await backgroundEditor(home,()=>wait(async()=>recentOrderDesigns(await run(home,readOrderSearchPage)),recentTimeoutMessage,signal,10000),12000);
    const matchedRecent=chooseOrderDesign(recent,orderId);
    if(matchedRecent)return matchedRecent;
    if(searchTimedOut)throw Error(orderSearchTimeoutMessage);
    return null;
  }catch(error){
    if(error.code==='CDP_TIMEOUT')throw Error(searchTimedOut?orderSearchTimeoutMessage:recentTimeoutMessage,{cause:error});
    throw error;
  }
}

async function ensurePrintPage(draft,n,signal){
  if(await run(draft,proofPage,n,'mount'))return;
  const count=await wait(()=>run(draft,editorPageCount),`无法核实订单设计的第 ${Math.max(1,n-1)} 页`,signal,3500);
  if(count>=n){await gotoPage(draft,n,signal);return;}
  if(count!==n-1)throw Error(`订单设计已读到 ${count} 页，需要第 ${n} 页`);
  markDirty(draft);
  await writeOrder(draft,()=>{
    const btn=[...document.querySelectorAll('button')].findLast(b=>/^(添加页面|Add page)$/i.test(b.innerText.trim()));
    if(!btn)throw Error('找不到画布下方的添加页面按钮');btn.click();
  });
  // Canva can update the page counter before mounting the new page. Scroll to
  // the existing page in that case. Never click Add again on a delayed mount.
  await wait(async()=>await run(draft,proofPage,n,'mount') || await run(draft,editorPageCount)>=n,
    `Canva 未添加第 ${n} 页`,signal,8000);
  await gotoPage(draft,n,signal,true);
}

const orderScheduler=createCanvaScheduler();
function scheduleCanvaOrder(orderId,signal,work,options){
  return orderScheduler(orderId,signal,slot=>{
    const roles=[`shopSearch:${slot}`,`shopProduction:${slot}`];
    if(!slot)roles.push('reference','production');
    return tabCleanup.using(roles,()=>work(slot));
  },options);
}
export function createCanvaProof(confirmed,item,orderId,signal,adjustment,prior,_itemCount,index,cache,texts,prepareNextOrder,onProgress,reviewVisual) {
  return scheduleCanvaOrder(orderId,signal,async slot=>{
    const make=()=>makeCanvaProof(confirmed,item,orderId,signal,adjustment,prior,index,cache,texts,prepareNextOrder,onProgress,reviewVisual,slot);
    try { return await make(); }
    catch(error){
      signal?.throwIfAborted();
      if(error.code==='CANVA_CREATION_UNCERTAIN'||error.canvaReadRetried||!disconnectedCanvaTab(error))throw error;
      return make();
    }
  });
}

async function makeCanvaProof(confirmed,item,orderId,parentSignal,adjustment,prior,index=0,cache=new Map(),texts=[item.text],prepareNextOrder,onProgress,reviewVisual,slot) {
  // Stop the sibling operation too if search and read-only materials are
  // loading in parallel. Keep the caller's other orders independent.
  const stop=new AbortController();
  const signal=parentSignal?AbortSignal.any([parentSignal,stop.signal]):stop.signal;
  const stopOnChallenge=error=>{
    if(isCanvaVerificationError(error))stop.abort(canvaVerificationError());
    throw error;
  };
  const firstPage=index*2+1;
  const template=confirmed.template;
  if(!/^\d{5,30}$/.test(orderId))throw Error('无法核实订单设计名称');
  if(prior && (prior.designName!==orderId||!/^\/design\/[\w-]+\/(?:[\w-]+\/)?edit\/?$/.test(prior.designPath)))throw Error('无法核实原订单设计地址');
  const templateKey=pageKey(confirmed.templateUrl);
  const requireOrderKey=url=>{
    const key=pageKey(url);
    if(!key?.startsWith('canva:edit:')||key===templateKey||Object.values(reviewedProducts).some(source=>key===`canva:edit:${source.designId}`)){
      throw Error('Canva 素材库和源设计只允许读取和复制，无法将该设计用作订单画布');
    }
    return key;
  };
  const priorUrl=prior?`https://${host}${prior.designPath}`:null;
  if(priorUrl)requireOrderKey(priorUrl);
  const effectivePieces=confirmed.parts||item.pieces;
  if(effectivePieces!==item.pieces)item={...item,pieces:effectivePieces};
  const materialKey=proofMaterialKey(confirmed,item);
  let materials=cache.get(materialKey);
  const missingTexts=materials?texts.filter(text=>!materials.font.metricsByText.has(text)):texts;
  const started=performance.now();
  const trace=step=>traceProof('%s %s %dms',orderId,step,Math.round(performance.now()-started));
  const searchRole=confirmed.projectShop||slot?`shopSearch:${slot}`:'reference';
  const productionRole=confirmed.projectShop||slot?`shopProduction:${slot}`:'production';
  if(!priorUrl)onProgress?.(`正在 Canva 搜索名为 ${orderId} 的设计。`);
  // A shop source has its own read-only tab. An existing order can load in
  // parallel, but creation and all writes must wait for verified materials.
  const lookup=priorUrl||findOrderDesign(orderId,signal,searchRole,onProgress);
  const reviewed=confirmed.projectShop?null:confirmed.cutterRows?productMapping(item):reviewedProducts[item.listingId];
  const loadMaterials=async()=>{
    if(!confirmed.projectShop){
      // Legacy templates reuse the search tab.
      await lookup;
      if(!materials||missingTexts.length){
        const previous=materials;
        materials=await withCanvaTemplate(template,signal,confirmed.templateUrl,source=>readExample(source,item,signal,confirmed,previous?missingTexts:texts,previous));
        cache.set(materialKey,materials);
      }
      return;
    }
    if(!materials||missingTexts.length){
      materials=await withShopCanvaTemplate(confirmed,item,signal,async(source,total)=>{
        const located=await locateShopCanvaExample(source,confirmed,item,total,signal);
        return readExample(source,item,signal,located,texts);
      });
    }
    const {font,design}=materials;
    if(confirmed.fontSelection?.family && confirmed.fontSelection.family!==font.family)throw Error('编号对应的字体族已变化，请核对字体表');
    if(confirmed.designAsset)verifyChartGraphic(design.clip,confirmed.designAsset);
    if((confirmed.font && confirmed.font!==font.name) || (confirmed.design && confirmed.design!==design.name)) {
      throw Error('Canva 选项已变化，请重新核对这件商品的字体和图案');
    }
    cache.set(materialKey,materials);
    trace('verified shop source');
  };
  const materialReady=loadMaterials().catch(stopOnChallenge);
  let existing;
  const openOrder=async()=>{
    existing=await lookup;
    signal.throwIfAborted();
    trace('search');
    let reportedNew=false;
    if(existing){
      const key=requireOrderKey(existing);
      const tab=await canvaPage(existing,signal,productionRole);
      // A remembered design may have been deleted in Canva. Its link then shows 404.
      const state=await backgroundEditor(tab,()=>wait(()=>run(tab,()=>{
        if(document.querySelector('[id^=accessibility_dom]'))return 'ok';
        if(document.querySelector('#main-frame-error,.neterror'))throw Error('Canva 订单设计加载失败，请检查网络后重试');
        const text=document.body?.innerText||'';
        return /错误：\s*404|error:\s*404|该链接无效|invalid link/i.test(text)?'gone':null;
      }),'Canva 订单设计未加载',signal,25000)).catch(error=>{
        // No writes have started. Never navigate away from a potentially unsaved
        // page, or reinterpret an unloaded document as a deleted order.
        if(isCanvaLoadError(error)&&productionRole.startsWith('shop')&&workTabs[productionRole]===tab.id&&!dirtyTabs.has(tab.id)){
          workTabs[productionRole]=null;
          excludedTabs.add(tab.id);
        }
        throw error;
      });
      if(state!=='gone')return {...tab,writeTarget:{key,name:orderId,sourceKey:templateKey}};
      // The stored index only offers get/set. Creating the new design overwrites this entry.
      reportedNew=true;
      existing=null;
    }
    if(confirmed.projectShop)await materialReady;
    signal.throwIfAborted();
    if(reportedNew)onProgress?.(`原 Canva 设计 ${orderId} 已删除，正在新建 20 × 20 cm 画布。`);
    const pending=pendingOrderDesigns.get(orderId);
    if(!pending&&!reportedNew)onProgress?.(`没有名为 ${orderId} 的 Canva 设计，正在新建 20 × 20 cm 画布。`);
    const opened=pending?await canvaPage(pending,signal,productionRole):await newPrintDesign(signal,productionRole);
    const key=requireOrderKey(pending||opened.url);
    const tab={...opened,writeTarget:{key,name:orderId,sourceKey:templateKey}};
    pendingOrderDesigns.set(orderId,tab.url);
    await backgroundEditor(tab,async()=>{
      await wait(()=>run(tab,()=>!!document.querySelector('[id^=accessibility_dom][aria-label]')&&/20\s*×\s*20\s*(?:厘米|cm)/i.test(document.title)),'Canva 的 20 × 20 厘米画布未就绪',signal,25000);
      if(requireOrderKey(await run(tab,()=>location.href))!==key)throw Error('Canva 订单标签已切换，请重试');
      await checkPrintCanvas(tab,signal);
      await nameDesign(tab,orderId,signal);
      // Search indexing can lag behind creation. Remember this title's design ID.
      orderDesignIndex.set(orderId,key.split(':')[2]);
      pendingOrderDesigns.delete(orderId);
      onProgress?.(`已新建 20 × 20 cm 的 Canva 设计 ${orderId}，正在制作两页预览并核对。`);
    });
    return tab;
  };
  const results=await Promise.allSettled([materialReady,openOrder().catch(stopOnChallenge)]);
  signal.throwIfAborted();
  for(const r of results)if(r.status==='rejected')throw r.reason;
  const draft=results[1].value;
  trace('materials and order tab');
  const {example,font,design}=structuredClone(materials);
  font.metrics=font.metricsByText?.get(item.text);
  if(!font.metrics)throw Error('缺少商品刻字的字体度量');
  if((confirmed.font && font.name!==confirmed.font)||(confirmed.design && design.name!==confirmed.design))throw Error('Canva 选项已变化，请重新核对这件商品的字体和图案');
  // Templates may use multiple photos of each piece, including detail views of the handles.
  const sourceElements=example.clip.A.flatMap(e=>e['A?']==='H'?e.c:[e]);
  const legacyLayout=reviewedLayouts[item.listingId];
  item={...item,photoCount:example.layout.photoCount,shapeCount:sourceElements.filter(e=>e['A?']==='J').length,
    legacyPhotoCount:legacyLayout?.photos??example.layout.photoCount,legacyChildCount:sourceElements.length};
  // The next order reads these search results only after its reference tab has reached its own query.
  const warmReference=prepareNextOrder?.().then(id=>canvaPage(orderSearchUrl(id),signal,searchRole)).catch(error=>{
    if(isCanvaVerificationError(error))stop.abort(canvaVerificationError());
  });
  const result=await backgroundEditor(draft,async()=>{
    await wait(()=>run(draft,()=>!!document.querySelector('[id^=accessibility_dom][aria-label]')),'Canva 订单画布未就绪',signal,15000);
    if(existing)await checkPrintCanvas(draft,signal);
    const expectedKey=draft.writeTarget.key;
    await wait(async()=>{
      const identity=await run(draft,()=>({url:location.href,title:document.querySelector('input[aria-label="设计名称"],input[aria-label="Design name"]')?.value||
        document.title.match(/^(\d{5,30})\s*[-–]\s*20\s*×\s*20\s*(?:厘米|cm)/i)?.[1]}));
      if(requireOrderKey(identity.url)!==expectedKey)throw Error('Canva 订单标签已切换，请重试');
      return identity.title===orderId;
    },'未能核实订单设计标题，已保留画布',signal,4000);
    if(existing)onProgress?.(`已核实 Canva 订单设计 ${orderId}，正在按店铺样例制作并回读两页。`);
    const expectedInk=reviewed?.design===design.name?reviewed.cutoutInk:null;
    await ensurePrintPage(draft,firstPage,signal);
    const catalogIcon=design.clip.A[0];
    if(design.cutout){
      let existingIcon;
      if(existing&&await matchesImageInk(draft,firstPage,expectedInk,item.pieces)){
        await focusCanvasPage(draft,firstPage,signal);await key(draft,'a',true);
        const group=await run(draft,copySelection);await key(draft,'Escape');
        const png=Buffer.from(design.cutout.png,'base64'),ratio=png.readUInt32BE(16)/png.readUInt32BE(20);
        const icons=group.A?.[0]?.c?.filter(e=>e['A?']==='I'&&e.a?.B?.A?.A&&Math.abs(e.D/e.C-ratio)<.001)||[];
        if(icons.length===item.pieces&&new Set(icons.map(e=>e.a.B.A.A)).size===1)existingIcon={...group,A:[icons[0]]};
      }
      design.clip=existingIcon||await pasteCutout(draft,design.cutout.png,signal,firstPage);
    }
    const prevMatch=prior?.family?{text:prior.text,family:prior.family,design:prior.design}:null;
    const pageAdjustments=[adjustment?.engravingOnly&&!adjustment?.printAdjustment?undefined:adjustment,
      adjustment?.printAdjustment??(adjustment?.effectOnly?undefined:adjustment)];
    const iconAsset=design.clip.A[0].a.B.A.A;
    let verifiedInk=expectedInk;
    let steps=0;
    async function layoutAndExport(aesthetic) {
      const plans=['effect','engraving'].map((kind,i)=>copyShopArtwork(example.clip,font.clip,design.clip,item.text,item.pieces,
        font.metrics,{...pageAdjustments[i],aesthetic},kind,catalogIcon,example.typography,design.ink));
      const expected=plans.map(({clip,productLinks,markPairs},i)=>shopArtworkLayout(clip,productLinks,i===1,markPairs));
      const actual=[];
      const placedPages=new Set();
      const iconRatio=catalogIcon?.D>0&&catalogIcon?.C>0?catalogIcon.D/catalogIcon.C:null;
      const place=async(i,previous)=>{
        await placeProofPage(draft,firstPage+i,plans[i].clip,item,font,design,signal,previous);
        await waitForArtworkSave(draft,signal);
        placedPages.add(firstPage+i);
      };
      const inspect=async i=>{
        const n=firstPage+i;
        actual[i]=await readOrderPageLayout(draft,n,signal,plans[i],i===1);
        let page=await run(draft,proofPage,n);
        if(page?.texts?.length&&!page.texts.every(text=>text.fontLoaded)){
          await run(draft,async(families,text)=>{
            await Promise.allSettled(families.map(family=>document.fonts.load(`100px ${family}`,text)));
            await document.fonts.ready;
          },[...new Set(page.texts.map(text=>text.family).filter(Boolean))],item.text).catch(()=>{});
          await wait(async()=>{
            page=await run(draft,proofPage,n);
            return !page?.texts?.length||page.texts.every(text=>text.fontLoaded);
          },'字体加载超时',signal,4000).catch(()=>{});
        }
        const issues=renderedInscriptionDifferences(expected[i][0].pairs,page?.texts);
        if(!matchesProof(page,i+1,item,font,design)||!page.texts.every(text=>text.fontLoaded))issues.push(`渲染字体或定制内容与订单不符，应为 ${font.name}`);
        let nativeIssues=shopArtworkDifferences(expected[i],actual[i]);
        if(nativeIssues.length&&!shopArtworkDifferences(expected[i],actual[i],iconAsset).length){
          // Saved graphics may return as unnamed images with a different media ID.
          // If we just cleared and pasted this exact plan onto page n in this run and every
          // geometry/text/font/count check passed, accept Canva's reassigned media ID directly.
          const count=i===0?item.pieces:1;
          const named=page?.icons.length===count&&page.icons.every(name=>name===design.name);
          if(named||placedPages.has(n)){
            nativeIssues=[];
          }else{
            if(!verifiedInk){
              await gotoPage(draft,firstPage,signal);
              const samples=await wait(async()=>{
                const next=await run(draft,chartImageInks,firstPage,design.name,iconRatio);
                return next?.length?next:null;
              },'第 1 页图案尚未加载',signal,4000).catch(error=>{traceProof('verifiedInk failed: %s',error.message);return [];});
              [verifiedInk]=samples;
              await gotoPage(draft,n,signal);
            }
            const inkOk=await matchesImageInk(draft,n,verifiedInk,count,signal).catch(error=>{traceProof('matchesImageInk error: %s',error.message);return false;});
            traceProof('page %d icon fallback named=%s hasRef=%s inkOk=%s',n,named,Boolean(verifiedInk),inkOk);
            if(inkOk)nativeIssues=[];
          }
        }
        return [...issues,...nativeIssues];
      };
      for(const i of [0,1]){
        const n=firstPage+i;
        await ensurePrintPage(draft,n,signal);
        const current=await run(draft,proofPage,n,true);
        if(!matchesProof(current,i+1,item,font,design)||(await inspect(i)).length)await place(i,prevMatch);
      }
      for(let attempt=0;;attempt++){
        const rejected=[];
        for(const i of [0,1]){
          const issues=await inspect(i);
          if(issues.length)rejected.push({i,issues:`第 ${firstPage+i} 页 ${issues.join('、')}`});
        }
        if(!rejected.length)return {captures:await capturePreviewPair(draft,firstPage,item,signal),expected,actual};
        const difference=rejected.map(entry=>entry.issues).join('；');
        if(attempt)throw Error(`出图与《${template}》第 ${example.page} 页样例布局不一致，已停止交付。${difference}`);
        onProgress?.(`Canva 布局复核发现差异，正在按样例重新应用数值。${difference}`);
        for(const {i} of rejected)await place(i);
        steps++;
      }
    }
    const initial=await layoutAndExport();
    const {proof,visual}=reviewVisual?await reviewCanvaPreviewPair(initial,reviewVisual,layoutAndExport,signal,{
      onProgress,recoverable:error=>!disconnectedCanvaTab(error),
    }):{proof:initial};
    const {captures:[dataUrl,engravingUrl],expected,actual}=proof;
    await waitForArtworkSave(draft,signal);
    const liveUrl=await writeOrder(draft,()=>location.href);
    const savedId=expectedKey.split(':')[2];
    if(orderDesignIndex.get(orderId)!==savedId)orderDesignIndex.set(orderId,savedId);
    trace('saved and verified');
    return {text:item.text,engravingUrl,tabId:draft.id,designPath:new URL(liveUrl).pathname,template,designName:orderId,examplePage:example.page,
      ...(confirmed.projectShop&&{projectShop:confirmed.projectShop}),
      parts:item.pieces,font:font.name,family:font.family,design:design.name,designAsset:catalogIcon.a?.B?.A?.A,engravingHash:createHash('sha256').update(engravingUrl).digest('hex'),
      previewHash:createHash('sha256').update(dataUrl).digest('hex'),dataUrl,sampleLayout:{verified:true,version:shopArtworkLayoutVersion,expected,actual},
      placement:{ok:true,steps,warning:visual?.warning??engravingLayoutWarning(actual),...(visual&&{visual})}};
  },reviewVisual?240000:undefined).finally(async()=>{
    if(dirtyTabs.has(draft.id))preservedDrafts.set(draft.id,draft.url);
    await warmReference;
    stop.signal.throwIfAborted();
  });
  return result;
}

async function readOrderPageLayout(tab,number,signal,{productLinks,markPairs},engraving){
  await focusCanvasPage(tab,number,signal);
  await key(tab,'a',true);
  try{
    const clip=await run(tab,copySelection);
    return shopArtworkLayout(clip,productLinks,engraving,markPairs);
  }finally{await key(tab,'Escape');}
}


async function checkPrintCanvas(tab,signal){
  const openMenu=()=>{
    const file=[...document.querySelectorAll('button[role=menuitem]')].find(b=>/^(文件|File)$/i.test(b.innerText.trim()));
    if(!file)return false;
    file.click();return true;
  };
  const closeMenu=()=>{
    const file=[...document.querySelectorAll('button[role=menuitem]')].find(b=>/^(文件|File)$/i.test(b.innerText.trim()));
    const expanded=file?.getAttribute('aria-expanded')==='true';
    const sizeVisible=[...document.querySelectorAll('[role=menuitem] span')].some(s=>s.getClientRects().length&&!s.children.length&&/×/.test(s.innerText));
    if(expanded||sizeVisible)file?.click();
    return expanded||sizeVisible;
  };
  await wait(()=>run(tab,openMenu),'Canva 文件菜单未就绪，无法核实画布尺寸',signal,12000);
  try{
    const size=await wait(()=>run(tab,()=>{
      const fields=[...document.querySelectorAll('[role=menuitem] span')].filter(s=>s.getClientRects().length&&!s.children.length);
      return fields.map(s=>s.innerText.trim()).find(s=>/^\d+(?:[.,]\d+)?\s*(?:厘米|cm|像素|px|英寸|in|毫米|mm)?\s*×\s*\d+(?:[.,]\d+)?\s*(?:厘米|cm|像素|px|英寸|in|毫米|mm)$/i.test(s));
    }),'Canva 文件菜单没有显示可核实的画布尺寸',signal,8000);
    if(!/^20(?:[.,]0+)?\s*(?:厘米|cm)?\s*×\s*20(?:[.,]0+)?\s*(?:厘米|cm)$/i.test(size))throw Error(`Canva 订单画布为 ${size}，要求 20 × 20 cm，已停止制作`);
  }finally{
    await run(tab,closeMenu).catch(()=>{});
    await key(tab,'Escape').catch(()=>{});
    await wait(async()=>{
      const pts=await run(tab,canvasFocusPoints,1).catch(()=>[]);
      if(!pts.length)return false;
      await run(tab,()=>{
        if(document.activeElement?.closest?.('[role=menubar],[role=menu]')||document.activeElement?.tagName==='BUTTON'){
          document.activeElement.blur();
        }
      }).catch(()=>{});
      return true;
    },'Canva 文件菜单尚未关闭',signal,3000).catch(()=>{});
    await delay(150,undefined,{signal}).catch(()=>{});
  }
}

// Each step runs in the order editor. Only the final submit can start a download.
export function jpgPanel(action,page){
  const visible=e=>e?.getClientRects().length && getComputedStyle(e).visibility!=='hidden';
  const buttons=[...document.querySelectorAll('button')].filter(visible);
  const label=b=>(b.innerText||b.textContent||'').trim();
  const click=b=>{if(!b||b.disabled||b.ariaDisabled==='true')return false;b.click();return true;};
  const type=buttons.find(b=>b.role==='combobox'&&/^(文件类型|File type)$/i.test(b.ariaLabel));
  const form=type?.closest('form');
  if(action==='menuState'||action==='openShare'||action==='openDownload'){
    if(form)return action==='menuState'?'form':false;
    const menu=[...document.querySelectorAll('button,[role="button"],[role="menuitem"]')].filter(b=>
      visible(b)&&!b.disabled&&b.ariaDisabled!=='true'&&!b.form&&!b.closest?.('form')&&
      (b.type!=='submit'||b.getAttribute?.('type')===null));
    const match=(b,re)=>re.test((b.ariaLabel||'').trim())||re.test(label(b));
    const share=menu.find(b=>match(b,/^(分享|Share)$/i));
    const download=menu.find(b=>match(b,/^(下载|Download)$/i));
    if(action==='menuState')return download?'download':share?.ariaExpanded==='true'?'expanded':share?'share':'waiting';
    if(action==='openShare')return !download&&share?.ariaExpanded!=='true'&&click(share);
    return click(download);
  }
  if(!form)return false;
  const jpg=/^JPG\b/i.test(label(type));
  const jpgOption=()=>[...document.querySelectorAll('[role=option]')].filter(visible).find(el=>/^JPG\b/i.test((el.innerText||el.textContent||'').trim()));
  if(action==='type'){
    if(jpg||type.ariaExpanded==='true'||jpgOption())return true;
    click(type);
    return false;
  }
  if(action==='jpg'){
    if(jpg)return true;
    const opt=jpgOption();
    if(opt){
      click(opt);
      return /^JPG\b/i.test(label(type));
    }
    if(type.ariaExpanded!=='true')click(type);
    return false;
  }
  if(!jpg)return false;
  // Some panels offer physical units or a print-size preset. The normal JPG
  // panel only shows a pixel readout and scale. Leave both at Canva's values.
  const setting=action==='size';
  const centimetres=/^(?:cm|厘米|公分|centimet(?:er|re)s?)$/i;
  const target=/^20(?:[.,]0+)?\s*(?:cm|厘米)?\s*[×x]\s*20(?:[.,]0+)?\s*(?:cm|厘米)$/i;
  const name=e=>[e.ariaLabel,...Array.from(e.labels||[],l=>l.textContent)].filter(Boolean).join(' ').trim();
  const controls=[...form.querySelectorAll('select,[role=combobox]')].filter(e=>visible(e)&&e!==type);
  let centimetreUnit=false;
  for(const e of controls){
    const native=e.tagName==='SELECT';
    const options=native?[...e.options]:[...document.querySelectorAll('[role=option]')].filter(visible);
    const text=o=>(o.textContent||'').trim();
    const unit=/单位|\bunits?\b/i.test(name(e))||(native&&options.some(o=>centimetres.test(text(o))));
    const preset=native?options.some(o=>/\d\s*(?:cm|厘米|mm|毫米|英寸|in\b)/i.test(text(o))):/尺寸|\bsize\b/i.test(name(e));
    if(!unit&&!preset)continue;
    const wanted=unit?centimetres:target;
    const current=native?text(e.selectedOptions[0]):label(e);
    if(wanted.test(current)){
      if(unit)centimetreUnit=true;
      continue;
    }
    if(!setting)return false;
    if(!native&&e.ariaExpanded!=='true'){click(e);return false;}
    const option=options.find(o=>wanted.test(text(o)));
    if(!option)return false;
    if(native){e.value=option.value;e.dispatchEvent(new Event('change',{bubbles:true}));}
    else click(option);
    return false;
  }
  const fields=[...form.querySelectorAll('input')].filter(visible);
  const width=fields.find(e=>/^(?:宽度?|width)(?:$|\s|[（(])/i.test(name(e)));
  const height=fields.find(e=>/^(?:高度?|height)(?:$|\s|[（(])/i.test(name(e)));
  const inCm=e=>e&&/(?:\bcm\b|厘米)/i.test(name(e));
  if((width||height)&&(centimetreUnit||inCm(width)||inCm(height))){
    if(!width||!height||(!centimetreUnit&&!(inCm(width)&&inCm(height))))return false;
    for(const e of [width,height]){
      if(Number(e.value)===20)continue;
      if(!setting||e.disabled||e.readOnly)return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'20');
      e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));e.blur();return false;
    }
  }
  const physical=form.innerText.match(/\d+(?:[.,]\d+)?\s*(?:cm|厘米|mm|毫米|in|英寸)?\s*[×x]\s*\d+(?:[.,]\d+)?\s*(?:cm|厘米|mm|毫米|in\b|英寸)/i);
  if(physical&&!target.test(physical[0]))return false;
  if(centimetreUnit&&!physical&&!(width&&height))return false;
  if(setting)return true;
  const radios=[...form.querySelectorAll('button[role=radio]')];
  const allRadio=radios.find(b=>/^(?:全部|All(?:\s+pages)?)(?:\s|\(|$)/i.test(label(b)));
  const currentPageRadio=radios.find(b=>new RegExp(`^(?:本页|Current\\s+page)\\s*[（(]\\s*(?:第\\s*${page}\\s*页|Page\\s*${page})\\s*[)）]$`,'i').test(label(b)));
  const custom=radios.find(b=>/^(?:自定义|Custom)(?:\s|\(|$)/i.test(label(b)));
  const range=form.querySelector('input[aria-label="自定义页面范围"],input[aria-label="Custom page range"]');
  const matchesCurrentPage=currentPageRadio?.ariaChecked==='true';
  const compactCustomLabel=custom?label(custom).replace(/\s+/g,''):'';
  const matchesCollapsedCustom=custom?.ariaChecked==='true'&&!visible(range)&&
    new RegExp(`^(?:自定义|Custom)[（(]${page}[)）]$`,'i').test(compactCustomLabel);
  // Canva automatically converts a custom range equal to the active page into "Current page (Page N)"
  // and after downloading a custom page (e.g. Page 3) collapses the radio into "自定义 (3)" with
  // aria-checked="true" and unmounts the range input. Clicking an already-checked radio is a no-op,
  // so toggle via "全部" first to re-mount the range input when a different page is needed.
  if(action==='custom'){
    if(currentPageRadio){
      if(matchesCurrentPage)return true;
      click(currentPageRadio);
      return currentPageRadio.ariaChecked==='true';
    }
    if(matchesCollapsedCustom)return true;
    if(custom?.ariaChecked==='true'&&visible(range))return true;
    if(custom?.ariaChecked==='true'&&!visible(range)&&allRadio){
      click(allRadio);
      return false;
    }
    click(custom);
    const mountedRange=form.querySelector('input[aria-label="自定义页面范围"],input[aria-label="Custom page range"]');
    return custom?.ariaChecked==='true'&&visible(mountedRange);
  }
  const pageSelected=matchesCurrentPage||matchesCollapsedCustom||(custom?.ariaChecked==='true'&&visible(range));
  if(!pageSelected)return false;
  if(action==='range'){
    if(matchesCurrentPage||matchesCollapsedCustom)return true;
    if(range.value!==String(page)){
      range.focus({preventScroll:true});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(range,String(page));
      range.dispatchEvent(new Event('input',{bubbles:true}));
      range.dispatchEvent(new Event('change',{bubbles:true}));
      range.blur();
    }
    return true;
  }
  const submit=form.querySelector('button[type=submit]');
  const rangeOk=matchesCurrentPage||matchesCollapsedCustom||(visible(range)&&range.value===String(page));
  if(!rangeOk||!visible(submit)||submit.disabled||submit.ariaDisabled==='true'||!/^(下载|Download)$/i.test(label(submit)))return false;
  return action==='ready'||(action==='submit'&&click(submit));
}

export async function verifyExportPixels(encoded,layout,engraving){
  const mark=engraving?layout[0].markBounds:null;
  const frames=layout.map(({x,y,width,height,rotation})=>{
    const angle=(rotation||0)*Math.PI/180;
    return {cx:x+width/2,cy:y+height/2,cos:Math.cos(angle),sin:Math.sin(angle),width,height};
  });
  const image=await createImageBitmap(new Blob([Uint8Array.from(atob(encoded),c=>c.charCodeAt(0))],{type:'image/jpeg'}));
  try{
    const side=256,canvas=document.createElement('canvas');canvas.width=canvas.height=side;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0,side,side);
    const pixels=ctx.getImageData(0,0,side,side).data;
    const cornerPixels=[0,side-1,side*(side-1),side*side-1];
    if(cornerPixels.some(i=>Math.min(...pixels.subarray(i*4,i*4+3))!==255))throw Error('Canva 导出的 JPG 页面边角不是纯白底');
    let ink=0,outside=0,graphicInk=0;
    const bounded=mark&&[mark.x,mark.y,mark.width,mark.height].every(Number.isFinite);
    for(let y=0;y<side;y++)for(let x=0;x<side;x++){
      const j=4*(y*side+x);
      const channel=Math.min(pixels[j],pixels[j+1],pixels[j+2]);
      if(channel<255&&!frames.some(f=>{
        const dx=(x+.5)/side-f.cx,dy=(y+.5)/side-f.cy;
        return Math.abs(dx*f.cos+dy*f.sin)<=f.width/2+.02&&Math.abs(dy*f.cos-dx*f.sin)<=f.height/2+.02;
      }))throw Error('Canva 导出的 JPG 在图层范围外不是纯白底');
      if(channel>=215)continue;
      ink++;
      if(bounded){
        const right=mark.x+mark.width/2;
        if(Math.abs(y/side-mark.y)>mark.height/2+.04||Math.abs(x/side-mark.x)>mark.width/2+.04)outside++;
        if(x/side>=right-mark.iconWidth&&x/side<=right+.01&&Math.abs(y/side-mark.y)<=mark.height/2+.02)graphicInk++;
      }
    }
    if(ink<24)throw Error('Canva 导出的 JPG 为空白');
    if(bounded&&mark.iconWidth>0&&graphicInk<6)throw Error('Canva 导出的刻字稿缺少选定图案');
    if(bounded&&outside>40)throw Error('Canva 导出的刻字稿在图文范围外有额外内容');
  }finally{image.close();}
}

async function capturePreviewPair(draft,first,item,signal){
  signal.throwIfAborted();
  if(await run(draft,()=>[...document.querySelectorAll('button[aria-label]')].some(b=>/保存出错|无法保存|save error|unable to save/i.test(b.ariaLabel))))throw Error('Canva 显示保存出错，制作标签保留在当前设计');
  if(await run(draft,()=>[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].some(e=>e.getClientRects().length)||document.body.innerText.includes('我们无法保存你的设计')))throw Error('Canva 编辑器有提示遮挡画布，请先检查设计保存状态');
  const images=[];
  for(const i of [0,1]){
    const n=first+i,count=i===0?item.photoCount+item.pieces:1;
    const id=crypto.randomUUID();
    try{
      let page=await run(draft,proofPage,n,true);
      if(!page){await gotoPage(draft,n,signal);page=await run(draft,proofPage,n,true);}
      if(!page||page.images+page.icons.length!==count)throw Error(`第 ${n} 页产品和图案图层数量与样例不符`);
      if(!await run(draft,printPageReady,n,count,item.text)){
        await run(draft,proofPage,n,true);
        await wait(()=>run(draft,printPageReady,n,count,item.text),`第 ${n} 页的实物、图案或文字尚未绘制`,signal,8000);
      }
      if(!await run(draft,proofPage,n,false,id,0))throw Error(`无法读取第 ${n} 页画布`);
      const clip=await run(draft,async sheetId=>{
        const s=document.getElementById(sheetId);
        if(!s)throw Error('预览画布未就绪');
        await Promise.all([...s.querySelectorAll('img')].map(img=>img.decode().catch(()=>{})));
        await document.fonts.ready;
        const r=s.getBoundingClientRect();
        if(r.width<64||r.height<64||Math.abs(r.width-r.height)>1)throw Error('预览画布未就绪');
        return {x:r.x,y:r.y,width:r.width,height:r.height,scale:1};
      },id);
      const {data}=await captureSurface(draft,{format:'jpeg',quality:92,clip},{settle:true});
      images.push(`data:image/jpeg;base64,${data}`);
    }finally{
      await run(draft,sheetId=>document.getElementById(sheetId)?.remove(),id).catch(()=>{});
    }
  }
  await send(draft,'Emulation.setDeviceMetricsOverride',editorViewport).catch(()=>{});
  return images;
}

// Share and Download are toggles. Polling must only observe the UI: repeated
// clicks during an animation can close it again. Recovery never submits.
export async function openJpgPanel(perform,close,signal,page,timeout=12000){
  for(let attempt=0;attempt<2;attempt++){
    let openedShare=false,openedDownload=false;
    const timeoutMessage=`Canva 第 ${page} 页：等待下载菜单超时`;
    try {
      await wait(async()=>{
        const state=await perform('menuState');
        if(state==='form')return true;
        if(state==='expanded')openedShare=true;
        if(state==='download'&&!openedDownload)openedDownload=await perform('openDownload');
        if(state==='share'&&!openedShare&&!openedDownload)openedShare=await perform('openShare');
        return false;
      },timeoutMessage,signal,timeout);
      return;
    } catch(error) {
      signal.throwIfAborted();
      if(error.message!==timeoutMessage)throw error;
      if(await perform('menuState')==='form')return;
      if(attempt){
        const reason=openedDownload?'下载面板未出现文件类型':openedShare?'分享菜单中未找到下载':'未找到分享入口';
        throw Error(`Canva 第 ${page} 页：${reason}`);
      }
      await close();
      await delay(300,undefined,{signal});
    }
  }
}

// Once submit returns, the CDP download queue can wait 75 seconds without any
// editor operations. Cancel that wait on verification and let CDP restore the
// download policy and clean up only this operation's temporary file.
async function downloadVerifiedJpeg(draft,submit,signal){
  const pause=new AbortController();
  let timer,checking=false;
  const watch=async()=>{
    if(checking||pause.signal.aborted)return;
    checking=true;
    try { await run(draft,()=>true); }
    catch(error){ if(isCanvaVerificationError(error))pause.abort(error); }
    finally { checking=false; }
  };
  try {
    return await downloadPageJpeg(draft,async()=>{
      await submit();
      timer=setInterval(watch,1000);
    },AbortSignal.any([signal,pause.signal]));
  } catch(error){
    rethrowCanvaVerification(error);
    throw error;
  } finally { clearInterval(timer); }
}

async function exportPrintPair(draft,first,expected,signal){
  await waitForSaved(draft,signal);
  const files=[];
  for(const [index,layout] of expected.entries()){
    const page=first+index;
    const step=(action,reason,timeout=10000)=>wait(()=>writeOrder(draft,jpgPanel,action,page),`Canva 第 ${page} 页：${reason}`,signal,timeout);
    await openJpgPanel(action=>writeOrder(draft,jpgPanel,action,page),()=>key(draft,'Escape'),signal,page);
    await step('type','下载面板未出现文件类型',12000);await step('jpg','无法选择 JPG',12000);
    await step('size','无法确认 JPG 下载面板的 20 × 20 cm 尺寸');
    await step('custom','无法打开自定义页面');await step('range','无法设置单页范围');
    await step('ready','未确认目标页码或下载按钮不可用',15000);
    const bytes=await downloadVerifiedJpeg(draft,async()=>{
      if(!await writeOrder(draft,jpgPanel,'submit',page))throw Error(`Canva 下载前第 ${page} 页设置已变化`);
    },signal);
    const verified=verifyPrintJpeg(bytes);
    await run(draft,verifyExportPixels,verified.toString('base64'),layout,index===1);
    files.push(verified);
  }
  return files;
}

async function downloadCanvaProofJpegs(proof,{orderId,itemIndex=0,projectShop,templateUrl}={},signal,slot){
  if(!/^\d{5,30}$/.test(orderId))throw Error('无法核实订单设计名称');
  if(!proof||proof.designName!==orderId||!/^\/design\/[\w-]+\/(?:[\w-]+\/)?edit\/?$/.test(proof.designPath||'')){
    throw Error('缺少可核实的 Canva 订单设计地址，请重新生成预览');
  }
  const expected=proof.sampleLayout?.expected;
  if(!Array.isArray(expected)||expected.length!==2)throw Error('缺少可核实的样例布局，请重新生成预览');
  const url=`https://${host}${proof.designPath}`;
  const key=pageKey(url);
  const sourceKey=templateUrl?pageKey(templateUrl):null;
  if(!key?.startsWith('canva:edit:')||key===sourceKey||Object.values(reviewedProducts).some(source=>key===`canva:edit:${source.designId}`)){
    throw Error('Canva 素材库和源设计只允许读取和复制，无法将该设计用作订单画布');
  }
  const role=(projectShop||proof.projectShop||slot)?`shopProduction:${slot}`:'production';
  const opened=await canvaPage(url,signal,role);
  const draft={...opened,writeTarget:{key,name:orderId,sourceKey}};
  return backgroundEditor(draft,async()=>{
    const state=await wait(()=>run(draft,()=>{
      if(document.querySelector('[id^=accessibility_dom][aria-label]'))return 'ok';
      const text=document.body?.innerText||'';
      return /错误：\s*404|error:\s*404|该链接无效|invalid link/i.test(text)?'gone':null;
    }),'Canva 订单画布未就绪',signal,25000);
    if(state==='gone')throw Error(`原 Canva 订单设计 ${orderId} 已被删除，请重新生成预览`);
    await wait(async()=>{
      const identity=await run(draft,()=>({url:location.href,title:document.querySelector('input[aria-label="设计名称"],input[aria-label="Design name"]')?.value||
        document.title.match(/^(\d{5,30})\s*[-–]\s*20\s*×\s*20\s*(?:厘米|cm)/i)?.[1]}));
      if(pageKey(identity.url)!==key)throw Error('Canva 订单标签已切换，请重试');
      return identity.title===orderId;
    },'未能核实订单设计标题，已停止下载',signal,4000);
    await checkPrintCanvas(draft,signal);
    return exportPrintPair(draft,itemIndex*2+1,expected,signal);
  });
}

export function exportCanvaProofJpegs(proof,options,signal){
  return scheduleCanvaOrder(options?.orderId,signal,async slot=>{
    const runDownload=()=>downloadCanvaProofJpegs(proof,options,signal,slot);
    try { return await runDownload(); }
    catch(error){
      signal?.throwIfAborted();
      if(!disconnectedCanvaTab(error))throw error;
      return runDownload();
    }
  },{download:true});
}
