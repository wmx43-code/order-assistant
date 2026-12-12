import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { writeCache } from '../shops/cache.mjs';

const shop = {envId:'env-north', name:'North'};
const south = {envId:'env-south', name:'South'};
const order = {envId:shop.envId, orderId:'12345', action:'ship', stage:'sample'};
const fetchedAt = '2026-12-01T12:34:56.000Z';
const entry = {envId:shop.envId, shopName:shop.name, fetchedAt, orders:[{orderId:order.orderId, items:[], address:{city:'North City'}}]};
const signal = new AbortController().signal;
let checkActionOrders, scopedOrderTools, tools, hooks;

before(async () => {
  const scopeURL = new URL('./manager-scope.mjs', import.meta.url).href;
  const agentURL = new URL('./agent/index.mjs', import.meta.url).href;
  const actionsURL = new URL('../tools/order-actions.mjs', import.meta.url).href;
  hooks = registerHooks({resolve(spec, ctx, next) {
    const original = next(spec, ctx);
    let source;
    if (spec.endsWith('/ads.mjs')) {
      source = `export * from ${JSON.stringify(original.url)};
        export function discoverEnvs() { throw Error('意外连接 ADS'); }
        export const listEnvs = discoverEnvs;`;
    } else if (spec.endsWith('/dxm-shop.mjs')) {
      source = `export async function readDxmWeeklySales() { throw Error('订单处理不应读取美术销量'); }
        export async function readDxmShop(cfg, name) {
        return {shop:{etsyName:name}, packages:globalThis.testShopPackages[name], sidebarCounts:[], rangeCounts:[], warnings:[]};
      }
      export async function readDxmOrderDetail(cfg, name, orderId) {
        const packages = globalThis.testShopPackages[name].filter(pkg => pkg.orderId === orderId);
        if (!packages.length) throw Error('所选店铺未找到订单');
        return {shop:{etsyName:name}, orderId, packages};
      }`;
    } else if (ctx.parentURL === agentURL && spec === './cli-detect.mjs') {
      source = `export const detectClis = async () => [{id:'test', available:true, models:[{id:'local'}]}]; export function noteCliFailure() {}`;
    } else if (ctx.parentURL === agentURL && spec === './cli.mjs') {
      const response = {actions:[{type:'revise', orderId:order.orderId, target:'effect', changes:{textScaleFactor:1.2}}]};
      source = `export async function runCli({event,tools,call}) {
        if (!tools.length) { event({type:'text-delta',text:${JSON.stringify(JSON.stringify(response))}}); return; }
        await call('load','load_skill',{name:'shipper-artwork'});
        const result = await call('revise','order_action_step',{});
        if (!result.ok) throw Error(result.error);
      }`;
    } else if (ctx.parentURL === actionsURL && spec.endsWith('/dxm-actions.mjs')) {
      source = `export * from ${JSON.stringify(original.url)};
        export async function reconcileAudit(cfg, order, detail, dryRun) {
          if (!dryRun || detail.orderId !== order.orderId) throw Error('预检范围错误');
          return {fingerprint:'test', changes:[], blockers:[]};
        }
        export async function submitPackageForm() { throw Error('不应提交'); }`;
    } else if (ctx.parentURL === actionsURL && spec.endsWith('/canva-editor.mjs')) {
      source = `export * from ${JSON.stringify(original.url)};
        export async function createCanvaProof(example, item, orderId) {
          return {designName:orderId, font:example.font, design:example.design, dataUrl:'preview', engravingUrl:'engraving'};
        }`;
    }
    return source ? {url:'data:text/javascript,' + encodeURIComponent(source), shortCircuit:true} : original;
  }});
  ({checkActionOrders, scopedOrderTools} = await import(scopeURL));
  tools = await import('../tools/orders-tools.mjs');
});
after(() => hooks.deregister());

function fixture(t, shops = [entry]) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'offline-orders-'));
  tools.configureOrderCache(dir);
  const state = {main:'待处理', sub:'', label:'待处理'};
  globalThis.testShopPackages = {North:[{orderId:order.orderId, dxmStatus:state}], South:[{orderId:'67890', dxmStatus:state}]};
  t.after(() => { delete globalThis.testShopPackages; tools.configureOrderCache(undefined); rmSync(dir, {recursive:true, force:true}); });
  writeCache({shops:Object.fromEntries(shops.map(s => [s.envId, s]))}, {dir});
  return dir;
}

