import test from 'node:test';
import assert from 'node:assert/strict';
import { configureCanvaMatches, createCanvaProof, reviewedGallery, reviewedProductExample } from './canva-editor.mjs';

const demoItem = { listingId: '1000000001', sku: 'DEMO-SKU-1', pieces: 1, font: 6, design: 2 };
const gallery = 'a'.repeat(64);

test('通过本地店铺匹配记录读取已核对的 Canva 样例并区分不同设计链接', t => {
  const saved = {
    ...demoItem,
    etsyFont: 6,
    etsyDesign: 2,
    canvaFont: 6,
    canvaDesign: 2,
    gallery,
    template: 'DemoTemplate',
    font: 'Demo Font',
    design: 'Demo Icon',
    designId: 'DADemoSource1',
    pages: [3, 4, 5],
  };
  const key = '1000000001-1-6-2';
  t.after(() => configureCanvaMatches([]));
  configureCanvaMatches([[key, saved]]);
  assert.equal(reviewedProductExample({ ...demoItem, galleryHash: gallery }).font, 'Demo Font');
  const fixedDesign = 'https://www.canva.com/design/DADemoSource1/edit';
  const anotherDesign = 'https://www.canva.com/design/DAOtherDesign/edit';
  assert.equal(reviewedProductExample({ ...demoItem, galleryHash: gallery }, fixedDesign).font, 'Demo Font');
  assert.equal(reviewedProductExample({ ...demoItem, galleryHash: gallery }, anotherDesign), null);
  assert.equal(reviewedProductExample({ ...demoItem, galleryHash: 'different-chart' }, fixedDesign), null);
  assert.equal(reviewedGallery(demoItem, gallery), gallery);
});

test('订单保存的设计链接和素材库指向同一设计时拒绝进入制作', async () => {
  const orderId = '4000000001';
  const confirmed = { template: 'DemoTemplate', templateUrl: 'https://www.canva.com/design/DADemoSource1/token/edit', projectShop: 'DemoShop' };
  const prior = { designName: orderId, designPath: '/design/DADemoSource1/edit' };
  await assert.rejects(createCanvaProof(confirmed, { text: 'Sample' }, orderId, new AbortController().signal, null, prior), /无法将该设计用作订单画布/);
});
