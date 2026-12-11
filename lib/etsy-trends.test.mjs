import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  ADS_ENV_MISSING_MESSAGE,
  CAPTCHA_RETRY_HINT,
  analyzeTrends,
  buildPublicEtsyUrl,
  createRateLimiter,
  detectCaptchaPage,
  fetchPublicEtsySnapshot,
  isPublicEtsyUrl,
  listSnapshots,
  parseEtsyPublicHtml,
  readSnapshotStore,
  recordSnapshot,
  selectEtsyTab,
  snapshotStorePath,
} from './etsy-trends.mjs';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etsy-trends-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('buildPublicEtsyUrl 仅允许公开只读页并拒绝私有/交易/非 Etsy 路径', () => {
  const search = buildPublicEtsyUrl('personalized walnut cutting board');
  assert.equal(search.sourceType, 'search');
  assert.equal(search.url, 'https://www.etsy.com/search?q=personalized+walnut+cutting+board');

  const shop = buildPublicEtsyUrl('shop:WoodCraftStudio');
  assert.equal(shop.sourceType, 'shop');
  assert.equal(shop.url, 'https://www.etsy.com/shop/WoodCraftStudio');

  const listing = buildPublicEtsyUrl('https://www.etsy.com/listing/123456789/custom-board');
  assert.equal(listing.sourceType, 'listing');
  assert.equal(listing.query, 'listing:123456789');

  assert.equal(isPublicEtsyUrl('https://www.etsy.com/search?q=mug'), true);
  assert.equal(isPublicEtsyUrl('https://www.etsy.com/your/orders/sold'), false);
  assert.equal(isPublicEtsyUrl('https://www.etsy.com/cart'), false);
  assert.equal(isPublicEtsyUrl('https://www.etsy.com/conversations'), false);
  assert.equal(isPublicEtsyUrl('http://www.etsy.com/search?q=mug'), false);
  assert.equal(isPublicEtsyUrl('https://evil.example.com/search?q=mug'), false);

  assert.throws(() => buildPublicEtsyUrl('https://www.etsy.com/your/orders/sold'), /公开/);
  assert.throws(() => buildPublicEtsyUrl('https://www.etsy.com/checkout'), /公开/);
  assert.throws(() => buildPublicEtsyUrl('https://example.com/shop/abc'), /etsy\.com/);
});

test('遇到验证码或 429 时立即停止并抛出 ETSY_CAPTCHA，绝不重试', async () => {
  assert.equal(detectCaptchaPage({ status: 403, html: '<script src="https://geo.captcha-delivery.com/c.js"></script>' }).detected, true);
  assert.equal(detectCaptchaPage({ status: 429, html: 'Too Many Requests' }).detected, true);
  assert.equal(detectCaptchaPage({ status: 200, html: '<title>Please verify you are a human</title>' }).detected, true);

  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return {
      ok: false,
      status: 403,
      url: 'https://www.etsy.com/search?q=cutting+board',
      text: async () => '<html><title>etsy.com</title><body>Please verify you are a human - datadome</body></html>',
    };
  };

  await assert.rejects(
    () => fetchPublicEtsySnapshot('cutting board', { fetcher, rateLimit: fn => fn() }),
    err => err.code === 'ETSY_CAPTCHA'
      && err.captcha === true
      && err.message.includes(CAPTCHA_RETRY_HINT),
  );
  assert.equal(calls, 1);
});

const SAMPLE_TUMBLER_HTML = `
  <html>
    <head>
      <title>Personalized tumbler - Etsy</title>
    </head>
    <body>
      <ol>
        <li data-listing-id="777888999">
          <a href="/listing/777888999/personalized-tumbler">
            <h3>Personalized Stainless Tumbler Engraved Name Cup</h3>
          </a>
          <span>Popular now</span>
          <span>15+ people have this in their carts</span>
          <span>6 bought in the past 24 hours</span>
          <span>$29.90 (142)</span>
          <span>by TumblerStudio</span>
        </li>
      </ol>
    </body>
  </html>
`;

