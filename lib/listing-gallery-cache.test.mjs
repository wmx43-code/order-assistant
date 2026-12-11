import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saveListingGallery, readListingGallery } from './listing-gallery-cache.mjs';
import { listingOptions, clearListingMemory, LISTING_EDGE_PORT } from './order-artwork.mjs';

const gallery = {
  title: 'Pizza cutter', description: 'Product option charts',
  assets: [[5, '/font.jpg'], [6, '/design.jpg']],
  images: [{ position: 5, alt: 'Font options' }, { position: 6, alt: 'Design options' }],
  dataUrl: 'data:image/jpeg;base64,/9j/2Q==',
};

async function withShopsDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'listing-gallery-test-'));
  const previous = process.env.ORDER_ASSISTANT_SHOPS_DIR;
  process.env.ORDER_ASSISTANT_SHOPS_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function fakeEdge(calls, { alive = true, result = gallery } = {}) {
  return {
    alive: async port => { calls.push(['alive', port]); return alive; },
    open: async (port, url) => { calls.push(['open', port, url]); return { id: 'own-tab', ws: 'ws-own' }; },
    close: async (port, id) => { calls.push(['close', port, id]); },
    evaluate: async (ws, expression) => {
      if (expression.startsWith('location.origin')) return 'https://www.etsy.com|complete';
      calls.push(['read', ws]);
      return JSON.stringify(result);
    },
    wait: async () => {},
  };
}

test('ADS 没开时在专用 Edge 后台打开商品页读取，只关自己建的标签，图册只存内存不写磁盘', async t => {
  const dir = await withShopsDir(t);
  clearListingMemory();
  t.after(clearListingMemory);
  const calls = [];
  const deps = { readFromAds: async () => { calls.push(['ads']); return null; }, edge: fakeEdge(calls) };
  assert.deepEqual(await listingOptions('env', '42', 'Shop', { deps }), gallery);
  assert.deepEqual(calls, [
    ['ads'],
    ['alive', LISTING_EDGE_PORT],
    ['open', LISTING_EDGE_PORT, 'https://www.etsy.com/listing/42'],
    ['read', 'ws-own'],
    ['close', LISTING_EDGE_PORT, 'own-tab'],
  ]);
  // 同一次运行再次读取直接用内存，不再开网页。
  calls.length = 0;
  assert.deepEqual(await listingOptions('env', '42', 'Shop', { deps }), gallery);
  assert.deepEqual(calls, []);
  assert.deepEqual(await readdir(dir), []);
  assert.equal(await readListingGallery('env', 'Shop', '42'), null);
  // app 重启（内存清空）后重新打开网页。
  clearListingMemory();
  await listingOptions('env', '42', 'Shop', { deps });
  assert.ok(calls.some(call => call[0] === 'open'));
});

test('店小秘订单回退时直接读取公开商品页，完全跳过 ADS', async t => {
  clearListingMemory();
  t.after(clearListingMemory);
  const calls = [];
  const deps = { readFromAds: async () => { calls.push(['ads']); }, edge: fakeEdge(calls) };
  assert.deepEqual(await listingOptions('env', '43', 'Shop', { skipAds: true, deps }), gallery);
  assert.deepEqual(calls, [
    ['alive', LISTING_EDGE_PORT],
    ['open', LISTING_EDGE_PORT, 'https://www.etsy.com/listing/43'],
    ['read', 'ws-own'],
    ['close', LISTING_EDGE_PORT, 'own-tab'],
  ]);
});

test('ADS 已打开商品页时直接读取，不再开 Edge', async t => {
  clearListingMemory();
  t.after(clearListingMemory);
  const calls = [];
  const deps = { readFromAds: async () => gallery, edge: fakeEdge(calls) };
  assert.deepEqual(await listingOptions('env', '7', 'Shop', { deps }), gallery);
  assert.deepEqual(calls, []);
});

test('ADS 和 Edge 都读不到时报出原因；读取失败的标签也会关闭', async t => {
  clearListingMemory();
  t.after(clearListingMemory);
  const calls = [];
  const closed = { readFromAds: async () => { throw Error('环境未启动'); }, edge: fakeEdge(calls, { alive: false }) };
  await assert.rejects(listingOptions('env', '8', 'Shop', { deps: closed }), /专用 Edge 未打开.*ADS：环境未启动/);
  assert.equal(await listingOptions('env', '8', 'Shop', { deps: closed, allowMissing: true }), null);
  const edge = fakeEdge(calls);
  edge.evaluate = async (ws, expression) => {
    if (expression.startsWith('location.origin')) return 'https://www.etsy.com|complete';
    throw Error('商品详情页没有可读的图片');
  };
  await assert.rejects(listingOptions('env', '9', 'Shop', { deps: { readFromAds: async () => null, edge } }), /商品详情页没有可读的图片/);
  assert.deepEqual(calls.at(-1), ['close', LISTING_EDGE_PORT, 'own-tab']);
});

test('磁盘图册模块仍拒绝缺少图片的记录', async t => {
  await withShopsDir(t);
  await assert.rejects(saveListingGallery('env', 'Shop', '42', { ...gallery, images: [] }), /缺少图片或资源清单/);
});