test('ADS 全关，两家店交替审核、申请、出图均按实时店小秘归属核验', async t => {
  fixture(t, [{...entry, orders:[]}, {envId:south.envId, shopName:south.name, fetchedAt, orders:[]}]);
  for (const [bound, orderId, action, stage] of [[shop, '12345', 'audit', 'prepare'], [south, '67890', 'ship', 'final'], [shop, '12345', 'ship', 'sample']]) {
    const result = await checkActionOrders(bound, [{envId:bound.envId, orderId, action, stage}], signal);
    assert.equal(result.source, 'dxm-shop');
    assert.equal(result.snapshotFetchedAt, fetchedAt);
  }
  const call = tools.toolContext();
  assert.deepEqual((await call('ads_list_envs')).data.envs.map(e=>e.envId).sort(), [shop.envId,south.envId]);
  const statuses = await call('dxm_order_states', {envId:south.envId, onlyUnprocessed:true}, signal);
  assert.equal(statuses.summary.source, 'dxm-shop');
  assert.deepEqual(statuses.summary.orders.map(row=>row.orderId), ['67890']);
  await assert.rejects(tools.etsyOrders(undefined, signal), /选择店铺/);
});

test('缓存中有单时仍须核实实时店铺、每个订单和环境', async t => {
  fixture(t);
  await checkActionOrders(null, [order], signal);
  await assert.rejects(checkActionOrders(shop, [order, {...order, orderId:'67890'}], signal), /其他店铺/);
  await assert.rejects(checkActionOrders(shop, [{...order,envId:south.envId}], signal), /绑定店铺/);
  await assert.rejects(checkActionOrders(shop, [order], signal, {readStates:async()=>({envId:shop.envId, shop:{etsyName:'South'}, orders:[order]})}), /绑定店铺/);
  globalThis.testShopPackages.North = [];
  await assert.rejects(checkActionOrders(shop, [order], signal), /无法核实/);
  await assert.rejects(checkActionOrders(shop, [order], signal, {readStates:async()=>{throw Error('店小秘未登录');}}), /店小秘未登录/);
});

test('店小秘有单但未导入店铺、或缓存身份不符时拒绝', async t => {
  const dir = fixture(t, []);
  await assert.rejects(checkActionOrders(shop, [order], signal), /未找到店铺身份/);
  writeCache({shops:{[shop.envId]:{...entry, shopName:'South'}}}, {dir});
  await assert.rejects(checkActionOrders(shop, [order], signal), /绑定店铺/);
});

test('核对使用本地 Etsy 字段和快照时间，实时有单但缓存缺单时提示刷新', async t => {
  fixture(t);
  const call = scopedOrderTools([],shop);
  const comparison = await call('compare_order', {orderId:order.orderId}, signal);
  assert.equal(comparison.summary.source, 'shop-cache');
  assert.equal(comparison.summary.fetchedAt, fetchedAt);
  assert.ok(comparison.data.compare.rows.some(row=>row.etsy === 'North City'));
  assert.equal((await tools.etsyOrder(shop.envId, order.orderId, signal)).order.address.city, 'North City');
  globalThis.testShopPackages.North.push({orderId:'23456'});
  await assert.rejects(call('compare_order', {orderId:'23456'}, signal), {message:tools.missingEtsyOrder});
  await assert.rejects(tools.etsyOrder(shop.envId, '23456', signal), {message:tools.missingEtsyOrder});
});

test('实时列表两单均归本店，缺快照的一单停止，另一单进入审核确认', async t => {
  const dir = fixture(t);
  const {runTurn} = await import('./agent/index.mjs');
  const {startOrderActions} = await import('../tools/order-batch.mjs');
  const orderIds = ['23456',order.orderId];
  globalThis.testShopPackages.North = orderIds.map(orderId=>({id:orderId, orderId, orderState:'paid'}));
  const batch = startOrderActions({envId:shop.envId, orderIds, action:'audit'});
  const session = {shop, orderAction:batch, history:[{role:'user', id:'audit', text:'准备审核'}]};
  await runTurn({session, settings:{workspaceDir:dir}, signal, event:()=>{}});
  assert.deepEqual(batch.orders.map(row=>row.status), ['failed','ready']);
  assert.match(batch.orders[0].error, /订单/);
  assert.equal(batch.stage, 'final');
});

test('离线批量改图走子会话入口，回执含快照时间并重新给出双图', async t => {
  const dir = fixture(t);
  const item = {sku:'sample', defaults:[], font:1, design:1, text:'North'};
  const ready = {...order, status:'ready', items:[item], proofs:[], examples:[{canvaFont:1, canvaDesign:1, font:'Serif', design:'Leaf'}]};
  const batch = {kind:'batch', action:'ship', stage:'samples', askedIn:'previous', orders:[ready]};
  const session = {shop, orderAction:batch, history:[{role:'user', id:'revision', text:'把效果图的字放大一点'}]};
  const events = [];
  const {runTurn} = await import('./agent/index.mjs');
  await runTurn({session, settings:{workspaceDir:dir}, signal, event:e => events.push(e)});
  const verification = events.find(e => e.type === 'text-delta');
  assert.match(verification.text, /店小秘实时列表/);
  assert.ok(verification.text.includes(fetchedAt));
  assert.equal(ready.adjustments[0].textScale, 1.2);
  assert.deepEqual(events.filter(e => e.data?.kind === 'screenshot').map(e => e.data.dataUrl), ['preview','engraving']);
  assert.equal(batch.stage, 'samples');
});
