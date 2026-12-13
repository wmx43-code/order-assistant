import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BROWSER_NOT_OPEN_MESSAGE,
  collectOwnShopOrderEvidence,
  createMockupIo,
  defaultCreateCanvaMockupFromDesign,
  ensureDedicatedBrowserReady,
  extractDesignMockupSpec,
  extractDesignSkus,
  forgetRememberedSkuMatch,
  generateDesignMockup,
  loadRememberedSkuMatches,
  prepareDesignMockup,
  replaceClipEngravingText,
  saveRememberedSkuMatch,
  upgradeEtsyImageUrl,
} from './meishu-mockup.mjs';

const SAMPLE_JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const SAMPLE_JPEG_DATA_URL = `data:image/jpeg;base64,${SAMPLE_JPEG_BYTES.toString('base64')}`;
const SAMPLE_PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BYTES.toString('base64')}`;

const PIZZA_COMBO_PLAN = {
  id: 'des_1c52d73b',
  title: '家庭披萨夜｜木柄刻字三件礼盒',
  fileName: '2026-12-09-家庭披萨夜-木柄刻字三件礼盒-52d73b.md',
  ownProduct: {
    id: 'sheet-149',
    salesName: 'Kitchen Tool',
    warehouseSku: 'TKCOOK',
    primaryCode: 'TKCOOK',
    warehouseCodes: ['TKCOOK'],
  },
  positioning: '沿用本店木柄厨具 TKCOOK，组合披萨轮刀 TKCOOK-PC、刨丝器 TKCOOK-G、开瓶器 TKCOOK-O 各 1 件。',
  visualSpec: {
    typography: '全大写无衬线字',
    motif: '刨丝器配芝士丝，披萨轮刀配披萨切片，开瓶器配瓶盖轮廓',
    layout: '沿木柄长轴排一个小图标加同一行姓氏，使用示例名 RIVERA。',
    personalization: '三把木柄刻同一个姓氏，示例 RIVERA。',
  },
};

function makeRunningBrowserStatus(overrides = {}) {
  return {
    edge: { running: true, port: 9222 },
    dxm: { tab: true, loggedIn: true },
    canva: { materialsTab: true, makeTab: true, loggedIn: true },
    hint: '专用浏览器已打开',
    ...overrides,
  };
}

test('美术效果图拒绝把历史订单的源设计当作粘贴目标', async () => {
  const signal = new AbortController().signal;
  const designName = 'MEISHU-example-v1';
  await assert.rejects(defaultCreateCanvaMockupFromDesign(
    { templateUrl: 'https://www.canva.com/design/prior-order/edit' }, { text: 'Example' }, designName, signal,
    undefined, { designName, designPath: '/design/prior-order/share-token/edit' },
  ), /原设计只允许读取和复制/);
});

test('extractDesignSkus 与 extractDesignMockupSpec 正确解析组合子 SKU 与刻字示例', () => {
  assert.deepEqual(extractDesignSkus(PIZZA_COMBO_PLAN), ['TKCOOK-PC', 'TKCOOK-G', 'TKCOOK-O']);
  assert.deepEqual(extractDesignSkus(PIZZA_COMBO_PLAN, ['TKCOOK-PC']), ['TKCOOK-PC']);

  const singlePlan = {
    id: 'des_bbq1',
    title: '露营烧烤三件套',
    ownProduct: { primaryCode: 'TKGSBBQ3', warehouseSku: 'TKGSBBQ3(烧烤三件套)', warehouseCodes: ['TKGSBBQ3'] },
    positioning: '父亲节露营送礼',
    visualSpec: { personalization: '手柄居中刻字，示例名 MILLER' },
  };
  assert.deepEqual(extractDesignSkus(singlePlan), ['TKGSBBQ3']);
  const spec = extractDesignMockupSpec(PIZZA_COMBO_PLAN);
  assert.equal(spec.engravingText, 'RIVERA');
  assert.equal(spec.textSource, 'plan');
  assert.equal(extractDesignMockupSpec(singlePlan).engravingText, 'MILLER');
});

test('Canva 待验证时美术暂停，避免自动打开项目或制作预览', async () => {
  const status = makeRunningBrowserStatus();
  status.canva = { ...status.canva, loggedIn:null, verificationRequired:true };
  const io = createMockupIo({
    browserStatus: async () => status, canvaProjects: assert.fail, createCanvaProof: assert.fail,
  });
  await assert.rejects(() => prepareDesignMockup({ plan:PIZZA_COMBO_PLAN, io }),
    { code:'CANVA_VERIFICATION_REQUIRED', message:/手动.*验证/ });
});

test('专用浏览器未打开时直接提示「请先打开专用浏览器」，不触碰 Canva', async () => {
  let canvaTouched = false;
  const io = createMockupIo({
    browserStatus: async () => ({
      edge: { running: false, port: 9222 },
      dxm: { tab: false, loggedIn: null },
      canva: { materialsTab: false, makeTab: false, loggedIn: null },
      hint: '专用浏览器未打开',
    }),
    canvaProjects: async () => { canvaTouched = true; return []; },
    createCanvaProof: async () => { canvaTouched = true; throw new Error('should not call'); },
  });

  await assert.rejects(
    () => ensureDedicatedBrowserReady({ io }),
    err => err.code === 'BROWSER_NOT_OPEN' && err.message === BROWSER_NOT_OPEN_MESSAGE,
  );
  await assert.rejects(
    () => prepareDesignMockup({ plan: PIZZA_COMBO_PLAN, io }),
    err => err.code === 'BROWSER_NOT_OPEN' && err.message === BROWSER_NOT_OPEN_MESSAGE,
  );
  assert.equal(canvaTouched, false);
});

test('按仓库 SKU 查找 Canva 样例：命中内置样例与 canva-matches，准备阶段绝不调用 createCanvaProof', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-mockup-matches-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(tmpDir, '9001000-1-1-1.json'),
    JSON.stringify({
      sku: 'TKCOOK-PC',
      template: 'DemoTemplate1.0',
      designId: 'DADemoSource1',
      pages: [9, 21, 81],
      pieces: 1,
      canvaFont: 1,
      canvaDesign: 1,
      font: 'Aniyah',
      design: 'Slice of Pizza Icon',
      gallery: 'mock-gallery-pc',
    }),
    'utf8',
  );
  fs.writeFileSync(
    path.join(tmpDir, '9001001-1-1-1.json'),
    JSON.stringify({
      sku: 'TKCOOK-G',
      template: 'DemoTemplate1.0',
      designId: 'DADemoSource1',
      pages: [12, 21, 81],
      pieces: 1,
      canvaFont: 1,
      canvaDesign: 3,
      font: 'Aniyah',
      design: 'Cheese Grater Icon',
      gallery: 'mock-gallery-g',
    }),
    'utf8',
  );

  let createCalls = 0;
  const io = createMockupIo({
    browserStatus: async () => makeRunningBrowserStatus(),
    reviewedExample: async (item) => ({
      template: 'DemoTemplate1.0',
      examplePage: item.sku === 'TKCOOK-PC' ? 9 : 12,
      dataUrl: SAMPLE_JPEG_DATA_URL,
    }),
    canvaProjects: async () => [
      { name: 'Kitchen DemoTemplate1.0', label: 'Kitchen DemoTemplate1.0', url: 'https://www.canva.com/design/DADemoSource1/edit' },
    ],
    previewCanvaExample: async () => {
      throw new Error('多品模板需选页');
    },
    createCanvaProof: async () => {
      createCalls += 1;
      throw new Error('确认前不应调用 createCanvaProof');
    },
  });

  const prepared = await prepareDesignMockup({
    plan: PIZZA_COMBO_PLAN,
    matchesDir: tmpDir,
    io,
  });

  assert.equal(prepared.ok, true);
  assert.equal(prepared.stage, 'awaiting_confirmation');
  assert.equal(prepared.matchedItems.length, 2);
  assert.equal(prepared.matchedItems[0].sku, 'TKCOOK-PC');
  assert.equal(prepared.matchedItems[0].template, 'DemoTemplate1.0');
  assert.equal(prepared.matchedItems[0].examplePage, 9);
  assert.equal(prepared.matchedItems[0].text, 'RIVERA');
  assert.equal(prepared.matchedItems[0].previewDataUrl, SAMPLE_JPEG_DATA_URL);
  assert.equal(prepared.matchedItems[1].sku, 'TKCOOK-G');
  assert.equal(prepared.matchedItems[1].source, 'canva-matches');
  assert.equal(prepared.matchedItems[1].examplePage, 12);
  assert.equal(prepared.needsSelectionItems.length, 1);
  assert.equal(prepared.needsSelectionItems[0].sku, 'TKCOOK-O');
  assert.equal(prepared.needsSelectionItems[0].candidates[0].name, 'Kitchen DemoTemplate1.0');
  assert.equal(createCalls, 0);
});

test('没有匹配 Canva 样例时返回明确提示，不创建 Canva 设计', async () => {
  let createCalls = 0;
  const io = createMockupIo({
    browserStatus: async () => makeRunningBrowserStatus(),
    canvaProjects: async () => [
      { name: '不相干的海报', label: '不相干的海报', url: 'https://www.canva.com/design/DAOther123/edit' },
    ],
    createCanvaProof: async () => {
      createCalls += 1;
      throw new Error('无样例时不应调用 createCanvaProof');
    },
  });

  const plan = {
    id: 'des_nomatch',
    title: '复古备胎罩新品',
    ownProduct: { salesName: 'Spare Tire Cover', primaryCode: 'MX-STC550', warehouseSku: 'MX-STC550', warehouseCodes: ['MX-STC550'] },
    positioning: '越野房车定制款',
    visualSpec: { personalization: '示例名 TRAIL' },
  };

  const prepared = await prepareDesignMockup({ plan, io });
  assert.equal(prepared.ok, false);
  assert.equal(prepared.noTemplate, true);
  assert.equal(prepared.matchedItems.length, 0);
  assert.equal(prepared.missingItems.length, 1);
  assert.match(prepared.message, /未在 Canva 找到仓库 SKU「MX-STC550」对应的产品样例或模板/);
  assert.equal(createCalls, 0);
});

test('确认前严禁触碰 Canva：confirm 不为 true 时直接拒绝且不调用浏览器或 createCanvaProof', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-mockup-ws-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  let browserCalls = 0;
  let createCalls = 0;
  const io = createMockupIo({
    browserStatus: async () => { browserCalls += 1; return makeRunningBrowserStatus(); },
    createCanvaProof: async () => { createCalls += 1; return { dataUrl: SAMPLE_JPEG_DATA_URL }; },
  });

  const prepared = {
    matchedItems: [{
      sku: 'TKCOOK-PC',
      pieces: 1,
      text: 'RIVERA',
      template: 'DemoTemplate1.0',
      templateUrl: 'https://www.canva.com/design/DADemoSource1/edit',
      examplePage: 9,
      fontPage: 21,
      designPage: 81,
      canvaFont: 1,
      canvaDesign: 1,
      font: 'Aniyah',
      design: 'Slice of Pizza Icon',
    }],
  };

  await assert.rejects(
    () => generateDesignMockup({
      plan: PIZZA_COMBO_PLAN,
      prepared,
      confirm: false,
      workspaceDir,
      shopFolder: 'SHOP01-Demo',
      io,
    }),
    err => err.code === 'CONFIRMATION_REQUIRED',
  );
  assert.equal(browserCalls, 0);
  assert.equal(createCalls, 0);
});

test('确认后调用 createCanvaProof 贴字导出并保存到 <workspace>/<店铺>/新品设计/，支持多件组合与历史版本保留', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-mockup-gen-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  const calls = [];
  const io = createMockupIo({
    browserStatus: async () => makeRunningBrowserStatus(),
    createCanvaProof: async (confirmed, item, designName, _signal, _adj, prior, itemCount, index) => {
      calls.push({ confirmed, item, designName, prior, itemCount, index });
      const designPath = prior?.designPath || `/design/DA_MOCK_${designName.replace(/[^A-Za-z0-9]/g, '')}/edit`;
      return {
        reused: false,
        text: item.text,
        designPath,
        designName,
        template: confirmed.template,
        examplePage: confirmed.examplePage,
        font: confirmed.font,
        design: confirmed.design,
        dataUrl: index === 0 ? SAMPLE_JPEG_DATA_URL : SAMPLE_PNG_DATA_URL,
        engravingUrl: SAMPLE_JPEG_DATA_URL,
        placement: { ok: true, warning: null },
      };
    },
  });

  const prepared = {
    matchedItems: [
      {
        sku: 'TKCOOK-PC',
        listingId: '4567206369',
        pieces: 1,
        text: 'RIVERA',
        template: 'DemoTemplate1.0',
        templateUrl: 'https://www.canva.com/design/DADemoSource1/edit',
        examplePage: 9,
        fontPage: 21,
        designPage: 81,
        canvaFont: 1,
        canvaDesign: 1,
        font: 'Aniyah',
        design: 'Slice of Pizza Icon',
        cutterRows: true,
      },
      {
        sku: 'TKCOOK-G',
        listingId: 'meishu-TKCOOKG',
        pieces: 1,
        text: 'RIVERA',
        template: 'DemoTemplate1.0',
        templateUrl: 'https://www.canva.com/design/DADemoSource1/edit',
        examplePage: 12,
        fontPage: 21,
        designPage: 81,
        canvaFont: 1,
        canvaDesign: 3,
        font: 'Aniyah',
        design: 'Cheese Grater Icon',
      },
    ],
  };

  // v1：多件组合，复用同一个 Canva 设计（index=1 收到 prior）
  const v1 = await generateDesignMockup({
    plan: PIZZA_COMBO_PLAN,
    prepared,
    confirm: true,
    version: 1,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    now: () => new Date('2026-12-10T03:00:00.000Z'),
    io,
  });

  assert.equal(v1.ok, true);
  assert.equal(v1.mockup.version, 1);
  assert.equal(v1.mockup.items.length, 2);
  assert.equal(v1.mockup.canvaDesignName, 'MEISHU-1c52d73b-v1');
  assert.match(v1.mockup.canvaDesignUrl, /^https:\/\/www\.canva\.com\/design\/DA_MOCK_MEISHU1c52d73bv1\/edit$/);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].prior, undefined);
  assert.deepEqual(calls[1].prior, {
    designPath: '/design/DA_MOCK_MEISHU1c52d73bv1/edit',
    designName: 'MEISHU-1c52d73b-v1',
  });
  assert.equal(v1.mockup.items[0].workspaceRelPath, 'SHOP01-Demo/新品设计/2026-12-09-家庭披萨夜-木柄刻字三件礼盒-52d73b-效果图-v1-1-TKCOOK-PC.jpg');
  assert.equal(v1.mockup.items[1].workspaceRelPath, 'SHOP01-Demo/新品设计/2026-12-09-家庭披萨夜-木柄刻字三件礼盒-52d73b-效果图-v1-2-TKCOOK-G.png');
  assert.ok(fs.existsSync(v1.files[0]));
  assert.ok(fs.existsSync(v1.files[1]));

  // v2：优化后重新生成，新建 v2 Canva 设计且保留 v1 文件
  const v2 = await generateDesignMockup({
    plan: PIZZA_COMBO_PLAN,
    prepared: { matchedItems: [prepared.matchedItems[0]] },
    confirm: true,
    version: 2,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    now: () => new Date('2026-12-10T04:00:00.000Z'),
    io,
  });

  assert.equal(v2.mockup.version, 2);
  assert.equal(v2.mockup.canvaDesignName, 'MEISHU-1c52d73b-v2');
  assert.notEqual(v2.mockup.canvaDesignUrl, v1.mockup.canvaDesignUrl);
  assert.equal(v2.mockup.workspaceRelPath, 'SHOP01-Demo/新品设计/2026-12-09-家庭披萨夜-木柄刻字三件礼盒-52d73b-效果图-v2.jpg');
  assert.ok(fs.existsSync(v1.files[0]), 'v1 历史文件必须保留');
  assert.ok(fs.existsSync(v2.files[0]), 'v2 新文件已保存');
});

test('TKLYPCER 类未知 SKU：用自家商品图 + 历史订单号 + 视觉对照找 Canva 候选，确认后记住并复制新建（不改原设计）', async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-tklypcer-'));
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-tklypcer-ws-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  });
  const skuMapPath = path.join(tmpDir, 'sku-matches.json');

  const plan = {
    id: 'des_tklypcer1',
    title: '乔迁定制｜披萨轮刀礼盒',
    fileName: '2026-12-10-乔迁定制-披萨轮刀礼盒-pcer1.md',
    ownProduct: {
      id: 'sheet-pcer',
      salesName: 'Wooden Handle Pizza Cutter Wheel',
      warehouseSku: 'TKLYPCER',
      primaryCode: 'TKLYPCER',
      warehouseCodes: ['TKLYPCER'],
      specs: {
        订单信息属性参数: 'TKLYPCER-B 黑色手柄 / TKLYPCER-R 原木手柄',
      },
    },
    positioning: '使用自家披萨刀 TKLYPCER 做新家乔迁礼物',
    visualSpec: { personalization: '手柄居中刻字，示例名 MILLER' },
  };

  const cachedShop = {
    envId: 'env-kitchen',
    shopName: 'DemoKitchen',
    orders: [
      {
        orderId: '4272146243',
        items: [
          {
            sku: 'TKLYPCER-B',
            title: 'Personalized Wooden Handle Pizza Cutter Wheel',
            image: 'https://i.etsystatic.com/12345/r/il/abc/il_75x75.9999.jpg',
            url: 'https://www.etsy.com/listing/4567206369/pizza-cutter',
          },
        ],
      },
    ],
  };

  const ev = collectOwnShopOrderEvidence('TKLYPCER', { plan, cachedShop });
  assert.equal(ev.matchType, 'exact-sku');
  assert.deepEqual(ev.orderIds, ['4272146243']);
  assert.equal(ev.ownProductImage.upgradeUrl, 'https://i.etsystatic.com/12345/r/il/abc/il_300x300.9999.jpg');

  let createProofCalls = 0;
  let createFromDesignCalls = [];
  let compareCalledWith = null;
  let receivedOrderIds = null;

  const io = createMockupIo({
    browserStatus: async () => makeRunningBrowserStatus(),
    canvaCatalog: async (_signal, query) => {
      receivedOrderIds = query.orderIds;
      return {
        designs: [
          {
            designId: 'DAG_OTHER_111',
            name: '4100000001',
            label: '4100000001',
            url: 'https://www.canva.com/design/DAG_OTHER_111/edit',
            thumbnailUrl: 'https://media.canva.com/v2/image-resize/other.jpg',
            source: 'canva-projects',
          },
          {
            designId: 'DAG_PIZZA_427',
            name: '4272146243 披萨刀',
            label: '4272146243 披萨刀',
            url: 'https://www.canva.com/design/DAG_PIZZA_427/edit',
            thumbnailUrl: 'https://media.canva.com/v2/image-resize/pizza427.jpg',
            source: 'canva-order-search',
          },
        ],
        searchedOrderIds: ['4272146243'],
      };
    },
    fetchImageDataUrl: async (url) => {
      if (String(url).includes('etsystatic')) return SAMPLE_JPEG_DATA_URL;
      if (String(url).includes('media.canva.com')) return SAMPLE_PNG_DATA_URL;
      return null;
    },
    compareImages: async (payload) => {
      compareCalledWith = payload;
      return [
        { designId: 'DAG_PIZZA_427', score: 94, matched: true, reason: '同款木柄披萨轮刀结构一致' },
        { designId: 'DAG_OTHER_111', score: 12, matched: false, reason: '器型不同' },
      ];
    },
    createCanvaProof: async () => {
      createProofCalls += 1;
      throw new Error('历史订单设计不应直接改原模板，应走 createCanvaMockupFromDesign');
    },
    createCanvaMockupFromDesign: async (sourceDesign, canvaItem, designName) => {
      createFromDesignCalls.push({ sourceDesign, canvaItem, designName });
      return {
        reused: false,
        text: canvaItem.text,
        designPath: '/design/DAG_NEW_COPY_V1/edit',
        designUrl: 'https://www.canva.com/design/DAG_NEW_COPY_V1/edit',
        designName,
        template: sourceDesign.template,
        examplePage: 1,
        font: 'Aniyah',
        design: '',
        dataUrl: SAMPLE_JPEG_DATA_URL,
        placement: { ok: true, warning: null },
      };
    },
  });

  // 1) 首次准备：返回待图对照候选，绝不自动确认、绝不创建/修改 Canva
  const firstPrep = await prepareDesignMockup({
    plan,
    skuMapPath,
    cachedShop,
    shopName: 'DemoKitchen',
    io,
  });
  assert.equal(firstPrep.ok, true);
  assert.equal(firstPrep.stage, 'awaiting_design_confirmation');
  assert.equal(firstPrep.matchedItems.length, 0);
  assert.equal(firstPrep.needsDesignConfirmationItems.length, 1);
  assert.deepEqual(receivedOrderIds, ['4272146243']);
  assert.ok(compareCalledWith, '应调用视觉对照');
  assert.equal(compareCalledWith.ownProductImage.dataUrl, SAMPLE_JPEG_DATA_URL);

  const pending = firstPrep.needsDesignConfirmationItems[0];
  assert.equal(pending.sku, 'TKLYPCER');
  assert.equal(pending.ownProductImage.dataUrl, SAMPLE_JPEG_DATA_URL);
  assert.equal(pending.candidates[0].designId, 'DAG_PIZZA_427');
  assert.equal(pending.candidates[0].matchedOrderId, '4272146243');
  assert.equal(pending.candidates[0].visualScore, 94);
  assert.equal(pending.candidates[0].thumbnailDataUrl, SAMPLE_PNG_DATA_URL);
  assert.equal(createProofCalls, 0);
  assert.equal(createFromDesignCalls.length, 0);

  // 2) 用户确认后记住对应关系
  const saved = saveRememberedSkuMatch(skuMapPath, {
    sku: 'TKLYPCER',
    designId: pending.candidates[0].designId,
    template: pending.candidates[0].name,
    templateUrl: pending.candidates[0].url,
    kind: 'order-design',
    sourceOrderId: pending.candidates[0].matchedOrderId,
    visualScore: pending.candidates[0].visualScore,
    thumbnailUrl: pending.candidates[0].thumbnailUrl,
  }, { now: () => new Date('2026-12-10T05:00:00.000Z') });
  assert.equal(saved.sku, 'TKLYPCER');
  assert.equal(saved.designId, 'DAG_PIZZA_427');
  assert.equal(loadRememberedSkuMatches(skuMapPath).length, 1);

  // 3) 下次准备直接命中已记住的设计
  const secondPrep = await prepareDesignMockup({
    plan,
    skuMapPath,
    cachedShop,
    shopName: 'DemoKitchen',
    io,
  });
  assert.equal(secondPrep.ok, true);
  assert.equal(secondPrep.stage, 'awaiting_confirmation');
  assert.equal(secondPrep.matchedItems.length, 1);
  assert.equal(secondPrep.matchedItems[0].source, 'remembered-sku-match');
  assert.equal(secondPrep.matchedItems[0].remembered, true);
  assert.equal(secondPrep.matchedItems[0].kind, 'order-design');
  assert.equal(secondPrep.matchedItems[0].templateUrl, 'https://www.canva.com/design/DAG_PIZZA_427/edit');
  assert.equal(secondPrep.matchedItems[0].previewDataUrl, SAMPLE_PNG_DATA_URL);

  // 4) 确认生成：走 createCanvaMockupFromDesign 复制到新设计，原设计链接不变
  const generated = await generateDesignMockup({
    plan,
    prepared: secondPrep,
    confirm: true,
    version: 1,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    skuMapPath,
    now: () => new Date('2026-12-10T05:05:00.000Z'),
    io,
  });
  assert.equal(generated.ok, true);
  assert.equal(createProofCalls, 0);
  assert.equal(createFromDesignCalls.length, 1);
  assert.equal(createFromDesignCalls[0].sourceDesign.templateUrl, 'https://www.canva.com/design/DAG_PIZZA_427/edit');
  assert.equal(generated.mockup.canvaDesignUrl, 'https://www.canva.com/design/DAG_NEW_COPY_V1/edit');
  assert.notEqual(generated.mockup.canvaDesignUrl, 'https://www.canva.com/design/DAG_PIZZA_427/edit');
  assert.ok(fs.existsSync(generated.files[0]));

  // 5) 清除记忆后重新进入候选对照
  assert.equal(forgetRememberedSkuMatch(skuMapPath, 'TKLYPCER'), true);
  assert.equal(loadRememberedSkuMatches(skuMapPath).length, 0);
});

test('replaceClipEngravingText 仅替换 Canva 剪贴板副本中的刻字文本，不破坏非文本图层', () => {
  const sampleClip = {
    A: [
      { 'A?': 'G', id: 'img1', B: 10, D: 500 },
      {
        'A?': 'K',
        B: 100,
        D: 200,
        a: {
          C: {
            A: ['JOHNSON'],
            B: [7],
            C: [{ fontFamily: 'Aniyah' }, {}],
            D: [0, 7],
          },
        },
        b: { A: [7] },
      },
    ],
  };
  const next = replaceClipEngravingText(sampleClip, 'RIVERA');
  // 原对象保持未被原地修改
  assert.deepEqual(sampleClip.A[1].a.C.A, ['JOHNSON']);
  assert.equal(next.A[0].id, 'img1');
  assert.deepEqual(next.A[1].a.C.A, ['RIVERA']);
  assert.deepEqual(next.A[1].a.C.B, [6]);
  assert.deepEqual(next.A[1].a.C.C[0], { fontFamily: 'Aniyah' });
});

test('upgradeEtsyImageUrl 升级 Etsy/Amazon 缩略图，且 DXM 精确 SKU 优先于标题回退并支持多格式订单号', async () => {
  assert.equal(
    upgradeEtsyImageUrl('https://i.etsystatic.com/67259060/r/il/fab656/8513603805/il_75x75.8513603805_m2nd.jpg'),
    'https://i.etsystatic.com/67259060/r/il/fab656/8513603805/il_300x300.8513603805_m2nd.jpg',
  );
  assert.equal(
    upgradeEtsyImageUrl('https://m.media-amazon.com/images/I/618leZ0pBEL._SL100.jpg'),
    'https://m.media-amazon.com/images/I/618leZ0pBEL._SL500_.jpg',
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-dxm-prio-'));
  try {
    let seenQuery = null;
    const io = createMockupIo({
      browserStatus: async () => makeRunningBrowserStatus(),
      dxmOrdersForSku: async () => ({
        matchType: 'dxm-exact-sku',
        scannedPackages: 200,
        orderIds: ['111-6841630-1353861'],
        listingIds: [],
        matchedShopSkus: ['TKLYPCER_T1'],
        ownProductImage: {
          url: 'https://m.media-amazon.com/images/I/618leZ0pBEL._SL100.jpg',
          upgradeUrl: 'https://m.media-amazon.com/images/I/618leZ0pBEL._SL500_.jpg',
          dataUrl: SAMPLE_JPEG_DATA_URL,
          source: 'dxm-orders',
          sku: 'TKLYPCER_T1',
          title: 'Personalized Axe Pizza Cutter',
          listingId: null,
        },
      }),
      canvaCatalog: async (_signal, query) => {
        seenQuery = query;
        return {
          searchedOrderIds: query.orderIds.slice(0, 2),
          designs: [
            {
              designId: 'DAHAXE111',
              name: '111-6841630-1353861',
              url: 'https://www.canva.com/design/DAHAXE111/edit',
              thumbnailUrl: 'https://media.canva.com/v2/document-image/axe.png',
              thumbnailDataUrl: SAMPLE_PNG_DATA_URL,
              source: 'canva-order-search',
            },
          ],
        };
      },
    });

    const res = await prepareDesignMockup({
      plan: {
        id: 'plan-axe',
        title: 'Axe Pizza Cutter',
        ownProduct: { primaryCode: 'TKLYPCER', salesName: 'Wooden Pizza Cutter' },
      },
      cachedShop: {
        orders: [{
          orderId: '4272146243',
          items: [{ sku: 'TKCOOK-PC', title: 'Wooden Pizza Cutter Wheel', imageUrl: 'https://i.etsystatic.com/x/il_75x75.1.jpg' }],
        }],
      },
      skuMapPath: path.join(tmpDir, 'sku-map.json'),
      shopName: 'DemoKitchen',
      io,
    });

    assert.equal(res.ok, true);
    assert.equal(res.stage, 'awaiting_design_confirmation');
    const pending = res.needsDesignConfirmationItems[0];
    assert.equal(pending.ownProductImage.sku, 'TKLYPCER_T1');
    assert.equal(pending.evidence.matchType, 'dxm-exact-sku');
    assert.deepEqual(seenQuery.orderIds, ['111-6841630-1353861', '4272146243']);
    assert.equal(pending.candidates[0].designId, 'DAHAXE111');
    assert.equal(pending.candidates[0].matchedOrderId, '111-6841630-1353861');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


