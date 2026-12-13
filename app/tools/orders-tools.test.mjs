import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { writeCache } from '../shops/cache.mjs';

const orderId = '12345';
const fetchedAt = '2026-12-01T12:00:00.000Z';
const entries = ['North', 'South'].map(shopName => ({
  envId:shopName.toLowerCase(), shopName, fetchedAt,
  orders:[{orderId, address:{city:`${shopName} City`}, items:[{title:'Salt & Pepper', sku:shopName, quantity:1, props:[{label:'Font', value:'2'}]}]}],
}));
let tools, scopedOrderTools, dir, hooks;

test('Mac 环境状态区分运行中的 AdsPower 环境和缓存，不返回进程参数或本机目录', () => {
  const active = [{envId:'north', profileDir:'sensitive', bidiPort:60762}];
  assert.equal(tools.macAdsStatus(entries, []).ok, false);
  const first = tools.macAdsStatus([], active);
  assert.equal(first.ok, true);
  assert.match(first.detail, /检测到 1 个环境.*导入店铺/);
  assert.doesNotMatch(JSON.stringify(first), /north|sensitive|60762/);
  assert.match(tools.macAdsStatus(entries,active).detail, /1 个已导入/);
});

before(async () => {
  hooks = registerHooks({resolve(spec, ctx, next) {
    const original = next(spec, ctx);
    let source;
    if (spec.endsWith('/dxm-shop.mjs')) {
      source = `
        function read(name, id) {
          if (id === '12345') {
            return [{id:name+'-pkg', orderId:id, orderState:'approved', dxmPackageAddr:{city:name+' City'},
              productList:[{productName:'Salt &amp; Pepper', productDisplaySku:name, quantity:1,
                productUrl:'https://www.etsy.com/listing/1234567890/salt-pepper',
                attrList:[{pName:'Font', pValue:'2'}]}]}];
          }
          if (id === '77777') {
            return [{id:name+'-dxm-only', orderId:id, orderState:'approved',
              ebayOrderMessage:'Gift wrap &amp; card',
              productList:[{productName:'Pizza Cutter', productDisplaySku:'TKCOOK-PC', quantity:2,
                productUrl:'https://www.etsy.com/listing/4567206369/pizza-cutter',
                productImg:'https://img.example/pc.jpg',
                attrList:[
                  {pName:'Font Option', pValue:'F5'},
                  {pName:'Design Option', pValue:'2'},
                  {pName:'Personalization', pValue:'Paul&apos;s Pizzeria'},
                ]}]}];
          }
          if (id === '66666') {
            return [{id:name+'-mismatch', orderId:id, orderState:'approved',
              productList:[{productName:'Salt &amp; Pepper', productDisplaySku:name, quantity:1,
                productUrl:'https://www.etsy.com/listing/1234567890/salt-pepper',
                attrList:[
                  {pName:'Font', pValue:'2'},
                  {pName:'Personalization', pValue:'DXM Text'},
                ]}]}];
          }
          return [];
        }
        export async function readDxmWeeklySales() { throw Error('订单处理不应读取美术销量'); }
        export async function readDxmShop(cfg, name) {
          return {shop:{etsyName:name}, packages:read(name,'12345'), sidebarCounts:[], rangeCounts:[], warnings:[]};
        }
        export async function readDxmOrderDetail(cfg, name, id) {
          if (id === '88888') throw Error('店小秘未登录');
          const packages = read(name, id);
          if (!packages.length) throw Error('所选店铺中未找到这笔订单，请刷新订单列表');
          return {shop:{etsyName:name}, orderId:id, packages};
        }`;
    } else if (spec === '../../lib/dxm.mjs') {
      source = `export * from ${JSON.stringify(original.url)};
        export function dxmSearch() { throw Error('意外查询全账号'); }`;
    }
    return source ? {url:'data:text/javascript,' + encodeURIComponent(source), shortCircuit:true} : original;
  }});
  tools = await import('./orders-tools.mjs');
  ({scopedOrderTools} = await import('../main/manager-scope.mjs'));
  dir = mkdtempSync(path.join(os.tmpdir(), 'selected-shop-tools-'));
  writeCache({shops:Object.fromEntries(entries.map(entry => [entry.envId, entry]))}, {dir});
  tools.configureOrderCache(dir);
});
after(() => {
  tools?.configureOrderCache(undefined);
  if (dir) rmSync(dir, {recursive:true, force:true});
  hooks?.deregister();
});

