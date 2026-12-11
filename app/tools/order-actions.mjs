import path from 'node:path';
import { appendFile, copyFile, lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { verifyPrintJpeg } from '../../lib/print-jpeg.mjs';
import { orderArtworkPath } from '../main/workspace.mjs';
import { etsyOrder, getOrderDetail, resolveArtworkOrder } from './orders-tools.mjs';
import { discoverEnvs } from '../../lib/ads.mjs';
import { dxmOrderPage, dxmSearch, evaluateDxmPage, formatPreShipSummary, preShipCompare } from '../../lib/dxm.mjs';
import { applyCountryLogistics, getActiveLogisticsSettings, logisticsSummary, packageKey } from '../main/logistics-settings.mjs';
import { activePackages, reconcileAudit, submitPackageForm } from '../../lib/dxm-actions.mjs';
import { ArtworkListingError, artworkItems, artworkSampleFields, listingOptions, mergeElementTransform } from '../../lib/order-artwork.mjs';
import { isCurrentShopArtwork } from '../../lib/canva-layout.mjs';
import { rememberCanvaExample, canvaPageIndex, canvaProjects, reviewedGallery, reviewedExample, reviewedProductExample, previewCanvaExample, resolveCanvaOptions, createCanvaProof, exportCanvaProofJpegs, galleryAssetSet, readShopCanvaExample } from '../../lib/canva-editor.mjs';
import { galleryAssetSet as shopGalleryAssetSet, missingShopCanvaMaterial, readShopCanvaProject, shopCanvaExample, shopCanvaPreviewHints, shopCanvaSource } from '../../lib/shop-canva-project.mjs';
import { pageKey } from '../../lib/page-url.mjs';
import { defaultCacheDir } from '../shops/cache.mjs';
import { numberedEngravingRule, readShopSettings, rememberEngravingRule } from '../shops/shop-settings.mjs';
import { artworkProcessQuestion, artworkProcessReply, shipmentProcessReview } from '../sku/artwork-categories.mjs';
import { loadProductSheet } from '../sku/product-sheet.mjs';

const cfg={dxm:{cdpPort:9222}};
const active=new Set();
const listingCache=new WeakMap();
const exampleCache=new WeakMap();
const materialCache=new WeakMap();
const interceptedShipments=[];

function proofMaterials(flow,item) {
  const cache=materialCache.get(flow)||new Map();
  materialCache.set(flow,cache);
  const texts=[...new Set(flow.items.filter(other=>other.listingId===item.listingId&&other.font===item.font&&other.design===item.design).map(other=>other.text))];
  return {cache,texts};
}

export async function shipmentCanvaProject(flow) {
  const name=flow.envId && readShopSettings(flow.envId).canvaProject;
  if(!name)return null;
  // The manifest caches reviewed references. The setting still scopes comparison when it is unavailable.
  const project=await readShopCanvaProject(defaultCacheDir(),flow.shopName).catch(()=>null);
  if(project?.source.name===name)return project;
  return {shopName:flow.shopName,source:shopCanvaSource(flow.shopName,name),products:[]};
}

async function shopCanvaCard(project,item,signal) {
  const {source,shopName}=project;
  if(source.url)return {name:source.name,label:source.name,url:source.url,projectShop:shopName};
  const cards=await canvaProjects(signal,item,source.name).catch(error=>{
    signal.throwIfAborted();
    throw missingShopCanvaMaterial(project,item,'可核实的店铺设计',error);
  });
  if(cards.length!==1)throw missingShopCanvaMaterial(project,item,'唯一同名的店铺设计');
  return {...cards[0],projectShop:shopName};
}

function shopCanvaMatches(project,card,example) {
  const key=pageKey(project.source.url||card?.url);
  return example?.projectShop===project.shopName&&example.template===project.source.name&&
    key?.startsWith('canva:edit:')&&key===pageKey(example.templateUrl);
}

function skipArtworkAds(flow,project) {
  return Boolean(project) || flow.orderSource==='dxm';
}

async function artworkListing(flow,item,project) {
  const listing=await listingOptions(flow.envId,item.listingId,flow.shopName,{skipAds:skipArtworkAds(flow,project),verifyInEdge:true});
  if (flow.listingVerification?.listingId===item.listingId) delete flow.listingVerification;
  return listing;
}

export function getInterceptedShipments(){return [...interceptedShipments];}
export function clearInterceptedShipments(){interceptedShipments.length=0;}

function uncheckedEtsyFields(etsy,packageCount) {
  const fields=[];
  const address=etsy?.address;
  for(let i=0;i<Math.max(packageCount,1);i++){
    const prefix=packageCount>1?`包裹 ${i+1} `:'';
    if(!address?.name?.trim())fields.push(prefix+'收件人姓名');
    if(!address?.line1?.trim()&&!address?.line2?.trim())fields.push(prefix+'地址');
    if(!address?.country?.trim()||!Object.hasOwn(address,'zip'))fields.push(prefix+'国家/邮编');
    if(!address||!Object.hasOwn(address,'phone'))fields.push(prefix+'电话');
  }
  const items=etsy?.items;
  if(!items?.length||items.some(item=>!item.sku||!(Number(item.quantity)>0)))fields.push('商品 SKU/数量');
  if(!items?.length||items.some(item=>!Array.isArray(item.props)))fields.push('个性化文字/Font/Design');
  if(!etsy||!Object.hasOwn(etsy,'note'))fields.push('备注');
  return fields;
}

async function readPreShipOrder(flow,signal){
  let etsy=null,dxm=null,etsyError='',dxmError='';
  try{
    ({order:etsy}=await etsyOrder(flow.envId,flow.orderId,signal,{discoverAds:discoverEnvs}));
  }catch(error){signal?.throwIfAborted();etsyError=`Etsy 快照读取失败：${error.message}`;}
  try{
    dxm=await dxmSearch(cfg,flow.orderId);
    const activeIds=flow.packages||[];
    if(activeIds.length){
      dxm={...dxm,packages:(dxm.packages||[]).filter(p=>activeIds.includes(String(p.id)))};
      if(dxm.packages.length!==activeIds.length)throw Error('当前包裹与已确认的包裹不一致');
    }
  }catch(error){signal?.throwIfAborted();dxmError=`店小秘读取失败：${error.message}`;}
  const packageCount=dxm?.packages?.length||0;
  let unchecked=uncheckedEtsyFields(etsy,packageCount||flow.packages?.length||0);
  if(etsy&&unchecked.length&&(await discoverEnvs()).some(env=>env.envId===flow.envId))unchecked=[];
  signal?.throwIfAborted();
  let check;
  if(!etsy){
    check={allMatch:false,matched:[],mismatches:[]};
  }else if(dxmError){
    check={allMatch:false,matched:[],mismatches:[{field:'核对读取',etsy:'已读到',dxm:dxmError}]};
  }else{
    check=preShipCompare(etsy,dxm);
    if(unchecked.length){
      const fields=new Set(unchecked);
      check={allMatch:false,matched:check.matched.filter(field=>!fields.has(field.replace(/（均无）$/,''))),
        mismatches:check.mismatches.filter(row=>!fields.has(row.field))};
    }
  }
  const text=[formatPreShipSummary(flow.orderId,check),unchecked.length?`- 未核对：${unchecked.join('、')}`:'',
    etsyError,!etsy&&dxmError].filter(Boolean).join('\n');
  const readable=Boolean(etsy&&packageCount&&!dxmError&&!unchecked.length);
  return {etsy,check:{...check,unchecked,text,readable}};
}

export async function preShipCheckOrder(flow,signal){
  return (await readPreShipOrder(flow,signal)).check;
}

function gallerySignature(item,listing){
  item.galleryAssets=galleryAssetSet(listing);
  const assets=sign(listing.assets||[]);
  return listing.assets?.length&&(!reviewedGallery(item)||reviewedGallery(item,assets))?assets:signPicture(listing.dataUrl);
}
export function shipmentSignature(items,packages) {
  const artwork=items.map(({image,...item})=>item);
  const attributes=packages.flatMap(pkg=>(pkg.productList||[]).map(product=>[product.quantity,(product.attrList||[]).map(({pName,pValue})=>[pName,pValue])]));
  return sign([artwork,attributes]);
}
function inscriptionParseOptions(semantics) {
  if (semantics === undefined) return undefined;
  return {
    numberedInscription: semantics.split('\n').some(rule => rule.trim() === numberedEngravingRule),
    includeInscriptionReview: true,
  };
}

async function checkShipmentProcess(flow,signal,{processChanges=[],onArtworkProcessMessage}) {
  const {detail,packages,order,source,notice,fetchedAt}=await resolveArtworkOrder({
    envId:flow.envId,orderId:flow.orderId,selectPackages:detail=>activePackages(detail,'ship'),readEtsy:etsyOrder,
    readDxm:getOrderDetail,discoverAds:discoverEnvs,
  },signal);
  const sheet = await loadProductSheet().catch(() => null);
  signal?.throwIfAborted();
  const etsy = source === 'etsy' ? order : undefined;
  const processes = shipmentProcessReview(packages, etsy, sheet);
  const decisions = { ...flow.artworkProcessDecisions };
  for (const { target: { index }, process } of processChanges) {
    const previous = flow.artworkProcesses[index];
    decisions[index] = { evidence: sign(previous), process };
  }
  const conflicts = processes.flatMap(({ conflict }, index) => conflict ? [`#${flow.orderId} 第 ${index + 1} 件 ${conflict}`] : []);
  const conflictNotice = conflicts.join('\n');
  if (conflictNotice && flow.artworkProcessNotice !== conflictNotice) onArtworkProcessMessage?.(conflictNotice);
  flow.artworkProcessNotice = conflictNotice;
  flow.artworkProcessDecisions = {};
  flow.artworkProcesses = processes.map((item, index) => {
    const decision = decisions[index];
    if (item.process || !decision || decision.evidence !== sign(item)) return item;
    flow.artworkProcessDecisions[index] = decision;
    return { ...item, process: decision.process, evidence: `${item.evidence}；你已确认${decision.process}` };
  });
  if (flow.artworkProcesses.some(item => item.process !== '雕刻')) {
    flow.stage = 'artwork-process';
    return;
  }
  return {detail,packages,etsy,source,notice,fetchedAt};
}

async function beginShipmentArtwork(flow,signal,{reviewInscription,processChanges,onArtworkProcessMessage,onArtworkStart,craftOnly}) {
  const checked = await checkShipmentProcess(flow,signal,{processChanges,onArtworkProcessMessage});
  if (!checked || craftOnly) return;
  onArtworkStart?.();
  const {detail,packages,etsy,source,notice,fetchedAt} = checked;
  const semantics = reviewInscription ? readShopSettings(flow.envId).engravingSemantics : undefined;
  let items;
  try {
    // The fallback order is projected from these very packages. Read each raw item without matching it back to itself by SKU.
    items=artworkItems(packages,etsy,inscriptionParseOptions(semantics));
    if(!items.length)throw Error('订单没有商品明细');
  }catch(error){
    if(source==='dxm')throw Error(`${notice}。${error.message}`,{cause:error});
    throw error;
  }
  flow.items=items;
  flow.orderSource=source;
  flow.orderFetchedAt=fetchedAt;
  flow.orderNotice=notice;
  flow.packages=packages.map(p=>String(p.id)).sort();
  flow.shopName=detail.shop.etsyName;
  flow.displayShopName=String(detail.shop.name || detail.shop.etsyName || '').trim();
  flow.signature=shipmentSignature(items,packages);
  if (reviewInscription) {
    flow.engravingSemantics = semantics;
    flow.inscriptionPending = items.map((_, index) => ({ index }));
    flow.stage = 'inscription';
  } else {
    flow.stage = 'source';
  }
}

function inscriptionValues(item, result) {
  const values = { font: result?.font ?? item.font, design: result?.design ?? item.design, text: result?.text ?? item.text };
  const limits = item.inscriptionReview.limits;
  for (const key of ['font', 'design']) {
    const number = values[key];
    if (!Number.isSafeInteger(number) || number < 1 || number > (limits?.[key] ?? Infinity)) return null;
  }
  if (typeof values.text !== 'string' || !values.text.trim() || /[\u0000-\u0008\u000B\u000C\u000E-\u001F�]/u.test(values.text)) return null;
  values.text = values.text.replace(/\r\n?/gu, '\n');
  return values;
}

function containsRequestedInscriptionLines(request, original, text) {
  const lines = text.split('\n');
  if (lines.length < 2 || lines.some(line => !line.trim())) return false;
  return lines.some(line => request.includes(line)) && lines.every(line => request.includes(line) || original.includes(line));
}

export function inscriptionQuestion(flow) {
  return flow.inscriptionPending.map(({ index, reason, proposed }) => {
    const item = flow.items[index];
    const { font, design, text } = proposed ?? item;
    const where = `#${flow.orderId}${flow.items.length > 1 ? ` 第 ${index + 1} 件` : ''}`;
    return `${where} ${item.sku || ''} 刻字待确认。候选：Font ${font}、Design ${design}、刻字「${text}」。${reason}。请带单号回复正确的字体、图案和刻字，或明确回复按候选出图。`;
  }).join('\n\n');
}

export function beginInscriptionCorrection(flow, indices = [flow.index]) {
  const pending = indices.filter(index => flow.items[index]?.inscriptionReview?.inputs.length)
    .map(index => ({ index, correction: true }));
  if (!pending.length) throw Error('当前样品没有刻字原文，请重新打开订单出图后纠正读法');
  flow.inscriptionPending = pending;
  flow.stage = 'inscription';
  delete flow.reviewed;
}

function reusableInscriptionRule(rule, reviewed, text) {
  if (typeof rule !== 'string' || !reviewed?.inputs.length) return false;
  const normalized = rule.normalize('NFKC').toLowerCase();
  if (/\d{5,}|https?:\/\/|\S+@\S+/iu.test(normalized)) return false;
  const privateValues = [...reviewed.inputs.map(input => input.value), reviewed.text, text];
  if (privateValues.some(value => {
    const literal = value.normalize('NFKC').trim().toLowerCase();
    return literal.length >= 3 && normalized.includes(literal);
  })) return false;
  // Reject names copied in part from the accepted engraving as well as its exact text.
  return !(text.normalize('NFKC').toLowerCase().match(/\p{L}{3,}/gu) || [])
    .filter(word => !/^(?:personalization|engraving|name|text|font|design)$/u.test(word))
    .some(word => new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, 'u').test(normalized));
}

