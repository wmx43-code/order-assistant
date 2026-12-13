import { randomUUID } from 'node:crypto';
import { discoverEnvs } from '../../lib/ads.mjs';
import { dedicatedPort } from '../../lib/dedicated-port.mjs';
import { withBidi } from '../../lib/bidi.mjs';
import { cdpPageForUrl, cdpPages, withCdp, evalResult } from '../../lib/cdp.mjs';
import { pageKey } from '../../lib/page-url.mjs';
import { isAppTab } from '../../lib/dxm.mjs';

function pageUrl(raw) {
  const u=new URL(raw);
  if (u.href==='about:blank') return u.href;
  if (/captcha|challenges\.cloudflare/i.test(u.hostname+u.pathname)) throw Error('请手动处理验证码');
  if (!['http:','https:'].includes(u.protocol) || u.username || u.password || !u.hostname.includes('.') || /^(127\.|0\.|169\.254\.)|(?:^|\.)localhost$/i.test(u.hostname)) throw Error('仅支持普通 HTTP(S) 网页及 about:blank');
  return u.href;
}
// This function runs in a browser-isolated world. Never interpolate user text as code.
function pageAction(op, args) {
  const meta={url:location.href,title:document.title,time:performance.timeOrigin};
  if(args.expected && (meta.url!==args.expected.url || meta.time!==args.expected.time || meta.title!==args.expected.title)) throw Error('页面已变化，请重新读取快照');
  const selector='button,a[href],input,textarea,select,[role="button"],[role="link"],[contenteditable="true"]';
  const fields=[...document.querySelectorAll(selector)].filter(e=>e.getClientRects().length && getComputedStyle(e).visibility!=='hidden');
  // CDP retains this isolated world between calls. Requiring object identity also catches a replacement with identical text.
  if(op==='snapshot' && args.binding) {
    const snapshots=globalThis.assistantSnapshots ||= new Map();
    if(snapshots.size>=32) snapshots.delete(snapshots.keys().next().value);
    snapshots.set(args.binding,fields.slice(0,200).map(e=>new WeakRef(e)));
  }
  const sensitive=/passw(?:or)?d|passwd|\bpwd\b|one[\s_-]?time|otp(?:\b|code|input|field|token)|\bpin\b|(?:verif(?:y|ication)|security|auth|sms)[\s_-]*(?:code|pin)|captcha|recaptcha|turnstile|credit.?card|card.?number|card.?holder|cc[-_ ]?(?:number|num|exp|name|csc)|card[-_ ]?(?:num|no|exp)|\bpan\b|cvv|cvc|验证码|校验码|动态码|密码|口令|信用卡|银行卡|卡号|安全码|人机验证/i;
  function identity(e) {
    const label=[...e.labels || []].map(n=>n.innerText).join(' ');
    const aria=(e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id=>document.getElementById(id)?.innerText || '').join(' ');
    const title=(e.getAttribute('aria-label') || aria || label || e.title || e.placeholder || e.innerText || e.name || e.id || e.tagName).trim().slice(0,180);
    const signature=[e.tagName,e.type,e.id,e.name,e.autocomplete,e.getAttribute('inputmode'),e.placeholder,e.title,e.className,e.getAttribute('aria-label'),aria,label,title].join(' ');
    const context=(e.closest('tr,li,fieldset,[role="row"]')?.innerText || '').trim().slice(0,300);
    const blocked=sensitive.test(signature) || !!e.closest('[data-sitekey],.g-recaptcha,.h-captcha,.cf-turnstile,[id*="captcha" i],[class*="captcha" i]') || ['password','file','hidden'].includes(e.type);
    return {tag:e.tagName.toLowerCase(),type:e.type || '',label:title,context,href:e.href || '',blocked,options:e.tagName==='SELECT'?[...e.options].slice(0,100).map(o=>({label:o.label,value:o.value})):undefined,signature:signature.slice(0,1200)};
  }
  if(op==='snapshot') return {...meta,text:(document.body?.innerText || '').slice(0,10000),elements:fields.slice(0,200).map(identity)};
  if(document.querySelector('iframe[src*="captcha" i],iframe[src*="challenges.cloudflare" i],[data-sitekey],.cf-turnstile') || /captcha|人机验证/i.test(document.title)) throw Error('请手动处理验证码');
  if(op==='meta') return meta;
  if(op==='scroll') { window.scrollBy({top:args.amount,behavior:'instant'}); return meta; }
  const element=fields[args.index];
  if (!element || args.binding && globalThis.assistantSnapshots?.get(args.binding)?.[args.index]?.deref()!==element || JSON.stringify(identity(element))!==JSON.stringify(args.element)) throw Error('元素已变化，请重新读取快照');
  const target=identity(element);
  if(target.blocked || element.disabled || element.readOnly) throw Error('敏感字段、验证码或不可操作的元素已拦截');
  if(element.href && !/^https?:\/\//i.test(element.href)) throw Error('仅支持普通网页链接');
  if(op==='check') return meta;
  if(op==='click') element.click();
  else if(op==='type') {
    if(!['textarea','input'].includes(target.tag) || target.tag==='input' && !['text','search','email','tel','url','number'].includes(target.type)) throw Error('请选择普通文本输入框');
    element.focus(); if(document.activeElement!==element || identity(element).blocked) throw Error('输入目标已变化');
    element.value=args.value; element.dispatchEvent(new Event('input',{bubbles:true})); element.dispatchEvent(new Event('change',{bubbles:true}));
  } else if(op==='select') {
    if(target.tag!=='select' || ![...element.options].some(o=>!o.disabled && o.value===args.value)) throw Error('选项无效');
    element.value=args.value; element.dispatchEvent(new Event('input',{bubbles:true})); element.dispatchEvent(new Event('change',{bubbles:true}));
  } else if(op==='press_key') {
    element.focus(); if(document.activeElement!==element || identity(element).blocked) throw Error('按键目标已变化');
  } else throw Error('未知网页操作');
  return meta;
}
async function adapter(args, references) {
  let port=dedicatedPort, bidi=false, envId;
  if(args.browser==='ads') {
    const envs=await discoverEnvs();
    const env=args.envId ? envs.find(e=>e.envId===args.envId) : envs.length===1 ? envs[0] : null;
    if(!env) throw Error('请先用 ads_list_envs 选择 ADS 环境并传 envId');
    envId=env.envId; bidi=!!env.bidiPort; port=env.bidiPort || env.cdpPort;
  } else if(args.browser!=='edge') throw Error('browser 须为 edge 或 ads');
  // FlowerBrowser assigns fresh context IDs on session.new. Bind each returned ID
  // to its document so a later tool call can find the same tab after reconnecting.
  const refKey=id=>JSON.stringify([port,id]);
  const documentTime=(s,t)=>s.evaluate(t.id,'String(performance.timeOrigin)','assistant-tools');
  async function remember(s,tab) {
    if(/^https?:\/\/|^about:blank$/.test(tab.url)) {
      const time=await documentTime(s,tab).catch(()=>null);
      if(time) references.set(refKey(tab.id),{url:tab.url,time});
    }
    return tab;
  }
  const tabs=()=>bidi ? withBidi(port,async s=>Promise.all((await s.tabs()).map(t=>remember(s,t)))) : cdpPages(port);
  const open=url=>bidi ? withBidi(port,async s=>{
    const tab=await s.pageForUrl(url);
    const current=(await s.tabs()).find(t=>t.id===tab.id);
    if(!current)throw Error('标签页已关闭');
    return remember(s,current);
  }) : cdpPageForUrl(port,url);
  async function operate(tabId, fn) {
    if(bidi) return withBidi(port,async s=>{
      const pages=await s.tabs();
      let tab=pages.find(t=>t.id===tabId);
      if(!tab){
        const previous=references.get(refKey(tabId));
        for(const candidate of pages.filter(t=>t.url===previous?.url)) {
          if(await documentTime(s,candidate)!==previous.time)continue;
          if(tab)throw Error('有多个相同的页面，请重新选择标签');
          tab=candidate;
        }
      }
      if(!tab) throw Error('标签页已变化，请重新列出标签页');
      tabId=tab.id; pageUrl(tab.url);
      return fn({evaluate:async expr=>JSON.parse(await s.evaluate(tabId,`JSON.stringify(${expr})`,'assistant-tools')),
        screenshot:async()=>(await s.send('browsingContext.captureScreenshot',{context:tabId,origin:'viewport',format:{type:'image/png'}})).data,
        press:key=>{const value=String.fromCharCode({Enter:0xe007,Escape:0xe00c,ArrowUp:0xe013,ArrowDown:0xe015}[key]);return s.send('input.performActions',{context:tabId,actions:[{id:'assistant-keyboard',type:'key',actions:[{type:'keyDown',value},{type:'keyUp',value}]}]});},
        navigate:url=>s.send('browsingContext.navigate',{context:tabId,url,wait:'none'})});
    });
    const tab=(await tabs()).find(t=>t.id===tabId); if(!tab) throw Error('标签页不存在'); pageUrl(tab.url);
    return withCdp(tab.ws,async send=>{
      await send('Page.setWebLifecycleState',{state:'active'});
      const {frameTree}=await send('Page.getFrameTree');
      const {executionContextId:contextId}=await send('Page.createIsolatedWorld',{frameId:frameTree.frame.id,worldName:'assistant-tools'});
      return fn({evaluate:async expression=>evalResult(await send('Runtime.evaluate',{expression,contextId,returnByValue:true})),
        screenshot:async()=>{
          const {cssVisualViewport:v}=await send('Page.getLayoutMetrics');
          return (await send('Page.captureScreenshot',{format:'png',clip:{x:v.pageX,y:v.pageY,width:v.clientWidth,height:v.clientHeight,scale:1},captureBeyondViewport:true})).data;
        },
        press:async key=>{const event={key,code:key,windowsVirtualKeyCode:{Enter:13,Escape:27,ArrowUp:38,ArrowDown:40}[key]};await send('Input.dispatchKeyEvent',{type:'keyDown',...event,...(key==='Enter'?{text:'\r',unmodifiedText:'\r'}:{})});await send('Input.dispatchKeyEvent',{type:'keyUp',...event});},
        navigate:async url=>{const r=await send('Page.navigate',{url});if(r.errorText)throw Error(r.errorText);}});
    });
  }
  return {tabs,open,operate,envId,retainsWorld:!bidi};
}
export function browserContext(serial,onOrderControl) {
  const snapshots=new Map(), selectedTabs=new Map(), bidiReferences=new Map();
  return async function browserTool(name,args,permit,signal) {
    const op=name.slice('browser_'.length), driver=await adapter(args,bidiReferences);
    const browserKey=JSON.stringify([args.browser,args.envId||'']);
    if(op==='navigate') {
      const url=pageUrl(args.url), key=pageKey(url);
      if(key.startsWith('canva:') || key.startsWith('etsy:listing:') || isAppTab({url})) {
        const detail={browser:args.browser,envId:args.envId,destination:url,value:url};
        await permit('browser','在后台打开网页',detail);
        const tab=await serial(()=>{signal.throwIfAborted();return driver.open(url);});
        selectedTabs.set(browserKey,tab.id);
        const data={kind:'browser-action',action:op,...detail,tabId:tab.id,url:tab.url};
        return {data,summary:{action:op,completed:true,tabId:tab.id}};
      }
    }
    if(op!=='tabs'&&!args.tabId){
      const tabId=selectedTabs.get(browserKey);
      if(!tabId)throw Error('请传入标签页 ID 或先选择当前操作的标签页');
      args={...args,tabId};
    }
    const api={tabs:()=>serial(()=>driver.tabs()),operate:(id,fn)=>serial(()=>{signal.throwIfAborted();return driver.operate(id,fn);})};
    if(op==='tabs') {
      const tabs=(await api.tabs()).map(({id,title,url})=>({id,tabId:id,title:title || '',url}));
      const data={kind:'browser-tabs',browser:args.browser,tabs};return {data,summary:data};
    }
    const key=JSON.stringify([args.browser,args.envId || '',args.tabId]);
    const evalPage=(tab,op,params={})=>tab.evaluate(`(${pageAction.toString()})(${JSON.stringify(op)},${JSON.stringify(params)})`);
    if(op==='snapshot') {
      const binding=driver.retainsWorld ? randomUUID() : undefined;
      const snap=await api.operate(args.tabId,tab=>evalPage(tab,'snapshot',{binding}));
      const refs=new Map();
      const elements=snap.elements.map((e,index)=>{const ref=randomUUID();refs.set(ref,{element:e,index,binding});return {ref,tag:e.tag,type:e.type,label:e.label,blocked:e.blocked,options:e.options};});
      snapshots.set(key,{url:snap.url,time:snap.time,title:snap.title,refs});
      const data={kind:'browser-snapshot',url:snap.url,title:snap.title,text:snap.text,elements};return {data,summary:data};
    }
    if(op==='screenshot') {
      const png=await api.operate(args.tabId,tab=>tab.screenshot());
      const data={kind:'screenshot',browser:args.browser,tabId:args.tabId,dataUrl:`data:image/png;base64,${png}`};
      return {data,summary:{browser:args.browser,tabId:args.tabId,shownLocally:true}};
    }
    const control=['click','type','select','press_key'].includes(op);
    const snap=snapshots.get(key), ref=snap?.refs.get(args.element);
    if(control && !ref) throw Error('请先读取当前标签页快照，选择其中的元素引用');
    if(op==='press_key' && !['Enter','Escape','ArrowUp','ArrowDown'].includes(args.key)) throw Error('不支持此按键');
    if(op==='scroll' && (!Number.isInteger(args.amount) || Math.abs(args.amount)>4000)) throw Error('滚动距离最多 4000 像素');
    const dest=op==='navigate' ? pageUrl(args.url) : undefined;
    const previous=control ? {url:snap.url,time:snap.time,title:snap.title} : undefined;
    const meta=await api.operate(args.tabId,tab=>evalPage(tab,control?'check':'meta',{expected:previous,...ref}));
    pageUrl(meta.url);
    const detail={browser:args.browser,envId:args.envId,tabId:args.tabId,title:meta.title,url:meta.url,...(dest?{destination:dest,value:dest}:{}),
      ...(ref?{element:[ref.element.label,ref.element.context,ref.element.href].filter(Boolean).join(' · ')}:{}),...(op==='click' && ref?.element.href ? {href:ref.element.href} : {}),...(args.value!==undefined?{value:args.value}:{}),...(args.key?{value:args.key}:{}),...(op==='scroll'?{value:String(args.amount)}:{})};
    const labels={navigate:'打开网页',switch_tab:'切换标签页',click:'点击元素',type:'输入文本',select:'选择选项',press_key:'按键',scroll:'滚动页面'};
    await permit('browser',labels[op],detail);signal.throwIfAborted();
    let attemptedControl=false;
    try {
      await api.operate(args.tabId,async tab=>{
        signal.throwIfAborted();
        if(op==='navigate' || op==='switch_tab') {
          await evalPage(tab,'meta',{expected:meta});signal.throwIfAborted();
          if(dest) await tab.navigate(dest); else selectedTabs.set(browserKey,args.tabId);
        } else {
          attemptedControl=control;
          await evalPage(tab,op,{expected:meta,...ref,value:args.value,amount:args.amount});
          if(op==='press_key') {signal.throwIfAborted();await tab.press(args.key);}
        }
      });
    } finally {
      if (attemptedControl) await onOrderControl?.({browser:args.browser,envId:driver.envId,url:meta.url});
    }
    snapshots.delete(key);
    const data={kind:'browser-action',action:op,...detail};return {data,summary:{action:op,completed:true}};
  };
}
