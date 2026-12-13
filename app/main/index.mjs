import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, shell } from 'electron';
import { existsSync } from 'node:fs';
import { appendFile, open } from 'node:fs/promises';
import { detectImageBufferFormat } from '../../lib/meishu-ai-image.mjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { attachmentStore, maxFileSize } from './attachments.mjs';
import { shopFolderName, shopWorkspaceFolder } from '../shops/cache.mjs';
import { prepareUi } from '../scripts/prepare-ui.mjs';
import { rolePanelMethods } from './shop-roles.mjs';
import { managerInboxMethods } from './manager-inbox.mjs';
import { replyMode } from './kefu-auto.mjs';
import { orderSkill, runPanelSkill } from './skills/index.mjs';
import { skillBrowserMethods } from './skills-ipc.mjs';
import { openStore, sessionBinding } from './store.mjs';
import { openDeclareSettings } from './declare-settings.mjs';
import { openLogisticsSettings } from './logistics-settings.mjs';
import { openProductSheetSettings } from './product-sheet-settings.mjs';
import { setDeclareSettings } from '../sku/index.mjs';
import { automationStore, isArtTask, runArtTask } from './automations.mjs';
import { boundShopIdentity, matchesShopName, shopDispatcher } from './manager.mjs';
import { createReviewWorkflow } from '../tools/review-tools.mjs';
import { assertShopBinding, scopedPanelRead } from './manager-scope.mjs';
import { listCachedShops, detect as detectShops, importOrRefresh } from '../shops/index.mjs';
import { registerShopIpc, removeLocalShop, shopCacheDir, SHOP_IPC_CHANNELS } from './ipc-shops.mjs';
import { readShopSettings, writeShopSettings, saveListingExample, saveListingExampleImage } from '../shops/shop-settings.mjs';
import { listShopListings } from '../shops/shop-listings.mjs';
import { configureCanvaMatches } from '../../lib/canva-editor.mjs';
import { closeActiveBidiSessions } from '../../lib/bidi.mjs';
import { chooseModel, listModels, makeGeneratedImagePreview, runTurn } from './agent/index.mjs';
import { chooseEffort, effortFor } from './agent/effort.mjs';
import { detectClis } from './agent/cli-detect.mjs';
import {
  API_PRESETS, CLI_CATALOG, catalogItem, configureConnectorsPath, deleteApiProvider,
  launchCliTerminal, listPublicApiProviders, readConnectorsConfig, saveApiProvider,
  saveCliOverride, testApiProviderConnection,
} from './agent/connectors.mjs';
import { startOrderActions } from '../tools/order-batch.mjs';
import { transferArtworkDetail } from '../tools/artwork-detail.mjs';
import { formatBatchDispatchSummary } from '../tools/batch-planner.mjs';
import { dxmSearch, isAppTab } from '../../lib/dxm.mjs';
import { logisticsRequest, startOrderAction, listingVerificationEntries } from '../tools/order-actions.mjs';
import { showEtsyVerificationPage } from '../../lib/order-artwork.mjs';
import { moveWarehouseOrders } from '../tools/warehouse-tools.mjs';
import { permissionBroker } from './permissions.mjs';
import { persistCompaction, scrubCredentials } from './session-context.mjs';
import { removeAvatarFile, saveAvatarFromFile } from './avatars.mjs';
import { readKefuThreadArchive, readKefuThreadImageDataUrl } from './kefu-threads.mjs';
import { listWorkspace, workspacePath } from './workspace.mjs';
import { configureOrderCache, getOrderDetail, getOrderStates, getStatus, openDxmEdge, browserStatus, browserOpen, serial } from '../tools/orders-tools.mjs';
import { createUpdater, startUpdateChecks } from './updater.mjs';
import { macUpdateFetch } from './mac-update-network.mjs';
import { macPersonalBuilder } from './mac-personal.mjs';
import { createBrowserLog } from './browser-log.mjs';
import { dedicatedPort } from '../../lib/dedicated-port.mjs';
import { captionColors, windowChrome } from './window-bar.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const bundledPreload = path.join(root, 'preload', 'index.cjs');
const bundledRenderer = path.join(root, 'renderer', 'index.html');
const usesBundledLayout = existsSync(bundledPreload) || existsSync(bundledRenderer);
const preloadPath = usesBundledLayout ? bundledPreload : path.join(root, 'preload.cjs');
const renderer = usesBundledLayout ? bundledRenderer : path.join(root, 'renderer-orca', 'dist', 'index.html');
const rendererUrl = pathToFileURL(renderer).href;
const running = new Map();
const turnFinished = new WeakMap();
const shipperWaves = new Map();
const reviewCards = new WeakMap();
let win, store, dispatcher, automations, automationTimer, attachments, declareSettings, logisticsSettings, productSheetSettings, updater, stopUpdateChecks;
function notify(channel,managerId) {
  if (win && !win.isDestroyed()) win.webContents.send(channel,{managerId});
}
const itemsChanged = id => notify('manager:items-changed',id);