function createBrowserSandbox({ tabUrl = 'https://www.etsy.com/your/orders/sold', fetchImpl }) {
  const fetchCalls = [];
  const domParserCalls = [];
  const forbiddenOps = [];
  const origin = new URL(tabUrl).origin;
  const location = Object.freeze({
    href: tabUrl,
    origin,
    assign() { forbiddenOps.push('location.assign'); },
    replace() { forbiddenOps.push('location.replace'); },
    reload() { forbiddenOps.push('location.reload'); },
  });
  class MockDOMParser {
    parseFromString(html, mimeType) {
      domParserCalls.push({ mimeType, length: html.length });
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
      return { title: titleMatch ? titleMatch[1].trim() : '' };
    }
  }
  const sandbox = {
    URL,
    AbortSignal,
    location,
    DOMParser: MockDOMParser,
    fetch: async (input, init) => {
      fetchCalls.push({ input, init });
      return fetchImpl(input, init);
    },
    window: {
      open() { forbiddenOps.push('window.open'); },
      focus() { forbiddenOps.push('window.focus'); },
    },
    history: {
      pushState() { forbiddenOps.push('history.pushState'); },
      replaceState() { forbiddenOps.push('history.replaceState'); },
    },
  };
  return { sandbox, fetchCalls, domParserCalls, forbiddenOps };
}

test('通过本店 ADS 环境已打开的 Etsy 标签页同源采集（Chromium CDP），不开新标签不导航不前置', async () => {
  const envId = 'env-shop02';
  const cdpOps = [];
  const { sandbox, fetchCalls, domParserCalls, forbiddenOps } = createBrowserSandbox({
    tabUrl: 'https://www.etsy.com/your/orders/sold',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: 'https://www.etsy.com/search?q=personalized+tumbler',
      text: async () => SAMPLE_TUMBLER_HTML,
    }),
  });

  const ads = {
    discoverEnvs: async () => {
      cdpOps.push('discoverEnvs');
      return [
        { envId: 'env-other', kernel: 'chromium', cdpPort: 9001 },
        { envId, kernel: 'chromium', cdpPort: 9222 },
      ];
    },
    cdpPages: async (port) => {
      cdpOps.push(`cdpPages:${port}`);
      assert.equal(port, 9222);
      return [
        { id: 't1', url: 'https://www.dianxiaomi.com/order/index.htm', ws: 'ws://127.0.0.1:9222/devtools/page/t1' },
        { id: 't2', url: 'https://www.etsy.com/your/orders/sold', ws: 'ws://127.0.0.1:9222/devtools/page/t2' },
      ];
    },
    cdpEval: async (ws, expression, timeoutMs, awaitPromise) => {
      cdpOps.push(`cdpEval:${ws}`);
      assert.equal(ws, 'ws://127.0.0.1:9222/devtools/page/t2');
      assert.equal(awaitPromise, true);
      assert.ok(timeoutMs >= 15000);
      assert.doesNotMatch(expression, /window\.open|location\.href\s*=|location\.assign|location\.replace|bringToFront|createTarget|Page\.navigate/);
      return await vm.runInNewContext(expression, sandbox);
    },
  };

  const snap = await fetchPublicEtsySnapshot('personalized tumbler', {
    envId,
    date: '2026-12-09',
    ads,
    rateLimit: fn => fn(),
  });

  assert.equal(snap.query, 'personalized tumbler');
  assert.equal(snap.sourceType, 'search');
  assert.equal(snap.pageTitle, 'Personalized tumbler - Etsy');
  assert.equal(snap.items.length, 1);
  assert.equal(snap.items[0].listingId, '777888999');
  assert.equal(snap.items[0].shopName, 'TumblerStudio');

  // 验证页面内发同源只读 GET 并用 DOMParser 解析，无新开标签或导航
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].input, '/search?q=personalized+tumbler');
  assert.equal(fetchCalls[0].init.method, 'GET');
  assert.equal(fetchCalls[0].init.mode, 'same-origin');
  assert.equal(fetchCalls[0].init.credentials, 'same-origin');
  assert.deepEqual(domParserCalls, [{ mimeType: 'text/html', length: SAMPLE_TUMBLER_HTML.length }]);
  assert.deepEqual(forbiddenOps, []);
  assert.deepEqual(cdpOps, ['discoverEnvs', 'cdpPages:9222', 'cdpEval:ws://127.0.0.1:9222/devtools/page/t2']);
});

