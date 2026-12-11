// Etsy 商品图册解析：已打开的商品页 → 本地缓存 → ADS 后台补读 → 店小秘商品图。
// 运行：node --test lib/etsy-listing.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  fetchDxmFallbackGallery,
  fetchListingGalleryViaAds,
  normalizeExternalImageUrl,
  resolveListingGallery,
  selectEtsyTab,
  upgradeEtsyImageUrl,
} from './etsy-listing.mjs';

const VALID_GALLERY = {
  title: 'Personalized Ice Cream Scoop - Etsy',
  description: 'Custom engraved wooden handle ice cream scoop.',
  assets: [[1, '/67259060/r/il/3d237f/8402339958/il_fullxfull.8402339958_hf21.jpg']],
  images: [{ position: 1, alt: 'Ice Cream Scoop Font Options' }],
  dataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
};

test('工具函数：selectEtsyTab、normalizeExternalImageUrl、upgradeEtsyImageUrl', () => {
  const tabs = [
    { id: 't1', url: 'https://start.adspower.net/?id=env1', ws: 'ws://127.0.0.1:9999/1' },
    { id: 't2', url: 'https://www.etsy.com/your/orders/sold/new', ws: 'ws://127.0.0.1:9999/2' },
    { id: 't3', url: 'https://www.etsy.com/listing/4558458033/scoop', ws: 'ws://127.0.0.1:9999/3' },
  ];
  assert.equal(selectEtsyTab(tabs, 'https://www.etsy.com/listing/4558458033', { requireWs: true })?.id, 't3');
  assert.equal(selectEtsyTab(tabs, 'https://www.etsy.com/listing/9999999999', { requireWs: true })?.id, 't2');
  assert.equal(selectEtsyTab([tabs[0]], 'https://www.etsy.com/listing/4558458033', { requireWs: true }), null);

  assert.equal(
    normalizeExternalImageUrl(' //i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_100x100.8402339958_hf21.jpg '),
    'https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_100x100.8402339958_hf21.jpg',
  );
  assert.equal(normalizeExternalImageUrl('http://127.0.0.1:8080/a.jpg'), null);
  assert.equal(normalizeExternalImageUrl('http://localhost/a.jpg'), null);
  assert.equal(normalizeExternalImageUrl('file:///C:/secret.jpg'), null);

  assert.equal(
    upgradeEtsyImageUrl('https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_100x100.8402339958_hf21.jpg'),
    'https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_570xN.8402339958_hf21.jpg',
  );
  assert.equal(
    upgradeEtsyImageUrl('https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_794xN.8402339958_hf21.jpg'),
    'https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_794xN.8402339958_hf21.jpg',
  );
});

test('FlowerBrowser 优先读已打开的目标商品页，略过旧缓存、店小秘图及新建标签', async () => {
  const calls = [];
  const result = await resolveListingGallery({
    envId: 'flower-shop', listingId: '4558458033', shopName: 'TestShop',
    deps: {
      discoverEnvs: async () => [{ envId: 'flower-shop', kernel: 'flower', bidiPort: 9555 }],
      withBidi: async (_port, run) => run({
        tabs: async () => [
          { id: 'orders', url: 'https://www.etsy.com/your/orders/sold/new' },
          { id: 'listing', url: 'https://www.etsy.com/de/listing/4558458033/scoop' },
        ],
        evaluate: async (id, expression, _sandbox, awaitPromise) => {
          calls.push(id);
          assert.match(expression, /\("4558458033","TestShop"\)/);
          assert.equal(awaitPromise, true);
          return JSON.stringify(VALID_GALLERY);
        },
      }),
      readListingGallery: async () => { calls.push('cache'); return { ...VALID_GALLERY, title: 'Old title' }; },
      saveListingGallery: async () => { calls.push('save'); },
      fetchDxmFallbackGallery: async () => { calls.push('dxm'); },
    },
  });
  assert.deepEqual(result, { ...VALID_GALLERY, source: 'ads' });
  assert.deepEqual(calls, ['listing', 'save']);
});

