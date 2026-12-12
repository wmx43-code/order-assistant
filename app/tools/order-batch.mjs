import { randomUUID } from 'node:crypto';
import { ArtworkListingError } from '../../lib/order-artwork.mjs';
import { reviewedProductExample } from '../../lib/canva-editor.mjs';
import { isCurrentShopArtwork } from '../../lib/canva-layout.mjs';
import { missingShopCanvaMaterial } from '../../lib/shop-canva-project.mjs';
import { artworkProcessQuestion, artworkProcessReply } from '../sku/artwork-categories.mjs';
import { startOrderAction, orderActionStep, prepareShipment, shipmentListings, shipmentCanvaProject, exportFiles, applyOrderRevision, submitConfirmedOrder, prepareShipmentConfirmation, canInterpretOrderReply, orderConfirmation, listingRetryOrderId, recordListingVerification, beginInscriptionCorrection, reviewShipmentInscription, inscriptionQuestion, inspectOrderListingIds } from './order-actions.mjs';
import { MAX_PARALLEL_ORDERS, formatBatchDispatchSummary, planListingWaves } from './batch-planner.mjs';

export function startOrderActions({envId,orderIds,action}) {
  if(!Array.isArray(orderIds) || !orderIds.length)throw Error('请选择要操作的订单');
  const orders=[...new Set(orderIds)].map(orderId=>startOrderAction({envId,orderId,action}));
  return {kind:'batch',action,stage:'prepare',orders};
}

const idList=orders=>orders.map(o=>'#'+o.orderId).join('、');
const pendingInscriptions=batch=>batch.orders.filter(order=>order.status==='inscription');
const pendingArtworkProcesses=batch=>batch.orders.filter(order=>order.status==='artwork-process');
const pendingListingRetries=batch=>batch.orders.filter(order=>order.status==='listing-retry' && batch.stage!=='done' || (
  order.status==='failed' && order.stage==='source' && order.items?.length &&
  /^读取 Etsy 商品页 \d+ 失败：(?:Error: )?无法核实公开商品页的店铺和描述，请检查商品页是否可访问(?:（ADS：.*）)?$/u.test(order.error)
));
const shipmentPrepStatus=order=>order.localComplete?'saved':['artwork-process','inscription'].includes(order.stage)?order.stage:'listed';

// Reuse an uninterrupted prefix of verified previews only after the fresh
// order, gallery and engraving details match. Export still checks live pages.
export function resumableProofCount(previous,order) {
  const count=previous.index;
  if(previous.stage!=='exampleApproval'||!Number.isInteger(count)||count<1||count>=order.items?.length||
     !previous.signature||previous.signature!==order.signature||previous.orderId!==order.orderId||
     previous.shopName!==order.shopName||order.localCompleteIndices?.length)return 0;
  for(let i=0;i<count;i++){
    const before=previous.items?.[i],item=order.items[i],proof=previous.proofs?.[i];
    if(!before?.galleryHash || !['listingId','sku','galleryHash','font','design','pieces','text'].every(k=>before[k]===item[k]) ||
       !previous.examples?.[i] || !isCurrentShopArtwork(proof) || !proof.previewHash || !proof.engravingHash ||
       proof.text!==item.text || proof.parts!==item.pieces || proof.designName!==order.orderId ||
       !proof.designPath || proof.designPath!==previous.proofs[0].designPath)return 0;
  }
  return count;
}

export function batchListingRetry(batch,msg,history) {
  return pendingListingRetries(batch).length>0 && listingRetryOrderId(batch,msg,history)!==undefined;
}

export function batchArtworkProcessReply(batch,msg) {
  if (batch.action!=='ship' || msg.attachments?.length || !msg.text?.trim()) return [];
  return artworkProcessReply(pendingArtworkProcesses(batch),msg.text);
}

export function batchFailedRetryIds(batch,msg) {
  if (!batch || batch.kind!=='batch' || batch.action!=='ship' || msg?.attachments?.length || !msg?.text?.trim()) return [];
  const text=msg.text.normalize('NFKC').trim();
  const isRetryCmd=/(?:重新出图|已补上(?:样式)?[,，\s]*重(?:试|新出图)|开始批量出图[,，\s]*订单)/u.test(text);
  if (!isRetryCmd) return [];
  const failedIds=new Set((batch.orders||[]).filter(o=>o.status==='failed').map(o=>o.orderId));
  if (!failedIds.size) return [];
  const mentioned=[...text.matchAll(/\b(\d{5,30})\b/g)].map(m=>m[1]);
  const matched=[...new Set(mentioned.filter(id=>failedIds.has(id)))];
  return matched;
}