test('普通对话指定店铺后，查包裹、分组及跨轮核对都沿用该店', async () => {
  const call = tools.toolContext();
  await assert.rejects(call('dxm_order_states', {orderIds:[orderId]}), /选择店铺/);
  for (const {envId, shopName} of entries) {
    const lookup = await call('dxm_search_order', {envId, orderId});
    assert.deepEqual(lookup.data.packages.map(p => p.id), [`${shopName}-pkg`]);
    assert.equal(lookup.data.envId, envId);
    const states = await call('dxm_order_states', {orderIds:[orderId, '99999']});
    assert.equal(states.data.notFoundCount, 1);
    assert.equal(states.data.errorCount, 0);
    await assert.rejects(call('dxm_search_order', {orderId:'88888'}), /店小秘未登录/);
    const resume = tools.toolContext([{toolResult:lookup}]);
    const compared = await resume('compare_order', {orderId});
    assert.equal(compared.data.fetchedAt, fetchedAt);
    assert.ok(compared.data.compare.rows.some(row => row.etsy === `${shopName} City` && row.match));
  }
});

test('绑定店铺核对地址时使用实时原始包裹的收件地址', async () => {
  const call = scopedOrderTools([], {envId:'north', name:'North'});
  const result = await call('compare_order', {orderId});
  assert.ok(result.data.compare.rows.some(row => row.etsy === 'North City' && row.match));
  assert.ok(result.data.compare.rows.some(row => row.etsy === 'Salt & Pepper' && row.match));
  assert.ok(result.data.compare.rows.some(row => row.field === '商品1 SKU' && row.match));
  assert.ok(result.data.compare.rows.some(row => row.field === '商品1 Font' && row.match));
});

test('快照缺单且 ADS 开着时自动补抓一次，补抓不到才报缺单', async t => {
  const call = tools.toolContext();
  const freshOrder = {orderId:'23456', address:{city:'North City'}, items:[], total:'$10.00'};
  const refreshed = {
    envId:'north', shopName:'North', source:'shop-cache', fetchedAt:'2026-12-09T08:00:00.000Z',
    pages:[{url:'https://www.etsy.com/your/orders/sold', orderCount:2, reportedCount:2, complete:true}],
    pageCount:1, reportedCount:2, actualCount:2, complete:true, warnings:[],
    orders:[entries[0].orders[0], freshOrder],
  };
  const calls = [];
  tools.configureOrderRefresh(async envId => { calls.push(envId); return refreshed; });
  t.after(() => tools.configureOrderRefresh(undefined));

  const got = await call('etsy_get_order', {envId:'north', orderId:'23456'});
  assert.equal(got.data.orderId, '23456');
  assert.equal(got.data.fetchedAt, refreshed.fetchedAt);
  assert.deepEqual(calls, ['north']);

  await assert.rejects(call('etsy_get_order', {envId:'north', orderId:'34567'}), {message:tools.missingEtsyOrder});
  assert.deepEqual(calls, ['north', 'north']);
});

test('快照已有订单时不做自动补抓', async t => {
  let calls = 0;
  tools.configureOrderRefresh(async () => { calls++; return null; });
  t.after(() => tools.configureOrderRefresh(undefined));
  const got = await tools.etsyOrder('south', orderId);
  assert.equal(got.order.orderId, orderId);
  assert.equal(got.source, 'shop-cache');
  assert.equal(calls, 0);
});