test('没有已打开的商品页时，返回缓存图册并跳过后台补读和店小秘图', async () => {
  const attempts = [];
  const result = await resolveListingGallery({
    envId: 'flower-shop', listingId: '4558458033', shopName: 'TestShop',
    deps: {
      fetchListingGalleryViaAds: async (_env, _listing, _shop, { existingOnly }) => {
        attempts.push(existingOnly);
        return null;
      },
      readListingGallery: async () => VALID_GALLERY,
      fetchDxmFallbackGallery: async () => assert.fail('已有 Etsy 图册'),
    },
  });
  assert.deepEqual(result, { ...VALID_GALLERY, source: 'cache' });
  assert.deepEqual(attempts, [true]);
});

test('图册缺失且 ADS 开着：有 Etsy 标签时在原标签同源补读并缓存，不开也不关标签', async () => {
  const calls = [];
  let saved = null;
  const result = await resolveListingGallery({
    envId: 'env_demo_01',
    listingId: '4558458033',
    shopName: 'DemoKitchen',
    deps: {
      readListingGallery: async () => null,
      saveListingGallery: async (...args) => { saved = args; },
      discoverEnvs: async () => [{ envId: 'env_demo_01', kernel: 'chromium', cdpPort: 62888 }],
      cdpPages: async (port) => {
        calls.push(`pages:${port}`);
        return [
          { id: 'u1', url: 'https://www.etsy.com/your/orders/sold/new', ws: 'ws://127.0.0.1:62888/devtools/page/u1' },
        ];
      },
      createBackgroundPage: async () => { calls.push('createBg'); throw Error('should not create'); },
      closeCreatedTarget: async () => { calls.push('closeBg'); throw Error('should not close'); },
      cdpEval: async (ws) => {
        calls.push(`eval:${ws}`);
        return JSON.stringify(VALID_GALLERY);
      },
    },
  });
  assert.equal(result.source, 'ads');
  assert.deepEqual(calls, ['pages:62888', 'pages:62888', 'eval:ws://127.0.0.1:62888/devtools/page/u1']);
  assert.deepEqual(saved, ['env_demo_01', 'DemoKitchen', '4558458033', VALID_GALLERY]);
});

test('图册缺失且 ADS 开着但无 Etsy 标签：在后台自建标签读取并关闭自建标签，不动用户标签', async () => {
  const calls = [];
  const result = await fetchListingGalleryViaAds('env_demo_01', '4558458033', 'DemoKitchen', {
    deps: {
      discoverEnvs: async () => [{ envId: 'env_demo_01', kernel: 'chromium', cdpPort: 62888 }],
      cdpPages: async () => [{ id: 'user-tab', url: 'https://start.adspower.net/?id=env_demo_01', ws: 'ws://127.0.0.1:62888/devtools/page/user-tab' }],
      createBackgroundPage: async (port, url) => {
        calls.push(`create:${port}:${url}`);
        return { id: 'app-bg-tab', url, ws: 'ws://127.0.0.1:62888/devtools/page/app-bg-tab' };
      },
      cdpEval: async (ws) => {
        calls.push(`eval:${ws}`);
        return JSON.stringify(VALID_GALLERY);
      },
      closeCreatedTarget: async (port, id) => {
        calls.push(`close:${port}:${id}`);
      },
    },
  });
  assert.deepEqual(result, VALID_GALLERY);
  assert.deepEqual(calls, [
    'create:62888:https://www.etsy.com/listing/4558458033',
    'eval:ws://127.0.0.1:62888/devtools/page/app-bg-tab',
    'close:62888:app-bg-tab',
  ]);
});

