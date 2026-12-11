import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_IMAGE_CHANNEL,
  AI_MOCKUP_SLOTS,
  buildAiSlotPrompt,
  checkCodexImageChannel,
  createAiImageIo,
  defaultFetchShopListings,
  defaultGenerateSlotImageWithCodex,
  describeProductReferences,
  checkProductReferenceMatch,
  generateDesignAiMockup,
  matchShopListingsForPlan,
  parseJsonFromCodexOutput,
  prepareDesignAiMockup,
  regenerateDesignAiMockupSlots,
  resetCodexChannelCache,
  resolveCodexCommand,
  selectShopRealPhotos,
  upgradeHighResImageUrls,
} from './meishu-ai-image.mjs';

const SAMPLE_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const SAMPLE_JPG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff, 0xd9,
]);
const SAMPLE_JPG_DATA_URL = `data:image/jpeg;base64,${SAMPLE_JPG_BYTES.toString('base64')}`;
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BYTES.toString('base64')}`;

const TKLYPCER_PLAN = {
  id: 'des_12d46159',
  title: '新婚第一场披萨夜｜竹柄刻字披萨分割器',
  theme: 'Wedding 婚礼/新婚',
  fileName: '2026-12-09-新婚第一场披萨夜-竹柄刻字披萨分割器-d46159.md',
  ownProduct: {
    id: 'sheet-225',
    salesName: 'Wooden Pizza Cutter',
    warehouseSku: 'TKLYPCER',
    primaryCode: 'TKLYPCER',
    warehouseCodes: ['TKLYPCER'],
    specs: {
      '产品定制须知': '斧头竹柄切刀/披萨分割器',
      '订单信息组成属性': '不锈钢,竹,PP/ 100g',
      '包装尺寸和邮票选购': 'opp 袋子+纸盒',
      '订单信息属性参数': 'TKLYPCER-B\nTKLYPCER-R',
    },
  },
  rows: [
    {
      theme: 'Wedding 婚礼/新婚',
      scenario: 'Wedding & New Home 新婚登记/新居 + Wooden Pizza Cutter 竹柄披萨分割器（单件，TKLYPCER）',
      warehouseSkus: ['TKLYPCER'],
      variantDesign: '竹柄正面沿长轴单行刻双人名字或姓名缩写（如 ALEX & SAM / A & S）。',
      textTemplates: ['Our First Kitchen', 'Just Married'],
      bgPrompts: ['婚戒', '双姓缩写'],
    },
  ],
};

test('AI_MOCKUP_SLOTS 完整包含 7 类图，且仅模板图与定制步骤图允许文字', () => {
  assert.equal(AI_MOCKUP_SLOTS.length, 7);
  assert.deepEqual(
    AI_MOCKUP_SLOTS.map(s => s.slotKey),
    ['hero', 'detail', 'template', 'steps', 'spec', 'scene', 'gift'],
  );
  const textAllowed = AI_MOCKUP_SLOTS.filter(s => s.allowText).map(s => s.slotKey);
  const noText = AI_MOCKUP_SLOTS.filter(s => !s.allowText).map(s => s.slotKey);
  assert.deepEqual(textAllowed, ['template', 'steps']);
  assert.deepEqual(noText, ['hero', 'detail', 'spec', 'scene', 'gift']);
});

test('buildAiSlotPrompt 对无文字槽位严格禁止文字且过滤缩写/文案词，对模板图和步骤图保留定制文案', () => {
  const ctx = {
    primarySku: 'TKLYPCER',
    salesName: 'Wooden Pizza Cutter',
    theme: 'Wedding 婚礼/新婚',
    scenario: 'Wedding & New Home',
    variantDesign: '竹柄刻双人名字',
    textTemplates: ['Our First Kitchen', 'Just Married'],
    bgPrompts: ['婚戒', '双姓缩写'],
    sampleText: 'Our First Kitchen',
    materialSpecs: '不锈钢,竹,PP/ 100g',
  };

  for (const slot of AI_MOCKUP_SLOTS.filter(s => !s.allowText)) {
    const prompt = buildAiSlotPrompt(slot, ctx);
    assert.match(prompt, /STRICT ZERO-TEXT RULE/i);
    assert.match(prompt, /REMOVE ALL text and graphics/i);
    assert.doesNotMatch(prompt, /Our First Kitchen/);
    assert.doesNotMatch(prompt, /双姓缩写/);
  }

  const tplPrompt = buildAiSlotPrompt(AI_MOCKUP_SLOTS.find(s => s.slotKey === 'template'), ctx);
  assert.match(tplPrompt, /FONT OPTIONS/i);
  assert.match(tplPrompt, /Our First Kitchen/);

  const stepsPrompt = buildAiSlotPrompt(AI_MOCKUP_SLOTS.find(s => s.slotKey === 'steps'), ctx);
  assert.match(stepsPrompt, /HOW TO ORDER/i);
  assert.match(stepsPrompt, /Our First Kitchen/);
});

test('selectShopRealPhotos 过滤字体表/图案表/步骤图/尺寸标注图，优先挑 1-2 张真实实拍图并去重', () => {
  const listings = [
    {
      listingId: '4567878411',
      title: 'Personalized Pizza Cutter Wedding Favor',
      matchLevel: 'shop-category',
      images: [
        { position: 1, alt: 'Three pizza cutters engraved with Chloe & Leo 2026.10.12' },
        { position: 5, alt: 'A grid display titled Font Option featuring twelve typeface styles labeled F1 through F12' },
        { position: 6, alt: 'A grid of twenty black icons labeled Design Option' },
        { position: 7, alt: 'Arrows point to the handle with labels for Font, Text, and Design' },
        { position: 8, alt: 'Text indicates a blade diameter of 2.7 inches and a total length of 7.5 inches' },
        { position: 9, alt: 'A pizza cutter featuring a circular stainless steel blade with a central metal rivet connected to a light-toned wooden handle' },
        { position: 11, alt: 'A round Margherita pizza being sliced by a circular metal pizza cutter with a wooden handle on a round wooden serving board' },
      ],
      assets: [
        [1, '/67259060/r/il/c48d2c/8518256395/il_fullxfull.8518256395_i1en.jpg'],
        [5, '/67259060/r/il/a7d814/8411526120/il_fullxfull.8411526120_43b8.jpg'],
        [6, '/67259060/r/il/dc0b54/8513603009/il_fullxfull.8513603009_l3lc.jpg'],
        [7, '/67259060/r/il/dcf0c9/8470360690/il_fullxfull.8470360690_odez.jpg'],
        [8, '/67259060/r/il/b460a9/8513603189/il_fullxfull.8513603189_tplx.jpg'],
        [9, '/67259060/r/il/fe8a3c/8469974052/il_fullxfull.8469974052_dr8l.jpg'],
        [11, '/67259060/r/il/5afe24/8465750732/il_fullxfull.8465750732_j1sg.jpg'],
      ],
    },
  ];

  const picked = selectShopRealPhotos(listings, { maxCount: 2 });
  assert.equal(picked.length, 2);
  assert.deepEqual(
    picked.map(p => p.position).sort((a, b) => a - b),
    [9, 11],
  );
  assert.ok(picked.every(p => p.url.startsWith('https://i.etsystatic.com/')));
});

test('resolveCodexCommand 与 checkCodexImageChannel 正确识别 Windows codex.cmd 垫片与生图通道状态', async () => {
  resetCodexChannelCache();

  const fakeFs = {
    existsSync: p => [
      'C:\\tools\\node\\codex.cmd',
      'C:\\tools\\node\\node.exe',
      'C:\\tools\\node\\node_modules\\@openai\\codex\\bin\\codex.js',
    ].includes(p),
  };
  const resolved = resolveCodexCommand({
    env: { PATH: 'C:\\tools\\node' },
    platform: 'win32',
    fsImpl: fakeFs,
  });
  assert.equal(resolved.command, 'C:\\tools\\node\\node.exe');
  assert.deepEqual(resolved.prefixArgs, ['C:\\tools\\node\\node_modules\\@openai\\codex\\bin\\codex.js']);

  const unavailable = await checkCodexImageChannel({
    force: true,
    resolveCmd: () => null,
  });
  assert.equal(unavailable.available, false);
  assert.match(unavailable.reason, /codex CLI/);

  const ready = await checkCodexImageChannel({
    force: true,
    resolveCmd: () => resolved,
    runCmd: async (args) => {
      if (args[0] === '--version') return { code: 0, stdout: 'codex-cli 0.172.0\n', stderr: '' };
      if (args[0] === 'features') {
        return { code: 0, stdout: 'image_generation  stable  true\nview_image  stable  true\n', stderr: '' };
      }
      return { code: 1, stdout: '', stderr: '' };
    },
  });
  assert.equal(ready.available, true);
  assert.equal(ready.channel, AI_IMAGE_CHANNEL);
  assert.equal(ready.version, 'codex-cli 0.172.0');
  assert.equal(ready.imageGenerationEnabled, true);
  resetCodexChannelCache();
});

test('prepareDesignAiMockup：无可用通道或缺少参考图时明确报错，绝不假装成功', async () => {
  const noChannel = await prepareDesignAiMockup({
    plan: TKLYPCER_PLAN,
    io: createAiImageIo({
      checkChannel: async () => ({
        available: false,
        channel: AI_IMAGE_CHANNEL,
        reason: '未找到 codex CLI',
      }),
    }),
  });
  assert.equal(noChannel.ok, false);
  assert.equal(noChannel.code, 'AI_CHANNEL_UNAVAILABLE');
  assert.match(noChannel.message, /codex CLI/);

  const noRef = await prepareDesignAiMockup({
    plan: TKLYPCER_PLAN,
    io: createAiImageIo({
      checkChannel: async () => ({ available: true, channel: AI_IMAGE_CHANNEL, version: 'codex-cli 0.172.0', imageGenerationEnabled: true }),
      dxmOrdersForSku: async () => null,
      fetchShopPublicListings: async () => [],
      fetchListingGallery: async () => null,
      fetchImageDataUrl: async () => null,
    }),
  });
  assert.equal(noRef.ok, false);
  assert.equal(noRef.code, 'NO_REFERENCE_IMAGE');
  assert.match(noRef.message, /实物参考图/);
});

test('prepareDesignAiMockup + generateDesignAiMockup：从 ADS 店铺对应 Listing 同源取参考图与实拍图、无字核验自动重试、多版本保留', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-ai-ws-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  let genCalls = [];
  let heroAttempt = 0;
  let giftAttempt = 0;

  const io = createAiImageIo({
    checkChannel: async () => ({
      available: true,
      channel: AI_IMAGE_CHANNEL,
      channelLabel: 'Codex CLI（image_generation）',
      version: 'codex-cli 0.172.0',
      imageGenerationEnabled: true,
    }),
    fetchShopListings: async () => ({
      listings: [
        { listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor, Wooden Handle Pizza Wheel' },
        { listingId: '4620009999', title: 'Personalized Axe Pizza Cutter, Custom Engraved Bamboo Handle Hatchet Pizza Tool' },
        { listingId: '4560489572', title: 'Personalized Whisk Baking Tool' },
      ],
      sourceChannel: 'ads',
      adsAvailable: true,
      edgeAvailable: false,
      adsNotice: null,
    }),
    fetchListingGallery: async ({ listingId }) => {
      if (listingId !== '4620009999') return null;
      return {
        listingId: '4620009999',
        title: 'Personalized Axe Pizza Cutter, Custom Engraved Bamboo Handle Hatchet Pizza Tool',
        url: 'https://www.etsy.com/listing/4620009999',
        sourceChannel: 'ads',
        images: [
          { position: 1, alt: 'Single axe pizza cutter with bamboo handle on clean white studio background' },
          { position: 5, alt: 'Font Option grid F1-F12' },
          { position: 9, alt: 'Bamboo handle axe pizza cutter stainless steel blade on wood table' },
          { position: 11, alt: 'Fresh Margherita pizza being sliced by a bamboo handle axe pizza cutter on wooden board' },
        ],
        assets: [
          [1, '/67259060/r/il/aaa111/8411526101/il_fullxfull.8411526101_axe1.jpg'],
          [5, '/67259060/r/il/a7d814/8411526120/il_fullxfull.8411526120_43b8.jpg'],
          [9, '/67259060/r/il/fe8a3c/8469974052/il_fullxfull.8469974052_dr8l.jpg'],
          [11, '/67259060/r/il/5afe24/8465750732/il_fullxfull.8465750732_j1sg.jpg'],
        ],
      };
    },
    fetchImageDataUrl: async (url) => {
      if (String(url).includes('etsystatic.com')) return SAMPLE_JPG_DATA_URL;
      return null;
    },
    generateSlotImage: async ({ slot, prompt }) => {
      genCalls.push({ slotKey: slot.slotKey, prompt });
      if (slot.slotKey === 'hero') heroAttempt += 1;
      if (slot.slotKey === 'gift') giftAttempt += 1;
      return { buffer: SAMPLE_PNG_BYTES, mimeType: 'image/png', ext: '.png', bytes: SAMPLE_PNG_BYTES.length };
    },
    checkImageNoText: async ({ slot }) => {
      // 主图第 1 次检测到文字 -> 触发自动重试 -> 第 2 次通过
      if (slot.slotKey === 'hero' && heroAttempt === 1) {
        return { checked: true, passed: false, hasAnyText: true, detectedText: 'PIZZA', notes: 'text on handle' };
      }
      // 送礼图两次都检测到文字 -> 保留图但标出 textWarning
      if (slot.slotKey === 'gift') {
        return { checked: true, passed: false, hasAnyText: true, detectedText: 'LOVE', notes: 'card text' };
      }
      return { checked: true, passed: true, hasAnyText: false, detectedText: '', notes: '' };
    },
    concurrency: 2,
  });

  const prepared = await prepareDesignAiMockup({
    plan: TKLYPCER_PLAN,
    envId: 'env_demo_01',
    shopName: 'DemoKitchen',
    displayName: 'SHOP01-Demo',
    io,
  });

  assert.equal(prepared.ok, true);
  assert.equal(prepared.sourceListing.listingId, '4620009999');
  assert.equal(prepared.sourceListing.sourceChannel, 'ads');
  assert.equal(prepared.referenceImage.sku, 'TKLYPCER');
  assert.equal(prepared.referenceImage.listingId, '4620009999');
  assert.match(prepared.referenceImage.sourceLabel, /ADS 店铺 Listing #4620009999/);
  assert.equal(prepared.plannedSlots.length, 7);
  assert.equal(prepared.realPhotos.length, 2);
  // 实拍图与参考图必须来自同一个斧头款 Listing，不能错配成圆形滚轮款 #4567878411
  assert.equal(prepared.realPhotos[0].listingId, '4620009999');
  assert.equal(prepared.realPhotos[1].listingId, '4620009999');
  assert.equal(prepared.listingGalleryPhotos.length, 4);

  // 确认门禁：confirm !== true 时绝不生图
  await assert.rejects(
    () => generateDesignAiMockup({
      plan: TKLYPCER_PLAN,
      prepared,
      confirm: false,
      version: 1,
      workspaceDir,
      shopFolder: 'SHOP01-Demo',
      io,
    }),
    err => err.code === 'CONFIRMATION_REQUIRED',
  );
  assert.equal(genCalls.length, 0);

  const generated = await generateDesignAiMockup({
    plan: TKLYPCER_PLAN,
    prepared,
    confirm: true,
    version: 1,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    io,
  });

  assert.equal(generated.ok, true);
  assert.equal(generated.mockup.mode, 'ai-image');
  assert.equal(generated.mockup.items.length, 9);
  assert.equal(generated.mockup.summary.aiSucceeded, 7);
  assert.equal(generated.mockup.summary.realPhotoCount, 2);
  assert.equal(generated.mockup.summary.textCheckWarnings, 1);
  assert.match(generated.mockup.referenceImage.workspaceRelPath, /00-参考实物图\.(jpg|png|webp)$/);
  const realItem1 = generated.mockup.items.find(i => i.slotKey === 'real_1');
  const realItem2 = generated.mockup.items.find(i => i.slotKey === 'real_2');
  assert.match(realItem1.fileName, /^08-实拍图-1\.(jpg|png|webp)$/);
  assert.match(realItem2.fileName, /^09-实拍图-2\.(jpg|png|webp)$/);

  const heroItem = generated.mockup.items.find(i => i.slotKey === 'hero');
  assert.equal(heroAttempt, 2);
  assert.equal(heroItem.textCheck.retried, true);
  assert.equal(heroItem.textCheck.passed, true);
  assert.equal(heroItem.textWarning, null);

  const giftItem = generated.mockup.items.find(i => i.slotKey === 'gift');
  assert.equal(giftAttempt, 2);
  assert.equal(giftItem.textCheck.retried, true);
  assert.equal(giftItem.textCheck.passed, false);
  assert.match(giftItem.textWarning, /LOVE/);

  const realItems = generated.mockup.items.filter(i => i.source === 'shop-listing');
  assert.equal(realItems.length, 2);
  for (const item of generated.mockup.items) {
    assert.equal(item.status, 'done');
    const abs = path.join(workspaceDir, item.workspaceRelPath);
    assert.ok(fs.existsSync(abs), `应已落盘：${item.workspaceRelPath}`);
  }
});

test('部分槽位失败时明确返回失败槽位与原因；全部 AI 槽位失败时抛出 AI_GENERATION_FAILED', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-ai-fail-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  const basePrepared = {
    ok: true,
    mode: 'ai-image',
    channel: AI_IMAGE_CHANNEL,
    channelLabel: 'Codex CLI（image_generation）',
    referenceImage: {
      sku: 'TKLYPCER_T1',
      source: 'dxm-orders',
      sourceLabel: '店小秘精确 SKU 实物图',
      matchType: 'exact-sku',
      title: 'Axe Pizza Cutter',
      url: 'https://m.media-amazon.com/images/I/618leZ0pBEL._SL1000_.jpg',
      dataUrl: SAMPLE_JPG_DATA_URL,
    },
    realPhotos: [],
    realPhotosWarning: '未读取到实拍图',
  };

  // 部分失败：场景图超时，其余 6 张成功
  const partialIo = createAiImageIo({
    generateSlotImage: async ({ slot }) => {
      if (slot.slotKey === 'scene') throw new Error('codex exec 执行超时');
      return { buffer: SAMPLE_PNG_BYTES, mimeType: 'image/png', ext: '.png', bytes: SAMPLE_PNG_BYTES.length };
    },
    checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
  });

  const partialRes = await generateDesignAiMockup({
    plan: TKLYPCER_PLAN,
    prepared: basePrepared,
    confirm: true,
    version: 1,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    io: partialIo,
  });

  assert.equal(partialRes.ok, true);
  assert.equal(partialRes.partialFailure, true);
  assert.equal(partialRes.mockup.summary.aiSucceeded, 6);
  assert.equal(partialRes.mockup.summary.aiFailed, 1);
  assert.equal(partialRes.mockup.failedItems.length, 1);
  assert.equal(partialRes.mockup.failedItems[0].slotKey, 'scene');
  assert.match(partialRes.mockup.failedItems[0].error, /超时/);

  // 全部失败：抛出 AI_GENERATION_FAILED 且不残留版本目录
  const allFailIo = createAiImageIo({
    generateSlotImage: async () => {
      throw new Error('登录已失效');
    },
  });

  await assert.rejects(
    () => generateDesignAiMockup({
      plan: TKLYPCER_PLAN,
      prepared: basePrepared,
      confirm: true,
      version: 2,
      workspaceDir,
      shopFolder: 'SHOP01-Demo',
      io: allFailIo,
    }),
    err => err.code === 'AI_GENERATION_FAILED' && /登录已失效/.test(err.message),
  );
});

test('upgradeHighResImageUrls 与 parseJsonFromCodexOutput 正确解析高分图与 JSONL 输出', () => {
  const etsy = upgradeHighResImageUrls('https://i.etsystatic.com/67259060/r/il/fab656/8513603805/il_75x75.8513603805_m2nd.jpg');
  assert.match(etsy[0], /il_fullxfull/);

  const amz = upgradeHighResImageUrls('https://m.media-amazon.com/images/I/618leZ0pBEL._SL100.jpg');
  assert.match(amz[0], /\._SL1000_\.jpg$/);

  const parsed = parseJsonFromCodexOutput(
    '{"type":"thread.started"}\n{"type":"item.completed","item":{"type":"agent_message","text":"```json\\n{\\"hasAnyText\\":false,\\"detectedText\\":\\"\\"}\\n```"}}',
  );
  assert.deepEqual(parsed, { hasAnyText: false, detectedText: '' });
});

test('regenerateDesignAiMockupSlots：仅重绘选中 AI 图（含旧图与意见+文字规则），未选图与实拍原样沿用、版本递增', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-ai-regen-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  const v1PngBytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('V1_ORIGIN')]);
  const v2PngBytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('V2_REVISED')]);

  const basePrepared = {
    ok: true,
    mode: 'ai-image',
    channel: AI_IMAGE_CHANNEL,
    channelLabel: 'Codex CLI（image_generation）',
    referenceImage: {
      sku: 'TKLYPCER_T1',
      source: 'dxm-orders',
      sourceLabel: '店小秘精确 SKU 实物图',
      matchType: 'exact-sku',
      title: 'Axe Pizza Cutter',
      url: 'https://m.media-amazon.com/images/I/618leZ0pBEL._SL1000_.jpg',
      dataUrl: SAMPLE_JPG_DATA_URL,
    },
    realPhotos: [
      {
        slotKey: 'real_1',
        slotLabel: '实拍图 1',
        listingId: '4567878411',
        listingTitle: 'Pizza Cutter Wedding Favor',
        listingUrl: 'https://www.etsy.com/listing/4567878411',
        url: 'https://i.etsystatic.com/67259060/r/il/fe8a3c/8469974052/il_fullxfull.8469974052_dr8l.jpg',
        dataUrl: SAMPLE_JPG_DATA_URL,
      },
    ],
  };

  const v1 = await generateDesignAiMockup({
    plan: TKLYPCER_PLAN,
    prepared: basePrepared,
    confirm: true,
    version: 1,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    io: createAiImageIo({
      generateSlotImage: async () => ({
        buffer: v1PngBytes,
        mimeType: 'image/png',
        ext: '.png',
        bytes: v1PngBytes.length,
      }),
      checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
    }),
  });

  // 参数校验：未确认 / 空意见 / 选中实拍图
  await assert.rejects(
    () => regenerateDesignAiMockupSlots({
      plan: TKLYPCER_PLAN,
      baseMockup: v1.mockup,
      slotKeys: ['hero'],
      feedback: '调亮背景',
      confirm: false,
      version: 2,
      workspaceDir,
      shopFolder: 'SHOP01-Demo',
    }),
    err => err.code === 'CONFIRMATION_REQUIRED',
  );
  await assert.rejects(
    () => regenerateDesignAiMockupSlots({
      plan: TKLYPCER_PLAN,
      baseMockup: v1.mockup,
      slotKeys: ['real_1'],
      feedback: '改一下实拍图',
      confirm: true,
      version: 2,
      workspaceDir,
      shopFolder: 'SHOP01-Demo',
    }),
    err => err.code === 'INVALID_SLOTS' && /实拍/.test(err.message),
  );
  await assert.rejects(
    () => regenerateDesignAiMockupSlots({
      plan: TKLYPCER_PLAN,
      baseMockup: v1.mockup,
      slotKeys: ['hero'],
      feedback: '   ',
      confirm: true,
      version: 2,
      workspaceDir,
      shopFolder: 'SHOP01-Demo',
    }),
    err => err.code === 'FEEDBACK_REQUIRED',
  );

  // 选中 hero（无文字）与 template（含文字）重绘
  const genCalls = [];
  const checkedSlots = [];
  const progressEvents = [];
  let heroAttempt = 0;

  const v2 = await regenerateDesignAiMockupSlots({
    plan: TKLYPCER_PLAN,
    baseMockup: v1.mockup,
    slotKeys: ['hero', 'template'],
    feedback: '背景换成更明亮的奶油色木桌，产品占比放大 15%',
    confirm: true,
    version: 2,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    onProgress: (evt) => progressEvents.push(evt),
    io: createAiImageIo({
      checkChannel: async () => ({
        available: true,
        channel: AI_IMAGE_CHANNEL,
        channelLabel: 'Codex CLI（image_generation）',
      }),
      generateSlotImage: async (req) => {
        genCalls.push(req);
        if (req.slot.slotKey === 'hero') heroAttempt += 1;
        return { buffer: v2PngBytes, mimeType: 'image/png', ext: '.png', bytes: v2PngBytes.length };
      },
      checkImageNoText: async ({ slot }) => {
        checkedSlots.push(slot.slotKey);
        if (slot.slotKey === 'hero' && heroAttempt === 1) {
          return { checked: true, passed: false, hasAnyText: true, detectedText: 'SALE' };
        }
        return { checked: true, passed: true, hasAnyText: false, detectedText: '' };
      },
    }),
  });

  assert.equal(v2.ok, true);
  assert.equal(v2.mockup.version, 2);
  assert.equal(v2.partialFailure, false);

  // 只调用了选中的 2 个 slot（hero 因无字核验重试共 2 次 + template 1 次 = 3 次）
  const calledKeys = [...new Set(genCalls.map(c => c.slot.slotKey))].sort();
  assert.deepEqual(calledKeys, ['hero', 'template']);
  assert.equal(genCalls.length, 3);

  // 每次调用都同时传入了参考实物图与该图旧版本 buffer，以及修改意见和对应文字规则
  for (const call of genCalls) {
    assert.ok(Buffer.isBuffer(call.refImageBuffer) && call.refImageBuffer.length > 0);
    assert.ok(Buffer.isBuffer(call.previousImageBuffer) && call.previousImageBuffer.equals(v1PngBytes));
    assert.match(call.prompt, /背景换成更明亮的奶油色木桌，产品占比放大 15%/);
    assert.match(call.prompt, /last attached image/);
    if (call.slot.slotKey === 'hero') {
      assert.match(call.prompt, /STRICT ZERO-TEXT RULE/);
      assert.match(call.prompt, /100% ZERO-TEXT/);
    } else if (call.slot.slotKey === 'template') {
      assert.doesNotMatch(call.prompt, /STRICT ZERO-TEXT RULE/);
    }
  }
  // 只有无文字的 hero 走了 checkImageNoText，允许文字的 template 不被拦截
  assert.deepEqual(checkedSlots, ['hero', 'hero']);

  // 进度回调只针对选中的槽位，不会污染未选中的图
  assert.ok(progressEvents.length > 0);
  assert.ok(progressEvents.every(e => e.slotKey === 'hero' || e.slotKey === 'template'));

  // 选中的图落盘到 v2 目录，未选中的 AI 图与店铺实拍图原样沿用 v1 文件
  const v1Hero = v1.mockup.items.find(i => i.slotKey === 'hero');
  const v2Hero = v2.mockup.items.find(i => i.slotKey === 'hero');
  assert.notEqual(v2Hero.workspaceRelPath, v1Hero.workspaceRelPath);
  assert.match(v2Hero.workspaceRelPath, /-效果图-v2\//);
  assert.equal(v2Hero.regenerated, true);
  assert.ok(fs.readFileSync(path.join(workspaceDir, v2Hero.workspaceRelPath)).equals(v2PngBytes));
  // v1 旧文件完整保留未被覆盖
  assert.ok(fs.readFileSync(path.join(workspaceDir, v1Hero.workspaceRelPath)).equals(v1PngBytes));

  for (const unchangedKey of ['detail', 'steps', 'spec', 'scene', 'gift', 'real_1']) {
    const oldItem = v1.mockup.items.find(i => i.slotKey === unchangedKey);
    const newItem = v2.mockup.items.find(i => i.slotKey === unchangedKey);
    assert.equal(newItem.workspaceRelPath, oldItem.workspaceRelPath, `${unchangedKey} 应原样沿用 v1 文件`);
    assert.equal(newItem.reusedFromVersion, 1);
  }
});

test('regenerateDesignAiMockupSlots：部分失败保留旧图并提示原因；全部选中失败时不产生空版本', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-ai-regen-fail-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  const v1PngBytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('V1_KEEP')]);
  const v2PngBytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('V2_NEW')]);

  const v1 = await generateDesignAiMockup({
    plan: TKLYPCER_PLAN,
    prepared: {
      ok: true,
      mode: 'ai-image',
      channel: AI_IMAGE_CHANNEL,
      channelLabel: 'Codex CLI',
      referenceImage: {
        sku: 'TKLYPCER_T1',
        source: 'dxm-orders',
        sourceLabel: '店小秘精确 SKU 实物图',
        matchType: 'exact-sku',
        title: 'Axe Pizza Cutter',
        url: 'https://m.media-amazon.com/images/I/618leZ0pBEL._SL1000_.jpg',
        dataUrl: SAMPLE_JPG_DATA_URL,
      },
      realPhotos: [],
    },
    confirm: true,
    version: 1,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    io: createAiImageIo({
      generateSlotImage: async () => ({
        buffer: v1PngBytes,
        mimeType: 'image/png',
        ext: '.png',
        bytes: v1PngBytes.length,
      }),
      checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
    }),
  });

  // 选 hero + detail：hero 成功，detail 失败 -> 生成 v2，detail 保留 v1 旧图并带失败原因
  const partialV2 = await regenerateDesignAiMockupSlots({
    plan: TKLYPCER_PLAN,
    baseMockup: v1.mockup,
    slotKeys: ['hero', 'detail'],
    feedback: '光线更柔和',
    confirm: true,
    version: 2,
    workspaceDir,
    shopFolder: 'SHOP01-Demo',
    io: createAiImageIo({
      checkChannel: async () => ({ available: true, channel: AI_IMAGE_CHANNEL, channelLabel: 'Codex CLI' }),
      generateSlotImage: async ({ slot }) => {
        if (slot.slotKey === 'detail') throw new Error('细节图生成超时');
        return { buffer: v2PngBytes, mimeType: 'image/png', ext: '.png', bytes: v2PngBytes.length };
      },
      checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
    }),
  });

  assert.equal(partialV2.ok, true);
  assert.equal(partialV2.partialFailure, true);
  assert.equal(partialV2.mockup.version, 2);
  const v1Detail = v1.mockup.items.find(i => i.slotKey === 'detail');
  const v2Detail = partialV2.mockup.items.find(i => i.slotKey === 'detail');
  assert.equal(v2Detail.status, 'done');
  assert.equal(v2Detail.workspaceRelPath, v1Detail.workspaceRelPath);
  assert.equal(v2Detail.keptPreviousOnFailure, true);
  assert.match(v2Detail.regenError, /细节图生成超时/);
  assert.equal(partialV2.mockup.failedItems.length, 1);
  assert.equal(partialV2.mockup.failedItems[0].keptPrevious, true);

  // 全部选中项失败：抛出 AI_GENERATION_FAILED 且清理 v3 目录
  await assert.rejects(
    () => regenerateDesignAiMockupSlots({
      plan: TKLYPCER_PLAN,
      baseMockup: partialV2.mockup,
      slotKeys: ['detail'],
      feedback: '再清晰一点',
      confirm: true,
      version: 3,
      workspaceDir,
      shopFolder: 'SHOP01-Demo',
      io: createAiImageIo({
        checkChannel: async () => ({ available: true, channel: AI_IMAGE_CHANNEL, channelLabel: 'Codex CLI' }),
        generateSlotImage: async () => {
          throw new Error('模型服务繁忙');
        },
      }),
    }),
    err => err.code === 'AI_GENERATION_FAILED' && err.keptPrevious === true && /已保留原 v2 图片/.test(err.message),
  );
  const v3Dir = path.join(workspaceDir, 'SHOP01-Demo', '新品设计', `${path.basename(TKLYPCER_PLAN.fileName, '.md')}-效果图-v3`);
  assert.equal(fs.existsSync(v3Dir), false);
});

test('视觉自检依次挂载原始参考和候选图，第二视图偏差和缺失均不通过', async () => {
  const references = [{ buffer: SAMPLE_JPG_BYTES, ext: '.jpg' }];
  const vision = {
    resolveCmd: () => ({ command: 'codex' }),
    runCmd: async (args, { stdinText }) => {
      assert.ok(args.includes('read-only'));
      const attachments = args.flatMap((arg, index) => arg === '-i' ? [fs.readFileSync(args[index + 1])] : []);
      if (attachments.length === 1) {
        assert.deepEqual(attachments, [SAMPLE_JPG_BYTES]);
        return { code: 0, stdout: JSON.stringify({ parts: '刀轮、连杆、护手、柄', connections: '护手贴着柄套', shape: '圆轮与扁杆', finish: '浅木和拉丝钢', engraving: '木柄正面' }) };
      }
      assert.deepEqual(attachments, [SAMPLE_JPG_BYTES, SAMPLE_PNG_BYTES]);
      assert.match(stdinText, /at least 2 distinct product view/);
      assert.match(stdinText, /护手贴着柄套/);
      return { code: 0, stdout: JSON.stringify({ viewCount: views.length, views }) };
    },
  };
  const description = await describeProductReferences({ references, ...vision });
  await assert.rejects(describeProductReferences({ references, ...vision, runCmd: async () => ({ code: 0, stdout: '{"parts":"刀轮"}' }) }), /未返回完整/);
  const verify = () => checkProductReferenceMatch({
    references, description, slot: AI_MOCKUP_SLOTS.find(slot => slot.slotKey === 'spec'),
    image: { buffer: SAMPLE_PNG_BYTES, ext: '.png' }, ...vision,
  });
  const front = { view: '正面', verdict: 'match', reason: '' };
  let views = [front];
  assert.match((await verify()).reason, /只有 1 个产品视图/);
  views.push({ view: '侧面', verdict: 'deviation', reason: '护手移到连杆中间，应紧贴柄套' });
  assert.deepEqual(await verify(), { passed: false, reason: '侧面：护手移到连杆中间，应紧贴柄套' });
  views[1] = { view: '侧面', verdict: 'match', reason: '' };
  assert.deepEqual(await verify(), { passed: true, reason: '' });
});

test('整套与局部重绘带偏差重试两次，拒绝保存不匹配的候选图', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-reference-retry-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));
  const prompts = new Map();
  let descriptionCalls = 0;
  let rejectSpec = false;
  const io = createAiImageIo({
    checkChannel: async () => ({ available: true }),
    describeProductReferences: async ({ references }) => {
      descriptionCalls += 1;
      assert.deepEqual(references.map(ref => ref.buffer), [SAMPLE_JPG_BYTES]);
      return '圆刀轮和单一护手，护手贴着柄套';
    },
    generateSlotImage: async ({ slot, prompt }) => {
      prompts.set(slot.slotKey, [...(prompts.get(slot.slotKey) || []), prompt]);
      return { buffer: SAMPLE_PNG_BYTES, ext: '.png' };
    },
    checkProductReferenceMatch: async ({ slot }) => {
      const tries = prompts.get(slot.slotKey).length;
      if (slot.slotKey === 'spec' && rejectSpec || slot.slotKey === 'gift' && tries < 3) {
        return { passed: false, reason: '护手在连杆中段，应贴紧柄套' };
      }
      return { passed: true };
    },
  });
  const options = { plan: TKLYPCER_PLAN, workspaceDir, shopFolder: '测试店铺', confirm: true, io };
  const full = await generateDesignAiMockup({ ...options, prepared: { ok: true, referenceImage: { dataUrl: SAMPLE_JPG_DATA_URL } } });
  assert.equal(descriptionCalls, 1);
  assert.equal(full.mockup.items.find(item => item.slotKey === 'gift').status, 'done');
  assert.equal(prompts.get('gift').length, 3);
  assert.match(prompts.get('gift')[0], /圆刀轮和单一护手/);
  assert.match(prompts.get('gift')[2], /CORRECTIONS REQUIRED: 护手在连杆中段/);
  assert.equal(prompts.get('template').length, 1);

  prompts.clear();
  rejectSpec = true;
  const revised = await regenerateDesignAiMockupSlots({
    ...options, baseMockup: full.mockup, slotKeys: ['spec', 'gift'], feedback: '展示同样的护手', version: 2,
  });
  assert.equal(descriptionCalls, 2);
  assert.equal(prompts.get('spec').length, 3);
  const spec = revised.mockup.items.find(item => item.slotKey === 'spec');
  assert.equal(spec.status, 'failed');
  assert.equal(spec.workspaceRelPath, '');
  assert.match(spec.error, /已重试 2 次.*护手在连杆中段/);
  assert.ok(fs.existsSync(path.join(workspaceDir, full.mockup.items.find(item => item.slotKey === 'spec').workspaceRelPath)));
  assert.equal(revised.mockup.summary.aiFailed, 1);
});

test('defaultGenerateSlotImageWithCodex：传入旧图时以双 -i 挂载实物图与旧图且不传跳过审批参数', async () => {
  let capturedArgs = null;
  const res = await defaultGenerateSlotImageWithCodex({
    slot: AI_MOCKUP_SLOTS[0],
    prompt: 'test prompt',
    refImageBuffer: SAMPLE_JPG_BYTES,
    refImageExt: '.jpg',
    previousImageBuffer: SAMPLE_PNG_BYTES,
    previousImageExt: '.png',
    resolveCmd: () => ({ command: 'codex', prefixArgs: [], shell: false }),
    runCmd: async (args, { cwd }) => {
      capturedArgs = args;
      fs.writeFileSync(path.join(cwd, 'output.png'), SAMPLE_PNG_BYTES);
      return { code: 0, stdout: '{"ok":true}', stderr: '' };
    },
  });

  assert.equal(res.mimeType, 'image/png');
  const iFlags = [];
  for (let i = 0; i < capturedArgs.length; i += 1) {
    if (capturedArgs[i] === '-i') iFlags.push(capturedArgs[i + 1]);
  }
  assert.equal(iFlags.length, 2);
  assert.match(path.basename(iFlags[0]), /^ref-product-1\.jpg$/);
  assert.match(path.basename(iFlags[1]), /^prev-slot\.png$/);
  assert.equal(capturedArgs.some(a => /bypass|yolo/i.test(a)), false);
});

test('generateDesignAiMockup：通过 onProgress 完整回报 queued/generating/checking/retrying/done/failed 阶段', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-ai-full-progress-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const prepared = {
    ok: true,
    mode: 'ai-image',
    channel: AI_IMAGE_CHANNEL,
    channelLabel: 'Codex CLI',
    referenceImage: {
      sku: 'TKLYPCER_T1',
      source: 'dxm-orders',
      sourceLabel: '店小秘精确 SKU 实物图',
      matchType: 'exact-sku',
      title: 'Axe Pizza Cutter',
      url: 'https://m.media-amazon.com/images/I/618leZ0pBEL._SL1000_.jpg',
      dataUrl: SAMPLE_JPG_DATA_URL,
    },
    realPhotos: [
      {
        slotKey: 'real_1',
        slotLabel: '实拍图 1',
        listingId: '4567878411',
        listingTitle: 'Pizza Cutter Wedding Favor',
        listingUrl: 'https://www.etsy.com/listing/4567878411',
        url: 'https://i.etsystatic.com/67259060/r/il/fe8a3c/8469974052/il_fullxfull.8469974052_dr8l.jpg',
        dataUrl: SAMPLE_JPG_DATA_URL,
      },
    ],
  };

  let heroCheckCount = 0;
  const io = createAiImageIo({
    concurrency: 1,
    generateSlotImage: async ({ slot }) => {
      if (slot.slotKey === 'gift') throw new Error('模拟单张失败');
      return { buffer: SAMPLE_PNG_BYTES, mimeType: 'image/png', ext: '.png', bytes: SAMPLE_PNG_BYTES.length };
    },
    checkImageNoText: async ({ slot }) => {
      if (slot.slotKey === 'hero') {
        heroCheckCount += 1;
        if (heroCheckCount === 1) return { checked: true, passed: false, hasAnyText: true, detectedText: 'SALE' };
      }
      return { checked: true, passed: true, hasAnyText: false, detectedText: '' };
    },
  });

  const stages = [];
  const generated = await generateDesignAiMockup({
    plan: TKLYPCER_PLAN,
    prepared,
    confirm: true,
    version: 1,
    workspaceDir: root,
    shopFolder: 'DemoKitchen',
    io,
    onProgress: (info) => stages.push(`${info.slotKey}:${info.stage}`),
  });
  assert.equal(generated.ok, true);
  assert.equal(generated.partialFailure, true);
  assert.ok(stages.includes('hero:queued'));
  assert.ok(stages.includes('hero:generating'));
  assert.ok(stages.includes('hero:checking'));
  assert.ok(stages.includes('hero:retrying'));
  assert.ok(stages.includes('hero:done'));
  assert.ok(stages.includes('template:generating'));
  assert.ok(stages.includes('template:done'));
  assert.ok(stages.includes('gift:failed'));
});

test('matchShopListingsForPlan：斧头披萨刀绝不乱配圆形滚轮款，多个匹配时返回 ambiguous 供用户选择', () => {
  // 场景 1：店铺只有圆形披萨滚刀，没有斧头披萨刀 -> not_found，给出候选但不自动选中
  const onlyWheel = matchShopListingsForPlan(
    [
      { listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor, Wooden Handle, Custom Engraved Guest Gift' },
      { listingId: '4567206369', title: 'Personalized Pizza Cutter, Custom Engraved Wooden Handle Pizza Wheel' },
    ],
    TKLYPCER_PLAN,
  );
  assert.equal(onlyWheel.matchStatus, 'not_found');
  assert.equal(onlyWheel.selectedListing, null);
  assert.equal(onlyWheel.candidates.length, 2);
  assert.match(onlyWheel.reason, /斧头款/);

  // 场景 2：店铺有 2 个斧头披萨刀 Listing -> ambiguous，列出候选不自动猜配
  const twoAxes = matchShopListingsForPlan(
    [
      { listingId: '4620001111', title: 'Personalized Axe Pizza Cutter, Engraved Bamboo Handle Gift' },
      { listingId: '4620002222', title: 'Custom Viking Axe Pizza Cutter, Wooden Handle Kitchen Tool' },
      { listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor, Wooden Handle Pizza Wheel' },
    ],
    TKLYPCER_PLAN,
  );
  assert.equal(twoAxes.matchStatus, 'ambiguous');
  assert.equal(twoAxes.selectedListing, null);
  assert.ok(twoAxes.candidates.length >= 2);
  assert.match(twoAxes.reason, /不唯一/);

  // 场景 3：唯一斧头披萨刀 Listing -> matched
  const uniqueAxe = matchShopListingsForPlan(
    [
      { listingId: '4620001111', title: 'Personalized Axe Pizza Cutter, Engraved Bamboo Handle Gift' },
      { listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor, Wooden Handle Pizza Wheel' },
    ],
    TKLYPCER_PLAN,
  );
  assert.equal(uniqueAxe.matchStatus, 'matched');
  assert.equal(uniqueAxe.selectedListing?.listingId, '4620001111');
});

test('defaultFetchShopListings：优先复用 ADS 已开 Etsy 标签后台读取；ADS 未开时明确提示并用专用 Edge 公开页兜底', async () => {
  let createdBgInAds = 0;
  const adsRes = await defaultFetchShopListings({
    envId: 'env_demo_01',
    shopName: 'DemoKitchen',
    deps: {
      discoverEnvs: async () => [{ envId: 'env_demo_01', kernel: 'chromium', cdpPort: 59001 }],
      cdpPages: async () => [{ id: 'tab-1', url: 'https://www.etsy.com/your/shops/me/dashboard', ws: 'ws://127.0.0.1:59001/page/1' }],
      createBackgroundPage: async () => {
        createdBgInAds += 1;
        return { id: 'bg-1', ws: 'ws://127.0.0.1:59001/bg/1' };
      },
      cdpEval: async () => JSON.stringify({
        ok: true,
        items: [{ listingId: '4620009999', title: 'Personalized Axe Pizza Cutter', url: 'https://www.etsy.com/listing/4620009999', thumbUrl: '' }],
      }),
      sleep: async () => {},
    },
  });
  assert.equal(createdBgInAds, 0, '已有 ADS Etsy 标签页时不得新建标签页');
  assert.equal(adsRes.sourceChannel, 'ads');
  assert.equal(adsRes.adsAvailable, true);
  assert.equal(adsRes.adsNotice, null);
  assert.equal(adsRes.listings.length, 1);

  // ADS 未打开 -> 明确提示并用专用 Edge 兜底，且用完关闭自己创建的后台标签
  let closedTargetId = null;
  const fallbackRes = await defaultFetchShopListings({
    envId: 'env_demo_01',
    shopName: 'DemoKitchen',
    cdpPort: 9222,
    deps: {
      discoverEnvs: async () => [],
      cdpAlive: async () => ({ Browser: 'Edg/158' }),
      createBackgroundPage: async () => ({ id: 'edge-bg-99', ws: 'ws://127.0.0.1:9222/bg/99' }),
      cdpEval: async () => JSON.stringify({
        ok: true,
        items: [{ listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor', url: 'https://www.etsy.com/listing/4567878411', thumbUrl: '' }],
      }),
      closeCreatedTarget: async (_port, id) => { closedTargetId = id; },
      sleep: async () => {},
    },
  });
  assert.equal(fallbackRes.sourceChannel, 'edge-fallback');
  assert.equal(fallbackRes.adsAvailable, false);
  assert.equal(fallbackRes.edgeAvailable, true);
  assert.match(fallbackRes.adsNotice, /ADS 环境未打开/);
  assert.match(fallbackRes.adsNotice, /专用 Edge/);
  assert.equal(closedTargetId, 'edge-bg-99');
});

test('regenerateDesignAiMockupSlots：优先采用方案上用户最新上传/替换的参考图（plan.mockupRefs.referenceImage）', async t => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-ai-regen-customref-'));
  t.after(() => fs.rmSync(workspaceDir, { recursive: true, force: true }));

  const shopFolder = 'SHOP01-Demo';
  const v1Dir = path.join(workspaceDir, shopFolder, '新品设计', 'test-v1');
  const refDir = path.join(workspaceDir, shopFolder, '新品设计', '参考图');
  fs.mkdirSync(v1Dir, { recursive: true });
  fs.mkdirSync(refDir, { recursive: true });

  const oldRefBytes = Buffer.concat([SAMPLE_JPG_BYTES, Buffer.from('OLD_REF')]);
  const customRefBytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('USER_UPLOADED_REF')]);
  fs.writeFileSync(path.join(v1Dir, '00-参考实物图.jpg'), oldRefBytes);
  fs.writeFileSync(path.join(v1Dir, '01-主图.png'), SAMPLE_PNG_BYTES);
  fs.writeFileSync(path.join(refDir, 'custom-ref.png'), customRefBytes);

  const baseMockup = {
    id: 'mk_v1',
    version: 1,
    mode: 'ai-image',
    channel: AI_IMAGE_CHANNEL,
    channelLabel: 'Codex CLI',
    referenceImage: {
      sku: 'TKLYPCER',
      source: 'shop-listing',
      sourceLabel: 'ADS 店铺 Listing #4620009999 · 图 #1',
      workspaceRelPath: `${shopFolder}/新品设计/test-v1/00-参考实物图.jpg`,
    },
    items: [
      {
        index: 1,
        slotKey: 'hero',
        slotLabel: '主图',
        shortLabel: '主图',
        source: 'ai',
        allowText: false,
        status: 'done',
        workspaceRelPath: `${shopFolder}/新品设计/test-v1/01-主图.png`,
      },
    ],
  };

  let receivedRefBuf = null;
  const planWithCustomRef = {
    ...TKLYPCER_PLAN,
    mockupRefs: {
      referenceCustomized: true,
      referenceImage: {
        sku: 'TKLYPCER',
        source: 'user-upload',
        sourceChannel: 'user-upload',
        sourceLabel: '用户上传本地参考图',
        workspaceRelPath: `${shopFolder}/新品设计/参考图/custom-ref.png`,
      },
    },
  };

  const res = await regenerateDesignAiMockupSlots({
    plan: planWithCustomRef,
    baseMockup,
    slotKeys: ['hero'],
    feedback: '按新上传的红色斧头披萨刀参考图重绘',
    confirm: true,
    version: 2,
    workspaceDir,
    shopFolder,
    io: createAiImageIo({
      checkChannel: async () => ({ available: true, channel: AI_IMAGE_CHANNEL, channelLabel: 'Codex CLI' }),
      generateSlotImage: async ({ refImageBuffer }) => {
        receivedRefBuf = refImageBuffer;
        return { buffer: SAMPLE_PNG_BYTES, mimeType: 'image/png', ext: '.png', bytes: SAMPLE_PNG_BYTES.length };
      },
      checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
    }),
  });

  assert.equal(res.ok, true);
  assert.deepEqual(receivedRefBuf, customRefBytes);
  assert.equal(res.mockup.referenceImage.source, 'user-upload');
  assert.equal(res.mockup.referenceImage.sourceLabel, '用户上传本地参考图');
});



