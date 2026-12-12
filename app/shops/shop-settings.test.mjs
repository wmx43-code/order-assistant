import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import {
  findListingExample,
  listingExampleKey,
  numberedEngravingRule,
  readListingExampleImages,
  readListingExamples,
  readShopSettings,
  rememberEngravingRule,
  saveListingExample,
  saveListingExampleImage,
  writeShopSettings,
} from './shop-settings.mjs';
import { writeCache } from './cache.mjs';
import { listShopListings } from './shop-listings.mjs';

function isolate(t) {
  const previous = process.env.ORDER_ASSISTANT_SHOPS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-settings-'));
  process.env.ORDER_ASSISTANT_SHOPS_DIR = dir;
  t.after(() => {
    if (previous === undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('店铺首次读取各自的空默认值，保存与明确清空后按实际值持久化', t => {
  isolate(t);
  const engravingSemantics = `${numberedEngravingRule}\nF数字=字体，D数字=图案`;
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: null, canvaProjects: [], engravingSemantics: '' });
  assert.deepEqual(readShopSettings('other'), { canvaProject: null, canvaProjects: [], engravingSemantics: '' });
  writeShopSettings('env_demo_01', { canvaProject: 'DemoTemplate', engravingSemantics });
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: 'DemoTemplate', canvaProjects: ['DemoTemplate'], engravingSemantics });
  writeShopSettings('env_demo_01', { canvaProject: '  ' });
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: null, canvaProjects: [], engravingSemantics });
  writeShopSettings('env_demo_01', { engravingSemantics: ' ' });
  assert.deepEqual(readShopSettings('env_demo_01'), { canvaProject: null, canvaProjects: [], engravingSemantics: '' });
});

test('只有 Canva 项目的旧设置保留空刻字规则', t => {
  const dir = isolate(t);
  writeShopSettings('env_demo_01', { canvaProject: '旧项目' });
  const folder = path.join(dir, 'settings');
  const [file] = fs.readdirSync(folder);
  fs.writeFileSync(path.join(folder, file), JSON.stringify({ canvaProject: '旧项目' }));
  const settings = readShopSettings('env_demo_01');
  assert.equal(settings.canvaProject, '旧项目');
  assert.equal(settings.engravingSemantics, '');
});

