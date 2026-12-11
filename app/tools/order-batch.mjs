import { randomUUID } from 'node:crypto';
import { ArtworkListingError } from '../../lib/order-artwork.mjs';
import { reviewedProductExample } from '../../lib/canva-editor.mjs';
import { isCurrentShopArtwork } from '../../lib/canva-layout.mjs';
import { missingShopCanvaMaterial } from '../../lib/shop-canva-project.mjs';
import { artworkProcessQuestion, artworkProcessReply } from '../sku/artwork-categories.mjs';
import { startOrderAction, orderActionStep, prepareShipment, shipmentListings, shipmentCanvaProject, exportFiles, applyOrderRevision, submitConfirmedOrder, prepareShipmentConfirmation, canInterpretOrderReply, orderConfirmation, listingRetryOrderId, recordListingVerification, beginInscriptionCorrection, reviewShipmentInscription, inscriptionQuestion } from './order-actions.mjs';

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
const shipmentPrepStatus=order=>['artwork-process','inscription'].includes(order.stage)?order.stage:'listed';

export function batchListingRetry(batch,msg,history) {
  return pendingListingRetries(batch).length>0 && listingRetryOrderId(batch,msg,history)!==undefined;
}

export function batchArtworkProcessReply(batch,msg) {
  if (batch.action!=='ship' || msg.attachments?.length || !msg.text?.trim()) return [];
  return artworkProcessReply(pendingArtworkProcesses(batch),msg.text);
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
function showListings(orders,event,say) {
  const shown=new Map();
  for(const order of orders){
    const listings=shipmentListings(order);
    for(const [index,item] of order.items.entries()){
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

async function renderItem(flow,history,workspace,signal,match,event,revision,reviewVisual) {
  // The single-order matcher reads the Etsy image from this item's temporary history.
  const local={orderAction:flow,history:[history.findLast(m=>m.role==='user')]};
  const onCanvaProgress=text=>event({type:'text-delta',text:`#${flow.orderId} ${text}\n\n`});
  const step=(args,stepSignal=signal)=>orderActionStep(local,args,workspace,stepSignal,{batch:true,onCanvaProgress,reviewVisual});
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
      if(flow.stage==='chooseTemplate')await match(reference,step,flow,signal);
    }
    if(flow.stage!=='exampleApproval') {
      if(project)throw missingShopCanvaMaterial(project,item,'与 Etsy 图册一致的可核实样例或字体、图案选项');
      throw Error(`在 Canva 里没找到 ${item.title||item.sku} 的可核实刻字样例`);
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

export async function runOrderBatch({batch,history,workspace,signal,event,match,interpretReview,reviewInscription,reviewVisual,reviewPending,recordOrderWrite,onShipmentCheck,onArtworkStart,recheckOrderIds,correctInscription}) {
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
      order.status='failed';order.error=error.message;say(`#${order.orderId} 失败：${order.error}\n\n`);
    }
  };
  const preflight=order=>attempt(order,async()=>{
    const result=await prepareShipmentConfirmation(order,signal,recordOrderWrite,onShipmentCheck);
    if(result.logisticsError){order.status='failed';order.error=result.logisticsError;return;}
    order.shipmentPrepared = true;
    order.status=result.stage==='final'?'saved':'shipment-check';
  });
  const shipmentQuestion=()=>{
    const ready=orders.filter(o=>o.status==='saved');
    const pending=orders.filter(o=>o.status==='shipment-check');
    const blocks=[
      ...[...ready,...pending].map(o=>[o.preShip?.text,o.logisticsLabel&&`#${o.orderId} 物流：${o.logisticsLabel}`].filter(Boolean).join('\n\n')),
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
  const prepareArtwork=async(order,processChanges)=>{
    await prepareShipment(order,signal,false,{reviewInscription,onArtworkProcessMessage,onArtworkStart,processChanges,craftOnly:batch.craftOnly});
    if (!batch.craftOnly) {
      order.status=shipmentPrepStatus(order);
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
    showListings(listed,event,say);
    say(`已打开 ${listed.length} 单的 Etsy 商品页（${idList(listed)}），接着去 Canva 出图。\n\n`);
  };
  const renderListed = order => attempt(order,()=>withProgress(order,async()=>{
    order.index=order.listingRetryIndex ?? 0;
    delete order.listingRetryIndex;
    for(;order.index<order.items.length;order.index++){
      for(let tries=0;;tries++){
        order.stage='source';
        try { await renderItem(order,history,workspace,signal,match,event,false,reviewVisual); break; }
        catch(error){
          signal.throwIfAborted();
          if (error instanceof ArtworkListingError) throw error;
          const stageName=stages[order.stage]||'生成预览';
          const retryable=tries<1 && /未就绪|超时|尚未加载|透明背景|连接已中断|未到达指定页面|未切换至第/.test(error.message);
          if(!retryable)throw Error(`${stageName}失败（第 ${order.index+1} 件）：${error.message}`);
          say(`#${order.orderId} 第 ${order.index+1} 件在「${stageName}」遇到瞬时异常（${error.message}），重试一次。\n\n`);
        }
      }
    }
    order.status='ready';
  }));
  if(batch.stage==='prepare'){
    const pending=orders.filter(o=>!o.status);
    for(const order of pending)await attempt(order,async()=>{
      if(ship){
        // 先核对工艺，只有雕刻订单进入刻字自审并读取商品图册。
        await withProgress(order,async()=>{
          order.index=0;
          for(let tries=0;;tries++){
            try { await prepareArtwork(order); break; }
            catch(error){
              signal.throwIfAborted();
              if(error instanceof ArtworkListingError || tries>=1 || !/超时|连接已中断|未就绪|HTTP 5\d\d/.test(error.message))throw error;
              say(`#${order.orderId} ${stages[order.stage]||'读取订单'}遇到瞬时异常（${error.message}），重试一次。\n\n`);
            }
          }
        });
        return;
      }
      const result=await orderActionStep({history,orderAction:order},{},workspace,signal,{batch:true});
      if(result.summary.blockers?.length)throw Error(result.summary.blockers.join('、'));
      say(`#${order.orderId}　${result.summary.changes.length?'待补填 '+[...new Set(result.summary.changes)].join('、'):'字段已核对，无需补填'}。\n\n`);
      order.status='ready';
    });
    if(ship){
      if (batch.craftOnly) return finishCraftCheck();
      showOrderListings(orders.filter(o=>o.status==='listed'));
    }else{
      if(orders.some(o=>o.status==='ready'))return ask('final',reviewQuestion());
      batch.stage='done';return say(`成功 0 单。${failureSummary(orders)}`);
    }
  }
  // 旧版本停在「确认商品图」的批次也直接继续出图。
  if(ship&&['prepare','galleries'].includes(batch.stage)){
    // 第二步：展示商品图后去 Canva 找样例做图。
    for(const order of orders.filter(o=>o.status==='listed'))await renderListed(order);
    if(orders.some(o=>o.status==='ready'))return ask('samples',reviewQuestion());
    return ask('done',orders.some(o=>['artwork-process','inscription','listing-retry'].includes(o.status)) ? failureSummary(orders) : `成功 0 单。${failureSummary(orders)}`);
  }
  if(!canInterpretOrderReply(batch,msg,history))return;
  if (ship && !recheckOrderIds && !correctInscription && batchListingRetry(batch,msg,history)) {
    const pending=pendingListingRetries(batch);
    const orderId=listingRetryOrderId(batch,msg,history);
    const order=orderId ? pending.find(candidate=>candidate.orderId===orderId) : pending.length===1 ? pending[0] : null;
    if (!order) return say(`请回复需要重试的订单号（${idList(pending)}），例如「#${pending[0].orderId} 重试」。`);
    if (batch.stage==='done') batch.stage='listing-retry';
    await attempt(order,()=>withProgress(order,async()=>{
      await prepareShipment(order,signal,false);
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
      await prepareShipment(order,signal,false);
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
  if(ship && batch.stage==='final' && (recheckOrderIds || /^重新核对[。！! ]*$/u.test(msg.text.trim()))){
    const candidates=orders.filter(o=>recheckOrderIds ? ['saved','shipment-check'].includes(o.status)&&recheckOrderIds.includes(o.orderId) : o.status==='shipment-check');
    for(const order of candidates)await preflight(order);
    const question=shipmentQuestion();
    return ask(question?'final':'done',[failureSummary(orders),question].filter(Boolean).join('\n\n'));
  }
  const candidates=orders.filter(o=>o.status===(ship&&!samples?'saved':'ready'));
  if(ship && !samples && !candidates.length)return say(shipmentQuestion());
  const parsed=orderConfirmation(batch,msg,history)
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
        for(const i of indices){
          order.index=i;
          order.example=order.examples[i];
          order.stage='exampleApproval';
          applyOrderRevision(order,i,act.changes||{},act.target);
          await renderItem(order,history,workspace,signal,match,event,true,reviewVisual);
        }
        batch.lastRevisedOrderId=order.orderId;
        revisedIds.push(order.orderId);
      }else if(samples){
        const pending=order.items.map((_,i)=>i).filter(i=>!isCurrentShopArtwork(order.proofs[i]));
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
  const remaining=candidates.filter(o=>o.status===(ship&&!samples?'saved':'ready'));
  if(remaining.length){
    if(revisedIds.length)return ask(batch.stage,`已按意见更新 ${revisedIds.map(id=>'#'+id).join('、')} 预览。待确认 ${idList(remaining)}，是否通过并保存 JPG？如需继续调整请直接说明。`);
    if(ship&&!samples)return ask('final',shipmentQuestion());
    return ask(batch.stage,`待确认 ${idList(remaining)}。${samples?'这些样品是否通过并保存 JPG？如需修改请直接说明。':'是否补填并准备配对和报关？'}`);
  }
  const skipped=orders.filter(o=>o.status==='skipped');
  const summary=()=>`${failureSummary(orders)}${skipped.length?`跳过 ${idList(skipped)}。`:''}`;
  if(samples){
    const saved=orders.filter(o=>o.status==='saved'&&!o.shipmentPrepared);
    for(const order of saved)await preflight(order);
    const question=shipmentQuestion();
    return ask(question?'final':'done',`已保存 ${saved.length} 单。${summary()}${question?`\n\n${question}`:''}`);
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