test('FlowerBrowser ADS 无 Etsy 标签时通过 BiDi 后台自建标签补读并在结束后关闭自建标签', async () => {
  const calls = [];
  const result = await fetchListingGalleryViaAds('k1flower', '4558458033', 'DemoKitchen', {
    deps: {
      discoverEnvs: async () => [{ envId: 'k1flower', kernel: 'flower', bidiPort: 9555 }],
      withBidi: async (port, fn) => {
        calls.push(`bidi:${port}`);
        return fn({
          tabs: async () => [{ id: 'user-ctx', url: 'https://start.adspower.net/' }],
          createPage: async (url) => {
            calls.push(`create:${url}`);
            return { id: 'app-ctx', url };
          },
          evaluate: async (ctxId) => {
            calls.push(`eval:${ctxId}`);
            return JSON.stringify(VALID_GALLERY);
          },
          send: async (method, params) => {
            calls.push(`${method}:${params.context}`);
            return {};
          },
        });
      },
    },
  });
  assert.deepEqual(result, VALID_GALLERY);
  assert.deepEqual(calls, [
    'bidi:9555',
    'create:https://www.etsy.com/listing/4558458033',
    'eval:app-ctx',
    'browsingContext.close:app-ctx',
  ]);
});

test('ADS 没开或补读失败时自动退回用店小秘商品图（优先高清 il_570xN，失败退回原图），且不污染 Etsy 缓存', async () => {
  let saved = false;
  const requestedUrls = [];
  const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

  const result = await resolveListingGallery({
    envId: 'env_demo_01',
    listingId: '4558458033',
    shopName: 'DemoKitchen',
    fallbackImage: 'https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_100x100.8402339958_hf21.jpg',
    fallbackTitle: 'Personalized Ice Cream Scoop',
    deps: {
      readListingGallery: async () => null,
      saveListingGallery: async () => { saved = true; },
      discoverEnvs: async () => [],
      fetch: async (url) => {
        requestedUrls.push(url);
        if (url.includes('il_570xN')) return { ok: false, status: 404 };
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'image/jpeg; charset=utf-8' }),
          arrayBuffer: async () => jpegBytes.buffer,
        };
      },
    },
  });
  assert.equal(saved, false);
  assert.equal(result.source, 'dxm');
  assert.equal(result.title, 'Personalized Ice Cream Scoop');
  assert.match(result.fallbackReason, /ADS 环境未打开/);
  assert.equal(result.dataUrl, `data:image/jpeg;base64,${Buffer.from(jpegBytes).toString('base64')}`);
  assert.deepEqual(requestedUrls, [
    'https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_570xN.8402339958_hf21.jpg',
    'https://i.etsystatic.com/67259060/r/il/3d237f/8402339958/il_100x100.8402339958_hf21.jpg',
  ]);
});

test('ADS 遇到验证失败时也能退回店小秘商品图；两边都拿不到时才报错', async () => {
  const fallback = await resolveListingGallery({
    envId: 'env_demo_01',
    listingId: '4558458033',
    shopName: 'DemoKitchen',
    fallbackImage: 'data:image/jpeg;base64,/9j/4AAQ',
    fallbackTitle: 'Scoop',
    deps: {
      readListingGallery: async () => null,
      fetchListingGalleryViaAds: async () => { throw Error('遇到 Etsy 人机验证或访问受限，已停止读取'); },
    },
  });
  assert.equal(fallback.source, 'dxm');
  assert.match(fallback.fallbackReason, /人机验证/);

  await assert.rejects(
    resolveListingGallery({
      envId: 'env_demo_01',
      listingId: '4558458033',
      shopName: 'DemoKitchen',
      fallbackImage: '',
      deps: {
        readListingGallery: async () => null,
        discoverEnvs: async () => [],
      },
    }),
    /本地没有商品 4558458033 的 Etsy 图册（该店铺的 ADS 环境未打开），且无法使用店小秘商品图（店小秘订单缺少可用的商品图片链接）/,
  );

  const missingAllowed = await resolveListingGallery({
    envId: 'env_demo_01',
    listingId: '4558458033',
    shopName: 'DemoKitchen',
    fallbackImage: '',
    allowMissing: true,
    deps: {
      readListingGallery: async () => null,
      discoverEnvs: async () => [],
    },
  });
  assert.equal(missingAllowed, null);

  await assert.rejects(
    fetchDxmFallbackGallery({ listingId: '4558458033', imageUrl: 'http://127.0.0.1/internal.jpg' }),
    /缺少可用的商品图片链接/,
  );
});
