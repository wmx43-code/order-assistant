import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { crystalArtworkText, requestedCrystalFinish } from '../sku/crystal-finishes.mjs';
import { centeredCrystalLabel, hasArtworkIcon } from '../../lib/canva-layout.mjs';
import { crystalArtworkFiles, transparentPngToTiff } from './crystal-label.mjs';
import { exportFiles } from './order-actions.mjs';

const png = (rgba, density = 300) => sharp(Buffer.from([0,0,0,0, ...rgba, 0,0,0,0, 20,40,60,255]), {
  raw: { width: 2, height: 2, channels: 4 },
}).withMetadata({ density }).png().toBuffer();

test('镀色只读明确的字色、镀色字段，冲突需人工确认', () => {
  const finish = attributes => requestedCrystalFinish({ customization: { attributes } });
  assert.equal(finish({ color: 'Pink', 'font color': 'Gold' }), '镀金');
  assert.equal(finish({ color: 'Silver' }), null);
  assert.equal(finish({ 'font color': 'White' }), '白色');
  assert.equal(finish({ 'font color': 'Gold', personalization: 'Kaylee\nFoil: Silver' }), null);
  assert.equal(finish({ personalization: 'Brylee\nFoil: Silver' }), '镀银');
  assert.equal(crystalArtworkText('Brylee\nFoil: Silver'), 'Brylee');
});

test('透明 PNG 转成单层 TIF，保留 RGB、部分 Alpha、像素尺寸和 DPI', async () => {
  const data = await png([210,20,30,120], 240);
  const result = await transparentPngToTiff(data);
  const metadata = await sharp(result).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height, metadata.density, metadata.hasAlpha], ['tiff', 2, 2, 240, true]);
  assert.deepEqual(await sharp(result).raw().toBuffer(), await sharp(data).raw().toBuffer());
  const opaque = await sharp({ create: { width: 2, height: 2, channels: 4, background: '#ffffffff' } }).png().toBuffer();
  await assert.rejects(transparentPngToTiff(opaque), /透明背景/u);
});

test('同色按原像素纵排，不同镀色分别保存透明 PNG 和同尺寸 TIF', async () => {
  const gold = await png([210,170,30,255]);
  const silverA = await png([112,126,140,120]);
  const silverB = await png([140,126,112,200]);
  const files = await crystalArtworkFiles('1234567890', [
    { finish: '镀银', png: silverA }, { finish: '镀金', png: gold }, { finish: '镀银', png: silverB },
  ]);
  assert.deepEqual(files.map(file => file.name), ['1234567890 (镀银).png', '1234567890 (镀银).tif', '1234567890 (镀金).png', '1234567890 (镀金).tif']);
  const silver = await sharp(files[1].bytes).metadata();
  const goldInfo = await sharp(files[3].bytes).metadata();
  assert.deepEqual([silver.width, silver.height, silver.density], [2, 28, 300]);
  assert.deepEqual([goldInfo.width, goldInfo.height], [2, 2]);
  const raw = await sharp(files[1].bytes).raw().toBuffer();
  assert.deepEqual([...raw.subarray(4, 8)], [112,126,140,120]);
  assert.deepEqual([...raw.subarray(16, 24)], Array(8).fill(0));
  assert.deepEqual([...raw.subarray(26 * 8 + 4, 26 * 8 + 8)], [140,126,112,200]);
  assert.equal((await crystalArtworkFiles('1234567890', [{ finish: '镀金', png: gold }])).filter(file => file.name.endsWith('.tif')).length, 1);
});

test('水晶标纯字稿只保留文字，刻字默认图案的约定保持', () => {
  const art = { A: [{ D: 100, C: 100, a: 100, b: 100, c: [
    { 'A?': 'I', A: 1, B: 2, C: 30, D: 60 },
    { 'A?': 'K', A: 10, B: 20, C: 10, D: 20 },
  ] }] };
  const proof = centeredCrystalLabel(art);
  assert.equal(art.A[0].c.length, 2);
  assert.deepEqual(proof.A[0].c, [{ 'A?': 'K', A: 45, B: 40, C: 10, D: 20, E: 0 }]);
  assert.equal(hasArtworkIcon({ defaults: ['Design'] }), true);
  assert.equal(hasArtworkIcon({ category: 'crystal-label', defaults: ['Design'] }), false);
  assert.equal(hasArtworkIcon({ category: 'crystal-label', defaults: [] }), true);
});

