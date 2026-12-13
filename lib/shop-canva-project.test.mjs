import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { galleryAssetSet, readShopCanvaProject, resolveShopCanvaPages, shopCanvaExample, shopCanvaPageFeatures, isCanvaLoadError, missingCanvaCause } from './shop-canva-project.mjs';
import { CANVA_VERIFICATION_HINT, canvaVerificationError, rethrowCanvaVerification } from './canva-verification.mjs';

const listing = { assets: [[1, '/a'], [3, '/b']] };
const galleryAssets = galleryAssetSet(listing);
const source = { id: 'DADemoSource1', name: 'DemoTemplate1.0', url: 'https://www.canva.com/design/DADemoSource1/edit' };
const ref = (number, digit, assets = []) => ({ number, signature: digit.repeat(64), assets });
const product = {
  sku: 'TKCOOK-CS', pieces: 1, galleryAssetSet: galleryAssets, listingIds: ['4571863048'],
  pages: { example: ref(7, 'a', ['photo']), font: ref(12, 'b'), design: ref(15, 'c', ['spoon']) },
  options: { font: { 1: 5, 9: 9 }, design: { 1: 2 } },
};
const item = { sku: product.sku, pieces: 1, galleryAssets, listingId: '4558458033', font: 1, design: 1 };
const project = { version: 2, shopName: 'DemoKitchen', source, products: [product] };

const observed = ({ signature, assets }) => ({ signature, assets });

test('图表验证优先于嵌套的超时或缺少素材，保留待验证类型，停止扫描',async()=>{
  const wrapped=Object.assign(Error('读取超时',{cause:canvaVerificationError()}),{code:'CANVA_MATERIAL_MISSING'});
  const verification={code:'CANVA_VERIFICATION_REQUIRED',message:CANVA_VERIFICATION_HINT};
  assert.equal(isCanvaLoadError(wrapped),false);
  assert.equal(missingCanvaCause(wrapped),undefined);
  assert.throws(()=>rethrowCanvaVerification(wrapped),verification);
  assert.throws(()=>rethrowCanvaVerification(Error('Error: '+CANVA_VERIFICATION_HINT)),verification);
  let reads=0;
  await assert.rejects(resolveShopCanvaPages(shopCanvaExample(project,item),item,109,async()=>{
    reads++;
    throw wrapped;
  }),verification);
  assert.equal(reads,1);
});

test('同 SKU、件数和图册集合的新 listing 使用固定设计和核实的编号', () => {
  assert.equal(galleryAssetSet({ assets: [[1, '/b'], [2, '/a'], [3, '/b']] }), galleryAssets);
  assert.deepEqual(shopCanvaExample(project, item), {
    template: source.name, templateUrl: source.url, projectShop: 'DemoKitchen',
    pageReferences: product.pages, canvaFont: 5, canvaDesign: 2,
  });
});

test('按内容特征校验页码或重定位，图片素材变化时缺项停止', async () => {
  const confirmed = shopCanvaExample(project, item);
  const read = [];
  const current = new Map(Object.values(product.pages).map(p => [p.number, observed(p)]));
  const readPage = async n => { read.push(n); return current.get(n); };
  const unchanged = await resolveShopCanvaPages(confirmed, item, 109, readPage);
  assert.deepEqual(read, [7, 12, 15]);
  assert.equal(unchanged.designPage, 15);
  current.set(15, { ...current.get(15), assets: ['another-icon'] });
  current.set(104, observed(product.pages.design));
  const relocated = await resolveShopCanvaPages(confirmed, item, 109, readPage);
  assert.equal(relocated.designPage, 104);
  assert.equal(relocated.examplePage, 7);
  current.delete(104);
  await assert.rejects(resolveShopCanvaPages(confirmed, item, 109, readPage), /里没找到 TKCOOK-CS 的 图案表/);
});

test('页面标志、编号和字体不受位置及读取顺序影响，登记页未加载完会重读', async () => {
  const content = {
    layers: [['text', 'Font Option'], ['text', 'Anderson'], ['text', '1']],
    text: [['Font Option', 'Heading'], ['01', 'Heading'], ['Anderson', 'Aniyah']],
  };
  const features = shopCanvaPageFeatures(content);
  const rearranged = shopCanvaPageFeatures({
    layers: content.layers.toReversed(),
    text: content.text.toReversed().map(row => [...row, ['translate(100px, 250px)']]),
  });
  assert.deepEqual(rearranged, features);
  const confirmed = shopCanvaExample(project, item);
  confirmed.pageReferences.font.features = features;
  let fontReads = 0;
  const current = new Map(Object.values(product.pages).map(page => [page.number, observed(page)]));
  const resolved = await resolveShopCanvaPages(confirmed, item, 109, async number => {
    if (number !== 12) return current.get(number);
    const features = ++fontReads === 1 ? null : rearranged;
    return { signature: 'different legacy digest', features, assets: [] };
  });
  assert.equal(fontReads, 2);
  assert.equal(resolved.fontPage, 12);
  await assert.rejects(resolveShopCanvaPages(confirmed, item, 15, async number => {
    if (number !== 12) return current.get(number);
    return { features: { ...features, numbers: 'different', fonts: 'different' }, assets: [] };
  }), /字体表（登记的第 12 页编号文字、字体族不符/);
  await assert.rejects(resolveShopCanvaPages(confirmed, item, 109, async number => {
    if (number === 12) throw Error('CDP 标签页连接已中断');
    return current.get(number);
  }), /字体表（登记的第 12 页读取失败：CDP 标签页连接已中断/);
});

test('缺商品、对应页或编号时指出固定设计、SKU 及缺项', () => {
  const shopError = /^Error: 店铺 DemoKitchen 的 Canva 设计《DemoTemplate1\.0》里没找到 TKCOOK-CS 的 .*，请补充后重试$/;
  for (const changed of [{ pieces: 2 }, { galleryAssets: 'other' }, { font: 6 }, { design: 8 }]) {
    assert.throws(() => shopCanvaExample(project, { ...item, ...changed }), shopError);
  }
  const { example, font } = product.pages;
  assert.throws(() => shopCanvaExample({ ...project, products: [{ ...product, pages: { example, font } }] }, item), /的 图案表，/);
  assert.throws(() => shopCanvaExample(project, { ...item, font: 5 }), /Etsy 字体表 5 号的 Canva 编号对应/);
});

test('读取本机店铺清单，拒绝损坏或指向其他设计的清单', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shop-canva-project-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const manifest = path.join(dir, 'canva-project-demokitchen.json');
  await writeFile(manifest, JSON.stringify(project));
  assert.deepEqual(await readShopCanvaProject(dir, 'DemoKitchen'), project);
  assert.equal(await readShopCanvaProject(dir, 'OtherShop'), null);
  for (const text of ['{', JSON.stringify({ ...project, source: { ...source, id: 'wrong', url: 'https://www.canva.com/design/other/edit' } })]) {
    await writeFile(manifest, text);
    await assert.rejects(readShopCanvaProject(dir, 'DemoKitchen'), /无法读取店铺 DemoKitchen 的 Canva 项目清单/);
  }
});