export function batchDirectSampleApproveIds(batch,msg) {
  const retry=retryableJpgOrder(batch,msg);
  if(retry)return [retry.orderId];
  if (!batch || batch.kind!=='batch' || batch.action!=='ship' || !['samples','final'].includes(batch.stage) || msg?.attachments?.length || !msg?.text?.trim()) return [];
  const text=msg.text.normalize('NFKC').trim();
  if (!/^(?:#?\d{5,30}(?:[、,，\s]+#?\d{5,30})*\s*[,，:]?\s*)(?:同意|确认|通过并?)?(?:保存|导出)\s*JPG[。！! ]*$/iu.test(text)) return [];
  const ready=(batch.orders||[]).filter(o=>o.status==='ready').map(o=>o.orderId);
  if (!ready.length) return [];
  const mentioned=[...text.matchAll(/\b(\d{5,30})\b/g)].map(m=>m[1]);
  return [...new Set(mentioned.filter(id=>ready.includes(id)))];
}

// Only the explicit, single-order button may resume an approved export.
// Recheck the proof and capture hashes in exportFiles before contacting Canva.
function retryableJpgOrder(batch,msg) {
  if(batch?.kind!=='batch'||batch.action!=='ship'||!['samples','final','done'].includes(batch.stage)||
     msg?.role!=='user'||msg.source==='automation'||msg.attachments?.length)return;
  const id=msg.text?.trim().match(/^#?(\d{5,30})\s*重试保存\s*JPG[。！!]?$/iu)?.[1];
  if(!id)return;
  return batch.orders.find(o=>o.orderId===id&&o.status==='failed'&&o.stage==='sample'&&
    /^Canva 第 \d+ 页：(未找到分享入口|分享菜单中未找到下载|下载面板未出现文件类型)$/.test(o.error)&&
    o.items?.length&&o.items.every((item,i)=>{
      if(o.localCompleteIndices?.includes(i))return true;
      const proof=o.proofs?.[i];
      return isCurrentShopArtwork(proof)&&proof.designName===id&&proof.text===item.text&&
        proof.parts===item.pieces&&proof.designPath&&proof.previewHash&&proof.engravingHash;
    }));
}

export function batchDirectShipIds(batch,msg) {
  if (!batch || batch.kind!=='batch' || batch.action!=='ship' || msg?.attachments?.length || !msg?.text?.trim()) return [];
  if (!['samples','final'].includes(batch.stage)) return [];
  const text=msg.text.normalize('NFKC').trim();
  if (!/^(?:(?:#?\d{5,30}(?:[、,，\s]+#?\d{5,30})*\s*[,，:]?\s*)|(?:全部|都))?(?:确认)?申请运单号[。！! ]*$/u.test(text)) return [];
  const saved=(batch.orders||[]).filter(o=>o.status==='saved').map(o=>o.orderId);
  if (!saved.length) return [];
  const mentioned=[...text.matchAll(/\b(\d{5,30})\b/g)].map(m=>m[1]);
  if (mentioned.length) return [...new Set(mentioned.filter(id=>saved.includes(id)))];
  return saved;
}

export function batchDirectRecheckIds(batch,msg) {
  if (!batch || batch.kind!=='batch' || batch.action!=='ship' || msg?.attachments?.length || !msg?.text?.trim()) return [];
  if (!['samples','final'].includes(batch.stage)) return [];
  const text=msg.text.normalize('NFKC').trim();
  if (!/^(?:#?\d{5,30}(?:[、,，\s]+#?\d{5,30})*\s*[,，:]?\s*)?重新核对[。！! ]*$/u.test(text)) return [];
  const eligible=(batch.orders||[]).filter(o=>['saved','shipment-check'].includes(o.status)).map(o=>o.orderId);
  if (!eligible.length) return [];
  const mentioned=[...text.matchAll(/\b(\d{5,30})\b/g)].map(m=>m[1]);
  return mentioned.length ? [...new Set(mentioned.filter(id=>eligible.includes(id)))] : eligible;
}

export function batchInscriptionTargets(batch,msg,correctInscription=false) {
  if (batch.action!=='ship' || msg.attachments?.length || !msg.text?.trim()) return [];
  const candidates=correctInscription
    ? batch.orders.filter(order=>['inscription','ready'].includes(order.status))
    : pendingInscriptions(batch);
  const mentionedIds=msg.text.normalize('NFKC').match(/\b\d{5,30}\b/g) || [];
  const named=candidates.filter(order=>mentionedIds.includes(order.orderId));
  if (named.length) return named;
  return (correctInscription || batch.stage==='inscription') && candidates.length===1 && !mentionedIds.length ? candidates : [];
}

// 每个商品图册只展示一次，并列出用到它的订单、件数和买家选项。
function showListings(orders,event,say,displayed) {
  const shown=new Map();
  for(const order of orders){
    const listings=shipmentListings(order);
    for(const [index,item] of order.items.entries()){
      if ((order.localCompleteIndices || []).includes(index)) continue;
      const listing=listings.get(item.listingId);
      if(!listing)continue;
      const key=item.listingId;
      if(!shown.has(key))shown.set(key,{item,listing,lines:[]});
      const defaults=item.defaults?.length?`（订单未指定 ${item.defaults.join('、')}，采用第 1 个）`:'';
      shown.get(key).lines.push(`#${order.orderId}${order.items.length>1?` 第 ${index+1} 件`:''}：${item.sku||''} ${item.pieces} 件，Font ${item.font}、Design ${item.design}${defaults}，刻字“${item.text}”`);
    }
  }
  for(const {item,listing,lines} of shown.values()){
    const callId=randomUUID(),title=`${item.sku||item.listingId} · Etsy 商品图册`,url=`https://www.etsy.com/listing/${item.listingId}`;
    say(`Etsy 商品 ${item.listingId}${listing.title?`《${listing.title}》`:''}\n${lines.map(line=>'- '+line).join('\n')}\n\n`);
    if(displayed.has(item.listingId))continue;
    displayed.add(item.listingId);
    event({type:'tool-call',callId,name:'browser_screenshot',args:{title,browser:'edge'}});
    event({type:'tool-result',callId,name:'browser_screenshot',ok:true,data:{kind:'screenshot',title,browser:'edge',url,dataUrl:listing.dataUrl}});
  }
}

function emitPictures(output,event) {
  for(const image of [output.data,...output.extraCaptures]) {
    const {title,browser,dataUrl}=image,callId=randomUUID();
    event({type:'tool-call',callId,name:'browser_screenshot',args:{title,browser}});
    event({type:'tool-result',callId,name:'browser_screenshot',ok:true,data:{kind:'screenshot',title,browser,dataUrl}});
  }
}

async function renderItem(flow,history,workspace,signal,match,event,revision,reviewVisual,worker,sharedListings) {
  // The single-order matcher reads the Etsy image from this item's temporary history.
  const local={orderAction:flow,history:[history.findLast(m=>m.role==='user')]};
  const onCanvaProgress=text=>event({type:'text-delta',text:`#${flow.orderId} ${text}\n\n`});
  const step=(args,stepSignal=signal)=>orderActionStep(local,args,workspace,stepSignal,{batch:true,onCanvaProgress,reviewVisual,worker,sharedListings});
  if(!revision){
    const item=flow.items[flow.index];
    const replacing=Boolean(flow.proofs[flow.index]);
    flow.adjustment=flow.adjustments?.[flow.index];
    if (flow.initialAdjustments && !replacing) {
      delete flow.adjustment;
      delete flow.adjustments?.[flow.index];
      if (flow.initialAdjustments.some(entry=>entry.itemIndex !== undefined && entry.itemIndex >= flow.items.length)) {
        throw Error('指定的商品序号超出该订单的商品数');
      }
    }
    const project=await shipmentCanvaProject(flow);
    const known=project||flow.orderSource==='dxm'?null:reviewedProductExample(item);
    if(known){flow.example=known;flow.stage='exampleApproval';}
    else {
      const listing=await step({});
      local.history.push({role:'tool',toolResult:{data:listing.data}});
      const reference=await step({});
      if(['chooseTemplate','matchOptions'].includes(flow.stage))await match(reference,step,flow,signal,worker);
    }
    if(flow.stage!=='exampleApproval') {
      const diag = flow.matchDiagnostic ? `（${flow.matchDiagnostic}）` : '';
      const err = project
        ? missingShopCanvaMaterial(project,item,`与 Etsy 图册一致的可核实样例或字体、图案选项${diag}`)
        : Error(`在 Canva 里没找到 ${item.title||item.sku} 的可核实刻字样例${diag}`);
      err.missingStyle = true;
      err.sku = item.sku || item.title || `商品 ${item.listingId}`;
      err.designName = project?.allNames?.length ? project.allNames.join('》《') : (project?.source?.name || '');
      err.diagnostic = flow.matchDiagnostic || '';
      throw err;
    }
    (flow.examples||=[])[flow.index]=flow.example;
    for (const {itemIndex,adjustment} of replacing ? [] : flow.initialAdjustments || []) {
      if (itemIndex === undefined || itemIndex === flow.index) applyOrderRevision(flow,flow.index,adjustment);
    }
  }
  const output=await step({});
  const {item,font,design,placement}=output.summary;
  const defaults=item.defaults.length?`订单未指定 ${item.defaults.join('、')}，采用第 1 个。`:'';
  const warn=placement?.warning?`\n⚠ ${placement.warning}`:'';
  event({type:'text-delta',text:`#${flow.orderId} · ${item.sku}　${defaults}Etsy Font ${item.font} 对应 Canva ${flow.example.canvaFont} ${font}，Design ${item.design} 对应 Canva ${flow.example.canvaDesign} ${design}。刻字为“${item.text}”。${warn}\n\n`});
  emitPictures(output,event);
  delete flow.reviewed;
}

function failureSummary(orders) {
  const failed=orders.filter(o=>o.status==='failed');
  return failed.length?`失败 ${failed.length} 单（${failed.map(o=>`#${o.orderId} ${o.error}`).join('；')}）。`:'';
}

export async function runOrderBatch({batch,history,workspace,signal,event,match,interpretReview,reviewInscription,reviewVisual,reviewPending,recordOrderWrite,onShipmentCheck,onArtworkStart,recheckOrderIds,retryOrderIds,correctInscription,cliPool=[],maxParallelOrders=MAX_PARALLEL_ORDERS,inspectListings,soloWorker=false}) {
  const sharedListings=new Map();
  const displayed=new Set();
  const msg=history.findLast(m=>m.role==='user');
  const say=text=>event({type:'text-delta',text});
  const {orders,action}=batch;
  const ship=action==='ship';
  if(/^(?:取消|停止|算了)[。！! ]*$/u.test(msg.text.trim())){
    batch.stage='done';return say('已停止本批次操作。');
  }
  const ask=(stage,text)=>{
    const pending=pendingInscriptions(batch);
    const processQuestion=artworkProcessQuestion(pendingArtworkProcesses(batch));
    const retryOrders=pendingListingRetries(batch);
    if (stage==='done') stage=pending.length?'inscription':processQuestion?'artwork-process':retryOrders.length?'listing-retry':'done';
    batch.stage=stage;batch.askedIn=msg.id;
    const questions=pending.map(inscriptionQuestion);
    const retryQuestion=retryOrders.length>1 ? `${idList(retryOrders)} 等待重试。处理好页面后请回复「#订单号 重试」。` : '';
    say([processQuestion,...questions,retryQuestion,text].filter(Boolean).join('\n\n'));
  };
  // An interrupted submit may already have reached the remote form. Never replay it automatically.
  for(const order of orders)if(order.status==='submitting'){order.status='failed';order.error='提交结果待复核，请刷新订单状态';}
  const attempt=async(order,operation)=>{
    signal.throwIfAborted();
    try { await operation(); }
    catch (error) {
      signal.throwIfAborted();
      if (ship && error instanceof ArtworkListingError && error.retryable) {
        recordListingVerification(order,error);
        if (order.status==='listed') order.listingRetryIndex=order.index;
        order.status='listing-retry';
        order.error=error.message;
        say(`#${order.orderId} ${order.error}\n\n`);
        return;
      }
      if (error?.missingStyle) {
        const where = error.designName ? `Canva 设计《${error.designName}》里` : 'Canva 里';
        const what = error.sku || '该商品';
        const detail = error.diagnostic ? `（详情：${error.diagnostic}）` : '';
        order.status='failed';
        order.error=`缺少样式：${where}还没有 ${what} 的对应样例${detail}，请补上后重试`;
        say(`#${order.orderId} ${what} 缺少样式：${where}还没有该商品的对应样例（或字体/图案表）${detail}，请补上到 Canva 模板后再重试。\n\n`);
        return;
      }
      order.status='failed';order.error=error.message;say(`#${order.orderId} 失败：${order.error}\n\n`);
    }
  };
  const preflight=order=>attempt(order,async()=>{
    let result;
    for(let tries=0;;tries++){
      try {
        result=await prepareShipmentConfirmation(order,signal,recordOrderWrite,onShipmentCheck);
        break;
      } catch(error){
        signal.throwIfAborted();
        if(tries>=1||!/超时|系统繁忙|连接已中断|HTTP 5\d\d/.test(error?.message||''))throw error;
        say(`#${order.orderId} 申请前核对遇到店小秘瞬时异常（${error.message}），正在自动重试一次。\n\n`);
      }
    }
    if(result.logisticsError){order.status='failed';order.error=result.logisticsError;return;}
    order.shipmentPrepared = true;
    order.status=result.stage==='final'?'saved':'shipment-check';
  });
  const preShipShown=new Set();
  const shipmentQuestion=()=>{
    const ready=orders.filter(o=>o.status==='saved');
    const pending=orders.filter(o=>o.status==='shipment-check');
    const blocks=[
      ...[...ready,...pending].filter(o=>!preShipShown.has(o.orderId)).map(o=>[o.preShip?.text,o.logisticsLabel&&`#${o.orderId} 物流：${o.logisticsLabel}`].filter(Boolean).join('\n\n')),
      pending.length&&`${idList(pending)} 待补齐核对；恢复读取后可回复「重新核对」。`,
      ready.length&&`${idList(ready)} 是否申请运单号？（可直接回复「都申请」「除了 #xxx 都申请」「都不申请」等）`,
    ];
    return blocks.filter(Boolean).join('\n\n');
  };
  const reviewQuestion=()=>{
    const ready=orders.filter(o=>o.status==='ready');
    return `已${ship?'出图':'核对'} ${ready.length} 单（${idList(ready)}）。${failureSummary(orders)}\n\n${ship?'这些样品是否通过并保存 JPG？可直接回复通过，或说明需要修改的订单与意见。':'是否按以上结果补填并准备 SKU 配对、报关？完成后请在包裹卡片上确认审核。'}`;
  };
  const stages={prepare:'读取订单和产品表工艺',source:'打开 Etsy 商品页读取图片和要求',listingApproval:'查找 Canva 原稿',chooseTemplate:'比对 Canva 样例页',matchOptions:'核实字体和图案',exampleApproval:'制作并核对两页预览'};
  const onArtworkProcessMessage=text=>say(`${text}\n\n`);
  const prepareArtwork=async(order,processChanges,worker)=>{
    await prepareShipment(order,signal,false,{reviewInscription,onArtworkProcessMessage,onArtworkStart,processChanges,craftOnly:batch.craftOnly,worker,sharedListings,workspace,onLocalArtworkMessage:text=>say(`${text}\n\n`)});
    if (!batch.craftOnly) {
      order.status=shipmentPrepStatus(order);
      if (order.localComplete && !order.shipmentPrepared) {
        await preflight(order);
        const checkBlock=[order.preShip?.text,order.logisticsLabel&&`#${order.orderId} 物流：${order.logisticsLabel}`].filter(Boolean).join('\n\n');
        if (checkBlock) {
          preShipShown.add(order.orderId);
          say(`${checkBlock}\n\n`);
        }
      }
    } else if (order.artworkProcesses.some(item=>!item.process)) {
      order.status='artwork-process';
    } else {
      order.status='craft-checked';
      order.stage='done';
      say(order.artworkProcesses.map(({title,sku,process,evidence},index)=>{
        const label=[title,sku].filter(Boolean).join(' · ');
        return `#${order.orderId} 第 ${index+1} 件${label ? ` ${label}` : ''}：工艺是${process}（${evidence}）。`;
      }).join('\n')+'\n\n');
    }
  };
  const finishCraftCheck=()=>ask('done',failureSummary(orders) || (pendingArtworkProcesses(batch).length ? '' : '已完成商品工艺核对。'));
  const withProgress=async(order,operation)=>{
    let lastLine='';
    const progress=setInterval(()=>{
      const line=`#${order.orderId} 正在${stages[order.stage]||'生成预览'}${order.items?.length?`（第 ${order.index+1} 件）`:''}。\n\n`;
      if(line===lastLine)return;
      lastLine=line;
      say(line);
    },15000);
    try {await operation();} finally {clearInterval(progress);}
  };
  const showOrderListings = listed => {
    if (!listed.length) return;
    for (const order of listed) if (order.orderNotice) say(`#${order.orderId} ${order.orderNotice}。\n\n`);
    showListings(listed,event,say,displayed);
    say(`已打开 ${listed.length} 单的 Etsy 商品页（${idList(listed)}），接着去 Canva 出图。\n\n`);
  };
  const renderListed = (order, worker) => attempt(order,()=>withProgress(order,async()=>{
    const completeSet = new Set(order.localCompleteIndices || []);
    order.index=order.listingRetryIndex ?? 0;
    delete order.listingRetryIndex;
    for(;order.index<order.items.length;order.index++){
      if (completeSet.has(order.index)) continue;
      const itemStartedAt=Date.now();
      for(let tries=0;;tries++){
        order.stage='source';
        try { await renderItem(order,history,workspace,signal,match,event,false,reviewVisual,worker,sharedListings); break; }
        catch(error){
          signal.throwIfAborted();
          if (error instanceof ArtworkListingError || error?.missingStyle) throw error;
          const stageName=stages[order.stage]||'生成预览';
          const retryable=tries<1 && /未就绪|超时|尚未加载|透明背景|连接已中断|未到达指定页面|未切换至第/.test(error.message);
          if(!retryable)throw Error(`${stageName}失败（第 ${order.index+1} 件）：${error.message}`);
          say(`#${order.orderId} 第 ${order.index+1} 件在「${stageName}」遇到瞬时异常（${error.message}），重试一次。\n\n`);
        }
      }
      const finishedAt=Date.now();
      const seconds=since=>((finishedAt-since)/1000).toFixed(1);
      const total=order.previewStartedAt?`，含准备和等待共 ${seconds(order.previewStartedAt)} 秒`:'';
      say(`#${order.orderId} 第 ${order.index+1} 件两页预览已生成，出图用时 ${seconds(itemStartedAt)} 秒${total}。\n\n`);
      delete order.previewStartedAt;
    }
    order.status='ready';
  }));
  const prepareOneShipOrder = (order, worker) => attempt(order, () => withProgress(order, async () => {
    if(!batch.craftOnly)order.previewStartedAt ??= Date.now();
    order.index = 0;
    for (let tries = 0; ; tries++) {
      try { await prepareArtwork(order, undefined, worker); break; }
      catch (error) {
        signal.throwIfAborted();
        if (error instanceof ArtworkListingError || tries >= 1 || !/超时|连接已中断|未就绪|HTTP 5\d\d/.test(error.message)) throw error;
        say(`#${order.orderId} ${stages[order.stage] || '读取订单'}遇到瞬时异常（${error.message}），重试一次。\n\n`);
      }
    }
  }));
  const announceWaveWorkers = (wave, showAlways = false) => {
    if (!showAlways && wave.orderCount <= 1 && !wave.workers[0]?.cli) return;
    for (const worker of wave.workers) {
      const shopPrefix = worker.shopLabel ? `${worker.shopLabel} · ` : '';
      let scope;
      if (worker.orders.length > 1 && worker.sharedByImages) {
        scope = `${shopPrefix}同店铺${worker.listingLabel} · ${worker.orders.length} 单`;
      } else if (worker.orders.length > 1 && worker.listingIds.length) {
        scope = `${shopPrefix}同 ${worker.listingLabel} · ${worker.orders.length} 单`;
      } else if (worker.listingIds.length) {
        scope = `${shopPrefix}${worker.listingLabel}`;
      } else {
        scope = `${shopPrefix}独立商品`;
      }
      for (const order of worker.orders) {
        say(`#${order.orderId} 已分配给${worker.workerLabel}（${worker.cliName} · ${scope}）。\n\n`);
      }
    }
  };
  const renderInListingWaves = async listedOrders => {
    if (!listedOrders.length) return;
    if (soloWorker) {
      for (const order of listedOrders) {
        signal.throwIfAborted();
        await renderListed(order, null);
      }
      return;
    }
    const renderPlan = planListingWaves(listedOrders, { maxOrders: maxParallelOrders, cliPool });
    for (const wave of renderPlan.waves) {
      await Promise.all(wave.workers.map(async worker => {
        for (const order of worker.orders) {
          signal.throwIfAborted();
          await renderListed(order, worker.cli);
        }
      }));
    }
  };
  if(batch.stage==='prepare'){
    const pending=orders.filter(o=>!o.status);
    if(ship){
      if (soloWorker) {
        // 独立任务子智能体只用自身模型直接处理已分配的订单，不再二次分队或转派给其他子助理。
        for (const order of pending) {
          signal.throwIfAborted();
          await prepareOneShipOrder(order, null);
          if (!batch.craftOnly && order.status==='listed') {
            showOrderListings([order]);
            await renderListed(order, null);
          }
        }
        if (batch.craftOnly) return finishCraftCheck();
      } else {
        // 发货员先按商品链接（Etsy listing）归组，单批最多并发 5 单，同款订单归同一个子助理 CLI 处理。
        if (pending.length > 1 || cliPool.length > 0) {
          const inspect = inspectListings || inspectOrderListingIds;
          for (const order of pending) {
            signal.throwIfAborted();
            try { await inspect(order, signal); } catch { signal.throwIfAborted(); }
          }
        }
        const plan = planListingWaves(pending, { maxOrders: maxParallelOrders, cliPool });
        const showDispatch = plan.totalOrders > 1 || (plan.waves.length > 0 && Boolean(plan.waves[0].workers[0]?.cli));
        if (showDispatch) {
          const dispatchNote = formatBatchDispatchSummary(plan);
          if (dispatchNote) say(`${dispatchNote}\n\n`);
        }
        for (const wave of plan.waves) {
          signal.throwIfAborted();
          announceWaveWorkers(wave, showDispatch);
          await Promise.all(wave.workers.map(async worker => {
            for (const order of worker.orders) {
              signal.throwIfAborted();
              await prepareOneShipOrder(order, worker.cli);
            }
          }));
          if (batch.craftOnly) continue;
          const waveListed = wave.workers.flatMap(w => w.orders).filter(o => o.status === 'listed');
          if (!waveListed.length) continue;
          showOrderListings(waveListed);
          // 若前置扫描未拿到完整 listingId，或读完 Etsy 图册后发现同店铺不同链接实际图册一致，按最新同店铺链接与同图重新归队出图。
          const hadPreListings = wave.workers.some(w => w.listingIds.length > 0);
          const activeWorkersInWave = wave.workers.filter(w => w.orders.some(o => o.status === 'listed'));
          const refinedPlan = planListingWaves(waveListed, { maxOrders: maxParallelOrders, cliPool });
          const refinedWorkers = refinedPlan.waves.flatMap(w => w.workers);
          const mergedByNewGalleries = refinedWorkers.length < activeWorkersInWave.length;
          if (hadPreListings && !mergedByNewGalleries) {
            await Promise.all(wave.workers.map(async worker => {
              for (const order of worker.orders) {
                if (order.status !== 'listed') continue;
                signal.throwIfAborted();
                await renderListed(order, worker.cli);
              }
            }));
          } else {
            if (mergedByNewGalleries) {
              const note = formatBatchDispatchSummary(refinedPlan);
              if (note) say(`${note}\n\n`);
              for (const w of refinedPlan.waves) announceWaveWorkers(w, true);
            }
            for (const w of refinedPlan.waves) {
              await Promise.all(w.workers.map(async worker => {
                for (const order of worker.orders) {
                  signal.throwIfAborted();
                  await renderListed(order, worker.cli);
                }
              }));
            }
          }
        }
        if (batch.craftOnly) return finishCraftCheck();
      }
    }else{
      for(const order of pending)await attempt(order,async()=>{
        const result=await orderActionStep({history,orderAction:order},{},workspace,signal,{batch:true});
        if(result.summary.blockers?.length)throw Error(result.summary.blockers.join('、'));
        say(`#${order.orderId}　${result.summary.changes.length?'待补填 '+[...new Set(result.summary.changes)].join('、'):'字段已核对，无需补填'}。\n\n`);
        order.status='ready';
      });
      if(orders.some(o=>o.status==='ready'))return ask('final',reviewQuestion());
      batch.stage='done';return say(`成功 0 单。${failureSummary(orders)}`);
    }
  }
  // 旧版本停在「确认商品图」的批次也直接继续出图。
  if(ship&&['prepare','galleries'].includes(batch.stage)){
    // 第二步：若有旧批次遗留的 listed 订单，按同 listing 归组并行出图。
    await renderInListingWaves(orders.filter(o=>o.status==='listed'));
    if(orders.some(o=>o.status==='ready')){
      const localReady = orders.filter(o => o.localComplete && ['saved', 'shipment-check'].includes(o.status));
      const extra = localReady.length ? `\n\n${idList(localReady)} 本地材料齐全并已完成申请前核对，待其余订单保存后可一并申请运单号。` : '';
      return ask('samples',reviewQuestion() + extra);
    }
    const question=shipmentQuestion();
    if(question)return ask('final',[failureSummary(orders),question].filter(Boolean).join('\n\n'));
    return ask('done',orders.some(o=>['artwork-process','inscription','listing-retry'].includes(o.status)) ? failureSummary(orders) : `成功 0 单。${failureSummary(orders)}`);
  }
  if(!canInterpretOrderReply(batch,msg,history))return;
  const retrySave=retryableJpgOrder(batch,msg);
  if(retrySave){
    retrySave.status='ready';
    delete retrySave.error;
    batch.stage='samples';
  }
  const retryFailed = ship && !recheckOrderIds && !correctInscription
    ? (retryOrderIds?.length ? retryOrderIds : batchFailedRetryIds(batch, msg))
    : [];
  if (retryFailed.length) {
    const targets = orders.filter(o => o.status === 'failed' && retryFailed.includes(o.orderId));
    if (targets.length) {
      for (const order of targets) {
        const previous={...order};
        delete order.error;
        delete order.status;
        delete order.localArtworkChecked;
        delete order.localComplete;
        delete order.localCompleteIndices;
        delete order.listingRetryIndex;
        delete order.listingVerification;
        delete order.previewStartedAt;
        order.stage = 'prepare';
        order.index = 0;
        order.proofs = [];
        order.examples = [];
        await prepareOneShipOrder(order, null);
        const resume=order.status==='listed' && resumableProofCount(previous,order);
        if(resume){
          order.proofs=previous.proofs.slice(0,resume);
          order.examples=previous.examples.slice(0,resume);
          order.listingRetryIndex=resume;
          say(`#${order.orderId} 已核对前 ${resume} 件预览，从第 ${resume+1} 件继续。\n\n`);
        }
      }
      const listed = targets.filter(o => o.status === 'listed');
      if (listed.length) {
        showOrderListings(listed);
        for (const order of listed) {
          signal.throwIfAborted();
          await renderListed(order, null);
        }
      }
      if (orders.some(candidate => candidate.status === 'ready')) {
        const localReady = orders.filter(o => ['saved', 'shipment-check'].includes(o.status));
        const extra = localReady.length ? `\n\n${idList(localReady)} 已完成申请前核对，可直接点击申请运单号或在其余订单保存后一并申请。` : '';
        return ask('samples', reviewQuestion() + extra);
      }
      const question = shipmentQuestion();
      return ask(question ? 'final' : 'done', [failureSummary(orders), question].filter(Boolean).join('\n\n'));
    }
  }
  if (ship && !recheckOrderIds && !correctInscription && batchListingRetry(batch,msg,history)) {
    const pending=pendingListingRetries(batch);
    const orderId=listingRetryOrderId(batch,msg,history);
    const order=orderId ? pending.find(candidate=>candidate.orderId===orderId) : pending.length===1 ? pending[0] : null;
    if (!order) return say(`请回复需要重试的订单号（${idList(pending)}），例如「#${pending[0].orderId} 重试」。`);
    if (batch.stage==='done') batch.stage='listing-retry';
    await attempt(order,()=>withProgress(order,async()=>{
      await prepareShipment(order,signal,false,{workspace,sharedListings});
      order.status='listed';
      delete order.error;
      delete order.listingVerification;
    }));
    if (order.status==='listed') {
      showOrderListings([order]);
      await renderListed(order);
    }
    if (orders.some(candidate=>candidate.status==='ready')) return ask('samples',reviewQuestion());
    const question=shipmentQuestion();
    return ask(question?'final':'done',[failureSummary(orders),question].filter(Boolean).join('\n\n'));
  }
  const processChanges = !correctInscription && !recheckOrderIds ? batchArtworkProcessReply(batch,msg) : [];
  const clarifying = processChanges.length ? [] : batchInscriptionTargets(batch,msg,correctInscription);
  if (correctInscription && !clarifying.length) return say('请注明需要纠正读法的未保存订单号。');
  if (!recheckOrderIds && (processChanges.length || clarifying.length)) {
    const processOrders = [...new Set(processChanges.map(({ target }) => target.order))];
    for (const order of processOrders) await attempt(order,()=>
      prepareArtwork(order,processChanges.filter(({ target })=>target.order===order)));
    if (batch.craftOnly) return finishCraftCheck();
    for (const order of clarifying) await attempt(order,async()=>{
      if (order.status==='ready') beginInscriptionCorrection(order,order.items.map((_,index)=>index));
      order.status='inscription';
      await reviewShipmentInscription(order,reviewInscription,signal,msg.text,text=>say(`${text}\n\n`));
      if (order.stage==='inscription') return;
      await prepareShipment(order,signal,false,{workspace,sharedListings});
      order.status='listed';
    });
    const listed=[...processOrders,...clarifying].filter(order=>order.status==='listed');
    showOrderListings(listed);
    for (const order of listed) await renderListed(order);
    if (orders.some(order=>order.status==='ready')) return ask('samples',reviewQuestion());
    const question=shipmentQuestion();
    return ask(question?'final':'done',[failureSummary(orders),question].filter(Boolean).join('\n\n'));
  }
  if (batch.stage==='inscription') return ask('inscription','请注明需要确认的订单号和具体刻字。');
  if (batch.stage==='artwork-process') return ask('artwork-process','');
  if (batch.stage==='listing-retry') return ask('listing-retry',pendingListingRetries(batch).map(order=>`#${order.orderId} ${order.error}`).join('\n\n'));
  const samples=batch.stage==='samples';
  const directRecheckIds = ship && !correctInscription ? (recheckOrderIds || batchDirectRecheckIds(batch, msg)) : [];
  if(ship && ['samples','final'].includes(batch.stage) && directRecheckIds.length){
    const candidates=orders.filter(o=>['saved','shipment-check'].includes(o.status)&&directRecheckIds.includes(o.orderId));
    for(const order of candidates)await preflight(order);
    const question=shipmentQuestion();
    if (samples && orders.some(o=>o.status==='ready')) return ask('samples',[failureSummary(orders),question,reviewQuestion()].filter(Boolean).join('\n\n'));
    return ask(question?'final':'done',[failureSummary(orders),question].filter(Boolean).join('\n\n'));
  }
  const directSampleApproveIds = retrySave ? [retrySave.orderId] :
    ship && ['samples','final'].includes(batch.stage) && !correctInscription ? batchDirectSampleApproveIds(batch, msg) : [];
  const saveSamplesNow = directSampleApproveIds.length > 0;
  const directShipInSamples = ship && samples && !saveSamplesNow && !correctInscription ? batchDirectShipIds(batch, msg) : [];
  const submitSavedNow = directShipInSamples.length > 0;
  const candidates=submitSavedNow
    ? orders.filter(o=>o.status==='saved' && directShipInSamples.includes(o.orderId))
    : saveSamplesNow
      ? orders.filter(o=>o.status==='ready' && directSampleApproveIds.includes(o.orderId))
      : orders.filter(o=>o.status===(ship&&!samples?'saved':'ready'));
  if(ship && !samples && !saveSamplesNow && !candidates.length)return say(shipmentQuestion());
  const parsed=submitSavedNow || saveSamplesNow
    ? {actions:candidates.map(({orderId})=>({orderId,type:'approve'}))}
    : orderConfirmation(batch,msg,history)
      ? {actions:candidates.map(({orderId})=>({orderId,type:'approve'}))}
      : await interpretReview({stage:batch.stage,action,candidates,lastRevisedOrderId:batch.lastRevisedOrderId||null,history,userText:msg.text,signal});
  const replyText=typeof parsed?.reply==='string'?parsed.reply.trim():'';
  if(replyText)say(`${replyText}\n\n`);
  const validActions=[];
  const seen=new Set();
  for(const act of Array.isArray(parsed?.actions)?parsed.actions:[]){
    const id=String(act?.orderId||'').replace(/^#/,'').trim();
    const type=act?.type;
    if(!id||seen.has(id)||!candidates.some(o=>o.orderId===id))continue;
    if(!['approve','skip','revise'].includes(type))continue;
    if(type==='revise'){
      const order=candidates.find(o=>o.orderId===id);
      if(!samples||!act.changes||!Object.keys(act.changes).length)continue;
      if(act.itemIndex!=null&&(!Number.isInteger(act.itemIndex)||!order.items[act.itemIndex]))continue;
    }
    seen.add(id);
    validActions.push({...act,orderId:id});
  }
  if(!validActions.length){
    if(!replyText)say(candidates.length?`当前待确认 ${idList(candidates)}，请说明要通过的订单或具体修改意见。`:shipmentQuestion());
    return;
  }
  const revisedIds=[];
  for(const act of validActions){
    const order=candidates.find(o=>o.orderId===act.orderId);
    if(!order)continue;
    if(act.type==='skip'){order.status='skipped';continue;}
    await attempt(order,async()=>{
      if(act.type==='revise'){
        const indices=Number.isInteger(act.itemIndex)&&act.itemIndex>=0&&act.itemIndex<order.items.length
          ?[act.itemIndex]
          :Array.from({length:order.items.length},(_,i)=>i);
        if (order.localCompleteIndices?.length) {
          order.localCompleteIndices = order.localCompleteIndices.filter(idx => !indices.includes(idx));
        }
        for(const i of indices){
          order.index=i;
          order.example=order.examples[i];
          order.stage='exampleApproval';
          applyOrderRevision(order,i,act.changes||{},act.target);
          await renderItem(order,history,workspace,signal,match,event,true,reviewVisual);
        }
        batch.lastRevisedOrderId=order.orderId;
        revisedIds.push(order.orderId);
      }else if((samples || saveSamplesNow) && !submitSavedNow){
        const completeSet = new Set(order.localCompleteIndices || []);
        const pending=order.items.map((_,i)=>i).filter(i=>!completeSet.has(i)&&!isCurrentShopArtwork(order.proofs[i]));
        if(pending.length){
          for(const i of pending){
            order.index=i;
            order.example=order.examples[i];
            order.adjustment=order.adjustments?.[i];
            order.stage='exampleApproval';
            await renderItem(order,history,workspace,signal,match,event,true,reviewVisual);
          }
          revisedIds.push(order.orderId);
          return;
        }
        say(`正在从 Canva 下载 #${order.orderId} 的 20 × 20 cm JPG。\n\n`);
        for(let i=0;i<order.items.length;i++){
          if (completeSet.has(i)) continue;
          const files=await exportFiles({history},workspace,signal,order,i);
          order.files=[...new Set([...order.files,...files])];
        }
        order.status='saved';order.stage='final';event({type:'workspace-changed'});
        say(`#${order.orderId} 已保存\n${order.files.map(f=>'- '+f).join('\n')}\n\n`);
      }else{
        order.status='submitting';event({type:'checkpoint'});say(`正在${ship?'申请运单号':'准备配对和报关'} #${order.orderId}。\n\n`);
        const res=await submitConfirmedOrder(order,signal,reviewPending,recordOrderWrite,onShipmentCheck);
        if (!ship) {
          const card=res.data;
          const callId=randomUUID();
          event({type:'tool-call',callId,name:'order_action_step',args:{}});
          event({type:'tool-result',callId,name:'order_action_step',ok:true,data:card},res.summary);
          order.status=card.packages.some(pkg=>['ready','pending'].includes(pkg.status))?'review-card':card.packages.every(pkg=>pkg.status==='planned')?'planned':'failed';
          if (order.status==='failed') order.error=res.summary.message;
          say(`${res.summary.message}\n\n`);
          return;
        }
        if(res.summary.logisticsError){
          order.status='failed';order.error=res.summary.logisticsError;
          say(`#${order.orderId} ${order.error}\n\n`);
          return;
        }
        if(res.summary.stage==='shipment-check'){
          order.status='shipment-check';
          say(`${res.summary.message}\n\n`);
          return;
        }
        if(res.summary.rehearsal||res.summary.requiresConfirmation){
          order.status='saved';
          order.submitResult=res.summary;
          const text=String(res.summary.message||'');
          say(`${res.summary.intercepted && !text.includes('演练：已拦截，未提交')?'演练：已拦截，未提交。':''}${text}\n\n`);
          return;
        }
        order.status='done';
        order.submitResult=res?.summary||null;
        say(`#${order.orderId}：${res?.summary?.message||(ship?'店小秘已接受运单号申请。':'店小秘已审核该订单。')}\n\n`);
      }
    });
  }
  const remaining=candidates.filter(o=>o.status===(ship&&!samples&&!saveSamplesNow?'saved':'ready'));
  if(remaining.length){
    if(revisedIds.length)return ask(batch.stage,`已按意见更新 ${revisedIds.map(id=>'#'+id).join('、')} 预览。待确认 ${idList(remaining)}，是否通过并保存 JPG？如需继续调整请直接说明。`);
    if(ship&&!samples&&!saveSamplesNow)return ask('final',shipmentQuestion());
    return ask(batch.stage,`待确认 ${idList(remaining)}。${samples||saveSamplesNow?'这些样品是否通过并保存 JPG？如需修改请直接说明。':'是否补填并准备配对和报关？'}`);
  }
  const skipped=orders.filter(o=>o.status==='skipped');
  const summary=()=>`${failureSummary(orders)}${skipped.length?`跳过 ${idList(skipped)}。`:''}`;
  if((samples || saveSamplesNow) && !submitSavedNow){
    const saved=orders.filter(o=>o.status==='saved'&&!o.shipmentPrepared&&(!retrySave||o===retrySave));
    for(const order of saved)await preflight(order);
    const stillReady=orders.filter(o=>o.status==='ready');
    const question=shipmentQuestion();
    const parts=[`已保存 ${saved.length} 单。${summary()}`,question,stillReady.length?`待确认保存：${idList(stillReady)}。`:''].filter(Boolean);
    return ask(stillReady.length?'samples':(question?'final':'done'),parts.join('\n\n'));
  }
  if(submitSavedNow){
    const completed=candidates.filter(o=>o.status==='done');
    const intercepted=completed.filter(o=>o.submitResult?.intercepted).length;
    const stillReady=orders.some(o=>o.status==='ready');
    const question=shipmentQuestion();
    const msgText=`已申请运单号 ${completed.length-intercepted} 单。${intercepted?`测试拦截 ${intercepted} 单。`:''}${summary()}${question?`\n\n${question}`:''}`;
    return ask(stillReady?'samples':(question?'final':'done'),msgText);
  }
  if (!ship) {
    batch.stage=orders.some(o=>o.status==='review-card')?'review-card':'done';
    if(summary())say(summary());
    return;
  }
  const completed=orders.filter(o=>o.status==='done');
  const intercepted=completed.filter(o=>o.submitResult?.intercepted).length;
  const question=shipmentQuestion();
  return ask(question?'final':'done',`已申请运单号 ${completed.length-intercepted} 单。${intercepted?`测试拦截 ${intercepted} 单。`:''}${summary()}${question?`\n\n${question}`:''}`);
}