test('通过本店 ADS 环境（FlowerBrowser BiDi）已打开的 Etsy 标签页同源采集且不创建新标签', async () => {
  const bidiOps = [];
  const { sandbox, fetchCalls, forbiddenOps } = createBrowserSandbox({
    tabUrl: 'https://www.etsy.com/your/shops/me/dashboard',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: 'https://www.etsy.com/search?q=personalized+tumbler',
      text: async () => SAMPLE_TUMBLER_HTML,
    }),
  });

  const ads = {
    discoverEnvs: async () => [{ envId: 'env-flower', kernel: 'flower', bidiPort: 9555 }],
    withBidi: async (port, fn) => {
      bidiOps.push(`withBidi:${port}`);
      return fn({
        async tabs() {
          bidiOps.push('tabs');
          return [{ id: 'ctx-1', url: 'https://www.etsy.com/your/shops/me/dashboard' }];
        },
        async evaluate(contextId, expression, _sandbox, awaitPromise) {
          bidiOps.push(`evaluate:${contextId}`);
          assert.equal(awaitPromise, true);
          return await vm.runInNewContext(expression, sandbox);
        },
        async createPage() {
          throw new Error('绝不允许创建新标签');
        },
      });
    },
  };

  const snap = await fetchPublicEtsySnapshot('personalized tumbler', {
    envId: 'env-flower',
    date: '2026-12-09',
    ads,
    rateLimit: fn => fn(),
  });

  assert.equal(snap.items.length, 1);
  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(forbiddenOps, []);
  assert.deepEqual(bidiOps, ['withBidi:9555', 'tabs', 'evaluate:ctx-1']);
});

test('FlowerBrowser 每次 BiDi 会话的标签 id 都不同，采集只用当前这次查到的 id', async () => {
  let generation = 0;
  const used = [];
  const ads = {
    discoverEnvs: async () => [{ envId: 'env-flower', kernel: 'flower', bidiPort: 9555 }],
    withBidi: async (_port, fn) => {
      generation += 1;
      const id = `ctx-${generation}`;
      const stale = `ctx-${generation - 1}`;
      return fn({
        async tabs() { return [{ id, url: 'https://www.etsy.com/' }]; },
        async evaluate(contextId) {
          if (contextId === stale || contextId !== id) throw new Error(`no such frame: Browsing Context with id ${contextId} not found`);
          used.push(contextId);
          return JSON.stringify({
            status: 200, ok: true, title: 'Cup - Etsy',
            finalUrl: 'https://www.etsy.com/search?q=cup',
            html: '<html><title>Cup - Etsy</title></html>',
          });
        },
        async createPage() { throw new Error('绝不允许创建新标签'); },
      });
    },
  };
  const first = await fetchPublicEtsySnapshot('cup', { envId: 'env-flower', ads, rateLimit: fn => fn() });
  const second = await fetchPublicEtsySnapshot('cup', { envId: 'env-flower', ads, rateLimit: fn => fn() });
  assert.equal(first.pageTitle, 'Cup - Etsy');
  assert.equal(second.pageTitle, 'Cup - Etsy');
  assert.deepEqual(used, ['ctx-1', 'ctx-2']);
});