// 雕刻流程已回退到 12-09 下午版本，order-actions 暂不含水晶标/TXT 保存；以下两项待重新接入时恢复。
test('订单最后一次样品确认才按颜色写入，来源必须与确认时的 PNG 校验值一致', { skip: '出图流程已回退到 12-09 下午版本' }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'crystal-order-'));
  t.after(() => rm(root,{ recursive: true, force: true }));
  const orderId = '1234567890', displayShopName = 'Fixture-Shop';
  const flow = { orderId, displayShopName, items: [], proofs: [] };
  const history = [];
  for (const [index, crystalFinish] of ['镀金', '镀银', '镀银'].entries()) {
    flow.items.push({ category: 'crystal-label', crystalFinish });
    const pngBytes = await png([40+index,50,60,255]);
    const captureLabel = `${orderId} · 第 ${index+1} 件`;
    const dataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;
    const engravingHash = createHash('sha256').update(dataUrl).digest('hex');
    flow.proofs.push({ captureLabel, engravingHash });
    history.push({ toolResult: { data: { kind: 'screenshot', title: `Canva · ${captureLabel} · 水晶标生产稿`, dataUrl } } });
  }
  const signal = new AbortController().signal;
  assert.deepEqual(await exportFiles({ history },root,signal,flow,0), []);
  assert.deepEqual(await readdir(root), []);
  await assert.rejects(exportFiles({ history: history.slice(1) },root,signal,flow,2), /缺少已确认的水晶标生产稿/u);
  assert.deepEqual(await readdir(root), []);
  const files = await exportFiles({ history },root,signal,flow,2);
  assert.deepEqual(files.filter(file=>file.endsWith('.tif')).map(file => path.basename(file)), ['1234567890 (镀金).tif', '1234567890 (镀银).tif']);
  const bytes = await readFile(path.join(root, files.find(file => file.endsWith('(镀银).tif'))));
  assert.equal((await sharp(bytes).metadata()).hasAlpha, true);
  assert.equal(files.some(file=>path.basename(file)===`${orderId}.txt`),true);
  assert.match(await readFile(path.join(root,files.find(file=>file.endsWith('.txt'))),'utf8'), /待确认/u);
  assert.match(flow.customizationNotice,/中文品名/u);
});

test('旧雕刻 JPG 和定制 TXT 在同一次保存，TXT 目标异常时不留下部分文件', { skip: '出图流程已回退到 12-09 下午版本' }, async t => {
  const root=await mkdtemp(path.join(tmpdir(),'engraving-order-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const orderId='1234567890', displayShopName='Fixture-Shop';
  const directory=path.join(root,displayShopName,orderId);
  const target=path.join(directory,`${orderId}.txt`);
  await mkdir(target,{recursive:true});
  const jpeg=await sharp({create:{width:8,height:8,channels:3,background:'white'}}).jpeg().toBuffer();
  const dataUrl=`data:image/jpeg;base64,${jpeg.toString('base64')}`;
  const hash=createHash('sha256').update(dataUrl).digest('hex');
  const history=['实物效果图','刻字稿'].map(title=>({toolResult:{data:{kind:'screenshot',title:`Canva · ${orderId} · ${title}`,dataUrl}}}));
  const flow={orderId,displayShopName,items:[{text:'旧流程'}],proofs:[{designName:orderId,previewHash:hash,engravingHash:hash}]};
  const signal=new AbortController().signal;
  await assert.rejects(exportFiles({history},root,signal,flow,0), /无法覆盖非普通文件/u);
  assert.deepEqual(await readdir(directory),[`${orderId}.txt`]);
  await rm(target,{recursive:true});
  const files=await exportFiles({history},root,signal,flow,0);
  assert.deepEqual(files.map(file=>path.basename(file)),[`${orderId}-效果图.jpg`,`${orderId}-刻字稿.jpg`,`${orderId}.txt`]);
  assert.match(await readFile(target,'utf8'), /文字「旧流程」/u);
});