// A request can change server data before failing. Collect affected orders before
// submit and publish once per shop after the whole operation settles.
async function trackOrderWrites(operation) {
  const shops=new Map();
  function record(envId,orderId) {
    if (!shops.has(envId)) shops.set(envId,new Set());
    if (orderId != null) shops.get(envId).add(String(orderId));
  }
  try { return await operation(record); }
  finally {
    const unscoped=shops.get(undefined);
    if (unscoped) {
      shops.delete(undefined);
      for (const {envId} of shopCatalog()) {
        record(envId);
        for (const orderId of unscoped) record(envId,orderId);
      }
    }
    for (const [envId,orders] of shops) emit(null,{type:'orders-changed',envId,orderIds:[...orders]});
  }
}
const getWorkspace = () => store.getSettings().workspaceDir;
const permissions = permissionBroker(emit, 600000, () => store.getSettings(), rule => {
  const current = store.getSettings().permissions;
  store.saveSettings({permissions:{...current, allow:[...current.allow, rule]}});
});
function saveSettings(input) {
  const previous = getWorkspace();
  const settings = store.saveSettings(input);
  if (previous !== settings.workspaceDir) emit(null, {type:'workspace-changed', workspaceDir:settings.workspaceDir});
  return settings;
}
function idle(id, dispatched = false) {
  if (running.has(id)) throw Error('请先停止当前回复');
  if (!dispatched && dispatcher.busy(id)) throw Error('请等待当前派单完成');
  return store.get(id);
}
function emit(id, event) {
  if (id && ['shop-role-update','review-card','review-progress','done','error','permission-request','permission-decided'].includes(event.type)) {
    const managerId=store?.sessions.get(id)?.parentId;
    if (managerId) itemsChanged(managerId);
  }
  if (event.type === 'permission-request' || event.type === 'permission-decided') dispatcher?.permissionState(id,event.type === 'permission-request',event.requestId);
  if (win && !win.isDestroyed()) win.webContents.send('agent:event', { sessionId: id, ...event });
}
function historyMessage(role, fields) { return { id: randomUUID(), role, ...fields, ts: Date.now() }; }
function shopCatalog() {
  const shops = new Map();
  for (const {shop} of store.sessions.values()) if (shop) shops.set(shop.envId,shop);
  for (const row of listCachedShops({dir:shopCacheDir(app.getPath('userData'))}).shops) {
    if (row.shopName && row.envId) shops.set(row.envId,{name:row.shopName,envId:row.envId,displayName:row.displayName});
  }
  return [...shops.values()];
}
const reviews = createReviewWorkflow({emit(id,event) {
  emit(id,event);
  if (event.type!=='review-card') return;
  const session = store.sessions.get(id);
  if (!session) return;
  const cards = reviewCards.get(session) || new Set();
  if (event.card.packages.some(pkg=>['ready','pending'].includes(pkg.status))) cards.add(event.card.cardId);
  else cards.delete(event.card.cardId);
  reviewCards.set(session,cards);
  const batch = session.orderAction;
  if (batch?.kind!=='batch' || batch.action!=='audit') return;
  const order=batch.orders.find(order=>order.reviewCardId===event.card.cardId && order.status==='review-card');
  if (!order || event.card.packages.some(pkg=>['ready','pending'].includes(pkg.status))) return;
  order.status=event.card.packages.every(pkg=>pkg.status==='audited')?'done':'failed';
  if (batch.stage==='review-card' && !batch.orders.some(order=>order.status==='review-card')) batch.stage='done';
  store.save(session);
  dispatcher.finishChildTurn(session);
}});
function runReview({sessionId,shop,orderId,packageIds,dryRun=false}={},signal,recordOrderWrite) {
  let boundMerchant, envId;
  if (sessionId) {
    const session=store.get(sessionId);
    if (session.shop && session.shopRole !== 'shipper') throw Error('请在发货员会话处理订单');
    if (session.shop || session.role==='manager') {
      const scope=session.shop ? [boundShopIdentity(session.shop)] : shopCatalog().filter(s=>session.managedShops.includes(s.envId));
      const matches=session.shop && shop===undefined ? scope : scope.filter(s=>matchesShopName(s,shop));
      if (matches.length!==1) throw Error('请选择当前会话绑定的一个店铺');
      ({name:boundMerchant,envId}=matches[0]);
      shop=boundMerchant;
    }
  }
  if (!envId) {
    const matches=shopCatalog().filter(s=>matchesShopName(s,shop));
    if (matches.length===1) envId=matches[0].envId;
  }
  const review=record=>reviews.reviewShop({sessionId,shop,envId,orderId,packageIds,dryRun,signal,boundMerchant,recordOrderWrite:record});
  return recordOrderWrite ? review(recordOrderWrite) : trackOrderWrites(review);
}
// Generic controls can submit a change without returning an order receipt.
async function refreshAfterOrderControl({browser,envId,url}) {
  const page=new URL(url);
  if (isAppTab({url}) && page.pathname.startsWith('/web/order/')) {
    await trackOrderWrites(record=>record(undefined));
    return;
  }
  if (browser!=='ads' || !/(^|\.)etsy\.com$/i.test(page.hostname) || !/^\/your\/(?:shops\/[^/]+\/)?orders(?:\/|$)/.test(page.pathname)) return;
  if (!shopCatalog().some(shop=>shop.envId===envId)) return;
  await trackOrderWrites(async record=>{
    record(envId);
    await serial(() => importOrRefresh({
      dir:shopCacheDir(app.getPath('userData')),envId,refresh:true,
      deps:{readShopNames:async()=>({byEtsyName:new Map()})},
    }));
  }).catch(error=>console.warn('Etsy 订单快照刷新失败',error.message));
}
function setShops(managerId, envIds) { return store.setShops(managerId,envIds,dispatcher.shopBusy); }
function stopSession(id) {
  running.get(id)?.abort();
  for (const batch of shipperWaves.get(id) || []) batch.abort();
  dispatcher.stop(id);
}
function removeManager(id) {
  if (store.get(id).role !== 'manager') throw Error('请选择管家会话');
  stopSession(id);
  for (const child of store.sessions.values()) {
    if (child.parentId === id) stopSession(child.id);
  }
  automations.removeManager(id);
  store.remove(id);
  return {ok:true};
}
function deriveTaskStatus(session, terminal) {
  if (session.orderAction?.stoppedAt) return { status:'done',statusText:'已停止' };
  if (terminal?.type === 'error') {
    return { status: 'failed', statusText: terminal.message === '已停止' ? '已停止' : '失败' };
  }
  const orders = session.orderAction?.orders || [];
  if (orders.some(o => o.status === 'inscription')) return { status: 'waiting', statusText: '刻字待确认' };
  if (orders.some(o => o.status === 'artwork-process')) return { status: 'waiting', statusText: '工艺待确认' };
  if (orders.some(o => o.status === 'listing-retry')) return { status: 'waiting', statusText: '等待重试' };
  if (orders.some(o => o.status === 'canva-retry' && o.canvaVerification)) return { status:'waiting',statusText:'Canva 待验证' };
  if (orders.some(o => o.status === 'canva-retry')) return { status:'waiting',statusText:'素材加载待重试' };
  if (orders.some(o => o.status === 'missing-material')) return { status: 'waiting', statusText: '待补素材' };
  if (orders.some(o => o.status === 'ready')) return { status: 'waiting', statusText: '待保存 JPG' };
  if (orders.some(o => o.status === 'shipment-check')) return { status:'waiting',statusText:'待补齐核对' };
  if (orders.some(o => o.status === 'saved')) return { status: 'waiting', statusText: '待确认发货' };
  if (orders.length && orders.every(o => o.status === 'failed')) {
    if (orders.some(o => /缺少样式/.test(String(o.error || '')))) return { status: 'waiting', statusText: '待补素材' };
    return { status: 'failed', statusText: '失败' };
  }
  if (orders.some(o => o.status === 'failed')) return { status: 'waiting', statusText: '部分待处理' };
  if (session.orderAction?.stage === 'done') return { status: 'done', statusText: '已完成' };
  return { status: 'done', statusText: '空闲' };
}