test('快照不完整时，订单面板警告与缺单出图报错均提示「Etsy 订单只读到 X/Y 单，请刷新」', async t => {
  const partialDir = mkdtempSync(path.join(os.tmpdir(), 'partial-shop-tools-'));
  writeCache({
    shops: {
      partial: {
        envId: 'partial',
        shopName: 'North',
        fetchedAt,
        incomplete: true,
        orders: [entries[0].orders[0], { orderId: '54321', items: [] }],
        snapshot: {
          reportedCount: null,
          actualCount: 2,
          readCount: 2,
          complete: false,
          pages: [
            { url: 'https://www.etsy.com/your/orders/sold/all', displayedCount: null, orderCount: 1, complete: true },
            { url: 'https://www.etsy.com/your/orders/sold/new', displayedCount: 16, orderCount: 1, complete: false },
          ],
          warnings: ['Etsy 订单只读到 2/16 单，请刷新'],
        },
      },
    },
  }, { dir: partialDir });
  tools.configureOrderCache(partialDir);
  tools.configureOrderRefresh(async () => null);
  t.after(() => {
    tools.configureOrderRefresh(undefined);
    tools.configureOrderCache(dir);
    rmSync(partialDir, { recursive: true, force: true });
  });

  const panel = await tools.getOrderStates({ envId: 'partial' });
  assert.ok(panel.warnings.some(w => /Etsy 订单只读到 2\/16 单，请刷新/.test(w)));

  await assert.rejects(
    tools.etsyOrder('partial', '4270682337'),
    /Etsy 订单只读到 2\/16 单，请刷新/,
  );
});

test('出图取数：Etsy 快照缺单且所选 ADS 环境未打开时直接读取店小秘', async t => {
  let refreshCalls = 0;
  tools.configureOrderRefresh(async () => { refreshCalls++; return null; });
  t.after(() => tools.configureOrderRefresh(undefined));

  const resolved = await tools.resolveArtworkOrder({
    envId: 'north', orderId: '77777', discoverAds: async () => [{envId:'south'}],
  });
  assert.equal(refreshCalls, 0);
  assert.equal(resolved.source, 'dxm');
  assert.equal(resolved.notice, '订单数据来自店小秘');
  assert.deepEqual(resolved.missingFields, []);
  assert.equal(resolved.order.orderId, '77777');
  assert.equal(resolved.order.note, 'Gift wrap & card');
  assert.equal(resolved.order.items.length, 1);
  assert.deepEqual(resolved.order.items[0], {
    listingId: '4567206369',
    title: 'Pizza Cutter',
    sku: 'TKCOOK-PC',
    quantity: 2,
    image: 'https://img.example/pc.jpg',
    props: [
      { label: 'Font Option', value: 'F5' },
      { label: 'Design Option', value: '2' },
      { label: 'Personalization', value: "Paul's Pizzeria" },
    ],
    personalization: "Paul's Pizzeria",
  });
  const { artworkItems } = await import('../../lib/order-artwork.mjs');
  const [item] = artworkItems(resolved.packages, null, {includeCustomization:true});
  assert.deepEqual({listingId:item.listingId, quantity:item.customization.quantity, font:item.font, design:item.design, text:item.text},
    {listingId:'4567206369', quantity:2, font:5, design:2, text:"Paul's Pizzeria"});
});

test('出图取数：快照缺单但所选 ADS 环境已打开时，沿用补抓的 Etsy 订单', async t => {
  const freshOrder = {orderId:'77777', items:[]};
  const calls = [];
  tools.configureOrderRefresh(async envId => {
    calls.push(envId);
    return {envId, fetchedAt, source:'shop-cache', orders:[freshOrder]};
  });
  t.after(() => tools.configureOrderRefresh(undefined));

  const result = await tools.resolveArtworkOrder({
    envId:'north', orderId:'77777', discoverAds:async () => [{envId:'north'}],
  });
  assert.deepEqual(calls, ['north']);
  assert.equal(result.source, 'etsy');
  assert.equal(result.fetchedAt, fetchedAt);
  assert.equal(result.order, freshOrder);
});