test('ADS 环境未打开或无 Etsy 标签时直接提示「请先在 AdsPower 打开本店环境」，绝不回退 Node 直连或新开标签', async () => {
  const origFetch = globalThis.fetch;
  let nodeFetchCalled = false;
  globalThis.fetch = async () => {
    nodeFetchCalled = true;
    throw new Error('不应触发 Node 直连 fetch');
  };

  try {
    // 1) 缺少 envId
    await assert.rejects(
      () => fetchPublicEtsySnapshot('personalized tumbler', {
        ads: { discoverEnvs: async () => [] },
        rateLimit: fn => fn(),
      }),
      err => err.code === 'ADS_ENV_UNAVAILABLE' && err.message === ADS_ENV_MISSING_MESSAGE,
    );

    // 2) 本店 ADS 环境未打开（只有别的店铺）
    let cdpPagesCalled = false;
    await assert.rejects(
      () => fetchPublicEtsySnapshot('personalized tumbler', {
        envId: 'env-shop02',
        ads: {
          discoverEnvs: async () => [{ envId: 'env-other', kernel: 'chromium', cdpPort: 9111 }],
          cdpPages: async () => { cdpPagesCalled = true; return []; },
        },
        rateLimit: fn => fn(),
      }),
      err => err.code === 'ADS_ENV_UNAVAILABLE' && err.message === '请先在 AdsPower 打开本店环境',
    );
    assert.equal(cdpPagesCalled, false);

    // 3) 本店 ADS 环境已打开，但没有 etsy.com 标签
    let evalCalled = false;
    await assert.rejects(
      () => fetchPublicEtsySnapshot('personalized tumbler', {
        envId: 'env-shop02',
        ads: {
          discoverEnvs: async () => [{ envId: 'env-shop02', kernel: 'chromium', cdpPort: 9222 }],
          cdpPages: async () => [
            { id: 't1', url: 'https://www.dianxiaomi.com/order/index.htm', ws: 'ws://127.0.0.1:9222/devtools/page/t1' },
            { id: 't2', url: 'https://community.etsy.com/t5/forums', ws: 'ws://127.0.0.1:9222/devtools/page/t2' },
          ],
          cdpEval: async () => { evalCalled = true; return '{}'; },
        },
        rateLimit: fn => fn(),
      }),
      err => err.code === 'ADS_ENV_UNAVAILABLE' && err.message === '请先在 AdsPower 打开本店环境',
    );
    assert.equal(evalCalled, false);
    assert.equal(nodeFetchCalled, false);
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.equal(selectEtsyTab([{ url: 'https://community.etsy.com/' }]), null);
  assert.equal(selectEtsyTab([{ url: 'https://www.etsy.com/your/orders/sold' }])?.url, 'https://www.etsy.com/your/orders/sold');
});

test('通过 ADS 标签页采集遇到 DataDome 验证码或 429 时立即停止，不重试且提示在 AdsPower 浏览器完成验证', async () => {
  let evalCount = 0;
  const { sandbox } = createBrowserSandbox({
    tabUrl: 'https://www.etsy.com/your/orders/sold',
    fetchImpl: async () => ({
      ok: false,
      status: 403,
      url: 'https://www.etsy.com/search?q=personalized+tumbler',
      text: async () => '<html><head><title>etsy.com</title></head><body><script src="https://geo.captcha-delivery.com/c.js"></script></body></html>',
    }),
  });

  const ads = {
    discoverEnvs: async () => [{ envId: 'env-shop02', kernel: 'chromium', cdpPort: 9222 }],
    cdpPages: async () => [{ id: 't2', url: 'https://www.etsy.com/your/orders/sold', ws: 'ws://127.0.0.1:9222/devtools/page/t2' }],
    cdpEval: async (_ws, expression) => {
      evalCount += 1;
      return await vm.runInNewContext(expression, sandbox);
    },
  };

  await assert.rejects(
    () => fetchPublicEtsySnapshot('personalized tumbler', {
      envId: 'env-shop02',
      ads,
      rateLimit: fn => fn(),
    }),
    err => err.code === 'ETSY_CAPTCHA'
      && err.captcha === true
      && err.message.includes('请在该店铺的 AdsPower 浏览器里完成验证后再试'),
  );
  assert.equal(evalCount, 1);
});

test('createRateLimiter 强制限频间隔并遵守 AbortSignal', async () => {
  let clock = 1000;
  const waits = [];
  const limit = createRateLimiter({
    minIntervalMs: 2500,
    now: () => clock,
    sleep: async (ms, signal) => {
      signal?.throwIfAborted();
      waits.push(ms);
      clock += ms;
    },
  });

  await limit(async () => 'first');
  clock += 500; // 只过了 500ms，应再等 2000ms
  await limit(async () => 'second');
  assert.deepEqual(waits, [2000]);

  const ac = new AbortController();
  ac.abort(new Error('user-stop'));
  await assert.rejects(() => limit(async () => 'third', ac.signal));
});

test('parseEtsyPublicHtml 合并 JSON-LD 与卡片 DOM 信号', () => {
  const html = `
    <html>
      <head>
        <title>Personalized cutting board - Etsy</title>
        <script type="application/ld+json">
          {
            "@type": "ItemList",
            "itemListElement": [
              {
                "position": 1,
                "item": {
                  "@type": "Product",
                  "name": "Personalized Walnut Cutting Board Engraved Gift",
                  "url": "https://www.etsy.com/listing/111222333/walnut-board",
                  "brand": { "name": "OakHouse" },
                  "offers": { "price": "42.50", "priceCurrency": "USD" },
                  "aggregateRating": { "reviewCount": 318, "ratingValue": 4.9 }
                }
              }
            ]
          }
        </script>
      </head>
      <body>
        <ol>
          <li data-listing-id="111222333">
            <a href="/listing/111222333/walnut-board">
              <h3>Personalized Walnut Cutting Board Engraved Gift</h3>
            </a>
            <span>Bestseller</span>
            <span>20+ people have this in their carts</span>
            <span>9 bought in the past 24 hours</span>
            <span>$42.50</span>
            <img src="https://i.etsystatic.com/demo/1.jpg" />
          </li>
          <li data-listing-id="444555666">
            <a href="/listing/444555666/charcuterie-board">
              <h3>Custom Charcuterie Board Bamboo Cheese Set</h3>
            </a>
            <span>Popular now</span>
            <span>In 18 carts</span>
            <span>$34.00 (88)</span>
            <span>by BambooLab</span>
          </li>
        </ol>
      </body>
    </html>
  `;

  const parsed = parseEtsyPublicHtml(html, { url: 'https://www.etsy.com/search?q=cutting+board' });
  assert.equal(parsed.items.length, 2);

  const first = parsed.items[0];
  assert.equal(first.listingId, '111222333');
  assert.equal(first.shopName, 'OakHouse');
  assert.equal(first.price, 42.5);
  assert.equal(first.reviews, 318);
  assert.equal(first.inCarts, 20);
  assert.equal(first.recentSales, 9);
  assert.ok(first.badges.includes('Bestseller'));
  assert.equal(first.image, 'https://i.etsystatic.com/demo/1.jpg');

  const second = parsed.items[1];
  assert.equal(second.listingId, '444555666');
  assert.equal(second.shopName, 'BambooLab');
  assert.equal(second.reviews, 88);
  assert.equal(second.inCarts, 18);
  assert.ok(second.badges.includes('Popular now'));
});

test('多日快照持久化支持同日更新、跨日累计与损坏文件备份', t => {
  const dir = tempDir(t);
  recordSnapshot(dir, 'shop-a', {
    date: '2026-12-07',
    query: 'cutting board',
    items: [{ listingId: '1001', title: 'Walnut Cutting Board', reviews: 100, rank: 10 }],
  });
  recordSnapshot(dir, 'shop-a', {
    date: '2026-12-07',
    query: 'cutting board',
    items: [{ listingId: '1001', title: 'Walnut Cutting Board', reviews: 102, rank: 9 }],
  });
  recordSnapshot(dir, 'shop-a', {
    date: '2026-12-09',
    query: 'cutting board',
    items: [{ listingId: '1001', title: 'Walnut Cutting Board', reviews: 112, rank: 4 }],
  });

  const listed = listSnapshots(dir, 'shop-a', { query: 'cutting board' });
  assert.equal(listed.snapshots.length, 2);
  assert.equal(listed.snapshots[0].items[0].reviews, 102);
  assert.equal(listed.snapshots[1].items[0].reviews, 112);

  // 破坏快照 JSON 后应先备份再返回空快照与提醒
  const storeFile = snapshotStorePath(dir, 'shop-a');
  fs.writeFileSync(storeFile, '{corrupt json', 'utf8');
  const recovered = readSnapshotStore(dir, 'shop-a');
  assert.equal(recovered.snapshots.length, 0);
  assert.match(recovered.warning, /损坏/);
  const files = fs.readdirSync(path.dirname(storeFile));
  assert.ok(files.some(f => f.includes('.corrupt-')));
});

test('analyzeTrends 对多日快照准确区分 潜力 / 稳定 / 乏力', () => {
  const snapshots = [
    {
      date: '2026-12-05',
      query: 'cutting board',
      items: [
        // 潜力：排名飙升 + 日均新增评论高 + 加购增加 + 新获 Popular now
        { listingId: 'P1', title: 'Engraved Walnut Cutting Board', reviews: 45, rank: 14, inCarts: 8, recentSales: 3, badges: [] },
        // 稳定：排名与评论温和稳定
        { listingId: 'S1', title: 'Classic Maple Cutting Board', reviews: 210, rank: 5, inCarts: 12, recentSales: 4, badges: ['Bestseller'] },
        // 乏力：排名大跌 + 失去 Bestseller + 后段失速
        { listingId: 'F1', title: 'Old Bamboo Cutting Board', reviews: 500, rank: 3, inCarts: 18, recentSales: 7, badges: ['Bestseller'] },
      ],
    },
    {
      date: '2026-12-07',
      query: 'cutting board',
      items: [
        { listingId: 'P1', title: 'Engraved Walnut Cutting Board', reviews: 52, rank: 9, inCarts: 14, recentSales: 6, badges: ['Popular now'] },
        { listingId: 'S1', title: 'Classic Maple Cutting Board', reviews: 212, rank: 5, inCarts: 12, recentSales: 4, badges: ['Bestseller'] },
        { listingId: 'F1', title: 'Old Bamboo Cutting Board', reviews: 504, rank: 8, inCarts: 11, recentSales: 3, badges: [] },
      ],
    },
    {
      date: '2026-12-09',
      query: 'cutting board',
      items: [
        { listingId: 'P1', title: 'Engraved Walnut Cutting Board', reviews: 65, rank: 3, inCarts: 20, recentSales: 10, badges: ['Popular now'] },
        { listingId: 'S1', title: 'Classic Maple Cutting Board', reviews: 214, rank: 6, inCarts: 13, recentSales: 4, badges: ['Bestseller'] },
        { listingId: 'F1', title: 'Old Bamboo Cutting Board', reviews: 504, rank: 14, inCarts: 5, recentSales: 1, badges: [] },
      ],
    },
  ];

  const report = analyzeTrends(snapshots);
  assert.equal(report.summary.daysCovered, 3);
  assert.equal(report.summary.singleDayOnly, false);
  assert.equal(report.summary.potential, 1);
  assert.equal(report.summary.stable, 1);
  assert.equal(report.summary.fading, 1);

  const byId = new Map(report.items.map(i => [i.listingId, i]));
  const p1 = byId.get('P1');
  assert.equal(p1.trend, 'potential');
  assert.equal(p1.trendLabel, '潜力');
  assert.equal(p1.metrics.rankDelta, 11);
  assert.equal(p1.metrics.reviewDelta, 20);
  assert.equal(p1.history.length, 3);

  const s1 = byId.get('S1');
  assert.equal(s1.trend, 'stable');
  assert.equal(s1.trendLabel, '稳定');

  const f1 = byId.get('F1');
  assert.equal(f1.trend, 'fading');
  assert.equal(f1.trendLabel, '乏力');
  assert.equal(f1.metrics.rankDelta, -11);
  assert.ok(f1.reasons.some(r => /下滑|失速|失去标签/.test(r)));
});

test('analyzeTrends 单日快照给出 single-day 基线与提示', () => {
  const report = analyzeTrends([
    {
      date: '2026-12-09',
      query: 'tire cover',
      items: [
        { listingId: 'T1', title: 'Custom Spare Tire Cover', reviews: 40, rank: 2, inCarts: 20, recentSales: 6, badges: ['Popular now'] },
      ],
    },
  ]);
  assert.equal(report.summary.singleDayOnly, true);
  assert.equal(report.items[0].confidence, 'single-day');
  assert.ok(report.warnings.some(w => /单日基线/.test(w)));
});