test('新进程能读回本店名称，不同 envId 的设置相互独立', t => {
  isolate(t);
  const expected = { canvaProject: '本店图册 2.0', canvaProjects: ['本店图册 2.0'], engravingSemantics: '第一个数字是字体\n第二行刻在商品上' };
  writeShopSettings('shopA', { canvaProject: ' 本店图册 2.0 ' });
  assert.deepEqual(writeShopSettings('shopA', { engravingSemantics: ' 第一个数字是字体\r\n第二行刻在商品上 ' }), expected);
  writeShopSettings('shopa', { canvaProject: '另一本图册' });
  const module = new URL('./shop-settings.mjs', import.meta.url);
  const output = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { readShopSettings } from ${JSON.stringify(module.href)}; console.log(JSON.stringify(readShopSettings('shopA')));`], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output), expected);
  assert.equal(readShopSettings('shopa').canvaProject, '另一本图册');
});

test('自动记住新规则，去重或替换同格式规则，保护其他设置和并发编辑', t => {
  isolate(t);
  const base = 'F数字=字体，D数字=图案';
  const first = '斜线三段依次是 Font、Design、刻字';
  const corrected = '斜线三段依次是 Design、Font、刻字';
  writeShopSettings('shop', { canvaProject: '素材', engravingSemantics: base });
  assert.equal(rememberEngravingRule('shop', base, {rule:first}), first);
  const learned = `${base}\n${first}`;
  assert.equal(rememberEngravingRule('shop', learned, {rule:'斜线三段依次是 font、Ｄｅｓｉｇｎ、刻字。'}), undefined);
  assert.equal(rememberEngravingRule('shop', learned, {rule:corrected,replace:['不存在的规则']}), undefined);
  assert.equal(rememberEngravingRule('shop', learned, {rule:corrected,replace:[first]}), corrected);
  assert.throws(() => rememberEngravingRule('shop', learned, {rule:'首行是图案编号'}), /核对期间已更新/);
  const current = `${base}\n${corrected}`;
  assert.deepEqual(readShopSettings('shop'), { canvaProject:'素材', canvaProjects:['素材'], engravingSemantics:current });
  assert.equal(rememberEngravingRule('shop', current, {rule:'新增内容\n另一规则'}), undefined);
  assert.equal(readShopSettings('other').engravingSemantics, '');
});

test('无效输入不会更改已保存的名称，读取损坏的设置会报错', t => {
  const dir = isolate(t);
  writeShopSettings('shop', { canvaProject: '素材' });
  assert.throws(() => writeShopSettings('shop', { canvaProject: 1 }), /项目名称/);
  assert.throws(() => readShopSettings(' '), /envId/);
  assert.throws(() => writeShopSettings('shop', { canvaProject: '被拒绝', engravingSemantics: null }), /刻字语义配置/);
  assert.deepEqual(writeShopSettings('shop', {}), { canvaProject: '素材', canvaProjects: ['素材'], engravingSemantics: '' });
  const folder = path.join(dir, 'settings');
  const [file] = fs.readdirSync(folder);
  fs.writeFileSync(path.join(folder, file), '{');
  assert.throws(() => readShopSettings('shop'), /读取店铺设置失败/);
});

test('店铺支持配置多个 Canva 项目并去重持久化', t => {
  isolate(t);
  const saved = writeShopSettings('multi', { canvaProjects: [' DemoTemplate1.0 ', 'DemoSet2.0', 'DemoTemplate1.0', '  '] });
  assert.deepEqual(saved, {
    canvaProject: 'DemoTemplate1.0',
    canvaProjects: ['DemoTemplate1.0', 'DemoSet2.0'],
    engravingSemantics: '',
  });
  assert.deepEqual(readShopSettings('multi'), saved);
  writeShopSettings('multi', { canvaProjects: [] });
  assert.deepEqual(readShopSettings('multi'), { canvaProject: null, canvaProjects: [], engravingSemantics: '' });
});

test('Listing 产出图范例支持上传图片、SKU 覆盖、优先项目、清理旧图和移除', async t => {
  const dir = isolate(t);
  const srcImg1 = path.join(dir, 'sample1.png');
  const srcImg2 = path.join(dir, 'sample2.png');
  await sharp({ create: { width: 400, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toFile(srcImg1);
  await sharp({ create: { width: 320, height: 320, channels: 3, background: { r: 245, g: 245, b: 245 } } }).png().toFile(srcImg2);

  assert.equal(listingExampleKey('https://www.etsy.com/listing/4560489572/demo-item'), '4560489572');
  assert.equal(listingExampleKey('4560489572', 'tkgsbbq3-t'), '4560489572::TKGSBBQ3-T');

  const savedDefault = await saveListingExampleImage('env_demo', {
    listingId: '4560489572',
    kind: 'effect',
    filePath: srcImg1,
    title: 'Demo BBQ 3-Piece Set',
  });
  assert.ok(savedDefault.effectDataUrl?.startsWith('data:image/jpeg;base64,'));
  assert.equal(savedDefault.engravingDataUrl, null);
  const firstFile = savedDefault.config.effectImage;
  assert.ok(firstFile);

  saveListingExample('env_demo', {
    listingId: '4560489572',
    canvaProject: 'DemoBBQ',
    canvaPages: { examplePage: 4, fontPage: 10, designPage: 9 },
    canvaNumbers: '同号 F5=3',
    note: '三件套横向排列',
  });
  assert.deepEqual(findListingExample('env_demo', '4560489572')?.canvaPages, { examplePage: 4, fontPage: 10, designPage: 9 });
  assert.equal(findListingExample('env_demo','4560489572').canvaNumbers,'同号 F5=3');
  assert.throws(()=>saveListingExample('env_demo',{listingId:'4560489572',canvaNumbers:'D0=7'}),/编号格式/);
  assert.throws(() => saveListingExample('env_demo', { listingId: '4560489572', canvaPages: { examplePage: 0, fontPage: 1, designPage: 2 } }), /Canva 页码配置/);
  // Switching canvaProject clears stale canvaPages unless new pages are provided.
  saveListingExample('env_demo', { listingId: '4560489572', canvaProject: 'DemoBBQ2' });
  assert.equal(findListingExample('env_demo', '4560489572')?.canvaPages, null);
  assert.equal(findListingExample('env_demo','4560489572').canvaNumbers,'');
  assert.throws(()=>saveListingExample('env_demo',{listingId:'4560489572',canvaNumbers:'同号'}),/三页页码/);
  saveListingExample('env_demo', { listingId: '4560489572', canvaProject: 'DemoBBQ', canvaPages: { examplePage: 4, fontPage: 10, designPage: 9 } });
  const savedSku = await saveListingExampleImage('env_demo', {
    listingId: '4560489572',
    sku: 'TKGSBBQ3-T',
    kind: 'effect',
    filePath: srcImg2,
  });
  assert.equal(savedSku.config.sku, 'TKGSBBQ3-T');

  // SKU override beats listing default; unrelated SKU falls back to listing default.
  assert.equal(findListingExample('env_demo', '4560489572', 'tkgsbbq3-t')?.sku, 'TKGSBBQ3-T');
  assert.equal(findListingExample('env_demo', '4560489572', 'OTHER-SKU')?.sku, null);
  assert.equal(findListingExample('env_demo', '4560489572', 'OTHER-SKU')?.canvaProject, 'DemoBBQ');

  const loaded = readListingExampleImages('env_demo', '4560489572', 'OTHER-SKU');
  assert.equal(loaded?.config.note, '三件套横向排列');
  assert.ok(loaded?.effectDataUrl?.startsWith('data:image/jpeg;base64,'));

  // Replacing effect image deletes previous file on disk.
  const replaced = await saveListingExampleImage('env_demo', {
    listingId: '4560489572',
    kind: 'effect',
    filePath: srcImg2,
  });
  assert.notEqual(replaced.config.effectImage, firstFile);
  const imgFolder = path.join(dir, 'listing-examples', fs.readdirSync(path.join(dir, 'listing-examples')).find(n => !n.endsWith('.json')));
  assert.equal(fs.existsSync(path.join(imgFolder, firstFile)), false);
  assert.equal(fs.existsSync(path.join(imgFolder, replaced.config.effectImage)), true);

  // Removing entry cleans up file and manifest entry.
  const removed = saveListingExample('env_demo', { listingId: '4560489572', remove: true });
  assert.equal(removed.removed, true);
  assert.equal(fs.existsSync(path.join(imgFolder, replaced.config.effectImage)), false);
  assert.equal(Object.keys(readListingExamples('env_demo')).length, 1);
});

test('listShopListings 合并店小秘实时列表与本地范例配置并把已配范例排在前面', async t => {
  const dir = isolate(t);
  writeCache({
    version: 1,
    shops: {
      demo: { envId: 'env_list', shopName: 'DemoShop', displayName: 'SHOP01-Demo', orders: [] },
    },
  });
  const srcImg = path.join(dir, 'gold.png');
  await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toFile(srcImg);
  await saveListingExampleImage('env_list', { listingId: '4560489572', kind: 'effect', filePath: srcImg });

  const result = await listShopListings('env_list', {
    refresh: true,
    deps: {
      cdpAlive: async () => true,
      readDxmShopListings: async () => ({
        listings: [
          { listingId: '4558458033', title: 'High Volume Item', skus: ['SKU-A'], imageUrl: '', orderCount: 25 },
          { listingId: '4560489572', title: 'Configured BBQ Set', skus: ['SKU-BBQ'], imageUrl: '', orderCount: 3 },
        ],
      }),
    },
  });
  assert.equal(result.warning, null);
  assert.equal(result.listings.length, 2);
  assert.equal(result.listings[0].listingId, '4560489572');
  assert.equal(result.listings[0].configured, true);
  assert.ok(result.listings[0].examples[0].effectPreview?.startsWith('data:image/jpeg;base64,'));
  assert.equal(result.listings[1].listingId, '4558458033');
  assert.equal(result.listings[1].orderCount, 25);

  // Subsequent offline read (refresh: false) uses persisted catalog cache cleanly.
  const offline = await listShopListings('env_list', {
    refresh: false,
    deps: {
      cdpAlive: async () => false,
      readDxmShopListings: async () => { throw Error('should not call live'); },
    },
  });
  assert.equal(offline.listings.length, 2);
  assert.equal(offline.listings[0].listingId, '4560489572');
});