test('出图回退仅使用选中的包裹，并明确标出无法从店小秘读取的商品字段', async () => {
  const selected = {id:'selected', productList:[{quantity:0, productUrl:'https://example.test/listing/123', attrList:[{pName:'Font',pValue:'2'}]}]};
  const complete = {id:'other', productList:[{productSubSku:'MODEL', quantity:2,
    productUrl:'https://example.test/mirror', productSnapUrl:'https://www.etsy.com/uk/listing/123?ref=shop',
    attrList:[{pName:'Engraving',pValue:'Sample'},{pName:'Your Name',pValue:'Example'}]}]};
  const result = await tools.resolveArtworkOrder({envId:'north', orderId:'77777',
    detail:{orderId:'77777', packages:[selected, complete]}, packages:[selected], discoverAds:async () => [],
    readDxm:async () => { throw Error('不应重复读取已提供的详情'); },
  });
  assert.equal(result.order.items.length, 1);
  assert.equal(result.order.items[0].listingId, undefined);
  assert.equal(result.order.items[0].quantity, null);
  assert.equal(result.order.items[0].personalization, '');
  assert.deepEqual(result.missingFields, ['商品 1 SKU','商品 1 Etsy 商品链接','商品 1 数量','商品 1 刻字定制文字']);
  for (const field of result.missingFields) assert.ok(result.notice.includes(field));
  assert.equal(tools.dxmOrderFromDetail({packages:[complete]}).items[0].listingId, '123');
  assert.deepEqual(tools.dxmOrderFromDetail({packages:[complete]}, []).items, []);
});

test('出图取数：Etsy 和店小秘都没有订单，或店小秘读取失败时给出具体报错', async t => {
  tools.configureOrderRefresh(async () => null);
  t.after(() => tools.configureOrderRefresh(undefined));

  await assert.rejects(
    tools.resolveArtworkOrder({ envId: 'north', orderId: '99999' }),
    /Etsy 快照和店小秘中都未找到订单 #99999.*所选店铺中未找到这笔订单/,
  );
  await assert.rejects(
    tools.resolveArtworkOrder({ envId: 'north', orderId: '88888' }),
    /Etsy 快照未找到订单 #88888，且读取店小秘订单失败（店小秘未登录）/,
  );
});

test('出图取数：两边都有但定制文字不一致时以 Etsy 为准并提醒；仅格式不同算一致', async t => {
  const mismatchDir = mkdtempSync(path.join(os.tmpdir(), 'mismatch-shop-tools-'));
  writeCache({
    shops: {
      north: {
        envId: 'north',
        shopName: 'North',
        fetchedAt,
        orders: [
          {
            orderId: '66666',
            items: [{
              title: 'Salt & Pepper',
              sku: 'North',
              quantity: 1,
              props: [{ label: 'Font', value: '2' }, { label: 'Personalization', value: 'Etsy Text' }],
              personalization: 'Etsy Text',
            }],
          },
          {
            orderId: '12345',
            items: [{
              title: 'Salt & Pepper',
              sku: 'North',
              quantity: 1,
              props: [{ label: 'Font', value: ' 2 ' }],
            }],
          },
        ],
      },
    },
  }, { dir: mismatchDir });
  tools.configureOrderCache(mismatchDir);
  t.after(() => {
    tools.configureOrderCache(dir);
    rmSync(mismatchDir, { recursive: true, force: true });
  });

  const mismatch = await tools.resolveArtworkOrder({ envId: 'north', orderId: '66666' });
  assert.equal(mismatch.source, 'etsy');
  assert.equal(mismatch.order.items[0].personalization, 'Etsy Text');
  assert.equal(mismatch.mismatches.length, 1);
  assert.match(mismatch.notice, /Etsy 与店小秘订单数据不一致，已以 Etsy 为准/);
  assert.match(mismatch.notice, /Etsy Text/);
  assert.match(mismatch.notice, /DXM Text/);

  const formatOnly = await tools.resolveArtworkOrder({ envId: 'north', orderId: '12345' });
  assert.equal(formatOnly.source, 'etsy');
  assert.equal(formatOnly.notice, '');
  assert.deepEqual(formatOnly.mismatches, []);
});
