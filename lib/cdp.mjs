// Chrome DevTools Protocol 客户端。业务层只向模型公开具名操作。
import { setTimeout as delay } from 'node:timers/promises';
import { debuglog } from 'node:util';
import { matchingTab, pageKey } from './page-url.mjs';
import { mkdtemp, readFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Download policy is scoped to the Edge profile. Serialize the short window from
// submitting one export to receiving its final GUID, even across batch orders.
let downloadQueue=Promise.resolve();
export function downloadPageJpeg(tab,submit,signal){
  const download=downloadQueue.then(()=>receivePageJpeg(tab,submit,signal));
  downloadQueue=download.catch(()=>{});
  return download;
}
async function receivePageJpeg(tab,submit,signal){
  signal.throwIfAborted();
  const browser=await cdpJson(new URL(tab.ws).port,'/json/version');
  const directory=await mkdtemp(join(tmpdir(),'canva-order-jpg-'));
  let guid,filename,state;
  const frames=new Set([tab.id]);
  const browserEvent=(method,event)=>{
    if(method==='Browser.downloadWillBegin'&&frames.has(event.frameId)&&!guid&&/^[a-f\d-]{36}$/i.test(event.guid)){
      guid=event.guid;filename=event.suggestedFilename;
    }
    if(method==='Browser.downloadProgress'&&guid===event.guid)state=event.state;
  };
  try{
    return await withCdp(browser.webSocketDebuggerUrl,async browserSend=>{
      await browserSend('Browser.setDownloadBehavior',{behavior:'allowAndName',downloadPath:directory,eventsEnabled:true});
      try{
        return await withCdp(tab.ws,async pageSend=>{
          await pageSend('Page.enable');
          const addFrames=tree=>{frames.add(tree.frame.id);tree.childFrames?.forEach(addFrames);};
          addFrames((await pageSend('Page.getFrameTree')).frameTree);
          await submit();
          for(const until=Date.now()+75000;Date.now()<until;){
            signal.throwIfAborted();
            if(state==='canceled')throw Error('Canva JPG 下载已取消');
            if(state==='completed'){
              if(!/\.jpe?g$/i.test(filename))throw Error('Canva 返回的不是单页 JPG，请检查页面选择');
              return await readFile(join(directory,guid));
            }
            await delay(150,undefined,{signal});
          }
          throw Error('Canva 单页 JPG 下载超时，请检查下载面板的导出状态');
        },85000,(method,event)=>{if(method==='Page.frameAttached')frames.add(event.frameId);});
      }finally{
        if(guid&&state!=='completed')await browserSend('Browser.cancelDownload',{guid}).catch(()=>{});
        await browserSend('Browser.setDownloadBehavior',{behavior:'default'});
      }
    },95000,browserEvent);
  }finally{
    // Never delete another tab's download if the operator used Edge concurrently.
    if(guid)await unlink(join(directory,guid)).catch(err=>{if(err.code!=='ENOENT')throw err;});
    await rmdir(directory).catch(err=>{if(err.code!=='ENOTEMPTY')throw err;});
  }
}

const opening = new Map();
// A tab discovered by URL may already belong to the user. Only creation receipts grant ownership.
const createdTargets = new Set();
const traceTargets = debuglog('cdp-targets');

function refuseClose(method,targetId) {
  const message=`已拒绝 ${method}：只能关闭本进程创建的后台标签（${targetId||'未知目标'}）`;
  console.warn(message);
  throw Error(message);
}

export async function closeCreatedTarget(port,targetId) {
  const browser=await cdpJson(port,'/json/version');
  return withCdp(browser.webSocketDebuggerUrl,send=>send('Target.closeTarget',{targetId}));
}

const directWindowClose=/^\s*(?:(?:window|self|globalThis)\s*(?:\.\s*close|\[\s*['"]close['"]\s*\])|close)\s*\(\s*\)\s*;?\s*$/;
// Skip quoted data, including the JSON arguments supplied to named page operations.
const windowMemberOrString = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\b(?:window|self|globalThis|parent|top|opener)\s*(?:\??\.\s*close\b|\[\s*['"]close['"]\s*\])/gs;
function containsWindowClose(expression) {
  if (!expression.includes('close')) return false;
  for (const [token] of expression.matchAll(windowMemberOrString)) {
    if (token[0] !== '"' && token[0] !== "'") return true;
  }
  return false;
}

export async function createBackgroundPage(port, url) {
  const browser = await cdpJson(port, '/json/version');
  const { targetId } = await withCdp(browser.webSocketDebuggerUrl, send => send('Target.createTarget', { url, background: true }));
  const deadline = Date.now() + 15000;
  try {
    do {
      const tab = (await cdpPages(port)).find(t => t.id === targetId);
      if (tab && tab.url && (url === 'about:blank' || tab.url !== 'about:blank')) return tab;
      await delay(100);
    } while (Date.now() < deadline);
    throw Error('后台标签页加载超时');
  } catch (error) {
    await closeCreatedTarget(port,targetId).catch(() => {});
    throw error;
  }
}

export function cdpPageForUrl(port, url) {
  const key = JSON.stringify([port, pageKey(url)]);
  if (!opening.has(key)) {
    const open = async () => {
      return matchingTab(await cdpPages(port),url) || createBackgroundPage(port,url);
    };
    opening.set(key, open().finally(() => opening.delete(key)));
  }
  return opening.get(key);
}
export async function cdpJson(port, path = '/json', timeoutMs = 2500) {
  const endpoint = new URL(`http://127.0.0.1:${port}${path}`);
  const closePath = /^\/json\/close\/([^/]+)\/?$/.exec(endpoint.pathname);
  if(closePath)return closeCreatedTarget(port,decodeURIComponent(closePath[1]));
  const r = await fetch(endpoint.href, { redirect:'error',signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw Object.assign(new Error(`CDP ${path} -> HTTP ${r.status}`), {status:r.status});
  return r.json();
}
export async function cdpAlive(port) { try { return await cdpJson(port, '/json/version', 1500); } catch { return null; } }
export async function cdpPages(port) {
  const list = await cdpJson(port);
  return list.filter(t => t.type === 'page').map(t => ({id:t.id,url:t.url,title:t.title,ws:t.webSocketDebuggerUrl}));
}
export async function withCdp(wsUrl, fn, timeoutMs=8000, onEvent) {
  const url=new URL(wsUrl);
  if(url.protocol!=='ws:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname)) throw Error('仅支持本地浏览器连接');
  const ws=new WebSocket(wsUrl), pending=new Map(); let seq=0;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(Error('CDP 响应超时'), { code: 'CDP_TIMEOUT' })), timeoutMs);
  });
  try {
    const opened = new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(Error('CDP 无法连接标签页'));
      ws.onclose = () => reject(Error('CDP 标签页连接已关闭'));
    });
    await Promise.race([opened, deadline]);
    ws.onclose = () => {
      for (const p of pending.values()) p.reject(Error('CDP 标签页连接已中断'));
      pending.clear();
    };
    ws.onmessage=e=>{
      const msg=JSON.parse(e.data);
      if(msg.method){onEvent?.(msg.method,msg.params,send);return;}
      const operation=pending.get(msg.id);
      if(!operation)return;
      pending.delete(msg.id);
      if(msg.error)operation.reject(Error(msg.error.message));else operation.resolve(msg.result);
    };
    async function send(method,params={}) {
      const targetKey=id=>`${url.host}/${id}`;
      const pageId=/^\/devtools\/page\/([^/]+)$/.exec(url.pathname)?.[1];
      const expression=method==='Runtime.evaluate'?params.expression:method==='Runtime.callFunctionOn'?params.functionDeclaration:null;
      if(method==='Browser.close')refuseClose(method,pageId);
      if(method==='Page.close'||(expression&&directWindowClose.test(expression))){
        if(!createdTargets.has(targetKey(pageId)))refuseClose(method==='Page.close'?method:'window.close',pageId);
        const result=await closeCreatedTarget(url.port,pageId);
        return expression?{result:{type:'undefined'}}:result;
      }
      // Application scripts use named page operations. Compound close expressions could
      // refer to an opener or frame whose target id the transport cannot establish.
      if(expression&&containsWindowClose(expression))refuseClose('window.close',pageId);
      if(method==='Target.closeTarget'&&!createdTargets.has(targetKey(params.targetId)))refuseClose(method,params.targetId);
      if (method === 'Page.navigate' || method === 'Page.navigateToHistoryEntry' || method === 'Page.reload' || method === 'Target.closeTarget') {
        traceTargets('%s send %s target=%s', new Date().toISOString(), method, params.targetId || pageId);
      }
      const result=await new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
      if(method==='Target.createTarget'&&result.targetId){
        createdTargets.add(targetKey(result.targetId));
        traceTargets('%s created target=%s', new Date().toISOString(), result.targetId);
      }
      if(method==='Target.closeTarget'&&result.success!==false){
        createdTargets.delete(targetKey(params.targetId));
        console.info(`CDP 已关闭本进程创建的后台标签 ${params.targetId}`);
      }
      return result;
    }
    return await Promise.race([fn(send), deadline]);
  } finally { clearTimeout(timer); ws.close(); }
}
export function evalResult(result) {
  if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description?.split('\n')[0] || result.exceptionDetails.text || '页面脚本异常');
  return result.result?.value;
}
export function cdpEval(wsUrl,expression,timeoutMs=8000,awaitPromise=false) {
  return withCdp(wsUrl,async send=>evalResult(await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise})),timeoutMs);
}