async function spawnShipperTasks({ parentSession, plan, flow, event, models=[], automation, shopDisplayName }) {
  const envId = flow.orders[0]?.envId || parentSession.shop?.envId;
  const waveEntries = [];
  const summaryTasks = [];

  for (const wave of plan.waves) {
    const waveChildren = [];
    for (const worker of wave.workers) {
      const orderIds = worker.orders.map(o => o.orderId);
      const title = orderIds.length === 1
        ? `#${orderIds[0]}`
        : `#${orderIds[0]} 等 ${orderIds.length} 单`;
      const requestedModel = worker.cli ? `${worker.cli.cliId}:${worker.cli.model}` : parentSession.modelId;
      const modelId = chooseModel(requestedModel, models);
      const shopPrefix = worker.shopLabel ? `${worker.shopLabel} · ` : '';
      const scope = worker.orders.length > 1 && worker.sharedByImages
        ? `${shopPrefix}同店铺${worker.listingLabel}`
        : worker.orders.length > 1 && worker.listingIds.length
          ? `${shopPrefix}同 ${worker.listingLabel}`
          : worker.listingIds.length
            ? `${shopPrefix}${worker.listingLabel}`
            : `${shopPrefix}独立商品`;
      const taskMeta = {
        ...(flow.taskId && {dispatchId:flow.taskId}),
        ...(automation && {automationId:automation.id}),
        workerLabel: worker.workerLabel,
        cliName: worker.cliName,
        listingLabel: scope,
        listingIds: worker.listingIds,
        sharedByImages: Boolean(worker.sharedByImages),
        orderIds,
        action: flow.action,
        waveIndex: wave.waveIndex,
        status: wave.waveIndex === 1 ? 'running' : 'queued',
        statusText: wave.waveIndex === 1 ? '工作中' : `第 ${wave.waveIndex} 批排队`,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const child = store.createTaskSession({ parentSession, modelId, title, taskMeta });
      const childBatch = startOrderActions({ envId, orderIds, action: flow.action });
      for (const target of childBatch.orders) {
        const src = worker.orders.find(o => o.orderId === target.orderId);
        if (!src) continue;
        transferArtworkDetail(src,target);
        if (src.previewStartedAt) target.previewStartedAt = src.previewStartedAt;
        if (src.listingIds?.length) target.listingIds = [...src.listingIds];
        if (src.listingShopKey) target.listingShopKey = src.listingShopKey;
        if (src.listingShopLabel) target.listingShopLabel = src.listingShopLabel;
        if (src.listingImageKeys?.length) target.listingImageKeys = [...src.listingImageKeys];
        if (src.listingGallerySets?.length) target.listingGallerySets = [...src.listingGallerySets];
      }
      child.orderAction = childBatch;
      store.save(child);
      const startText = `开始批量${flow.action === 'audit' ? '审核' : '出图'}，订单 ${orderIds.join('、')}。`;
      waveChildren.push({ child, startText });
      summaryTasks.push({
        sessionId: child.id,
        title: child.title,
        workerLabel: worker.workerLabel,
        cliName: worker.cliName,
        scope,
        orderIds,
        waveIndex: wave.waveIndex,
      });
    }
    waveEntries.push({ waveIndex: wave.waveIndex, children: waveChildren });
  }

  // Once the handoff is complete only the child sessions own the order steps.
  flow.stage = 'done';
  emit(null, { type: 'sessions-changed' });
  if (parentSession.parentId) itemsChanged(parentSession.parentId);
  const dispatchText = formatBatchDispatchSummary(plan);
  if (dispatchText) {
    event({ type: 'text-delta', text: `${dispatchText}\n\n已为每个任务在发货员下方创建独立子智能体，你可以随时点开任意子智能体单独沟通、确认或下载，彼此互不影响。\n\n` });
  }
  const callId = randomUUID();
  event({ type: 'tool-call', callId, name: 'task_dispatch', args: { totalOrders: plan.totalOrders, tasks: summaryTasks.length } });
  event({
    type: 'tool-result',
    callId,
    name: 'task_dispatch',
    ok: true,
    data: {
      kind: 'task-dispatch',
      parentSessionId: parentSession.id,
      totalOrders: plan.totalOrders,
      maxOrders: plan.maxOrders,
      tasks: summaryTasks,
    },
  });

  // The dispatch receipt returns immediately. Stopping the shipper also cancels queued waves.
  const controller = new AbortController();
  const groups = shipperWaves.get(parentSession.id) ?? new Set();
  shipperWaves.set(parentSession.id,groups);
  groups.add(controller);
  async function runWaves() {
    for (const wave of waveEntries) {
      await Promise.allSettled(wave.children.map(async ({ child, startText }) => {
        if (!store.sessions.has(child.id) || child.orderAction?.stoppedAt) return;
        if (controller.signal.aborted) {
          child.taskMeta = { ...child.taskMeta, status: 'failed', statusText: '已停止', updatedAt: Date.now() };
          store.save(child);
          return;
        }
        try {
          await beginTurn(child.id, startText, controller.signal, false,
            { skill: orderSkill(child.orderAction), automation, displayName:shopDisplayName });
        } catch (err) {
          console.warn('任务子智能体执行结束', child.id, err?.message || err);
        }
      }));
    }
  }
  void runWaves().finally(() => {
    groups.delete(controller);
    if (!groups.size) shipperWaves.delete(parentSession.id);
    emit(null, { type: 'sessions-changed' });
    if (parentSession.parentId) itemsChanged(parentSession.parentId);
  });
}

function beginTurn(id, text, parentSignal, readOnly = false, context = {}) {
  const s = idle(id, Boolean(parentSignal) || store.sessions.get(id)?.role === 'manager');
  const files = context.attachments;
  if (typeof text !== 'string' || (!text.trim() && !files?.length) || text.length > 64000) throw Error('请输入 1 到 64000 字的消息');
  if (!context.taskId && !files?.length && s.orderAction && s.orderAction.kind!=='batch' && /^(?:取消|停止|算了|不(?:同意|通过|审核|申请)(?:运单号)?)\s*[。！!]?$/u.test(text.trim())) delete s.orderAction;
  const settings = store.getSettings();
  const controller = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, controller.signal]) : controller.signal;
  signal.throwIfAborted();
  const automation = context.automation;
  const userMessage = historyMessage('user', {text,...(files?.length && {attachments:files}),...(automation && {source:'automation',automationId:automation.id})});
  let accepted = !files?.length;
  const turnSession = accepted ? s : {...s,history:[...s.history,userMessage],
    get orderAction() { return s.orderAction; },
    set orderAction(flow) { s.orderAction = flow; },
  };
  if (accepted) { s.history.push(userMessage); store.save(s); }
  function accept() {
    if (accepted) return;
    s.history.push(userMessage);
    s.modelId = turnSession.modelId;
    turnSession.history = s.history;
    store.save(s);
    accepted = true;
    context.onAccepted();
  }
  const finished = Promise.withResolvers();
  turnFinished.set(controller,finished.promise);
  running.set(id, controller); emit(id, { type: 'start' });
  if (s.taskParentId) {
    s.taskMeta = { ...(s.taskMeta || {}), status: 'running', statusText: '工作中', updatedAt: Date.now() };
    store.save(s);
    emit(null, { type: 'sessions-changed' });
  }
  let assistant, lastToolResult;
  function event(e, summary) {
    signal.throwIfAborted();
    accept();
    if (e.type === 'checkpoint') { store.save(s); return; }
    if (e.type === 'text-delta') {
      if (!assistant) { assistant = historyMessage('assistant', { text: '' }); s.history.push(assistant); }
      assistant.text += e.text;
    } else if (e.type === 'tool-call') {
      const msg = assistant || historyMessage('assistant', {});
      if (!assistant) s.history.push(msg);
      (msg.toolCalls ||= []).push({ id: e.callId, name: e.name, args: e.args }); assistant = null;
      store.save(s);
    } else if (e.type === 'tool-result') {
      const { type, ...toolResult } = e;
      lastToolResult = {ok:e.ok, error:e.error, data:summary ?? e.data};
      s.history.push(historyMessage('tool', { toolResult })); assistant = null; store.save(s);
    }
    emit(id, e);
  }
  async function performTurn() {
    let shops = s.role === 'manager' ? shopCatalog() : [];
    if (context.scope) shops = shops.filter(shop=>context.scope.includes(shop.envId));
    if (context.prepareAction) {
      const group = context.prepareAction === 'audit' ? '待审核' : '待处理';
      let ids = context.orderIds;
      if (!ids) {
        const panel = await scopedPanelRead(getOrderStates,s.shop,{envId:s.shop.envId});
        ids = panel.orders.filter(row=>row.groups.includes(group)).map(row=>row.orderId);
      }
      signal.throwIfAborted();
      if (!ids.length) { event({type:'text-delta',text:`本店没有${group}订单。`}); return; }
      if (context.unassignedOrders) {
        ids = context.unassignedOrders(ids);
        if (!ids.length) {
          event({type:'text-delta',text:'本次订单均有原任务，已沿用原会话，未重复派单。'});
          return;
        }
      }
      s.orderAction = {...startOrderActions({envId:s.shop.envId,orderIds:ids,action:context.prepareAction}),taskId:context.taskId};
    }
    const receipts = [];
    const previousVerificationIds = new Set(listingVerificationEntries(s.orderAction).map(({id})=>id));
    await runTurn({session:turnSession, settings, signal, event, getWorkspace, shops, readOnly, automation,
      prepareOrder:!!context.prepareAction, delegated:!!context.taskId, shopDisplayName:context.displayName, selectedSkill:context.skill,
      shopMembers:shop=>dispatcher.members(id,shop), stopShopMember:(shop,role,sessionId)=>dispatcher.stopMember(id,shop,role,sessionId),
      logCompaction:message => {
        const line = `${new Date().toISOString()} ${message}\n`;
        void appendFile(path.join(app.getPath('userData'),'context-compaction.log'),line).catch(() => console.warn(message));
      },
      commitCompaction:(fields,notice) => {
        signal.throwIfAborted();
        persistCompaction(s,fields,notice,store.save);
        emit(id,{type:'compacted',message:notice});
      },
      trackOrderWrites, onOrderControl:refreshAfterOrderControl,
      spawnShipperTasks: s.shop && s.shopRole === 'shipper' && !s.taskParentId ? spawnShipperTasks : undefined,
      reviewPending:(args,deadline,recordOrderWrite)=>runReview({...args,sessionId:id},deadline,recordOrderWrite),
      warehouseMove:(args,deadline)=>runWarehouseMove({sessionId:id,...args},deadline),
      attachmentPath:attachments.location,
      attachmentInput:files?.length ? {blocks:(caps,model)=>attachments.promptBlocks(files,caps,model)} : undefined,
      manageAutomation:args=>automations.manage(id,args), setShops:ids=>setShops(id,ids), dispatch:async args=>{
        if (context.scope && !context.scope.includes(args.shop.envId)) throw Error('店铺超出本次自动化范围');
        const receipt = await dispatcher.dispatch(args,signal,automation);
        receipts.push(receipt);
        return receipt;
      },
      async requestPermission(sid, callId, name, category, summary, detail, deadline) {
        const decisions = userMessage.permissionDecisions ||= [];
        try {
          await permissions.request(sid, callId, name, category, s.shop ? `${s.shop.name} · ${summary}` : summary,
            s.shop ? {...detail, 店铺:s.shop.name} : detail, deadline);
          decisions.push({tool:name,action:scrubCredentials(summary),decision:'allow'});
        } catch (error) {
          decisions.push({tool:name,action:scrubCredentials(summary),decision:'deny'});
          throw error;
        }
      } });
    const verificationEntries = listingVerificationEntries(s.orderAction).filter(({id})=>!previousVerificationIds.has(id));
    if (verificationEntries.length) {
      const callId = randomUUID(), name = 'etsy_listing_verification';
      event({type:'tool-call',callId,name});
      event({type:'tool-result',callId,name,ok:true,data:{kind:'etsy-listing-verification',entries:verificationEntries}});
    }
    if (context.scope) {
      if (!receipts.length) throw Error('本次自动化未取得店铺回执');
      const failed = receipts.filter(r=>!r.ok);
      if (failed.length) throw Error(failed.map(r=>`${r.shop.name}：${r.error}`).join('；'));
    }
    if (context.prepareAction && s.orderAction.orders.every(o=>o.status === 'failed')) throw Error(assistant?.text || '本店订单准备失败');
  }
  function childResult(terminal) {
    if (terminal.type === 'error') return {summary:'',error:terminal.message};
    if (assistant?.text?.trim()) return {summary:assistant.text,error:null};
    if (lastToolResult?.ok === false) return {summary:'',error:lastToolResult.error || '店铺工具执行失败'};
    const data = lastToolResult?.data;
    const summary = typeof data === 'string' ? data : data == null ? '本轮已结束' :
      JSON.stringify(data, (key,value) => key === 'dataUrl' ? undefined : value);
    return {summary,error:null};
  }
  return (async () => {
    let terminal = {type:'done'}, result;
    try { await performTurn(); signal.throwIfAborted(); accept(); }
    catch (err) {
      if (!accepted) s.history = s.history.filter(m=>m!==userMessage);
      terminal = { type: 'error', message: signal.aborted ? '已停止' : err.message };
    }
    finally {
      try {
        if (s.shop) result = childResult(terminal);
        if (store.sessions.has(id)) {
          if (s.shop && accepted && !context.taskId) s.lastTurn = {...result,updatedAt:Date.now()};
          if (s.taskParentId) {
            s.taskMeta = { ...(s.taskMeta || {}), ...deriveTaskStatus(s, terminal), updatedAt: Date.now() };
          }
          store.save(s);
          if (s.parentId) dispatcher.finishChildTurn(s);
        }
      }
      catch (err) { terminal = {type:'error',message:`保存会话失败：${err.message}`}; }
      running.delete(id); finished.resolve(); emit(id, terminal);
      if (s.taskParentId) emit(null, { type: 'sessions-changed' });
    }
    if (terminal.type === 'error') throw Error(terminal.message);
    if (parentSignal && result) {
      if (result.error) throw Error(result.error);
      return result.summary;
    }
  })();
}
async function send(id, text, options = {}) {
  if (options.managerId !== undefined) dispatcher.assertTarget(options.managerId,id);
  const ids = options.attachments === undefined ? [] : options.attachments;
  if (Array.isArray(ids) && !ids.length) {
    void beginTurn(id,text).catch(()=>{});
    return;
  }
  try {
    const files = await attachments.resolveAll(ids);
    if (options.managerId !== undefined) dispatcher.assertTarget(options.managerId,id);
    const {promise,resolve} = Promise.withResolvers();
    const turn = beginTurn(id,text,undefined,false,{attachments:files,onAccepted:resolve});
    await Promise.race([promise,turn]);
  } catch (error) { return {ok:false,message:error.message}; }
}
function boundEnvironment(session, envId) {
  if (session.role === 'manager') throw Error('请在对应店铺子会话启动订单操作');
  if (session.shop && session.shopRole !== 'shipper') throw Error('请在发货员会话处理订单');
  assertShopBinding(session.shop, envId);
  return session.shop?.envId ?? envId;
}
function startOrderTurn(session, flow, text) {
  session.orderAction = flow;
  void beginTurn(session.id,text,undefined,false,{skill:orderSkill(flow)}).catch(()=>{});
}
function runWarehouseMove({sessionId,envId,orderIds,dryRun}={}, signal) {
  const session = store.get(sessionId);
  if (!session.shop) throw Error('请在店铺会话中操作仓库订单');
  const bound = boundEnvironment(session,envId);
  return trackOrderWrites(record => serial(() => moveWarehouseOrders({
    envId:bound,orderIds,dryRun:dryRun===true,signal,recordOrderWrite:orderId=>record(bound,orderId),
  })));
}
function readPanel(read, {sessionId, envId, orderId} = {}) {
  if (!sessionId) return read({envId, orderId});
  const session = store.get(sessionId);
  const args = {envId:boundEnvironment(session,envId), orderId};
  return session.shop ? scopedPanelRead(read, session.shop, args) : read(args);
}
const generatedImageTool = 'generate_attachment_image';
const generatedImageName = /^AI-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.(?:png|jpe?g|webp)$/i;
const legacyPreviews = new WeakMap();
function legacyImageBytes(url) {
  const prefix = /^data:image\/(?:png|jpe?g|webp);base64,/i.exec(url);
  if (!prefix || url.length > Math.ceil(maxFileSize / 3) * 4 + prefix[0].length) return null;
  return Buffer.from(url.slice(prefix[0].length),'base64');
}
async function historyWithImagePreviews(id,managerId) {
  if (managerId !== undefined) dispatcher.assertTarget(managerId,id);
  const session = store.get(id);
  const envId = session.shop?.envId || '';
  const kefuConvId = session.taskMeta?.kind === 'kefu-thread' ? session.taskMeta.conversationId : '';
  const kefuArchive = envId && kefuConvId ? readKefuThreadArchive(envId, kefuConvId) : null;
  const kefuAvatar = envId && kefuArchive?.avatarFile ? readKefuThreadImageDataUrl(envId, kefuArchive.avatarFile) : null;
  return Promise.all(session.history.map(async row => {
    if (row?.kefuMessage && envId) {
      const localImages = Array.isArray(row.kefuMessage.localImages) ? row.kefuMessage.localImages : [];
      const imageDataUrls = localImages.map(f => readKefuThreadImageDataUrl(envId, f)).filter(Boolean);
      return {
        ...row,
        kefuMessage: {
          ...row.kefuMessage,
          ...(imageDataUrls.length ? { imageDataUrls } : {}),
          ...(kefuAvatar && row.kefuMessage.from === 'buyer' ? { avatarDataUrl: kefuAvatar } : {}),
        },
      };
    }
    const result = row.toolResult;
    if (result?.name !== generatedImageTool || !result.ok || !result.data) return row;
    const {dataUrl,...data} = result.data;
    if (data.workspacePath || typeof dataUrl !== 'string') return row;
    if (!legacyPreviews.has(row)) {
      const bytes = legacyImageBytes(dataUrl);
      legacyPreviews.set(row,bytes ? makeGeneratedImagePreview(bytes).catch(() => null) : null);
    }
    const preview = await legacyPreviews.get(row);
    return {...row,toolResult:{...result,data:{...data,...preview}}};
  }));
}
async function generatedImageAction(id,callId,action) {
  if (!['preview','open','reveal'].includes(action) || typeof callId !== 'string' || !callId) throw Error('无效的生成图片操作');
  const session = store.get(id);
  const result = session.history.findLast(({toolResult}) => toolResult?.callId === callId && toolResult.name === generatedImageTool && toolResult.ok)?.toolResult;
  const data = result?.data;
  if (!data || typeof data.path !== 'string' || !generatedImageName.test(data.path)) throw Error('找不到这条生成图片记录');
  let bytes = action === 'preview' && !data.workspacePath && typeof data.dataUrl === 'string' ? legacyImageBytes(data.dataUrl) : null;
  if (!bytes) {
    const folder = session.shop ? shopWorkspaceFolder(session.shop) || shopFolderName(session.shop.name) : '';
    const relative = data.workspacePath || path.join(folder,data.path);
    if (typeof relative !== 'string' || path.basename(relative) !== data.path) throw Error('生成图片路径无效');
    const file = workspacePath(getWorkspace(),relative);
    if (action === 'open') {
      const error = await shell.openPath(file);
      if (error) throw Error(error);
      return;
    }
    if (action === 'reveal') { shell.showItemInFolder(file); return; }
    const handle = await open(file,'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > maxFileSize) throw Error('无法预览该图片文件');
      bytes = await handle.readFile();
    } finally { await handle.close(); }
  }
  const format = detectImageBufferFormat(bytes);
  if (!format) throw Error('图片文件无效');
  return `data:${format.mimeType};base64,${bytes.toString('base64')}`;
}
const buildLocalMac = macPersonalBuilder({
  packaged: app.isPackaged,
  confirm: async () => {
    const answer = await dialog.showMessageBox(win, {
      type: 'question', buttons: ['取消', '允许签名'], defaultId: 0, cancelId: 0,
      title: '配置本机签名', message: '允许为 Order Workbench 的新副本签名吗？',
      detail: '工作台将验证当前应用，复制到个人应用程序文件夹，再为副本添加本机临时签名并验签。\n\n全程离线，无需管理员权限。原应用、订单和系统安全设置保持不变。新副本未经 Apple 公证，macOS 仍可能提示安全检查。',
    });
    return answer.response === 1;
  },
  reveal: file => shell.showItemInFolder(file),
});
let browserLog;
async function observeBrowser(action, operation) {
  browserLog ??= createBrowserLog(app.getPath('userData'));
  try {
    const state = await operation();
    void browserLog(action, state);
    return state;
  } catch (error) {
    void browserLog(action, null, error);
    throw error;
  }
}
const methods = {
  setCaptionTheme(dark) {
    if (process.platform === 'win32') win.setTitleBarOverlay(captionColors(dark === true));
  },
  ...skillBrowserMethods,
  listModels: () => listModels(),
  rescanClis: () => detectClis(true),
  shopDetect: () => serial(() => detectShops({refresh:true})),
  async listSessions() {
    const models=await listModels();
    return [...store.sessions.values()].map(s=>{
      const modelId=chooseModel(s.modelId,models);
      const busy = running.has(s.id) || (s.role !== 'manager' && dispatcher.busy(s.id));
      if(!busy && modelId!==s.modelId) {
        s.modelId=modelId;delete s.cliSession;
        // 模型被替换后，旧会话保存的档位不一定仍受支持。
        if(s.effort && !effortFor(models.find(m=>m.id===modelId),s.effort)) delete s.effort;
        store.save(s);
      }
      return {id:s.id,title:s.title,modelId:s.modelId,createdAt:s.createdAt,busy,...(s.effort && {effort:s.effort}),...sessionBinding(s),
        ...(s.shop && s.parentId && {managerState:{...dispatcher.taskState(s),canStop:dispatcher.canStop(s)}}),
        ...(s.orderAction?.stoppedAt && {orderReview:{stage:'done',action:s.orderAction.action,orderIds:[],stopped:true}}),
        ...(s.shopRole==='kefu' && !s.taskParentId && {replyMode:replyMode(s)})};
    }).sort((a,b)=>b.createdAt-a.createdAt);
  },
  listManagers: () => store.listManagers(),
  managerItems: id=>dispatcher.items(id),
  stopManagerTask(managerId,sessionId,includeChildren=false) {
    dispatcher.assertTarget(managerId,sessionId);
    const s=store.get(sessionId);
    if (typeof includeChildren!=='boolean' || (includeChildren && s.taskParentId)) throw Error('只能按成员停止整组任务');
    return dispatcher.stopMember(managerId,s.shop,s.shopRole,includeChildren ? undefined : sessionId);
  },
  listAutomations: id=>automations.manage(id,{action:'list'}),
  createAutomation:(managerId,row)=>automations.manage(managerId,{action:'create',title:row.title,prompt:row.prompt,
    scope:row.scope,taskKind:row.taskKind ?? 'general',schedule:row.schedule}),
  setAutomationEnabled(id,enabled) {
    if (typeof enabled !== 'boolean') throw Error('无效的启用状态');
    return automations.manage(automations.owner(id),{action:enabled ? 'enable' : 'disable',id});
  },
  runAutomationNow:id=>automations.runNow(id),
  removeAutomation:id=>automations.manage(automations.owner(id),{action:'delete',id}),
  async createManager({title, managedShops} = {}) {
    const modelId = chooseModel(undefined, await listModels());
    return store.createManager({title, managedShops, modelId});
  },
  setManagerShops: setShops,
  removeManager,
  removeShop: envId => serial(() => removeLocalShop(envId, {cacheDir:shopCacheDir(app.getPath('userData')), store, stopSession})),
  async pickManagerAvatar(managerId) {
    const manager = store.get(managerId);
    if (manager.role !== 'manager') throw Error('请选择管家会话');
    const selected = await dialog.showOpenDialog(win, {title:'选择管家头像', properties:['openFile'], filters:[{name:'图片', extensions:['png','jpg','jpeg']}]});
    if (selected.canceled || !selected.filePaths?.length) return {ok:false, cancelled:true};
    store.get(managerId); // 选择图片期间，管家可能已被删除。
    return saveAvatarFromFile({userDataDir:app.getPath('userData'), managerId, filePath:selected.filePaths[0], nativeImage});
  },
  clearManagerAvatar(managerId) {
    const manager = store.get(managerId);
    if (manager.role !== 'manager') throw Error('请选择管家会话');
    removeAvatarFile(app.getPath('userData'), managerId);
    return {ok:true};
  },
  async createSession({ modelId: model, title, role, shop, parentId, managedShops, shopRole } = {}) {
    const modelId = chooseModel(model, await listModels());
    const session = store.createSession({ modelId, title, role, shop, parentId, managedShops, shopRole });
    return {id:session.id, ...sessionBinding(session)};
  },
  runShopTask(args) {
    if (running.has(args?.managerId)) throw Error('请等待管家本轮回复结束');
    return runPanelSkill(store.get(args?.managerId),'manager-dispatch',emit,()=>dispatcher.dispatch(args));
  },
  renameSession(id, title) { const s = store.get(id); s.title = String(title || '').trim().slice(0,120) || '新会话'; store.save(s); },
  deleteSession(id) {
    const target = store.get(id);
    if (target.taskParentId) {
      stopSession(id);
      store.removeRole(id);
      emit(null, { type: 'sessions-changed' });
      return;
    }
    const session = idle(id);
    if (session.role === 'manager') removeManager(id);
    else if (session.shop) {
      for (const child of [...store.sessions.values()]) {
        if (child.taskParentId === id) {
          stopSession(child.id);
          store.removeRole(child.id);
        }
      }
      store.removeRole(id);
      emit(null, { type: 'sessions-changed' });
    }
    else store.remove(id);
  },
  async setSessionModel(id, value) {
    const models=await listModels(), model=chooseModel(value,models), s=idle(id);
    let changed=false;
    if (s.modelId !== model) { s.modelId = model; delete s.cliSession; changed=true; }
    if (s.effort && !effortFor(models.find(m=>m.id===model),s.effort)) { delete s.effort; changed=true; }
    if (changed) store.save(s);
  },
  async setSessionEffort(id, value) {
    const models=await listModels(), s=idle(id);
    const effort=chooseEffort(models.find(m=>m.id===chooseModel(s.modelId,models)),value);
    if (s.effort !== effort) { s.effort = effort; store.save(s); }
  },
  getHistory: historyWithImagePreviews,
  generatedImageAction,
  async pickAttachments() {
    const selection = await dialog.showOpenDialog(win,{title:'选择附件',properties:['openFile','multiSelections']});
    return selection.canceled ? [] : attachments.pick(selection.filePaths);
  },
  saveAttachment: file => attachments.save(file),
  previewAttachment: id => attachments.preview(id),
  runOrderAction({sessionId,orderId,envId,action}={}) {
    const session=idle(sessionId);
    const bound=boundEnvironment(session,envId);
    const flow=action==='ship' ? startOrderActions({orderIds:[orderId],envId:bound,action})
      : startOrderAction({orderId,envId:bound,action});
    return startOrderTurn(session,flow,`开始${action==='audit'?'审核':'出图'}流程，订单 ${orderId}。`);
  },
  runOrderActions({sessionId,orderIds,envId,action}={}) {
    const session=idle(sessionId);
    const batch=startOrderActions({orderIds,envId:boundEnvironment(session,envId),action});
    return startOrderTurn(session,batch,`开始批量${action==='audit'?'审核':'出图'}，订单 ${batch.orders.map(o=>o.orderId).join('、')}。`);
  },
  async etsyListingVerification(sessionId, verificationId, action) {
    const session = store.get(sessionId);
    const entry = listingVerificationEntries(session.orderAction).find(({id})=>id===verificationId);
    if (!entry) throw Error('这张卡片已处理，请查看最新出图进度。');
    if (action==='open') return showEtsyVerificationPage(entry.listingId);
    if (action!=='retry') throw Error('无效的 Etsy 验证操作');
    void beginTurn(sessionId,`#${entry.orderId} 重试`).catch(()=>{});
  },
  send, stop(id) { store.get(id); stopSession(id); },
  decidePermission:permissions.decide,
  reviewRun(args) {
    const session = args?.sessionId && store.get(args.sessionId);
    return session?.shop ? runPanelSkill(session,'shipper-audit',emit,()=>runReview(args)) : runReview(args);
  },
  reviewChoose:(packageId,choices,cardId)=>trackOrderWrites(record=>reviews.choose(packageId,choices,cardId,record)),
  reviewConfirm:(cardId,packageIds)=>trackOrderWrites(record=>reviews.confirm(cardId,packageIds,record)),
  async getStatus() { const [browsers, clis] = await Promise.all([getStatus(), detectClis()]); return {...browsers, clis}; },
  getOrderStates(args) { return readPanel(getOrderStates,args); },
  getOrderDetail(args) { return readPanel(getOrderDetail,args); },
  warehouseMove(args={}) {
    const session = idle(args.sessionId);
    return runPanelSkill(session,'shipper-warehouse',emit,()=>runWarehouseMove(args));
  },
  openDxmEdge, browserStatus: () => observeBrowser('status', browserStatus),
  browserOpen: () => observeBrowser('open', browserOpen), getSettings: () => store.getSettings(), saveSettings,
  getShopSettings: readShopSettings, setShopSettings: writeShopSettings,
  listShopListings: (envId, options) => listShopListings(envId, options),
  async pickListingExampleImage(envId, { listingId, sku = null, kind = 'effect', title = '' } = {}) {
    const folder = shopWorkspaceFolder({ envId });
    const shopDir = folder ? path.join(getWorkspace(), folder) : getWorkspace();
    const defaultPath = existsSync(shopDir) ? shopDir : getWorkspace();
    const selection = await dialog.showOpenDialog(win, {
      title: kind === 'engraving' ? '选择刻字稿范例图片' : '选择效果图范例图片',
      defaultPath,
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    });
    if (selection.canceled || !selection.filePaths?.length) return { canceled: true };
    const saved = await saveListingExampleImage(envId, { listingId, sku, kind, filePath: selection.filePaths[0], title });
    return { canceled: false, ...saved };
  },
  saveListingExample: (envId, payload) => saveListingExample(envId, payload),
  declareSettingsGet: () => declareSettings.get(),
  declareSettingsSet(input) { const next = declareSettings.set(input); setDeclareSettings(next); return next; },
  declareSettingsReset() { const next = declareSettings.reset(); setDeclareSettings(next); return next; },
  logisticsSettingsGet: () => logisticsSettings.get(),
  logisticsSettingsSet: input => logisticsSettings.set(input),
  logisticsSettingsReset: () => logisticsSettings.reset(),
  async logisticsProviders(orderId) {
    const id = String(orderId || '').trim();
    if (!/^\d{5,30}$/.test(id)) throw Error('请提供待处理订单号后再读取物流方式');
    const found = await dxmSearch({ dxm: { cdpPort: dedicatedPort } }, id);
    const pkg = (found.packages || []).find(row => row && (row.idStr || row.id));
    if (!pkg) throw Error('没有读到这个订单的包裹，请直接填写物流方式');
    const packageId = String(pkg.idStr || pkg.id);
    if (!/^[1-9]\d*$/.test(packageId)) throw Error('包裹标识缺失或失去精度');
    return logisticsRequest('providers', {
      packageId,
      orderState: 'approved',
      platform: String(pkg.platform || 'etsy'),
      isSort: '0',
    });
  },
  productSheetStatus: () => productSheetSettings.status(),
  async productSheetImport() {
    const selection = await dialog.showOpenDialog(win, {
      title: '选择产品表',
      properties: ['openFile'],
      filters: [{ name: 'Excel 产品表', extensions: ['xlsx'] }],
    });
    if (selection.canceled || !selection.filePaths?.length) return { canceled: true };
    return productSheetSettings.import(selection.filePaths[0]);
  },
  listWorkspace: subPath => listWorkspace(getWorkspace(), subPath),
  async openWorkspacePath(relative) {
    const error = await shell.openPath(workspacePath(getWorkspace(), relative));
    if (error) throw Error(error);
  },
  revealWorkspacePath(relative) { shell.showItemInFolder(workspacePath(getWorkspace(), relative)); },
  async chooseWorkspaceDir() {
    const selected = await dialog.showOpenDialog(win, {defaultPath:getWorkspace(), properties:['openDirectory','createDirectory']});
    if (selected.canceled || !selected.filePaths.length) return null;
    return saveSettings({workspaceDir:selected.filePaths[0]}).workspaceDir;
  },
  getUpdateStatus: () => updater.status(),
  buildLocalMac() {
    if (updater.status().stage === 'installing') throw Error('正在安装应用更新，请在重启后配置本机签名。');
    return buildLocalMac();
  },
  async checkUpdate() {
    const result = await updater.check();
    if (result.hasUpdate) emit(null, { type: 'update-available', update: result });
    return result;
  },
  downloadUpdate: () => updater.download(),
  cancelUpdateDownload: () => updater.cancelDownload(),
  installUpdate: () => updater.installAndRestart(),
  updateAndRestart: () => updater.downloadAndRestart(),
  openUpdateDownload: kind => updater.openDownload(kind),
  async getConnectors(refresh = false) {
    const clis = await detectClis(refresh === true);
    const { cliOverrides } = readConnectorsConfig();
    return {
      clis,
      catalog: CLI_CATALOG,
      presets: API_PRESETS,
      cliOverrides,
      apiProviders: listPublicApiProviders(),
    };
  },
  async saveCliConfig({ id, customPath } = {}) {
    saveCliOverride(id, { customPath });
    const clis = await detectClis(true);
    return {
      ok: true,
      clis,
      catalog: CLI_CATALOG,
      presets: API_PRESETS,
      cliOverrides: readConnectorsConfig().cliOverrides,
      apiProviders: listPublicApiProviders(),
    };
  },
  async pickCliPath(id) {
    const selection = await dialog.showOpenDialog(win, {
      title: `选择 ${catalogItem(id)?.name || id} 可执行文件`,
      properties: ['openFile'],
      ...(process.platform === 'win32' ? { filters: [{ name: '可执行文件', extensions: ['exe', 'cmd', 'bat'] }, { name: '所有文件', extensions: ['*'] }] } : {}),
    });
    if (selection.canceled || !selection.filePaths?.length) return { canceled: true };
    saveCliOverride(id, { customPath: selection.filePaths[0] });
    const clis = await detectClis(true);
    return {
      ok: true,
      clis,
      catalog: CLI_CATALOG,
      presets: API_PRESETS,
      cliOverrides: readConnectorsConfig().cliOverrides,
      apiProviders: listPublicApiProviders(),
    };
  },
  installCli: id => launchCliTerminal(id, 'install'),
  loginCli: id => launchCliTerminal(id, 'login'),
  async openCliDocs(id) {
    const item = catalogItem(id);
    if (!item?.docsUrl || !/^https:\/\//i.test(item.docsUrl)) throw Error('找不到该 CLI 的官方页面');
    await shell.openExternal(item.docsUrl);
    return { ok: true, url: item.docsUrl };
  },
  async saveApiProvider(input) {
    const saved = saveApiProvider(input);
    const clis = await detectClis(true);
    return {
      ok: true,
      provider: saved,
      clis,
      catalog: CLI_CATALOG,
      presets: API_PRESETS,
      cliOverrides: readConnectorsConfig().cliOverrides,
      apiProviders: listPublicApiProviders(),
    };
  },
  async deleteApiProvider(id) {
    deleteApiProvider(id);
    const clis = await detectClis(true);
    return {
      ok: true,
      clis,
      catalog: CLI_CATALOG,
      presets: API_PRESETS,
      cliOverrides: readConnectorsConfig().cliOverrides,
      apiProviders: listPublicApiProviders(),
    };
  },
  testApiProvider: input => testApiProviderConnection(input),
};
async function createWindow() {
  const rehearsal = process.env.ORDER_ACTION_REHEARSAL === '1';
  const visible = !rehearsal || process.env.ORDER_ACTION_SHOW_INACTIVE === '1';
  win = new BrowserWindow({
    show: false, focusable: !rehearsal, width: 1280, height: 850, minWidth: 840, minHeight: 560,
    title: 'Order Workbench', ...windowChrome(process.platform),
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: false },
  });
  if (visible) win.once('ready-to-show', () => { if (!win.isDestroyed()) (rehearsal ? win.showInactive() : win.show()); });
  const wc = win.webContents;
  // Apply the desktop restrictions alongside the Vite HTML policy.
  wc.session.webRequest.onHeadersReceived({urls:['file://*/*']}, (details, callback) => {
    if (details.resourceType !== 'mainFrame' || details.url !== rendererUrl) return callback({});
    callback({responseHeaders:{...details.responseHeaders, 'Content-Security-Policy':["default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'"]}});
  });
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(()=>{}); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (url !== rendererUrl) e.preventDefault(); });
  wc.on('will-attach-webview', e => e.preventDefault());
  try {
    if (!app.isPackaged && !usesBundledLayout) await prepareUi(process.argv.includes('--build-ui'));
    await win.loadFile(renderer);
  } catch (error) {
    const log = path.join(app.getPath('userData'), 'ui-startup.log');
    const diagnostic = `订单助手界面启动失败\n${error.message}\n${error.stdout || ''}`;
    console.error(diagnostic);
    let detail;
    try {
      await appendFile(log, `${new Date().toISOString()} ${diagnostic}\n`, 'utf8');
      detail = `诊断日志位于 ${log}`;
    } catch {
      detail = '请在终端中启动应用以查看错误信息。';
    }
    const escaped = detail.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const notice = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><title>订单助手启动失败</title><h1>无法加载订单助手界面</h1><p>请确认 Node.js 和 npm 已安装，然后在 app 目录运行 npm start 重试。</p><p>${escaped}</p>`;
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(notice));
  }
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    const rehearsal = process.env.ORDER_ACTION_REHEARSAL === '1';
    if (!rehearsal) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    else if (process.env.ORDER_ACTION_SHOW_INACTIVE === '1') win.showInactive();
  });
  app.whenReady().then(async () => {
    if (process.platform === 'darwin') {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { role: 'windowMenu' },
      ]));
    } else {
      app.applicationMenu = null;
    }
    updater = createUpdater({
      currentVersion: app.getVersion(),
      fetchImpl: process.platform === 'darwin' ? macUpdateFetch(net) : fetch,
      updatesDir: path.join(app.getPath('userData'), 'updates'),
      appExecPath: process.execPath,
      isPackaged: app.isPackaged,
      openExternal: url => shell.openExternal(url),
      openPath: filePath => shell.openPath(filePath),
      onStatus: state => emit(null, { type: 'update-status', update: state }),
      quitApp: () => app.quit(),
    });
    configureConnectorsPath(app.getPath('userData'));
    attachments = attachmentStore(app.getPath('userData'),nativeImage);
    store = openStore(app.getPath('userData'),{lookupShop:envId => shopCatalog().find(row => row.envId === envId)});
    declareSettings = openDeclareSettings(app.getPath('userData'));
    setDeclareSettings(declareSettings.get());
    logisticsSettings = openLogisticsSettings(app.getPath('userData'));
    productSheetSettings = openProductSheetSettings(app.getPath('userData'), {
      onProgress: progress => emit(null, { type: 'product-sheet-import', ...progress }),
    });
    dispatcher = shopDispatcher({store, runChild:beginTurn, emit,itemsChanged,shopInfo:envId=>shopCatalog().find(s=>s.envId===envId),
      isRunning:id=>running.has(id), hasWaves:id=>shipperWaves.has(id),
      interrupt(id,includeChildren) {
        const active=running.get(id);
        active?.abort();
        if (includeChildren) for (const batch of shipperWaves.get(id) || []) batch.abort();
        return active && turnFinished.get(active);
      },
      async closeReviews(id) {
        await reviews.cancelSession(id);
        reviewCards.delete(store.sessions.get(id));
      },
      hasReviewCard:id=>Boolean(reviewCards.get(store.sessions.get(id))?.size)});
    automations = automationStore(app.getPath('userData'),{
      getManager:id=>store.sessions.get(id), busy:id=>running.has(id) || dispatcher.busy(id),
      changed:id=>notify('automations:changed',id),
      run:(automation,scope)=>isArtTask(automation) ? runArtTask(automation,scope,shopCatalog(),dispatcher.dispatch)
        : beginTurn(automation.managerId,automation.prompt,new AbortController().signal,false,{automation,scope})
    });
    automationTimer = setInterval(()=>automations.tick().catch(err=>console.error('自动化调度失败',err.message)),1000);
    automationTimer.unref();
    configureCanvaMatches(store.loadCanvaMatches(),store.saveCanvaMatch,{get:store.getOrderDesign,set:store.saveOrderDesign});
    const isTrustedSender = e => e.sender === win?.webContents && e.senderFrame === e.sender.mainFrame && e.senderFrame?.url === rendererUrl;
    const cacheDir = shopCacheDir(app.getPath('userData'));
    configureOrderCache(cacheDir);
    store.ensureShippers(shopCatalog(), 'auto');
    // Queue the entire import, including its duplicate check, alongside other browser work.
    registerShopIpc({handle(channel, handler) {
      ipcMain.handle(channel, (e, ...args) => channel === SHOP_IPC_CHANNELS.list
        ? handler(e, ...args) : serial(() => handler(e, ...args)));
    }}, {cacheDir, isTrustedSender, detect:args => detectShops({...args, refresh:true}),
      importOrRefresh:args => trackOrderWrites(async record => {
        if (args.envId) record(args.envId);
        const result = await importOrRefresh({...args, refresh:true});
        for (const shop of result.shops || []) if (shop.envId && shop.ok) record(shop.envId);
        store.ensureShippers(shopCatalog(), 'auto');
        return result;
      })});
    Object.assign(methods, rolePanelMethods(store, emit));
    Object.assign(methods, managerInboxMethods({store,dispatcher,rolePanel:methods.rolePanel}));
    for (const [name, fn] of Object.entries(methods)) ipcMain.handle(`agent:${name}`, (e, ...args) => {
      if (!isTrustedSender(e)) throw Error('未知 IPC 来源');
      return fn(...args);
    });
    void detectClis().catch(()=>{});
    await createWindow();
    if (process.env.ORDER_ACTION_REHEARSAL !== '1') {
      stopUpdateChecks = startUpdateChecks(updater);
    }
  }).catch(err => { console.error('Order Workbench 启动失败', err.message); app.exit(1); });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    else if (win && !win.isDestroyed()) win.show();
  });
  app.on('before-quit', () => { stopUpdateChecks?.(); clearInterval(automationTimer); dispatcher?.stop(); for (const batch of shipperWaves.values()) for (const controller of batch) controller.abort(); for (const controller of running.values()) controller.abort(); void closeActiveBidiSessions().catch(() => {}); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