export async function reviewShipmentInscription(flow, review, signal, userReply, onInscriptionMessage) {
  if (!flow.inscriptionPending?.length) return;
  const items = flow.inscriptionPending.map(({ index, reason, proposed, correction }) => {
    const { sku, title, font, design, text, defaults, inscriptionReview } = flow.items[index];
    return { index, sku, title, font, design, text, defaults, ...inscriptionReview, previous: reason && { reason, proposed }, correction };
  });
  let response, engravingSemantics;
  try {
    engravingSemantics = userReply ? readShopSettings(flow.envId).engravingSemantics : flow.engravingSemantics;
    response = await review({ orderId: flow.orderId, engravingSemantics, items, userReply }, signal);
    signal.throwIfAborted();
  } catch {
    signal.throwIfAborted();
  }
  const accepted = new Set();
  flow.inscriptionPending = items.flatMap(({ index, inputs, issues, lineRequests, previous, correction }) => {
    const item = flow.items[index];
    const matches = Array.isArray(response?.items) ? response.items.filter(row => row?.index === index) : [];
    const result = matches.length === 1 ? matches[0] : null;
    if (correction && !previous && items.length > 1 && result?.status === 'unchanged' && response.items.some(row => row?.status === 'ready' || row?.status === 'ask')) return [];
    const values = inscriptionValues(item, result);
    const newText = values && values.text !== item.text;
    const hasSource = !newText || inputs.some(({ value }) => value.replace(/\r\n?/gu, '\n').includes(values.text)) ||
      lineRequests?.some(request => containsRequestedInscriptionLines(request, item.text, values.text));
    const changedExplicitLines = newText && item.text.includes('\n');
    const missingRequestedLines = values && lineRequests?.length && !values.text.includes('\n');
    const reason = typeof result?.reason === 'string' ? result.reason.trim() : '';
    const appliedRule = typeof result?.appliedRule === 'string' && result.appliedRule.trim();
    const resolvedIssues = appliedRule && engravingSemantics?.split('\n').some(rule => rule.trim() === appliedRule);
    if (!values || result?.status !== 'ready' || (!userReply && (!hasSource || changedExplicitLines || missingRequestedLines || issues.length && !resolvedIssues))) {
      const fallback = result ? '请核对刻字和选项' : '刻字自审暂未返回有效结果';
      const details = [!userReply && issues.join('，'), !userReply && !hasSource && '候选刻字需要核对原文',
        !userReply && (changedExplicitLines || missingRequestedLines) && '请核对买家指定的每行刻字及断行', reason];
      const proposed = !userReply && changedExplicitLines ? {...values, text:item.text} : values ?? previous?.proposed;
      return [{ index, proposed, reason: details.filter(Boolean).join('，') || previous?.reason || fallback }];
    }
    const defaults = item.defaults.filter(label => {
      const key = label.toLowerCase();
      return result[key] == null;
    });
    Object.assign(item, values, { defaults });
    accepted.add(index);
    return [];
  });
  if (!flow.inscriptionPending.length) flow.stage = 'source';
  const proposal = response?.ruleChange;
  if (!userReply || !accepted.has(proposal?.index) || /^(?:#?\d{5,30}\s*[,，:]?\s*)?按候选出图[。! ]*$/u.test(userReply.normalize('NFKC').trim())) return;
  if (!reusableInscriptionRule(proposal.rule, items.find(item => item.index === proposal.index), flow.items[proposal.index].text)) return;
  let saved;
  try { saved = rememberEngravingRule(flow.envId, engravingSemantics, proposal); }
  catch (error) { onInscriptionMessage?.(`保存刻字语义规则失败：${error.message}`); }
  if (saved) onInscriptionMessage?.(`已记录到语义配置：${saved}`);
}

export async function prepareShipment(flow,signal,withExampleImage=true,{reviewInscription,processChanges,onArtworkProcessMessage,onArtworkStart,craftOnly}={}) {
  if (flow.stage === 'prepare' || flow.stage === 'artwork-process' && processChanges?.length) {
    await beginShipmentArtwork(flow,signal,{reviewInscription,processChanges,onArtworkProcessMessage,onArtworkStart,craftOnly});
  }
  if (craftOnly || flow.stage === 'artwork-process') return;
  if (flow.stage === 'inscription') {
    await reviewShipmentInscription(flow,reviewInscription,signal);
    if (flow.stage === 'inscription') return;
  }
  const project=await shipmentCanvaProject(flow);
  if(!withExampleImage){
    const listings=listingCache.get(flow)||new Map();
    listingCache.set(flow,listings);
    for(const item of flow.items){
      signal.throwIfAborted();
      if(!listings.has(item.listingId))listings.set(item.listingId,await artworkListing(flow,item,project));
      item.galleryHash=gallerySignature(item,listings.get(item.listingId));
    }
    return;
  }
  if(project)return;
  const item=flow.items[flow.index], gallery=reviewedGallery(item);
  if(!gallery)return;
  if(active.has('canva-editor'))return;
  active.add('canva-editor');
  try {
    const listing=await artworkListing(flow,item,project);
    signal.throwIfAborted();
    listingCache.set(flow,new Map([[item.listingId,listing]]));
    flow.reviewed=await reviewedExample(item,gallerySignature(item,listing),signal,withExampleImage);
  } finally {active.delete('canva-editor');}
}
// 批量出图：返回已读到的 Etsy 商品图册（listingId → 图册），用于先给用户审核。
export function shipmentListings(flow) {
  return listingCache.get(flow)||new Map();
}
export function fastShipmentStep(flow,msg) {
  return !!flow.reviewed && (flow.stage==='source' || ['listingApproval','exampleApproval','sample'].includes(flow.stage) && consent(flow,msg));
}
export function shipmentReply(flow,data){
  const item=data.item||flow.items[0], example=flow.reviewed;
  const defaults=item.defaults.length?`订单未指定 ${item.defaults.join('、')}，采用第 1 个。` : '';
  if(data.stage==='listingApproval'){
    const chartPosition=kind=>{
      const chart=data.images.find(i=>new RegExp(`\\b${kind}\\s+(?:options?|choices?|chart)`, 'i').test(i.alt));
      return chart?`（图册第 ${chart.position} 张）`:'';
    };
    const notice=data.orderNotice?`${data.orderNotice}。\n\n`:'';
    return `${notice}${defaults}Etsy ${item.sku}，${item.pieces} 件。Font ${item.font}${chartPosition('font')} 对应 ${example.font||`Canva 字体表 ${example.canvaFont} 号`}，Design ${item.design}${chartPosition('design')} 对应 ${example.design||`Canva 图案表 ${example.canvaDesign} 号`}。是否按商品图查找 Canva 样例？`;
  }
  if(data.stage==='exampleApproval')return `《${example.template}》第 ${example.examplePage} 页${example.cutterRows?'取一把披萨刀的刻字布局':`是 ${item.pieces} 件实物的刻字样例`}。Canva 字体表第 ${example.canvaFont} 号${example.font?`为 ${example.font}`:''}，图案表第 ${example.canvaDesign} 号${example.design?`为 ${example.design}`:''}。是否按此样例制作？`;
  if(data.stage==='sample'){
    const warn=data.placement?.warning?`\n\n⚠ ${data.placement.warning}`:'';
    return `第 ${flow.index*2+1} 页为实物效果图，第 ${flow.index*2+2} 页为刻字稿。刻字为“${item.text}”，采用 ${data.font} 和 ${data.design}。${warn}\n\n是否通过这两页并保存 JPG？`;
  }
  if(data.files?.length){
    return `${data.files.length} 张 JPG 已保存到工作区。\n\n${data.files.map(f=>'- '+f).join('\n')}\n\n${data.message}`;
  }
  return data.message;
}
const elementTransformSchema = description => ({
  type:'object', description, additionalProperties:false,
  properties:{
    rotation:{type:'number',description:'用户明确给出的最终角度，单位为度，正值顺时针，负值逆时针'},
    rotationDelta:{type:'number',description:'在店铺样例和已确认调整上再旋转的角度，例如再顺时针转 5 度传 5'},
    offsetX:{type:'number',description:'水平移动量，占订单页面宽度的比例，负值往左'},
    offsetY:{type:'number',description:'垂直移动量，占订单页面高度的比例，负值往上'},
    scaleFactor:{type:'number',exclusiveMinimum:0,description:'等比缩放倍数，如放大一点用 1.1'},
    sample:{type:'array',items:{type:'string',enum:artworkSampleFields},description:'将指定属性还原到店铺样例：rotation（角度）、position（位置）、size（尺寸）。新样品默认沿用全部样例属性'},
  },
});
export const actionDefinition={name:'order_action_step',description:'执行用户发起的订单流程当前一步。工艺待确认时传空对象，应用读取本轮用户原话。按 skill 处理刻字语义纠正、Canva 样例匹配、样品调整或确认。',inputSchema:{type:'object',properties:{
  correctInscription:{type:'boolean',description:'用户主动指出当前未保存样品的买家刻字读法有误时单独传 true，应用核对本轮用户原话。普通改图用 adjustment，回复刻字确认问题传空对象。'},
  template:{type:'string',description:'准备结果中的确切模板名称'},examplePage:{type:'integer',minimum:1,description:'同款实物的白底刻字样例页'},fontPage:{type:'integer',minimum:1,description:'与 Etsy 原图相符的字体表页'},designPage:{type:'integer',minimum:1,description:'与 Etsy 选中图案一致的图案表页'},canvaFont:{type:'integer',minimum:1,description:'与 Etsy 选中字形一致的 Canva 字体编号'},canvaDesign:{type:'integer',minimum:1,description:'与 Etsy 选中图案一致的 Canva 图案编号'},confirm:{type:'boolean',description:'仅当用户用自然语言明确同意推进当前步骤（如通过保存 JPG 或同意申请运单号）时传 true；若用户拒绝、犹豫或要求先修改，不要传 true'},adjustment:{type:'object',description:'样品修改意见（由 AI 从用户自然语言理解生成）',properties:{target:{type:'string',enum:['both','effect','engraving']},iconTransform:elementTransformSchema('单独调整订单图案，可参照同款 Canva 样例'),textTransform:elementTransformSchema('单独调整订单文字，可参照同款 Canva 样例'),alignToProduct:{type:'boolean',description:'要求把刻字移回样例位置时传 true，清除刻字平移和对齐覆盖后重新核验'},textScaleFactor:{type:'number'},iconScaleFactor:{type:'number'},align:{type:'number'},offsetX:{type:'number'},offsetY:{type:'number'},relOffsetX:{type:'number'},relOffsetY:{type:'number'},productOffsetX:{type:'number'},productOffsetY:{type:'number'},productScaleFactor:{type:'number'},productScale:{type:'number'},recenter:{type:'boolean'},lineMode:{type:'string',enum:['auto','single','two']},text:{type:'string'},canvaFont:{type:'integer',minimum:1},canvaDesign:{type:'integer',minimum:1}},additionalProperties:false}},additionalProperties:false}};
const reply=summary=>({data:summary,summary});
const signPicture=data=>createHash('sha256').update(data).digest('hex');
const sign=data=>signPicture(JSON.stringify(data));
export function startOrderAction({envId,orderId,action}) {
  if(typeof envId!=='string'||!envId.trim()||typeof orderId!=='string'||!/^\d{5,30}$/.test(orderId)||!['audit','ship'].includes(action))throw Error('请选择店铺、订单及对应操作');
  return {envId,orderId,action,stage:'prepare',index:0,proofs:[],files:[]};
}
const approvalWords='同意|确认|可以[的啊]?|没问题|行|是的?|好[的啊]?|通过|批准|yes|ok';
const shortApproval=new RegExp(`^(?:(?:全?都|全部)\\s*)?(?:${approvalWords})(?:[,， ]*(?:吧|继续))?$`,'iu');
const confirmationTargets={
  listingApproval:{action:'商品图|图片|查找模板|查找\\s*Canva\\s*样例',question:/商品图|图册|查找.{0,12}(?:模板|样例)/iu},
  exampleApproval:{action:'模板|样例|按.{0,12}制作',question:/模板|样例|照.{0,12}制作/iu},
  sample:{action:'样品图?|导出(?:\\s*JPG)?|保存(?:\\s*JPG)?|保存(?:效果图|刻字稿)',bare:'(?:保存|导出)\\s*JPG',question:/(?:是否(?:通过[^。？?，,]{0,18}并)?|要不要|能否|可以|确认|通过并)(?:保存|导出)|(?:保存|导出)(?:\s*JPG)?(?:了)?吗/iu},
  final:{action:'申请(?:运单号)?|运单号',bare:'申请运单号|(?:全?都|全部)申请',question:/(?:是否|要不要|能否|可以|确认)申请|申请(?:运单号)?(?:了)?吗/u},
  audit:{action:'审核|补填并审核|准备(?:配对|报关|SKU)',question:/(?:是否|要不要|能否|可以|确认)(?:审核|按[^。？?]{0,18}补填|补填|准备(?:配对|报关|SKU))/iu},
};
for(const target of Object.values(confirmationTargets)){
  const action=`(?:(?:${approvalWords}|直接|帮我)[,， ]*(?:${target.action})|${target.bare || '(?!)'})`;
  target.reply=new RegExp(`^(?:(?:全?都|全部)\\s*)?${action}(?:\\s*吧)?$`,'iu');
}
function confirmationTarget(flow) {
  return confirmationTargets[flow.stage==='samples'?'sample':flow.stage==='final'&&flow.action==='audit'?'audit':flow.stage];
}
function replyText(msg) {
  const text=msg.text.normalize('NFKC').trim().replace(/[。!.]+$/u,'').trimEnd();
  for(const [open,close] of ['「」','『』','“”','‘’','""',"''"]){
    if(text.startsWith(open)&&text.endsWith(close))return text.slice(1,-1).trim().replace(/[。!.]+$/u,'').trimEnd();
  }
  return text;
}
function canUseOrderReply(flow,msg) {
  const text=msg?.text?.trim();
  if(msg?.role!=='user'||msg.source==='automation'||!text||msg.id===flow.askedIn)return false;
  // Attachments and pasted transcripts can carry somebody else's instruction.
  return !/^(?:>|```|[\[{]\s*[{"']|(?:以下|下面|这是).{0,20}(?:记录|日志|原文|对话|转发|粘贴|引用)[：:\r\n])/u.test(text) &&
    !/^[ \t]*(?:user|assistant|system|用户|助手|发货员)\s*[:：]/imu.test(text);
}
export function orderConfirmation(flow,msg,history=[]) {
  const target=confirmationTarget(flow);
  if(!target||!canUseOrderReply(flow,msg))return false;
  const text=replyText(msg);
  if(target.reply.test(text))return true;
  if(!shortApproval.test(text))return false;
  const prior=history.slice(0,history.indexOf(msg));
  const asked=prior.findLastIndex(row=>row.id===flow.askedIn);
  const response=prior.slice(asked+1).findLast(row=>row.role==='assistant'&&row.text?.trim());
  if(!response)return asked===-1;
  const question=response.text.split(/(?<=[。！!？?\n])/u).findLast(part=>/[?？]|请.{0,20}(?:确认|回复)/u.test(part));
  return Boolean(question&&target.question.test(question));
}
export function canInterpretOrderReply(flow,msg,history) {
  if(!canUseOrderReply(flow,msg))return false;
  const text=replyText(msg);
  if(shortApproval.test(text)||Object.values(confirmationTargets).some(target=>target.reply.test(text))) {
    return orderConfirmation(flow,msg,history);
  }
  return true;
}
export function listingRetryOrderId(flow,msg,history) {
  if (flow.action!=='ship' || msg?.attachments?.length || !canInterpretOrderReply(flow,msg,history)) return undefined;
  const match = /^(?:(?:订单\s*)?#?\s*(\d{5,30})\s*[,，:：]?\s*)?重试$/u.exec(replyText(msg));
  return match ? match[1] || '' : undefined;
}
export function singleListingRetry(flow,msg,history) {
  if (!flow.listingRetry || flow.stage!=='source') return false;
  const id = listingRetryOrderId(flow,msg,history);
  return id==='' || id===flow.orderId;
}
export function recordListingVerification(flow,error) {
  if (error.requiresVerification) {
    const {listingId,reason}=error;
    flow.listingVerification={id:randomUUID(),orderId:flow.orderId,listingId,reason};
  } else delete flow.listingVerification;
}

export function listingVerificationEntries(flow) {
  if (flow?.action!=='ship' || flow.stage==='done') return [];
  const pending=flow.kind==='batch'
    ? flow.orders.filter(order=>order.status==='listing-retry')
    : flow.listingRetry && flow.stage==='source' ? [flow] : [];
  return pending.flatMap(order=>order.listingVerification ? [order.listingVerification] : []);
}

export function pauseArtworkListing(flow,msg,error,onMessage) {
  if (!(error instanceof ArtworkListingError)) throw error;
  const message=`#${flow.orderId} ${error.message}`;
  recordListingVerification(flow,error);
  if (error.retryable) flow.listingRetry=message;
  ask(flow,msg,error.retryable?'source':'done');
  onMessage?.(message);
  return reply({stage:flow.stage,orderId:flow.orderId,listingFailure:true,message});
}
function consent(flow,msg,explicitConfirm,history) {
  if(orderConfirmation(flow,msg,history))return true;
  return explicitConfirm&&!msg.attachments?.length&&canInterpretOrderReply(flow,msg,history)&&
    !/^(?:不|别|先不|暂缓|取消|停止|算了|拒绝|先改|改一下)/u.test(replyText(msg));
}
const clamp=(value,min,max)=>Math.max(min,Math.min(max,value));
export function mergeAdjustment(previous={},patch={},target) {
  const next={...previous};
  delete next.engravingOnly;
  delete next.effectOnly;
  delete next.alignToProduct;
  const scope=target||patch?.target;
  if(scope==='engraving')next.engravingOnly=true;
  if(scope==='effect')next.effectOnly=true;
  if(patch?.alignToProduct){
    next.alignToProduct=true;
    delete next.offsetX;delete next.offsetY;delete next.relOffsetX;delete next.relOffsetY;
    delete next.relBoxes;delete next.pieceTextScales;
    delete next.align;
  }else if(patch?.recenter){
    delete next.offsetX;delete next.offsetY;delete next.relOffsetX;delete next.relOffsetY;
    delete next.relBoxes;delete next.align;
  }
  if(Number.isFinite(patch?.textScaleFactor)&&patch.textScaleFactor>0)next.textScale=clamp((next.textScale??1)*patch.textScaleFactor,.45,1.8);
  else if(Number.isFinite(patch?.textScale)&&patch.textScale>0)next.textScale=clamp(patch.textScale,.45,1.8);
  if(Number.isFinite(patch?.iconScaleFactor)&&patch.iconScaleFactor>0)next.iconScale=clamp((next.iconScale??1)*patch.iconScaleFactor,.45,1.8);
  else if(Number.isFinite(patch?.iconScale)&&patch.iconScale>0)next.iconScale=clamp(patch.iconScale,.45,1.8);
  if(Number.isFinite(patch?.align))next.align=clamp(patch.align,0,1);
  if(Number.isFinite(patch?.offsetX))next.offsetX=clamp((patch?.recenter||patch?.alignToProduct?0:(next.offsetX??0))+patch.offsetX,-.3,.3);
  if(Number.isFinite(patch?.offsetY))next.offsetY=clamp((patch?.recenter||patch?.alignToProduct?0:(next.offsetY??0))+patch.offsetY,-.3,.3);
  if(Number.isFinite(patch?.relOffsetX))next.relOffsetX=clamp((patch?.recenter||patch?.alignToProduct?0:(next.relOffsetX??0))+patch.relOffsetX,-.35,.35);
  if(Number.isFinite(patch?.relOffsetY))next.relOffsetY=clamp((patch?.recenter||patch?.alignToProduct?0:(next.relOffsetY??0))+patch.relOffsetY,-.35,.35);
  if(Number.isFinite(patch?.productOffsetX))next.productOffsetX=clamp((next.productOffsetX??0)+patch.productOffsetX,-.25,.25);
  if(Number.isFinite(patch?.productOffsetY))next.productOffsetY=clamp((next.productOffsetY??0)+patch.productOffsetY,-.25,.25);
  if(Number.isFinite(patch?.productScaleFactor)&&patch.productScaleFactor>0)next.productScale=clamp((next.productScale??1)*patch.productScaleFactor,.6,1.4);
  else if(Number.isFinite(patch?.productScale)&&patch.productScale>0)next.productScale=clamp(patch.productScale,.6,1.4);
  if(['auto','single','two'].includes(patch?.lineMode))next.lineMode=patch.lineMode;
  for(const field of ['iconTransform','textTransform']) {
    let previousTransform=next[field];
    if(previousTransform&&(patch?.alignToProduct||patch?.recenter)){
      previousTransform={...previousTransform};
      delete previousTransform.offsetX;
      delete previousTransform.offsetY;
    }
    const transform=mergeElementTransform(previousTransform,patch?.[field]);
    if(Object.keys(transform).length)next[field]=transform;
    else delete next[field];
  }
  next.rev=(previous?.rev||0)+1;
  return next;
}
export function applyOrderRevision(flow,itemIndex,patch={},target) {
  const i=Number.isInteger(itemIndex)&&itemIndex>=0&&itemIndex<flow.items.length?itemIndex:flow.index;
  const item=flow.items[i];
  const example=(flow.examples?.[i]||flow.example);
  if(typeof patch?.text==='string'&&patch.text.trim())item.text=patch.text.trim();
  if(example&&Number.isSafeInteger(patch?.canvaFont)&&patch.canvaFont>0&&patch.canvaFont!==example.canvaFont){
    example.canvaFont=patch.canvaFont;delete example.font;delete example.fontSelection;
  }
  if(example&&Number.isSafeInteger(patch?.canvaDesign)&&patch.canvaDesign>0&&patch.canvaDesign!==example.canvaDesign){
    example.canvaDesign=patch.canvaDesign;delete example.design;
  }
  const scope=target||patch.target||'both';
  const previous=flow.adjustments?.[i]||{};
  const {printAdjustment,...effect}=previous;
  const adjustment=scope==='engraving'?{...effect,engravingOnly:true,effectOnly:false}:mergeAdjustment(effect,patch,scope);
  adjustment.printAdjustment=scope==='effect'?(printAdjustment||{}):mergeAdjustment(printAdjustment,patch,scope);
  (flow.adjustments||=[])[i]=adjustment;
  flow.adjustment=adjustment;
  return adjustment;
}
function ask(flow,msg,stage){flow.stage=stage;flow.askedIn=msg.id;}
export async function exportFiles(session,root,signal,flow=session.orderAction,index=flow.index,{downloadProof}={}) {
  const proof=flow.proofs[index];
  if(!isCurrentShopArtwork(proof)||!proof.previewHash||!proof.engravingHash){
    throw Error(`第 ${index+1} 件样品尚未通过店铺样例布局核验，请重新出图后确认`);
  }
  const prefix=`Canva · ${proof.captureLabel||proof.designName} · `;
  const previews=[];
  for(const [label,titles,hash] of [['效果图',['实物效果图','样品图'],proof.previewHash],['刻字稿',['刻字稿'],proof.engravingHash]]) {
    const picture=session.history.findLast(m=>{
      const data=m.toolResult?.data;
      return data?.kind==='screenshot' && titles.some(title=>data.title===prefix+title) && (!hash || signPicture(data.dataUrl)===hash);
    })?.toolResult.data.dataUrl;
    if(!picture)throw Error(`会话缺少已确认的${label}，请重新制作双页样品`);
    previews.push({label,picture});
  }
  signal.throwIfAborted();
  let downloaded;
  if(downloadProof || proof.designPath){
    const exporter=downloadProof || exportCanvaProofJpegs;
    const example=flow.examples?.[index] || flow.example;
    downloaded=await exporter(proof,{
      orderId:flow.orderId,itemIndex:index,
      projectShop:proof.projectShop||example?.projectShop,
      templateUrl:example?.templateUrl,
    },signal);
    if(!Array.isArray(downloaded)||downloaded.length!==2)throw Error('未能从 Canva 下载两张原生 JPG');
  }
  const files=previews.map(({label,picture},i)=>{
    let bytes;
    if(downloaded){
      bytes=verifyPrintJpeg(Buffer.isBuffer(downloaded[i])?downloaded[i]:Buffer.from(downloaded[i]));
    }else{
      if(!picture.startsWith('data:image/jpeg;base64,'))throw Error(`已确认的${label}缺少 Canva 原生 JPG，请重新导出`);
      bytes=verifyPrintJpeg(Buffer.from(picture.slice(picture.indexOf(',')+1),'base64'));
    }
    const itemSuffix=flow.items.length>1?`-${index+1}`:'';
    return {name:`${flow.orderId}${itemSuffix}-${label}.jpg`,bytes};
  });
  signal.throwIfAborted();
  if (!flow.displayShopName) {
    const {shop}=await getOrderDetail(flow);
    flow.displayShopName=String(shop.name || shop.etsyName || '').trim();
  }
  const {directory,relative}=await orderArtworkPath(root,flow.displayShopName,flow.orderId);
  const lock=`jpg:${directory}`;
  if(active.has(lock))throw Error('该订单正在保存 JPG，请稍后再试');
  active.add(lock);
  let staging,keepBackup=false;
  const replaced=[];
  try {
    staging=await mkdtemp(path.join(directory,'.jpg-'));
    for(const file of files){
      file.target=path.join(directory,file.name);
      await writeFile(path.join(staging,file.name),file.bytes);
      const old=await lstat(file.target).catch(error=>{if(error.code!=='ENOENT')throw error;});
      if(old){
        if(!old.isFile())throw Error(`无法覆盖非普通文件 ${file.name}`);
        file.backup=path.join(staging,file.name+'.old');
        await copyFile(file.target,file.backup);
      }
    }
    for(const file of files){
      signal.throwIfAborted();
      await rename(path.join(staging,file.name),file.target);
      replaced.push(file);
    }
  } catch(error){
    for(const file of replaced.reverse()){
      try {if(file.backup)await rename(file.backup,file.target);else await rm(file.target);}
      catch{keepBackup=true;}
    }
    if(keepBackup)throw Error(`保存中断，原文件的备份保留在 ${staging}`,{cause:error});
    throw error;
  } finally {active.delete(lock);if(staging&&!keepBackup)await rm(staging,{recursive:true,force:true});}
  return files.map(f=>path.join(relative,f.name));
}
function showExample(flow,msg,item,example,dataUrl) {
  flow.example=example;delete flow.preview;ask(flow,msg,'exampleApproval');
  const summary={stage:flow.stage,orderId:flow.orderId,item,...example,message:'说明设计名、原样例页、实物和刻字位置，以及 Etsy 和 Canva 对应选项。询问是否按此样例制作，停下等待回答。'};
  return {summary,data:{...summary,kind:'screenshot',browser:'edge',title:`Canva · ${example.template} · 第 ${example.examplePage} 页原样例`,dataUrl}};
}
async function readAudit(flow,detail,dryRun,signal,expectedPlan,recordOrderWrite) {
  const {order}=await etsyOrder(flow.envId,flow.orderId,signal);
  return reconcileAudit(cfg,order,detail,dryRun,expectedPlan,signal,() => recordOrderWrite?.(flow.envId,flow.orderId));
}
async function prepareAuditCard(flow,detail,dryRun,signal,reviewPending,changes,recordOrderWrite) {
  if (!reviewPending) throw Error('请在订单会话中打开配对、报关及审核确认卡');
  const card=await reviewPending({shop:detail.shop.etsyName,orderId:flow.orderId,packageIds:flow.packages,dryRun},signal,recordOrderWrite);
  flow.stage='done';
  flow.reviewCardId=card.cardId;
  const message=card.packages.map(pkg=>{
    const label=pkg.packageNumber || pkg.packageId;
    if(pkg.status==='ready' && card.rehearsal)return `${label} 配对和报关已按计划准备。演练：未写入。请在确认卡勾选后提交。`;
    if(pkg.status==='ready')return `${label} 已核对 SKU、保存并回读报关，请在卡片上勾选后审核。`;
    if(pkg.status==='planned')return `${label} 已生成配对和报关预演计划。`;
    if(pkg.status==='pending')return `${label} 待人工核实，请查看卡片中的商品和报关信息。`;
    return `${label} 准备失败：${pkg.error}`;
  }).join('\n');
  const summary={stage:'review-card',orderId:flow.orderId,dryRun,changes,message};
  return {data:card,summary};
}
// Batch orchestration can advance the two reference previews. Export and submission
// are invoked separately, only after a later user message approves the named orders.
export async function orderActionStep(session,args,workspace,signal,{batch=false,prepareNextOrder,reviewPending,onCanvaProgress,recordOrderWrite,onShipmentCheck,reviewInscription,reviewVisual,onInscriptionMessage,onArtworkProcessMessage,onArtworkStart,downloadProof}={}) {
  const flow=session.orderAction;
  if(!flow||flow.stage==='done')throw Error('请先在店铺订单面板点击对应订单的操作按钮');
  if(!args||typeof args!=='object'||Object.keys(args).some(k=>!['template','examplePage','fontPage','designPage','canvaFont','canvaDesign','adjustment','confirm','correctInscription'].includes(k))||args.template!==undefined&&typeof args.template!=='string')throw Error('流程参数无效');
  const msg=session.history.findLast(m=>m.role==='user');
  // Canva uses the visible editor and native copy/paste. Concurrent sessions must not interleave those operations.
  const lock=flow.action==='ship'?'canva-editor':`${flow.envId}:${flow.orderId}`;
  if(active.has(lock))throw Error('该订单操作正在执行，请稍后再试');active.add(lock);
  try {
    if (flow.listingRetry) {
      if (!singleListingRetry(flow,msg,session.history)) {
        return reply({stage:flow.stage,orderId:flow.orderId,listingFailure:true,message:flow.listingRetry});
      }
      delete flow.listingRetry;
    }
    if (args.correctInscription !== undefined) {
      const named = [...(msg?.text ?? '').normalize('NFKC').matchAll(/#\s*(\d{5,30})\b/gu)].map(match => match[1]);
      if (args.correctInscription !== true || Object.keys(args).length !== 1 || batch || flow.action !== 'ship' || !reviewInscription ||
          !['inscription','source','listingApproval','chooseTemplate','matchOptions','exampleApproval','sample'].includes(flow.stage) ||
          !canInterpretOrderReply(flow,msg,session.history) || msg.attachments?.length || named.some(id => id !== flow.orderId)) {
        throw Error('请用当前未保存订单的单号和具体刻字读法提交纠正');
      }
      if (flow.stage !== 'inscription') beginInscriptionCorrection(flow);
    }
    const dryRun=process.env.ORDER_ACTION_REHEARSAL==='1';
    const approved=consent(flow,msg,args.confirm===true,session.history);
    const question={listingApproval:'是否按这些商品图去 Canva 查找对应样例？',exampleApproval:'是否按展示的 Canva 样例制作？',sample:'是否通过这张样品图并保存 JPG？',final:`是否${flow.action==='audit'?'审核订单':'申请运单号'}？`};
    if(batch && !['prepare','source','listingApproval','chooseTemplate','matchOptions','exampleApproval'].includes(flow.stage))throw Error('本步需要单独确认');
    if(flow.stage==='sample'&&msg.id!==flow.askedIn&&!approved) {
      if(canInterpretOrderReply(flow,msg,session.history)&&args.adjustment&&typeof args.adjustment==='object'){
        applyOrderRevision(flow,flow.index,args.adjustment,args.adjustment.target);
        flow.stage='exampleApproval';
      }else return reply({stage:'sample',orderId:flow.orderId,message:'如需修改样品，请根据用户意见在 adjustment 中传入具体调整项后再次调用 order_action_step；若用户同意保存则传 confirm:true；若需进一步澄清则简短询问用户。'});
    }
    if(!batch&&flow.stage==='sample'&&approved&&!isCurrentShopArtwork(flow.proofs[flow.index])){
      // Existing sessions may contain previews verified against a previous layout.
      flow.stage='exampleApproval';
    }
    if(!batch&&Object.hasOwn(question,flow.stage)&&!approved&&!(flow.stage==='exampleApproval'&&flow.adjustment&&flow.proofs[flow.index])){
      if(flow.action==='ship'&&flow.stage==='final'&&!flow.logistics){
        return reply({stage:'shipment-check',orderId:flow.orderId,preShip:flow.preShip,message:'请先重新核对订单数据和店小秘物流。'});
      }
      const shipment=flow.action==='ship'&&flow.stage==='final'?{logistics:flow.logistics,logisticsLabel:flow.logisticsLabel}:{};
      return reply({stage:flow.stage,orderId:flow.orderId,...shipment,message:question[flow.stage]});
    }
    if(flow.stage==='prepare') {
      if(flow.action==='audit') {
        const detail=await getOrderDetail(flow),packages=activePackages(detail,flow.action);
        flow.packages=packages.map(p=>String(p.idStr||p.id)).sort();
        const result=await readAudit(flow,detail,batch || dryRun,signal,undefined,recordOrderWrite);
        if(batch)flow.auditFingerprint=result.fingerprint;
        if(result.blockers.length){flow.stage='done';return reply({...result,message:`${result.blockers.join('、')} 尚未核对通过，已停止审核。`});}
        if(!batch&&result.changes.length&&!dryRun){const again=await readAudit(flow,await getOrderDetail(flow),true,signal);if(again.changes.length||again.blockers.length)throw Error('补填后复核未通过，已停止审核');}
        if (!batch) return await prepareAuditCard(flow,detail,dryRun,signal,reviewPending,result.changes,recordOrderWrite);
        ask(flow,msg,'final');return reply({stage:'final',orderId:flow.orderId,...result,dryRun,message:'已核对，请确认是否继续准备配对和报关。'});
      }
      await beginShipmentArtwork(flow,signal,{reviewInscription,onArtworkProcessMessage,onArtworkStart});
      if (flow.stage === 'inscription') {
        await reviewShipmentInscription(flow,reviewInscription,signal);
        if (flow.stage === 'inscription') ask(flow,msg,'inscription');
      }
    } else if (flow.stage === 'artwork-process' && canInterpretOrderReply(flow,msg,session.history) && !msg.attachments?.length) {
      const processChanges = artworkProcessReply([flow],msg.text);
      if (processChanges.length) await prepareShipment(flow,signal,true,{processChanges,reviewInscription,onArtworkProcessMessage,onArtworkStart});
      if (flow.stage === 'inscription') ask(flow,msg,'inscription');
    } else if (flow.stage === 'inscription' && canInterpretOrderReply(flow,msg,session.history) && !msg.attachments?.length) {
      await reviewShipmentInscription(flow,reviewInscription,signal,msg.text,onInscriptionMessage);
      if (flow.stage === 'inscription') ask(flow,msg,'inscription');
    }
    if (flow.stage === 'artwork-process') {
      ask(flow,msg,'artwork-process');
      return reply({stage:flow.stage,orderId:flow.orderId,message:artworkProcessQuestion([flow])});
    }
    if (flow.stage === 'inscription') return reply({stage:flow.stage,orderId:flow.orderId,message:inscriptionQuestion(flow)});
    if(flow.stage==='source') {
      const item=flow.items[flow.index];
      const cache=listingCache.get(flow)||new Map();
      const project=await shipmentCanvaProject(flow);
      const listing=cache.get(item.listingId) || await artworkListing(flow,item,project);
      cache.set(item.listingId,listing);listingCache.set(flow,cache);
      flow.galleryHash=item.galleryHash=gallerySignature(item,listing);
      ask(flow,msg,'listingApproval');
      const {orderSource,orderFetchedAt,orderNotice}=flow;
      const notice=orderNotice?`${orderNotice}。请先向用户说明。` : '';
      const summary={stage:flow.stage,orderId:flow.orderId,shop:flow.shopName,orderSource,orderFetchedAt,orderNotice,item,
        listing:listing.title,images:listing.images,message:`${notice}观察附带的真实图片，按图册项号说明商品、Font ${item.font} 的字形和 Design ${item.design} 的图案。只报图上能核实的内容；字体表只列字样时描述字形，正式字体名在 Canva 对照。${question.listingApproval} 停下等待回答。`};
      const browser=skipArtworkAds(flow,project)?'edge':'ads';
      return {summary,data:{...summary,kind:'screenshot',browser,title:`${item.sku} · Etsy 商品图册`,url:`https://www.etsy.com/listing/${item.listingId}`,dataUrl:listing.dataUrl}};
    }
    const item=flow.items?.[flow.index];
    const project=['listingApproval','chooseTemplate','matchOptions','exampleApproval'].includes(flow.stage)
      ? await shipmentCanvaProject(flow) : null;
    if(flow.stage==='listingApproval') {
      let shopCard;
      if(project) {
        const listings=listingCache.get(flow)||new Map();
        const listing=listings.get(item.listingId)||await artworkListing(flow,item,project);
        listings.set(item.listingId,listing);listingCache.set(flow,listings);
        flow.galleryHash=item.galleryHash=gallerySignature(item,listing);
        shopCard=await shopCanvaCard(project,item,signal);
        flow.projectCards=[shopCard];
        const known=reviewedProductExample(item,shopCard.url);
        const scoped=known&&{...known,template:shopCard.name,templateUrl:shopCard.url,projectShop:shopCard.projectShop};
        const review=async candidate=>{
          if(!candidate)return null;
          try { return await readShopCanvaExample(candidate,item,signal,!batch,proofMaterials(flow,item)); }
          catch(error){ signal.throwIfAborted();return null; }
        };
        let verified=await review(scoped);
        if(!verified) {
          const candidate={...item,galleryAssets:shopGalleryAssetSet(listing)};
          let registered;
          // Unregistered or outdated pages can still be located by comparing the actual originals.
          try { registered=shopCanvaExample(project,candidate); } catch {}
          verified=await review(registered);
        }
        if(verified){const {dataUrl,...example}=verified;return showExample(flow,msg,item,example,dataUrl);}
      } else {
        const key=JSON.stringify([item.listingId,item.pieces,item.font,item.design,flow.galleryHash]);
        const matched=exampleCache.get(flow)||new Map();
        const known=matched.get(key) || (flow.index===0&&flow.reviewed) || await reviewedExample(item,flow.galleryHash,signal,!batch);
        if(known){matched.set(key,known);exampleCache.set(flow,matched);flow.reviewed=known;const {dataUrl,...example}=known;return showExample(flow,msg,item,example,dataUrl);}
      }
      flow.projectCards=shopCard?[shopCard]:await canvaProjects(signal,item);
      flow.projects=flow.projectCards.map(card=>card.label);flow.stage='chooseTemplate';
      const message=shopCard
        ? `只在店铺 Canva 设计《${shopCard.name}》中比对，调用 order_action_step({template}) 查看带页码的缩略图。找不到与 Etsy 图册一致的实物样例、字体表或图案表时，请说明缺哪项并请用户补充素材。`
        : '在已读到的项目中选择对应的产品模板全名，调用 order_action_step({template}) 预览原有样例。没有匹配请说明。';
      return reply({stage:flow.stage,item,projects:flow.projects,message});
    }
    const usesShopSource=flow.stage==='chooseTemplate'?flow.projectCards?.[0]?.projectShop:
      flow.stage==='matchOptions'?flow.preview?.projectShop:flow.stage==='exampleApproval'?flow.example?.projectShop:null;
    if(!project&&usesShopSource)throw Error('店铺 Canva 项目设置已变更，请重新从订单面板开始核对素材');
    if(flow.stage==='chooseTemplate') {
      if(args.canvaFont!==undefined||args.canvaDesign!==undefined)throw Error('先选择模板以查看字体和图案原图');
      if(!args.template||!flow.projects.includes(args.template))throw Error('请选择项目里与该商品匹配的模板');
      const card=flow.projectCards?.find(card=>card.label===args.template);
      if(project&&(!card||!shopCanvaMatches(project,card,{template:card.name,templateUrl:card.url,projectShop:card.projectShop}))) {
        throw Error('店铺 Canva 项目设置已变更，请重新从订单面板开始核对素材');
      }
      if(card){
        if(!args.examplePage||!args.fontPage||!args.designPage){
          const index=await canvaPageIndex(card,signal,item);flow.pageCount=index.total;flow.selectedTemplate=card.label;
          const missing=project?'没有可核实的对应页时，说明缺少哪项并请用户补充素材。':'没有对应实物可换一个候选设计。';
          const imageType=project?'缩略图':'原图';
          const summary={stage:'chooseTemplate',template:card.label,pages:index.total,item,message:`比对第一幅 Etsy 商品图与其余带页码的 Canva ${imageType}。选择照片、产品件数均吻合的单组白底实物样例，以及与 Etsy 字体表、图案表相符的页。调用 order_action_step({template,examplePage,fontPage,designPage})。${missing}`};
          const listing=listingCache.get(flow)?.get(item.listingId)?.dataUrl || session.history.findLast(m=>m.toolResult?.data?.url===`https://www.etsy.com/listing/${item.listingId}`)?.toolResult.data.dataUrl;
          if(!listing)throw Error('会话缺少当前商品的 Etsy 图册，无法核实样例');
          return {summary,data:summary,images:[listing,...index.images]};
        }
        if(flow.selectedTemplate!==card.label||![args.examplePage,args.fontPage,args.designPage].every(n=>Number.isInteger(n)&&n>0&&n<=flow.pageCount))throw Error('请从当前项目的页码索引选择原图');
      }
      const scopedItem=project&&{...item,galleryAssets:shopGalleryAssetSet(listingCache.get(flow)?.get(item.listingId))};
      const hints=project?shopCanvaPreviewHints(project,scopedItem,args):{};
      flow.preview=await previewCanvaExample(card?.name||args.template,item,signal,card?.url,card?args:null,{projectShop:card?.projectShop,...hints});
      flow.stage='matchOptions';
    }
    if(flow.stage==='matchOptions') {
      const preview=flow.preview;
      if(!preview)throw Error('请重新从订单面板打开流程以读取 Canva 原图');
      if(project&&!shopCanvaMatches(project,flow.projectCards?.[0],preview))throw Error('店铺 Canva 项目设置已变更，请重新从订单面板开始核对素材');
      if(args.canvaFont===undefined||args.canvaDesign===undefined) {
        const listing=listingCache.get(flow)?.get(item.listingId)?.dataUrl || session.history.findLast(m=>m.toolResult?.data?.kind==='screenshot'&&m.toolResult.data.url===`https://www.etsy.com/listing/${item.listingId}`)?.toolResult.data.dataUrl;
        if(!listing)throw Error('会话缺少这件商品的 Etsy 原图，无法对照');
        const summary={stage:flow.stage,item,template:preview.template,fontPage:preview.charts.font.page,designPage:preview.charts.design.page,message:`依次查看三幅原图：Etsy 商品图册、Canva 字体表、Canva 图案表。按字样轮廓和图案细节对照 Etsy Font ${item.font} 与 Design ${item.design}，两边排序可能不同。能确认时调用 order_action_step({canvaFont,canvaDesign})，使用匹配的 Canva 编号。有歧义则说明并停下。`};
        return {data:summary,summary,images:[listing,preview.charts.font.dataUrl,preview.charts.design.dataUrl]};
      }
      if(![args.canvaFont,args.canvaDesign].every(n=>Number.isSafeInteger(n)&&n>0))throw Error('请选择原图上可核实的正整数编号');
      const options=await resolveCanvaOptions(preview,args.canvaFont,args.canvaDesign,signal,item);
      const {dataUrl,template,examplePage,projectShop,sample}=preview;
      const example={template,templateUrl:preview.templateUrl,examplePage,fontPage:preview.charts.font.page,designPage:preview.charts.design.page,
        ...options,...(projectShop&&{projectShop}),...(sample&&{sample})};
      rememberCanvaExample(item,flow.galleryHash,preview,example);
      return showExample(flow,msg,item,example,dataUrl);
    }
    if(flow.stage==='exampleApproval') {
      if(!flow.example?.canvaFont||!flow.example?.canvaDesign)throw Error('请从订单面板重新开始，先对照 Etsy 和 Canva 的字体与图案表');
      if(project&&!shopCanvaMatches(project,flow.projectCards?.[0],flow.example))throw Error('店铺 Canva 项目设置已变更，请重新从订单面板开始核对素材');
      const {cache,texts}=proofMaterials(flow,item);
      const first=flow.proofs[0];
      const prior=flow.proofs[flow.index] || (first && {designPath:first.designPath,designName:first.designName});
      const {dataUrl,engravingUrl,...proof}=await createCanvaProof(flow.example,{...item,font:flow.example.canvaFont,design:flow.example.canvaDesign},flow.orderId,signal,flow.adjustment,prior,flow.items.length,flow.index,cache,texts,prepareNextOrder,onCanvaProgress,reviewVisual);
      flow.example.font=proof.font;flow.example.design=proof.design;
      proof.captureLabel=flow.items.length===1?proof.designName:`${proof.designName} · 第 ${flow.index+1} 件`;
      flow.proofs[flow.index]=proof;ask(flow,msg,'sample');
      const warnNote=proof.placement?.warning?` 注意：${proof.placement.warning}`:'';
      const summary={stage:'sample',orderId:flow.orderId,item,font:proof.font,design:proof.design,template:proof.template,placement:proof.placement||null,message:`同一 Canva 设计的第 ${flow.index*2+1} 页为实物效果图，第 ${flow.index*2+2} 页为刻字稿，两页均为 20 × 20 cm。${warnNote}已在对话中展示，询问是否通过并停下。`};
      return {data:{...summary,kind:'screenshot',browser:'edge',title:`Canva · ${proof.captureLabel} · 实物效果图`,dataUrl},extraCaptures:[{kind:'screenshot',browser:'edge',title:`Canva · ${proof.captureLabel} · 刻字稿`,dataUrl:engravingUrl}],summary};
    }
    if(flow.stage==='sample') {
      onCanvaProgress?.(`正在从 Canva 下载 #${flow.orderId} 的 20 × 20 cm JPG。`);
      const files=await exportFiles(session,workspace,signal,flow,flow.index,{downloadProof});flow.files.push(...files);flow.index++;
      if(flow.index<flow.items.length){delete flow.adjustment;delete flow.example;delete flow.reviewed;flow.stage='source';return reply({files,stage:'source',message:'已保存本商品的效果图和刻字稿，请继续下一件商品。'});}
      const prepared=await prepareShipmentConfirmation(flow,signal,recordOrderWrite,onShipmentCheck);
      if(flow.stage==='final')ask(flow,msg,'final');
      return reply({...prepared,files:flow.files,message:`20 × 20 cm JPG 已保存。\n\n${prepared.message}`});
    }
    if(flow.stage!=='final')throw Error('上次提交结果待复核，请刷新订单状态');
    const result=await submitConfirmedOrder(flow,signal,reviewPending,recordOrderWrite,onShipmentCheck);
    if(result.summary.requiresConfirmation)ask(flow,msg,'final');
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (batch) throw error;
    return pauseArtworkListing(flow,msg,error,onArtworkProcessMessage);
  } finally {active.delete(lock);}
}

const logisticsEndpoints={
  providers:'/api/package/getApAuthList.json',
  read:'/api/package/detail.json',
  set:'/api/order/batchUpdateProvider.json',
};
export async function logisticsRequest(operation,fields){
  if(!Object.hasOwn(logisticsEndpoints,operation))throw Error('物流操作无效');
  if(operation==='set'&&process.env.ORDER_ACTION_REHEARSAL==='1')throw Error('演练禁止向店小秘写入物流方式');
  const tab=await dxmOrderPage(cfg);
  async function post(origin,endpoint,fields){
    if(location.origin!==origin)throw Error('店小秘页面已切换');
    const response=await fetch(endpoint,{method:'POST',body:new URLSearchParams(fields),mode:'same-origin',redirect:'error',credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error(`店小秘返回 HTTP ${response.status}`);
    const result=await response.json();
    if(![0,'0'].includes(result?.code))throw Error(`店小秘未完成操作：${result?.msg||result?.message||result?.code}`);
    return result.data;
  }
  return evaluateDxmPage(tab,`(${post})(${JSON.stringify(new URL(tab.url).origin)},${JSON.stringify(logisticsEndpoints[operation])},${JSON.stringify(fields)})`,19000);
}

async function withOrderSubmission(flow,operation) {
  const lock=`submit:${flow.envId}:${flow.orderId}`;
  if(active.has(lock))throw Error('该订单正在处理');
  active.add(lock);
  try {
    const detail=await getOrderDetail(flow),packages=activePackages(detail,flow.action);
    if(JSON.stringify(packages.map(p=>String(flow.action==='audit' ? p.idStr || p.id : p.id)).sort())!==JSON.stringify(flow.packages))throw Error('包裹已变化，请重新打开流程');
    return await operation(detail,packages);
  } finally {active.delete(lock);}
}

async function verifyShipment(flow,packages,signal,recordOrderWrite,onShipmentCheck) {
  onShipmentCheck?.('preflight');
  const {etsy,check:preShip}=await readPreShipOrder(flow,signal);
  const result={orderId:flow.orderId,preShip,preShipText:preShip.text};
  flow.preShip=preShip;
  delete flow.logistics;
  delete flow.logisticsLabel;
  if(!preShip.readable){
    return {...result,stage:'shipment-check',message:`${preShip.text}\n\n恢复读取双方数据后，请重新核对订单和物流。`};
  }
  const items=artworkItems(packages,etsy,inscriptionParseOptions(flow.engravingSemantics));
  if(shipmentSignature(items,packages)!==flow.signature){
    const previousFormat=items.map(({image,transactionId,...item})=>item);
    const recovered=flow.orderSource==='dxm'&&shipmentSignature(previousFormat,packages)===flow.signature;
    const legacy=sign(previousFormat)===flow.signature&&sign(artworkItems(packages))===flow.signature;
    if(!recovered&&!legacy)throw Error('商品定制内容已变化，请重新确认样品');
  }
  onShipmentCheck?.('logistics');
  try {
    const request=flow.logisticsRequest||logisticsRequest;
    flow.logistics=await applyCountryLogistics({
      packages,
      settings:flow.logisticsSettings||getActiveLogisticsSettings(),
      dryRun:process.env.ORDER_ACTION_REHEARSAL==='1'||process.env.ORDER_ACTION_INTERCEPT_SHIPMENT==='1',
      request(operation,fields) {
        if (operation==='set') recordOrderWrite?.(flow.envId,flow.orderId);
        return request(operation,fields);
      },
      signal,
    });
  } catch(error){
    signal.throwIfAborted();
    flow.stage='done';
    const logisticsError=`物流未改成：${error.message}。请核对店小秘物流后重新打开流程。`;
    return {...result,stage:'done',logisticsError,message:`${preShip.text}\n\n#${flow.orderId} ${logisticsError}`};
  }
  flow.logisticsLabel=logisticsSummary(flow.logistics);
  return {...result,stage:'final',logistics:flow.logistics,logisticsLabel:flow.logisticsLabel,
    message:`${preShip.text}\n\n物流：${flow.logisticsLabel}\n\n是否申请运单号？`};
}

export async function prepareShipmentConfirmation(flow,signal,recordOrderWrite,onShipmentCheck) {
  if(flow.action!=='ship')throw Error('当前流程无法准备运单号申请');
  return withOrderSubmission(flow,async (_detail,packages)=>{
    flow.stage='final';
    return verifyShipment(flow,packages,signal,recordOrderWrite,onShipmentCheck);
  });
}

export async function submitConfirmedOrder(flow,signal,reviewPending,recordOrderWrite,onShipmentCheck) {
  if(flow.stage!=='final' || !['audit','ship'].includes(flow.action))throw Error('订单尚未准备好提交');
  const intercept=flow.action==='ship'&&process.env.ORDER_ACTION_INTERCEPT_SHIPMENT==='1';
  const dryRun=process.env.ORDER_ACTION_REHEARSAL==='1';
  if(flow.action==='audit'&&!reviewPending)throw Error('审核前必须在卡片中完成 SKU 配对和报关保存核对');
  if(flow.action==='ship'&&!flow.preShip?.text)throw Error('请先核对 ADS 和店小秘，再确认申请');
  return withOrderSubmission(flow,async (detail,packages)=>{
    if(flow.action==='audit'){
      let verified=detail;
      if(flow.auditFingerprint){
        await readAudit(flow,detail,dryRun,signal,flow.auditFingerprint,recordOrderWrite);
        verified=await getOrderDetail(flow);
        const ids=activePackages(verified,'audit').map(p=>String(p.idStr || p.id)).sort();
        if(JSON.stringify(ids)!==JSON.stringify(flow.packages))throw Error('补填后包裹已变化，请重新核对');
      }
      const r=await readAudit(flow,verified,true,signal);
      if((r.changes.length&&!dryRun)||r.blockers.length)throw Error('订单字段复核未通过，请重新核对');
      return await prepareAuditCard(flow,verified,dryRun,signal,reviewPending,r.changes,recordOrderWrite);
    }
    const before=flow.logistics;
    const checkText=flow.preShip.text;
    const prepared=await verifyShipment(flow,packages,signal,recordOrderWrite,onShipmentCheck);
    if(prepared.stage!=='final')return reply(prepared);
    const {logistics}=prepared;
    const selection = value => value?.packages.map(({packageId,authId,readback,planned})=>[packageId,authId,readback,planned]);
    if(before?.dryRun!==logistics.dryRun || checkText!==prepared.preShip.text || logistics.packages.some(p=>p.changed) ||
      JSON.stringify(selection(before))!==JSON.stringify(selection(logistics))){
      return reply({...prepared,requiresConfirmation:true,message:`订单核对或物流确认已更新，请重新确认。\n\n${prepared.message}`});
    }
    if(dryRun&&!intercept){
      return reply({stage:'final',dryRun:true,rehearsal:true,intercepted:true,orderId:flow.orderId,logistics,message:`演练：已拦截，未提交。${logisticsSummary(logistics)}`});
    }
    if(intercept){
      const record=`本应点击申请：${flow.orderId}`;
      interceptedShipments.push({orderId:flow.orderId,packageIds:packages.map(p=>String(p.id)),record,at:new Date().toISOString()});
      if(process.env.ORDER_ACTION_INTERCEPT_LOG){
        await appendFile(process.env.ORDER_ACTION_INTERCEPT_LOG,`${record}\n`,'utf8');
      }
      flow.stage='done';
      return reply({stage:'done',orderId:flow.orderId,intercepted:true,record,logistics:flow.logistics,message:`[测试拦截] ${record}`});
    }
    flow.stage='submitting';
    for(const p of packages){
      signal.throwIfAborted();
      const packageId=packageKey(p);
      recordOrderWrite?.(flow.envId,flow.orderId);
      await submitPackageForm(cfg,'ship',{packageId});
    }
    flow.stage='done';
    return reply({stage:'done',orderId:flow.orderId,logistics,message:`店小秘已接受运单号申请。物流：${prepared.logisticsLabel}`});
  });
}
