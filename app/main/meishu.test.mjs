import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore, sessionBinding } from './store.mjs';
import { rolePanelMethods } from './shop-roles.mjs';
import { clearProductSheetCache, setProductSheetPath } from '../sku/product-sheet.mjs';
import { writeCache } from '../shops/cache.mjs';
import {
  analyzeShopTrends,
  buildMeishuOverview,
  calcDiscountListPrice,
  calculateDesignRowPricing,
  captureShopTrendSnapshot,
  ceilTo1Decimal,
  configureMeishu,
  deleteDesignPlan,
  extractProductCosts,
  formatDesignMarkdown,
  formatDesignTableMarkdown,
  generateDesignPlanMockup,
  listDesignPlans,
  loadDesignThemes,
  loadOwnCatalog,
  normalizePlanSheetRows,
  prepareDesignPlanMockup,
  readDesignMockupImage,
  resetMeishuConfig,
  saveDesignPlan,
  tools,
  updateDesignPlanStatus,
} from './meishu.mjs';
import { AI_IMAGE_CHANNEL, createAiImageIo } from '../../lib/meishu-ai-image.mjs';
import { safeShopKey } from '../../lib/etsy-trends.mjs';

function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    locals.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function xmlEscape(v) {
  return String(v).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function writeProductSheetXlsx(filePath, rows) {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const rowXml = rows.map((cols, idx) => {
    const r = idx + 1;
    const cells = cols.map((val, c) => {
      if (val === '' || val == null) return '';
      return `<c r="${letters[c]}${r}" t="inlineStr"><is><t>${xmlEscape(val)}</t></is></c>`;
    }).join('');
    return `<row r="${r}">${cells}</row>`;
  }).join('');

  const zip = buildZip({
    'xl/workbook.xml': '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="产品表" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst></sst>',
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rowXml}</sheetData></worksheet>`,
  });
  fs.writeFileSync(filePath, zip);
}

function setupEnv(t, { withSheet = true, withShopCache = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-test-'));
  const dataDir = path.join(root, 'meishu');
  const workspaceDir = path.join(root, 'workspace');
  const cacheDir = path.join(root, 'shop-cache');
  const storeDir = path.join(root, 'store');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const sheetPath = path.join(root, 'product-sheet.xlsx');
  if (withSheet) {
    writeProductSheetXlsx(sheetPath, [
      ['序号', '销售产品名', '材质', '仓库SKU', '尺寸'],
      ['1', '实木砧板\nCutting Board', '榉木/胡桃木', 'CT-J-12(cuttingboard-榉木-12inch)', '12inch'],
      ['2', 'BBQ 烧烤铲套装 / BBQ Grill Set', '不锈钢+木柄', 'TKGSBBQ3(烧烤三件套)', '3pcs'],
      ['3', '备胎罩 / Spare Tire Cover', 'PVC皮革', 'MX-STC550(厂家-Spare Tire Cover)', '15-17inch'],
      ['4', '无库存占位品', '测试', '', ''],
    ]);
  }

  const shop = { envId: 'env-kitchen-01', name: 'DemoKitchen', displayName: 'SHOP01-Demo' };
  if (withShopCache) {
    writeCache({
      shops: {
        'etsy:DemoKitchen': {
          key: 'etsy:DemoKitchen',
          shopName: 'DemoKitchen',
          displayName: 'SHOP01-Demo',
          folder: 'SHOP01-Demo',
          envId: shop.envId,
          orders: [
            {
              orderId: '4001001',
              items: [{ sku: 'CT-J-12-A', title: 'Engraved Cutting Board Wedding Gift', quantity: 2 }],
            },
          ],
        },
      },
    }, { dir: cacheDir });
  }

  const prevSheetEnv = process.env.ORDER_PRODUCT_SHEET_PATH;
  process.env.ORDER_PRODUCT_SHEET_PATH = withSheet ? sheetPath : path.join(root, 'missing.xlsx');

  configureMeishu({
    dataDir,
    workspaceDir,
    cacheDir,
    productSheetPath: withSheet ? sheetPath : undefined,
    rateLimit: fn => fn(),
    now: () => new Date('2026-12-09T10:00:00.000Z'),
  });

  t.after(() => {
    resetMeishuConfig();
    setProductSheetPath(null);
    clearProductSheetCache();
    if (prevSheetEnv === undefined) delete process.env.ORDER_PRODUCT_SHEET_PATH;
    else process.env.ORDER_PRODUCT_SHEET_PATH = prevSheetEnv;
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { root, dataDir, workspaceDir, cacheDir, storeDir, sheetPath, shop };
}

test('loadOwnCatalog 读取产品表仓库货物并关联本店在售记录，忽略无仓库 SKU 行', async t => {
  const { shop } = setupEnv(t);
  const catalog = await loadOwnCatalog({ shop });
  assert.equal(catalog.totalProducts, 3);
  assert.equal(catalog.warehouseCount, 3);
  assert.equal(catalog.shopMatchedCount, 1);

  const board = catalog.items.find(i => i.primaryCode === 'CT-J-12');
  assert.ok(board);
  assert.equal(board.inShop, true);
  assert.equal(board.shopOrderCount, 2);
  assert.equal(board.specs['材质'], '榉木/胡桃木');
});

test('多日快照趋势分析区分潜力/稳定/乏力，且严格只推荐自家已有货物', async t => {
  const { shop } = setupEnv(t);

  // 第 1 天快照（含 3 个自家已有类目竞品 + 2 个仓库没有的外部品类竞品）
  await captureShopTrendSnapshot({
    shop,
    query: 'personalized gift',
    date: '2026-12-05',
    observedItems: [
      { listingId: '101', title: 'Personalized Walnut Cutting Board Anniversary Gift', reviews: 40, rank: 15, inCarts: 8, recentSales: 2, badges: [] },
      { listingId: '102', title: 'Custom BBQ Grill Set Wooden Handle Father Gift', reviews: 180, rank: 6, inCarts: 11, recentSales: 3, badges: ['Bestseller'] },
      { listingId: '103', title: 'Spare Tire Cover Classic Mountain Design', reviews: 420, rank: 3, inCarts: 16, recentSales: 6, badges: ['Bestseller'] },
      { listingId: '201', title: 'Personalized Ceramic Coffee Mug Handmade Gift', reviews: 60, rank: 10, inCarts: 20, recentSales: 12, badges: ['Popular now'] },
      { listingId: '202', title: 'Custom Silver Name Necklace Jewelry Gift', reviews: 95, rank: 8, inCarts: 19, recentSales: 9, badges: ['Popular now'] },
    ],
  });

  // 第 3 天快照
  await captureShopTrendSnapshot({
    shop,
    query: 'personalized gift',
    date: '2026-12-07',
    observedItems: [
      { listingId: '101', title: 'Personalized Walnut Cutting Board Anniversary Gift', reviews: 48, rank: 9, inCarts: 15, recentSales: 6, badges: ['Popular now'] },
      { listingId: '102', title: 'Custom BBQ Grill Set Wooden Handle Father Gift', reviews: 182, rank: 6, inCarts: 11, recentSales: 3, badges: ['Bestseller'] },
      { listingId: '103', title: 'Spare Tire Cover Classic Mountain Design', reviews: 424, rank: 8, inCarts: 9, recentSales: 2, badges: [] },
      { listingId: '201', title: 'Personalized Ceramic Coffee Mug Handmade Gift', reviews: 80, rank: 4, inCarts: 25, recentSales: 15, badges: ['Popular now'] },
      { listingId: '202', title: 'Custom Silver Name Necklace Jewelry Gift', reviews: 120, rank: 3, inCarts: 25, recentSales: 14, badges: ['Popular now'] },
    ],
  });

  // 第 5 天快照
  await captureShopTrendSnapshot({
    shop,
    query: 'personalized gift',
    date: '2026-12-09',
    observedItems: [
      { listingId: '101', title: 'Personalized Walnut Cutting Board Anniversary Gift', reviews: 60, rank: 3, inCarts: 22, recentSales: 11, badges: ['Popular now'] },
      { listingId: '102', title: 'Custom BBQ Grill Set Wooden Handle Father Gift', reviews: 184, rank: 7, inCarts: 12, recentSales: 3, badges: ['Bestseller'] },
      { listingId: '103', title: 'Spare Tire Cover Classic Mountain Design', reviews: 424, rank: 14, inCarts: 4, recentSales: 1, badges: [] },
      { listingId: '201', title: 'Personalized Ceramic Coffee Mug Handmade Gift', reviews: 105, rank: 1, inCarts: 30, recentSales: 20, badges: ['Bestseller', 'Popular now'] },
      { listingId: '202', title: 'Custom Silver Name Necklace Jewelry Gift', reviews: 155, rank: 2, inCarts: 28, recentSales: 18, badges: ['Bestseller'] },
    ],
  });

  const report = await analyzeShopTrends({ shop });
  assert.equal(report.summary.daysCovered, 3);
  assert.equal(report.summary.totalObserved, 5);
  // 只推荐自家产品表中有的 3 个方向，陶瓷杯和银项链尽管爆火也必须被排除！
  assert.equal(report.summary.matchedOwnCount, 3);
  assert.equal(report.summary.excludedUnownedCount, 2);
  assert.equal(report.recommendations.length, 3);
  assert.equal(report.excludedUnowned.length, 2);

  assert.deepEqual(
    report.recommendations.map(r => [r.listingId, r.trend, r.trendLabel, r.ownProducts[0].primaryCode]),
    [
      ['101', 'potential', '潜力', 'CT-J-12'],
      ['102', 'stable', '稳定', 'TKGSBBQ3'],
      ['103', 'fading', '乏力', 'MX-STC550'],
    ],
  );
  assert.ok(report.excludedUnowned.every(e => e.ownedMatch === false && e.recommendable === false && /暂无对应已有货物/.test(e.excludeReason)));
  assert.deepEqual(report.excludedUnowned.map(e => e.listingId).sort(), ['201', '202']);
});

test('新品设计方案保存校验自家货物、生成工作区 Markdown，并支持状态流转与删除', async t => {
  const { shop, workspaceDir } = setupEnv(t);

  // 非自家货物必须拒绝保存
  await assert.rejects(
    () => saveDesignPlan({
      shop,
      input: {
        title: '手工陶瓷杯新品',
        warehouseSku: 'MUG-999',
        productName: 'Ceramic Mug',
        positioning: '日常咖啡礼赠',
      },
    }),
    /只能基于自家产品\/仓库已有货物/,
  );

  // 自家仓库已有货物（CT-J-12）保存成功并写出工作区设计表 Markdown（无长段废话）
  const events = [];
  const { plan, filePath } = await saveDesignPlan({
    shop,
    event: e => events.push(e),
    input: {
      title: '森系花环定制榉木砧板（乔迁/婚礼款）',
      theme: 'Housewarming',
      warehouseSku: 'CT-J-12',
      scenario: 'Housewarming 乔迁新居｜榉木砧板单件',
      costPlain: 7.35,
      costCustom: 11.2,
      doubleSidedCost: 13.5,
      variantDesign: '自定义文字＋祝福文字模板',
      textTemplates: ['New Home', 'Home Sweet Home'],
      bgPrompts: ['房屋剪影', '爱心', '餐具'],
      tags: ['cutting board', 'wedding gift', 'engraved board', 'housewarming'],
    },
  });

  assert.equal(plan.ownProduct.primaryCode, 'CT-J-12');
  assert.equal(plan.theme, 'Housewarming 乔迁新居');
  assert.equal(plan.status, 'draft');
  assert.match(plan.workspaceRelPath, /^SHOP01-Demo\/新品设计\/2026-12-09-.*\.md$/);
  assert.equal(fs.existsSync(filePath), true);
  assert.ok(filePath.startsWith(fs.realpathSync.native(workspaceDir)));
  assert.equal(events[0]?.type, 'workspace-changed');

  const md = fs.readFileSync(filePath, 'utf8');
  assert.match(md, /森系花环定制榉木砧板/);
  assert.match(md, /CT-J-12/);
  assert.match(md, /\| 主题 \| 细分场景 \| 成本价格\(不定制\/定制\) \| 70%off标价\(不定制\/定制\) \| 75%off标价\(不定制\/定制\) \| 双面雕刻 \| 变体设计 \| 文字模板 \| 背景提示词 \| TAG \|/);
  assert.match(md, /7\.35 \/ 11\.2/);
  assert.match(md, /24\.5 \/ 37\.4/);
  assert.match(md, /13\.5\/45/);
  assert.match(md, /cutting board \/ wedding gift \/ engraved board \/ housewarming/);
  assert.doesNotMatch(md, /## 1\. 定位与目标场景|## 3\. 原创差异化要点|## 5\. 工艺与打样备注/);

  // 更新状态为已采纳，Markdown 同步更新
  const updated = updateDesignPlanStatus({ shop, designId: plan.id, status: 'approved' });
  assert.equal(updated.status, 'approved');
  assert.equal(updated.statusLabel, '已采纳');
  assert.match(fs.readFileSync(filePath, 'utf8'), /已采纳/);

  assert.equal(listDesignPlans({ shop, status: 'approved' }).designs.length, 1);

  // 删除方案同时清理工作区文件
  const del = deleteDesignPlan({ shop, designId: plan.id });
  assert.equal(del.ok, true);
  assert.equal(listDesignPlans({ shop }).total, 0);
  assert.equal(fs.existsSync(filePath), false);
});

test('近七天销量只取当前店铺，剔除自家商品，重复采集不增加观测天数，失败保留上次数据', async t => {
  const { shop, storeDir } = setupEnv(t);
  const store = openStore(storeDir);
  const session = store.createSession({ shop, shopRole: 'meishu' });
  const api = rolePanelMethods(store, () => {});
  const query = 'cutting board';
  const title = 'Personalized Walnut Cutting Board';
  await captureShopTrendSnapshot({ shop, query, date: '2026-12-02', observedItems: [{ listingId:'10', title }] });
  for (const id of ['100','101']) await captureShopTrendSnapshot({ shop, query, date:'2026-12-09',
    observedItems: [{listingId:id, title}, {listingId:'102', title, shopName:'DEMOKITCHEN'}, {listingId:'103', title}] });
  configureMeishu({ salesReader: async (cfg, name) => {
    assert.equal(name, shop.name.toLowerCase());
    assert.equal(cfg.envId, shop.envId);
    return {asOf:'2026-12-09T10:00:00Z', days:Array.from({length:7},(_,i)=>({date:'2026-12-0'+(i+3)})),
      units:5, orders:3, products:[{key:'CT-J-12-A',title,units:5,orders:3}],listings:[{key:'103',units:5,orders:3}]};
  }});
  const {trends} = await api.rolePanel(session.id,'syncSales',{shop:{envId:'wrong'}});
  assert.deepEqual(trends.recommendations.map(i=>i.listingId),['101']);
  assert.equal(trends.summary.daysCovered,1);
  assert.equal(trends.latestQuery,query);
  assert.equal(trends.sales.units,5);
  assert.match(trends.nextSteps.join(''), /单日观测/);
  assert.equal((await analyzeShopTrends({shop:{...shop,name:'AnotherShop'}})).sales,null);
  configureMeishu({ salesReader:async()=>{throw Error('未读全');} });
  await assert.rejects(api.rolePanel(session.id,'syncSales',{}),/未读全/);
  assert.equal((await api.rolePanel(session.id,'overview',{})).trends.sales.units,5);
  configureMeishu({now:()=>new Date('2026-12-10T10:00:00Z')});
  const old = await analyzeShopTrends({shop});
  assert.equal(old.sales.stale,true);
  assert.deepEqual(old.nextSteps,[]);
});

test('工具调用与面板 IPC 贯通：含验证码停止与未读清零', async t => {
  const { shop, storeDir } = setupEnv(t);
  const store = openStore(storeDir);
  const session = store.createSession({ shop, shopRole: 'meishu' });
  const pushed = [];
  const api = rolePanelMethods(store, (...args) => pushed.push(args));

  // 1) 模拟 ADS 环境未打开：面板 IPC 直接报错提示「请先在 AdsPower 打开本店环境」，工具返回结构化停止结果
  configureMeishu({
    ads: {
      discoverEnvs: async () => [],
      cdpPages: async () => { throw new Error('未找到环境时不应读标签'); },
      cdpEval: async () => { throw new Error('未找到环境时不应执行脚本'); },
    },
  });
  await assert.rejects(
    () => api.rolePanel(session.id, 'capture', { query: 'cutting board' }),
    /请先在 AdsPower 打开本店环境/,
  );
  const capTool = tools.find(tool => tool.name === 'meishu_capture_trend_snapshot');
  const missingEnvRes = await capTool.run({ sessionId: session.id, shop, args: { query: 'cutting board' } });
  assert.equal(missingEnvRes.data.ok, false);
  assert.equal(missingEnvRes.data.adsEnvUnavailable, true);
  assert.equal(missingEnvRes.data.message, '请先在 AdsPower 打开本店环境');

  // 2) 模拟通过本店 ADS 标签页采集遇到 DataDome 验证码：立即停止不重试，提示在 AdsPower 浏览器完成验证
  let evalCalls = 0;
  configureMeishu({
    ads: {
      discoverEnvs: async () => [{ envId: shop.envId, kernel: 'chromium', cdpPort: 9333 }],
      cdpPages: async () => [{ id: 'etsy1', url: 'https://www.etsy.com/your/orders/sold', ws: 'ws://127.0.0.1:9333/devtools/page/etsy1' }],
      cdpEval: async () => {
        evalCalls += 1;
        return JSON.stringify({
          ok: false,
          status: 403,
          finalUrl: 'https://www.etsy.com/search?q=cutting+board',
          title: 'etsy.com',
          html: '<html><body>Please verify you are a human - datadome</body></html>',
        });
      },
    },
  });
  const capRes = await capTool.run({ sessionId: session.id, shop, args: { query: 'cutting board' } });
  assert.equal(capRes.data.ok, false);
  assert.equal(capRes.data.captcha, true);
  assert.match(capRes.data.message, /请在该店铺的 AdsPower 浏览器里完成验证后再试/);
  assert.equal(evalCalls, 1);

  // 3) 模拟通过本店 ADS 标签页正常采集成功并关联自家货物
  configureMeishu({
    ads: {
      discoverEnvs: async () => [{ envId: shop.envId, kernel: 'chromium', cdpPort: 9333 }],
      cdpPages: async () => [{ id: 'etsy1', url: 'https://www.etsy.com/your/orders/sold', ws: 'ws://127.0.0.1:9333/devtools/page/etsy1' }],
      cdpEval: async () => JSON.stringify({
        ok: true,
        status: 200,
        finalUrl: 'https://www.etsy.com/search?q=cutting+board',
        title: 'Cutting board - Etsy',
        html: `<html><head><title>Cutting board - Etsy</title></head><body><ol><li data-listing-id="555111222"><a href="/listing/555111222/walnut-cutting-board"><h3>Personalized Walnut Cutting Board Gift</h3></a><span>Popular now</span><span>$38.00 (95)</span></li></ol></body></html>`,
      }),
    },
  });
  const panelCap = await api.rolePanel(session.id, 'capture', { query: 'cutting board' });
  assert.equal(panelCap.ok, true);
  assert.equal(panelCap.captcha, false);
  assert.equal(panelCap.snapshot.items.length, 1);
  assert.equal(panelCap.overview.trends.recommendations.length, 1);
  assert.equal(panelCap.overview.trends.recommendations[0].ownProducts[0].primaryCode, 'CT-J-12');

  // 4) 通过模型工具保存方案会推送未读数 1，面板 overview 打开后清零
  const saveTool = tools.find(tool => tool.name === 'meishu_save_design_plan');
  const saved = await saveTool.run({
    sessionId: session.id,
    shop,
    args: {
      title: '露营主题备胎罩新品',
      warehouseSku: 'MX-STC550',
      positioning: '户外房车与越野车主的定制复古徽章款',
    },
  });
  assert.equal(saved.summary.ok, true);
  assert.equal(sessionBinding(session).unread, 1);

  const overview = await api.rolePanel(session.id, 'overview', {});
  assert.equal(overview.designs.length, 1);
  assert.equal(overview.catalog.totalProducts, 3);
  assert.equal(sessionBinding(session).unread, 0);
  assert.ok(pushed.some(([, evt]) => evt.type === 'shop-role-update' && evt.data?.kind === 'design-saved'));
});

test('无产品表且无店铺缓存时只给空推荐与明确提示，绝不推荐非自家货物', async t => {
  const { shop } = setupEnv(t, { withSheet: false, withShopCache: false });
  await captureShopTrendSnapshot({
    shop,
    query: 'cutting board',
    date: '2026-12-09',
    observedItems: [
      { listingId: '999', title: 'Popular Cutting Board', reviews: 80, rank: 1, inCarts: 25, badges: ['Popular now'] },
    ],
  });
  const overview = await buildMeishuOverview({ shop });
  assert.equal(overview.catalog.source, 'none');
  assert.equal(overview.trends.recommendations.length, 0);
  assert.equal(overview.trends.excludedUnowned.length, 1);
  assert.ok(overview.catalog.warnings.some(w => /导入产品表/.test(w)));
});

const SAMPLE_JPG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
const SAMPLE_PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
const SAMPLE_JPG_DATA_URL = `data:image/jpeg;base64,${SAMPLE_JPG_BYTES.toString('base64')}`;
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BYTES.toString('base64')}`;

test('AI 效果图：无可用通道提示、缺参考图提示、确认前门禁、面板 IPC 与模型工具全流程（含多版本保留与缩略图读取）', async t => {
  const { shop, storeDir, workspaceDir } = setupEnv(t);
  const store = openStore(storeDir);
  const pushed = [];
  const api = rolePanelMethods(store, (sessionId, evt) => pushed.push([sessionId, evt]));
  const session = store.createSession({ shop, shopRole: 'meishu' });

  const { plan: bbqPlan, filePath: bbqMdPath } = await saveDesignPlan({
    shop,
    input: {
      title: '父亲节露营烤肉三件套',
      warehouseSku: 'TKGSBBQ3',
      positioning: '户外露营父亲节送礼套装',
      visualSpec: {
        typography: '粗体全大写无衬线',
        motif: '火焰与烧烤钳图标',
        personalization: '木柄刻姓氏，示例名 MILLER',
      },
    },
  });
  const { plan: noRefPlan } = await saveDesignPlan({
    shop,
    input: {
      title: '越野复古备胎罩',
      warehouseSku: 'MX-STC550',
      positioning: '硬派越野后挂备胎装饰',
    },
  });

  const prepareTool = tools.find(tool => tool.name === 'meishu_prepare_mockup');
  const generateTool = tools.find(tool => tool.name === 'meishu_generate_mockup');
  assert.ok(prepareTool && generateTool);

  // 1) 无可用 AI 生图通道：明确提示用户，绝不假装成功
  let genCalls = 0;
  configureMeishu({
    aiImageIo: createAiImageIo({
      checkChannel: async () => ({
        available: false,
        channel: AI_IMAGE_CHANNEL,
        reason: '未在本机 PATH 中找到 codex CLI，请先安装并登录。',
      }),
      generateSlotImage: async () => {
        genCalls += 1;
        throw new Error('不应调用 generateSlotImage');
      },
    }),
  });

  const panelUnavailable = await api.rolePanel(session.id, 'prepareMockup', { designId: bbqPlan.id });
  assert.equal(panelUnavailable.ok, false);
  assert.equal(panelUnavailable.code, 'AI_CHANNEL_UNAVAILABLE');
  assert.equal(panelUnavailable.channelUnavailable, true);
  assert.match(panelUnavailable.message, /codex CLI/);

  const toolUnavailable = await prepareTool.run({ sessionId: session.id, shop, args: { designId: bbqPlan.id } });
  assert.equal(toolUnavailable.summary.ok, false);
  assert.equal(toolUnavailable.summary.channelUnavailable, true);
  assert.equal(genCalls, 0);

  // 2) 生图通道可用：缺参考图返回 NO_REFERENCE_IMAGE；未确认（confirm: false）直接拦截
  let versionCounter = 0;
  configureMeishu({
    aiImageIo: createAiImageIo({
      checkChannel: async () => ({
        available: true,
        channel: AI_IMAGE_CHANNEL,
        channelLabel: 'Codex CLI（image_generation）',
        version: 'codex-cli 0.172.0',
        imageGenerationEnabled: true,
      }),
      fetchShopListings: async () => ({
        listings: [
          { listingId: '4616299320', title: 'Personalized BBQ Tool Set, Custom Engraved Wooden Grill Utensils' },
        ],
        sourceChannel: 'ads',
        adsAvailable: true,
        edgeAvailable: false,
        adsNotice: null,
      }),
      fetchListingGallery: async ({ listingId }) => {
        if (listingId !== '4616299320') return null;
        return {
          listingId: '4616299320',
          title: 'Personalized BBQ Tool Set',
          url: 'https://www.etsy.com/listing/4616299320',
          sourceChannel: 'ads',
          images: [
            { position: 1, alt: 'BBQ grill tools set isolated on clean white studio backdrop' },
            { position: 9, alt: 'Three stainless steel BBQ grill tools with wooden handles on wood table' },
            { position: 10, alt: 'Close-up of wooden handle grill spatula and tongs' },
          ],
          assets: [
            [1, '/67259060/r/il/000/100/il_fullxfull.100_0.jpg'],
            [9, '/67259060/r/il/aaa/111/il_fullxfull.111_a.jpg'],
            [10, '/67259060/r/il/bbb/222/il_fullxfull.222_b.jpg'],
          ],
        };
      },
      fetchImageDataUrl: async (url) => {
        if (String(url).includes('etsystatic.com')) return SAMPLE_JPG_DATA_URL;
        return null;
      },
      generateSlotImage: async () => {
        genCalls += 1;
        const isFirstRun = versionCounter === 0;
        const buf = isFirstRun ? SAMPLE_JPG_BYTES : SAMPLE_PNG_BYTES;
        return {
          buffer: buf,
          mimeType: isFirstRun ? 'image/jpeg' : 'image/png',
          ext: isFirstRun ? '.jpg' : '.png',
          bytes: buf.length,
        };
      },
      checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
    }),
  });

  const noRefRes = await api.rolePanel(session.id, 'prepareMockup', { designId: noRefPlan.id });
  assert.equal(noRefRes.ok, false);
  assert.equal(noRefRes.code, 'NO_REFERENCE_IMAGE');
  assert.equal(noRefRes.noReferenceImage, true);
  assert.match(noRefRes.message, /MX-STC550/);

  const unconfirmedPanel = await api.rolePanel(session.id, 'generateMockup', {
    designId: bbqPlan.id,
    confirm: false,
  });
  assert.equal(unconfirmedPanel.ok, false);
  assert.equal(unconfirmedPanel.code, 'CONFIRMATION_REQUIRED');

  const unconfirmedTool = await generateTool.run({
    sessionId: session.id,
    shop,
    args: { designId: bbqPlan.id, confirm: false },
  });
  assert.equal(unconfirmedTool.summary.ok, false);
  assert.equal(unconfirmedTool.summary.code, 'CONFIRMATION_REQUIRED');
  assert.equal(genCalls, 0);

  // 3) 面板 IPC 两步确认生成 v1（7 张 AI + 2 张店铺实拍图 = 9 张）
  const preparedPanel = await api.rolePanel(session.id, 'prepareMockup', { designId: bbqPlan.id });
  assert.equal(preparedPanel.ok, true);
  assert.equal(preparedPanel.mode, 'ai-image');
  assert.equal(preparedPanel.stage, 'awaiting_confirmation');
  assert.ok(preparedPanel.confirmationToken);
  assert.equal(preparedPanel.nextVersion, 1);
  assert.equal(preparedPanel.plannedSlots.length, 7);
  assert.equal(preparedPanel.realPhotos.length, 2);
  assert.equal(preparedPanel.referenceImage.dataUrl, SAMPLE_JPG_DATA_URL);
  assert.equal(genCalls, 0);

  const v1Panel = await api.rolePanel(session.id, 'generateMockup', {
    designId: bbqPlan.id,
    confirm: true,
    confirmationToken: preparedPanel.confirmationToken,
    overrides: { engravingText: 'ANDERSON' },
  });
  assert.equal(v1Panel.ok, true);
  assert.equal(v1Panel.mockup.version, 1);
  assert.equal(v1Panel.mockup.mode, 'ai-image');
  assert.equal(v1Panel.mockup.items.length, 9);
  assert.equal(v1Panel.mockup.summary.aiSucceeded, 7);
  assert.equal(v1Panel.mockup.summary.realPhotoCount, 2);
  assert.equal(v1Panel.mockup.previewDataUrl, SAMPLE_JPG_DATA_URL);
  assert.match(v1Panel.mockup.workspaceRelPath, /^SHOP01-Demo\/新品设计\/.*-效果图-v1\/01-主图\.jpg$/);
  const v1AbsPath = path.join(workspaceDir, v1Panel.mockup.workspaceRelPath);
  assert.equal(fs.existsSync(v1AbsPath), true);
  assert.equal(genCalls, 7);

  // 4) 通过模型工具准备并确认生成 v2：发聊天截图事件、推未读数、保留 v1 文件与历史记录
  versionCounter = 1;
  const toolEvents = [];
  const toolPrep = await prepareTool.run({
    sessionId: session.id,
    shop,
    args: { designId: bbqPlan.id, engravingText: 'ROBERTS' },
    event: evt => toolEvents.push(evt),
  });
  assert.equal(toolPrep.summary.ok, true);
  assert.equal(toolPrep.summary.nextVersion, 2);
  assert.ok(toolPrep.images.length >= 1);
  assert.ok(toolEvents.some(e => e.type === 'tool-result' && e.name === 'browser_screenshot'));

  const toolGen = await generateTool.run({
    sessionId: session.id,
    shop,
    args: {
      designId: bbqPlan.id,
      confirm: true,
      confirmationToken: toolPrep.summary.confirmationToken,
    },
    event: evt => toolEvents.push(evt),
  });
  assert.equal(toolGen.summary.ok, true);
  assert.equal(toolGen.summary.version, 2);
  assert.equal(toolGen.summary.mode, 'ai-image');
  assert.equal(toolGen.images[0], SAMPLE_PNG_DATA_URL);
  assert.equal(sessionBinding(session).unread, 1);
  assert.equal(genCalls, 14);

  // 验证 overview 缩略图 hydration、历史文件保留、Markdown 同步与路径越界拦截
  const overview = await api.rolePanel(session.id, 'overview', {});
  const updatedBbq = overview.designs.find(d => d.id === bbqPlan.id);
  assert.equal(updatedBbq.mockups.length, 2);
  assert.equal(updatedBbq.mockups[0].version, 2);
  assert.equal(updatedBbq.mockups[0].previewDataUrl, SAMPLE_PNG_DATA_URL);
  assert.equal(updatedBbq.mockups[1].version, 1);
  assert.equal(updatedBbq.mockups[1].items[0].fileExists, true);
  assert.equal(fs.existsSync(v1AbsPath), true, 'v1 历史效果图文件必须保留');

  const readV1 = await api.rolePanel(session.id, 'readMockupImage', {
    relPath: updatedBbq.mockups[1].workspaceRelPath,
  });
  assert.equal(readV1.ok, true);
  assert.equal(readV1.dataUrl, SAMPLE_JPG_DATA_URL);

  assert.throws(
    () => readDesignMockupImage({ relPath: '../escape.jpg' }),
    /工作区|目录|越界|路径/,
  );

  const mdContent = fs.readFileSync(bbqMdPath, 'utf8');
  assert.match(mdContent, /## 效果图记录/);
  assert.match(mdContent, /\*\*v2\*\*/);
  assert.match(mdContent, /\*\*v1\*\*/);
  assert.ok(pushed.some(([, evt]) => evt.type === 'shop-role-update' && evt.data?.kind === 'mockup-saved'));
});

test('价格公式对照设计表真实数据（70%off / 75%off / 双面雕刻 / 定制成本待补）', () => {
  // 对照「3店铺设计」工作表真实数字：保留 1 位小数向上取整
  // 1) 「派对聚餐3件套」披萨刀 + 开瓶器 + 冰淇淋勺：成本 8.69/11.74 → 70%off 29/39.2
  const party = calculateDesignRowPricing({ costPlain: 8.69, costCustom: 11.74 });
  assert.equal(party.costPlain, 8.69);
  assert.equal(party.costCustom, 11.74);
  assert.equal(party.price70Plain, 29);
  assert.equal(party.price70Custom, 39.2);
  assert.equal(party.price75Plain, 34.8); // 8.69 / 0.25 = 34.76 → 34.8
  assert.equal(party.price75Custom, 47);  // 11.74 / 0.25 = 46.96 → 47

  // 2) 「开罐器Can Opener 200g」：成本 7.35/11.2 → 70%off 24.5/37.4，双面雕刻 13.5 → 13.5/45
  const opener = calculateDesignRowPricing({ costPlain: 7.35, costCustom: 11.2, doubleSidedCost: 13.5 });
  assert.equal(opener.price70Plain, 24.5);
  assert.equal(opener.price70Custom, 37.4);
  assert.equal(opener.price75Plain, 29.4);
  assert.equal(opener.price75Custom, 44.8);
  assert.equal(opener.doubleSided, '13.5/45');

  // 3) 「芝士刀Cheese Knife 50g」：成本 1.99/5.5 → 70%off 6.7/18.4，双面雕刻 6.5 → 6.5/21.7
  const cheese = calculateDesignRowPricing({ costPlain: 1.99, costCustom: 5.5, doubleSidedCost: 6.5 });
  assert.equal(cheese.price70Plain, 6.7);
  assert.equal(cheese.price70Custom, 18.4);
  assert.equal(cheese.doubleSided, '6.5/21.7');

  // 4) 「开罐/开瓶3件套」边界整除：19.74 / 0.3 = 65.8（不因浮点误差进位成 65.9）
  assert.equal(calcDiscountListPrice(19.74, 70), 65.8);
  assert.equal(ceilTo1Decimal(65.80000000000001), 65.8);

  // 5) 定制成本没有时留空，不编造价格
  const pending = calculateDesignRowPricing({ costPlain: 7.35, costCustom: null });
  assert.equal(pending.costPlain, 7.35);
  assert.equal(pending.costCustom, null);
  assert.equal(pending.price70Plain, 24.5);
  assert.equal(pending.price70Custom, null);
  assert.equal(pending.price75Plain, 29.4);
  assert.equal(pending.price75Custom, null);
});

test('主题配置 meishu-themes.json 加载完整，支持按日期排临近节日与 meishu_list_themes 工具', async t => {
  const { shop } = setupEnv(t);
  // setupEnv 固定 now = 2026-12-09
  const config = loadDesignThemes();
  assert.equal(config.themes.length, 7);
  assert.deepEqual(
    config.themes.map(th => th.nameEn),
    ['Housewarming', 'Wedding', 'Birthday', 'General Gift', 'Holiday Gifts', 'Graduation & Career', 'Style'],
  );

  // 校验中英文原文与思维导图一致
  const wedding = config.themes.find(th => th.id === 'wedding');
  assert.ok(wedding);
  const bridal = wedding.scenarios.find(s => s.id === 'bridal-shower');
  assert.ok(bridal.keywords.includes('Future Mrs.'));
  assert.ok(bridal.elements.includes('香槟杯'));
  assert.ok(wedding.popularTags.includes('wedding gift'));

  // 2026-12-09 最近节日应为 Christmas（12.25，16 天后）
  assert.equal(config.asOf, '2026-12-09');
  assert.equal(config.upcomingHolidays[0].scenarioId, 'christmas');
  assert.equal(config.upcomingHolidays[0].daysAway, 16);

  // 模型工具 meishu_list_themes 返回配置与输出规范
  const themesTool = tools.find(tool => tool.name === 'meishu_list_themes');
  assert.ok(themesTool);
  const res = await themesTool.run({ shop, args: { theme: 'Style' } });
  assert.equal(res.summary.themes.length, 1);
  assert.equal(res.summary.themes[0].id, 'style');
  assert.match(res.summary.outputRule, /店铺设计表/);
});

test('同主题多行方案：自动从产品表读取成本并累加组合成本，无定制成本标「待补」', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-combo-'));
  const dataDir = path.join(root, 'meishu');
  const workspaceDir = path.join(root, 'workspace');
  const cacheDir = path.join(root, 'shop-cache');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });

  const sheetPath = path.join(root, 'product-sheet.xlsx');
  writeProductSheetXlsx(sheetPath, [
    ['序号', '销售产品名', '不定制成本', '仓库SKU', '定制成本'],
    ['1', '披萨轮刀 Pizza Cutter', '2.9', 'TKCOOK-PC', '4.5'],
    ['2', '开瓶器 Opener', '2.99', 'TKCOOK-O', '3.74'],
    ['3', '雪糕勺 Ice Cream Scoop', '2.8', 'TKCOOK-CS', '4.5'],
    ['4', '瓜刨 Peeler', '3.75', 'TKCOOK-P', ''],
  ]);
  const shop = { envId: 'env-combo', name: 'KitchenCombo', displayName: 'SHOP01-Demo' };
  configureMeishu({
    dataDir,
    workspaceDir,
    cacheDir,
    productSheetPath: sheetPath,
    rateLimit: fn => fn(),
    now: () => new Date('2026-12-09T10:00:00.000Z'),
  });
  t.after(() => {
    resetMeishuConfig();
    setProductSheetPath(null);
    clearProductSheetCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // 产品成本提取单测
  assert.deepEqual(extractProductCosts({ 不定制成本: '2.9', 定制成本: '4.5' }), { plain: 2.9, custom: 4.5 });
  assert.deepEqual(extractProductCosts({ '产品价格和信息参数': 'vest 价格：24' }), { plain: 24, custom: null });

  const saveTool = tools.find(tool => tool.name === 'meishu_save_design_plan');
  const saved = await saveTool.run({
    sessionId: null,
    shop,
    args: {
      theme: 'Housewarming',
      warehouseSku: 'TKCOOK-PC',
      rows: [
        {
          scenario: 'Housewarming 乔迁新居｜「派对聚餐3件套」披萨刀 + 开瓶器 + 冰淇淋勺',
          warehouseSkus: ['TKCOOK-PC', 'TKCOOK-O', 'TKCOOK-CS'],
          variantDesign: '自定义文字＋祝福文字模板',
          textTemplates: ['New Home', 'Home Sweet Home'],
          bgPrompts: ['房屋剪影', '爱心', '餐具'],
          tags: ['housewarming gift', 'new home gift', 'kitchen utensil set'],
        },
        {
          scenario: 'Housewarming 乔迁新居｜「日常双件」披萨刀 + 瓜刨',
          warehouseSkus: ['TKCOOK-PC', 'TKCOOK-P'],
          variantDesign: '自定义文字',
          textTemplates: ['New Kitchen'],
          bgPrompts: ['餐具'],
          tags: ['kitchen essentials', 'wooden handle utensils'],
        },
      ],
    },
  });

  assert.equal(saved.summary.ok, true);
  assert.equal(saved.summary.rows.length, 2);
  // 第 1 行组合成本：2.9 + 2.99 + 2.8 = 8.69，定制 4.5 + 3.74 + 4.5 = 12.74
  const r0 = saved.summary.rows[0];
  assert.equal(r0.costPlain, 8.69);
  assert.equal(r0.costCustom, 12.74);
  assert.equal(r0.price70Plain, 29);
  assert.equal(r0.price70Custom, 42.5);
  assert.equal(r0.customCostPending, false);

  // 第 2 行组合：TKCOOK-P 无定制成本 → 不定制 2.9 + 3.75 = 6.65，定制成本 null 标「待补」不编造
  const r1 = saved.summary.rows[1];
  assert.equal(r1.costPlain, 6.65);
  assert.equal(r1.costCustom, null);
  assert.equal(r1.price70Plain, 22.2);
  assert.equal(r1.price70Custom, null);
  assert.equal(r1.customCostPending, true);

  assert.match(saved.summary.tableMarkdown, /6\.65 \/ 待补/);
  assert.match(saved.summary.tableMarkdown, /housewarming gift \/ new home gift \/ kitchen utensil set/);
  assert.match(saved.summary.replyRule, /输出 tableMarkdown/);
});

test('旧草稿兼容（模拟 SHOP01 家庭披萨夜）：缺字段留空、保留已有 TAG、不编造价格', async t => {
  const { shop, dataDir } = setupEnv(t);
  const shopDir = path.join(dataDir, safeShopKey(shop.envId));
  fs.mkdirSync(shopDir, { recursive: true });

  // 写入旧版格式草稿（无 theme、无 rows，仅 positioning / visualSpec / copywriting）
  const legacyDraft = {
    id: 'des_1c52d73b',
    shopEnvId: shop.envId,
    shopName: shop.name,
    shopDisplayName: shop.displayName,
    title: '家庭披萨夜｜木柄刻字三件礼盒',
    status: 'draft',
    statusLabel: '草稿',
    createdAt: '2026-12-09T02:20:06.359Z',
    updatedAt: '2026-12-09T02:20:06.359Z',
    ownProduct: {
      id: 'sheet-149',
      salesName: 'Kitchen Tool',
      warehouseSku: 'TKCOOK',
      primaryCode: 'TKCOOK',
      warehouseCodes: ['TKCOOK'],
      inWarehouse: true,
      inShop: true,
      specs: {},
    },
    positioning: '面向喜欢在家做披萨的家庭和送乔迁礼的买家，长段旧定位文字。',
    visualSpec: { style: '自然木色', motif: '芝士丝' },
    copywriting: {
      titleEn: 'Personalized Pizza Night Tool Set',
      tags: ['pizza night gift', 'personalized gift', 'housewarming gift'],
      bulletPoints: ['Three tools for pizza night'],
    },
    differentiation: '旧版长段差异化说明',
    notes: '旧版长段打样备注',
    fileName: '2026-12-09-家庭披萨夜-52d73b.md',
    workspaceRelPath: 'SHOP01-Demo/新品设计/2026-12-09-家庭披萨夜-52d73b.md',
    mockups: [],
  };

  fs.writeFileSync(
    path.join(shopDir, 'designs.json'),
    JSON.stringify({ version: 1, updatedAt: legacyDraft.updatedAt, designs: [legacyDraft] }, null, 2),
    'utf8',
  );

  const overview = await buildMeishuOverview({ shop });
  assert.equal(overview.designs.length, 1);
  const hydrated = overview.designs[0];
  assert.equal(hydrated.title, '家庭披萨夜｜木柄刻字三件礼盒');
  assert.equal(hydrated.rows.length, 1);
  const row = hydrated.rows[0];
  assert.equal(row.legacy, true);
  assert.equal(row.theme, '');
  assert.equal(row.scenario, '');
  assert.equal(row.costPlain, null);
  assert.equal(row.costCustom, null);
  assert.equal(row.price70Plain, null);
  assert.equal(row.price75Plain, null);
  assert.deepEqual(row.tags, ['pizza night gift', 'personalized gift', 'housewarming gift']);

  const rowsCheck = normalizePlanSheetRows(legacyDraft);
  assert.equal(rowsCheck.length, 1);
  const tableMd = formatDesignTableMarkdown(legacyDraft);
  assert.match(tableMd, /pizza night gift \/ personalized gift \/ housewarming gift/);
  assert.doesNotMatch(tableMd, /长段旧定位文字|旧版长段差异化|旧版长段打样备注/);

  const fullMd = formatDesignMarkdown(legacyDraft);
  assert.match(fullMd, /# 家庭披萨夜｜木柄刻字三件礼盒/);
  assert.doesNotMatch(fullMd, /旧版长段差异化|旧版长段打样备注/);
});

test('TKLYPCER AI 效果图全流程：优先精准实物参考图 + 店铺实拍图 + 单张失败明确回报', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-tklypcer-ai-e2e-'));
  const dataDir = path.join(root, 'meishu');
  const workspaceDir = path.join(root, 'workspace');
  const cacheDir = path.join(root, 'shop-cache');
  const storeDir = path.join(root, 'store');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const sheetPath = path.join(root, 'product-sheet.xlsx');
  writeProductSheetXlsx(sheetPath, [
    ['序号', '销售产品名', '产品定制须知', '订单信息属性参数', '仓库SKU', '不定制成本'],
    ['1', 'Wooden Pizza Cutter', '斧头竹柄切刀/披萨分割器', 'TKLYPCER-B / TKLYPCER-R', 'TKLYPCER', '4.5'],
  ]);
  const shop = { envId: 'env-tkly', name: 'DemoKitchen', displayName: 'SHOP01-Demo' };
  writeCache(
    {
      shops: {
        'etsy:DemoKitchen': {
          key: 'etsy:DemoKitchen',
          envId: shop.envId,
          shopName: shop.name,
          displayName: shop.displayName,
          folder: 'SHOP01-Demo',
          orders: [
            {
              orderId: '4272146243',
              items: [
                {
                  sku: 'TKCOOK-PC',
                  title: 'Personalized Wooden Handle Pizza Cutter Wheel',
                  image: 'https://i.etsystatic.com/12345/r/il/abc/il_75x75.4272.jpg',
                  url: 'https://www.etsy.com/listing/4567206369/pizza-cutter',
                },
              ],
            },
          ],
        },
      },
    },
    { dir: cacheDir },
  );

  const aiImageIo = createAiImageIo({
    checkChannel: async () => ({
      available: true,
      channel: AI_IMAGE_CHANNEL,
      channelLabel: 'Codex CLI（image_generation）',
      version: 'codex-cli 0.172.0',
      imageGenerationEnabled: true,
    }),
    fetchShopListings: async () => ({
      listings: [
        { listingId: '4620009999', title: 'Personalized Axe Pizza Cutter, Custom Engraved Bamboo Handle Gift' },
        { listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor, Wooden Handle Pizza Wheel' },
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
        title: 'Personalized Axe Pizza Cutter, Custom Engraved Bamboo Handle Gift',
        url: 'https://www.etsy.com/listing/4620009999',
        sourceChannel: 'ads',
        images: [
          { position: 1, alt: 'Single axe pizza cutter with bamboo handle on clean white background' },
          { position: 9, alt: 'Stainless steel axe pizza cutter with wooden handle on clean backdrop' },
          { position: 11, alt: 'Margherita pizza sliced by wooden handle axe pizza cutter on wooden board' },
        ],
        assets: [
          [1, '/67259060/r/il/aa0011/8469974001/il_fullxfull.8469974001_axe0.jpg'],
          [9, '/67259060/r/il/fe8a3c/8469974052/il_fullxfull.8469974052_dr8l.jpg'],
          [11, '/67259060/r/il/5afe24/8465750732/il_fullxfull.8465750732_j1sg.jpg'],
        ],
      };
    },
    fetchImageDataUrl: async () => SAMPLE_JPG_DATA_URL,
    generateSlotImage: async ({ slot }) => {
      if (slot.slotKey === 'gift') throw new Error('生图超时');
      return { buffer: SAMPLE_PNG_BYTES, mimeType: 'image/png', ext: '.png', bytes: SAMPLE_PNG_BYTES.length };
    },
    checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
  });

  configureMeishu({
    dataDir,
    workspaceDir,
    cacheDir,
    productSheetPath: sheetPath,
    aiImageIo,
    rateLimit: fn => fn(),
    now: () => new Date('2026-12-10T06:00:00.000Z'),
  });
  t.after(() => {
    resetMeishuConfig();
    setProductSheetPath(null);
    clearProductSheetCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const { plan } = await saveDesignPlan({
    shop,
    input: {
      title: '新婚第一场披萨夜｜竹柄刻字披萨分割器',
      warehouseSku: 'TKLYPCER',
      theme: 'Wedding 婚礼/新婚',
      rows: [
        {
          theme: 'Wedding 婚礼/新婚',
          scenario: 'Wedding & New Home + Wooden Pizza Cutter',
          warehouseSkus: ['TKLYPCER'],
          variantDesign: '竹柄正面刻双人名字',
          textTemplates: ['Our First Kitchen', 'Just Married'],
          bgPrompts: ['婚戒', '双姓缩写'],
        },
      ],
    },
  });

  const store = openStore(storeDir);
  const api = rolePanelMethods(store, () => {});
  const session = store.createSession({ shop, shopRole: 'meishu' });

  const prepPanel = await api.rolePanel(session.id, 'prepareMockup', { designId: plan.id });
  assert.equal(prepPanel.ok, true);
  assert.equal(prepPanel.sourceListing.listingId, '4620009999');
  assert.equal(prepPanel.referenceImage.sku, 'TKLYPCER');
  assert.equal(prepPanel.referenceImage.listingId, '4620009999');
  assert.equal(prepPanel.realPhotos.length, 2);
  assert.equal(prepPanel.realPhotos[0].listingId, '4620009999');
  assert.equal(prepPanel.plannedSlots.length, 7);

  const genRes = await api.rolePanel(session.id, 'generateMockup', {
    designId: plan.id,
    confirm: true,
    confirmationToken: prepPanel.confirmationToken,
  });
  assert.equal(genRes.ok, true);
  assert.equal(genRes.partialFailure, true);
  assert.equal(genRes.mockup.summary.aiSucceeded, 6);
  assert.equal(genRes.mockup.summary.aiFailed, 1);
  assert.equal(genRes.mockup.summary.realPhotoCount, 2);
  assert.equal(genRes.mockup.failedItems.length, 1);
  assert.equal(genRes.mockup.failedItems[0].slotLabel, '送礼图');
  assert.match(genRes.mockup.failedItems[0].error, /超时/);
});

test('局部重绘面板 IPC（regenerateMockupSlots）：仅重绘选中 AI 图、推局部进度、未选沿用、失败保留旧图、文档同步', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-slot-regen-ipc-'));
  const dataDir = path.join(root, 'meishu');
  const workspaceDir = path.join(root, 'workspace');
  const cacheDir = path.join(root, 'shop-cache');
  const storeDir = path.join(root, 'store');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const sheetPath = path.join(root, 'product-sheet.xlsx');
  writeProductSheetXlsx(sheetPath, [
    ['序号', '销售产品名', '订单信息属性参数', '仓库SKU', '不定制成本'],
    ['1', 'Wooden Pizza Cutter', 'TKLYPCER-B', 'TKLYPCER', '4.5'],
  ]);
  const shop = { envId: 'env-regen', name: 'DemoKitchen', displayName: 'SHOP01-Demo' };

  const v1Bytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('V1')]);
  const v2Bytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('V2')]);
  let failGift = false;
  const generatedLog = [];

  const aiImageIo = createAiImageIo({
    checkChannel: async () => ({
      available: true,
      channel: AI_IMAGE_CHANNEL,
      channelLabel: 'Codex CLI（image_generation）',
    }),
    fetchShopListings: async () => ({
      listings: [
        { listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor' },
      ],
      sourceChannel: 'ads',
      adsAvailable: true,
      edgeAvailable: false,
      adsNotice: null,
    }),
    fetchListingGallery: async () => ({
      listingId: '4567878411',
      title: 'Personalized Pizza Cutter Wedding Favor',
      url: 'https://www.etsy.com/listing/4567878411',
      sourceChannel: 'ads',
      images: [
        { position: 9, alt: 'Stainless steel pizza cutter with wooden handle on clean backdrop' },
      ],
      assets: [
        [9, '/67259060/r/il/fe8a3c/8469974052/il_fullxfull.8469974052_dr8l.jpg'],
      ],
    }),
    fetchImageDataUrl: async () => SAMPLE_JPG_DATA_URL,
    generateSlotImage: async ({ slot, prompt, previousImageBuffer }) => {
      generatedLog.push({ slotKey: slot.slotKey, hasPrev: Boolean(previousImageBuffer?.length), prompt });
      if (failGift && slot.slotKey === 'gift') throw new Error('送礼图网络超时');
      const buf = previousImageBuffer?.length ? v2Bytes : v1Bytes;
      return { buffer: buf, mimeType: 'image/png', ext: '.png', bytes: buf.length };
    },
    checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
  });

  configureMeishu({
    dataDir,
    workspaceDir,
    cacheDir,
    productSheetPath: sheetPath,
    aiImageIo,
    rateLimit: fn => fn(),
    now: () => new Date('2026-12-10T07:00:00.000Z'),
  });
  t.after(() => {
    resetMeishuConfig();
    setProductSheetPath(null);
    clearProductSheetCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const { plan } = await saveDesignPlan({
    shop,
    input: {
      title: '新婚披萨夜｜竹柄披萨刀',
      warehouseSku: 'TKLYPCER',
      theme: 'Wedding 婚礼/新婚',
      rows: [
        {
          theme: 'Wedding 婚礼/新婚',
          scenario: 'Wedding + Wooden Pizza Cutter',
          warehouseSkus: ['TKLYPCER'],
          variantDesign: '竹柄刻双人名字',
          textTemplates: ['Our First Kitchen'],
          bgPrompts: ['婚戒'],
        },
      ],
    },
  });

  const store = openStore(storeDir);
  const pushed = [];
  const api = rolePanelMethods(store, (sid, evt) => pushed.push([sid, evt]));
  const session = store.createSession({ shop, shopRole: 'meishu' });

  // 1) 生成整套 v1
  const prep = await api.rolePanel(session.id, 'prepareMockup', { designId: plan.id });
  const v1Res = await api.rolePanel(session.id, 'generateMockup', {
    designId: plan.id,
    confirm: true,
    confirmationToken: prep.confirmationToken,
  });
  assert.equal(v1Res.ok, true);
  assert.equal(v1Res.mockup.version, 1);

  generatedLog.length = 0;
  pushed.length = 0;

  // 2) 仅重绘 hero + scene -> v2
  const v2Res = await api.rolePanel(session.id, 'regenerateMockupSlots', {
    designId: plan.id,
    slotKeys: ['hero', 'scene'],
    feedback: '背景更清爽、木桌色调偏浅奶油色',
    confirm: true,
  });
  assert.equal(v2Res.ok, true);
  assert.equal(v2Res.mockup.version, 2);
  assert.deepEqual(generatedLog.map(g => g.slotKey).sort(), ['hero', 'scene']);
  assert.ok(generatedLog.every(g => g.hasPrev === true && /浅奶油色/.test(g.prompt)));

  const progressPushes = pushed
    .map(([, evt]) => evt)
    .filter(evt => evt.type === 'shop-role-update' && evt.data?.kind === 'mockup-slot-progress');
  assert.ok(progressPushes.length > 0);
  assert.ok(progressPushes.every(evt => evt.data.slotKey === 'hero' || evt.data.slotKey === 'scene'));

  // 未选中的图与实拍图沿用 v1 文件
  const v1Spec = v1Res.mockup.items.find(i => i.slotKey === 'spec');
  const v2Spec = v2Res.mockup.items.find(i => i.slotKey === 'spec');
  assert.equal(v2Spec.workspaceRelPath, v1Spec.workspaceRelPath);
  const v1Real = v1Res.mockup.items.find(i => i.slotKey === 'real_1');
  const v2Real = v2Res.mockup.items.find(i => i.slotKey === 'real_1');
  assert.equal(v2Real.workspaceRelPath, v1Real.workspaceRelPath);

  // 3) 再次局部重绘 detail + gift，gift 失败 -> 生成 v3，gift 保留 v1 旧图并提示原因
  failGift = true;
  const v3Res = await api.rolePanel(session.id, 'regenerateMockupSlots', {
    designId: plan.id,
    slotKeys: ['detail', 'gift'],
    feedback: '质感更突出',
    confirm: true,
  });
  assert.equal(v3Res.ok, true);
  assert.equal(v3Res.partialFailure, true);
  assert.equal(v3Res.mockup.version, 3);
  const v1Gift = v1Res.mockup.items.find(i => i.slotKey === 'gift');
  const v3Gift = v3Res.mockup.items.find(i => i.slotKey === 'gift');
  assert.equal(v3Gift.status, 'done');
  assert.equal(v3Gift.workspaceRelPath, v1Gift.workspaceRelPath);
  assert.equal(v3Gift.keptPreviousOnFailure, true);
  assert.match(v3Gift.regenError, /送礼图网络超时/);

  // 方案 Markdown 文档同步更新并记录 v3 / v2 / v1
  const mdFull = path.join(workspaceDir, v3Res.plan.workspaceRelPath);
  const mdText = fs.readFileSync(mdFull, 'utf8');
  assert.match(mdText, /\*\*v3\*\*.*局部重绘自 v2/);
  assert.match(mdText, /重绘失败（已保留 v1 旧图：送礼图网络超时）/);
  assert.match(mdText, /\*\*v2\*\*.*局部重绘自 v1/);
  assert.match(mdText, /\*\*v1\*\*/);
});

test('后台效果图生成：切换会话不取消、切回从主进程恢复进度与结果、同方案防重复发起、并行编辑不丢失', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-bg-mockup-'));
  const dataDir = path.join(root, 'meishu');
  const workspaceDir = path.join(root, 'workspace');
  const cacheDir = path.join(root, 'shop-cache');
  const storeDir = path.join(root, 'store');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const sheetPath = path.join(root, 'product-sheet.xlsx');
  writeProductSheetXlsx(sheetPath, [
    ['序号', '销售产品名', '订单信息属性参数', '仓库SKU', '不定制成本'],
    ['1', 'Wooden Pizza Cutter', 'TKLYPCER-B', 'TKLYPCER', '4.5'],
  ]);
  const shop = { envId: 'env-bg', name: 'DemoKitchen', displayName: 'SHOP01-Demo' };

  const v1Bytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('BGV1')]);
  const v2Bytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('BGV2')]);

  // 用可控门禁模拟耗时的后台生图，期间切换会话并查状态
  const slotGates = new Map();
  const slotEntered = new Map();
  function createGate(slotKey) {
    let release;
    const promise = new Promise(r => { release = r; });
    slotGates.set(slotKey, { promise, release });
    let markEntered;
    const entered = new Promise(r => { markEntered = r; });
    slotEntered.set(slotKey, { entered, markEntered });
  }

  let failNextAllSlots = false;

  const aiImageIo = createAiImageIo({
    concurrency: 1,
    checkChannel: async () => ({
      available: true,
      channel: AI_IMAGE_CHANNEL,
      channelLabel: 'Codex CLI（image_generation）',
    }),
    fetchShopListings: async () => ({
      listings: [
        { listingId: '4620008888', title: 'Personalized Pizza Cutter, Custom Engraved Wooden Handle' },
      ],
      sourceChannel: 'ads',
      adsAvailable: true,
      edgeAvailable: false,
      adsNotice: null,
    }),
    fetchListingGallery: async () => ({
      listingId: '4620008888',
      title: 'Personalized Pizza Cutter, Custom Engraved Wooden Handle',
      url: 'https://www.etsy.com/listing/4620008888',
      sourceChannel: 'ads',
      images: [
        { position: 1, alt: 'Wooden handle pizza cutter on clean white studio background' },
      ],
      assets: [
        [1, '/67259060/r/il/fe8a3c/8469974052/il_fullxfull.8469974052_dr8l.jpg'],
      ],
    }),
    fetchImageDataUrl: async () => SAMPLE_JPG_DATA_URL,
    generateSlotImage: async ({ slot, previousImageBuffer }) => {
      const gate = slotGates.get(slot.slotKey);
      const ent = slotEntered.get(slot.slotKey);
      if (ent) ent.markEntered();
      if (gate) await gate.promise;
      if (failNextAllSlots) throw new Error('模拟后台全部失败');
      const buf = previousImageBuffer?.length ? v2Bytes : v1Bytes;
      return { buffer: buf, mimeType: 'image/png', ext: '.png', bytes: buf.length };
    },
    checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
  });

  configureMeishu({
    dataDir,
    workspaceDir,
    cacheDir,
    productSheetPath: sheetPath,
    aiImageIo,
    rateLimit: fn => fn(),
    now: () => new Date('2026-12-10T08:00:00.000Z'),
  });
  t.after(() => {
    resetMeishuConfig();
    setProductSheetPath(null);
    clearProductSheetCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const { plan } = await saveDesignPlan({
    shop,
    input: {
      title: '后台切换测试｜披萨刀',
      warehouseSku: 'TKLYPCER',
      theme: 'Wedding 婚礼/新婚',
      rows: [
        {
          theme: 'Wedding 婚礼/新婚',
          scenario: 'Wedding + Wooden Pizza Cutter',
          warehouseSkus: ['TKLYPCER'],
          variantDesign: '竹柄刻双人名字',
          textTemplates: ['Our First Kitchen'],
          bgPrompts: ['婚戒'],
        },
      ],
    },
  });

  const store = openStore(storeDir);
  const pushed = [];
  const api = rolePanelMethods(store, (sid, evt) => pushed.push([sid, evt]));
  const meishuSession = store.createSession({ shop, shopRole: 'meishu' });
  const shipperSession = store.createSession({ shop, shopRole: 'shipper' });

  // 1) 后台发起整套生图 v1（测试整套也能后台跑 + 切回恢复进度 + 防重复发起）
  createGate('hero');
  const prep1 = await api.rolePanel(meishuSession.id, 'prepareMockup', { designId: plan.id });
  assert.equal(prep1.ok, true);

  const bgFullStart = await api.rolePanel(meishuSession.id, 'generateMockup', {
    designId: plan.id,
    confirm: true,
    confirmationToken: prep1.confirmationToken,
    background: true,
  });
  assert.equal(bgFullStart.ok, true);
  assert.equal(bgFullStart.started, true);
  assert.equal(bgFullStart.job.kind, 'full');
  assert.equal(bgFullStart.job.status, 'running');
  assert.equal(bgFullStart.job.slotKeys.length, 7);

  await slotEntered.get('hero').entered;

  // 模拟切走再切回：调用 overview 与 mockupJobs 能恢复进行中状态与当前槽位阶段
  const midOverview1 = await api.rolePanel(meishuSession.id, 'overview', {});
  assert.equal(midOverview1.mockupJobs[plan.id].status, 'running');
  assert.equal(midOverview1.mockupJobs[plan.id].kind, 'full');
  assert.equal(midOverview1.mockupJobs[plan.id].progressBySlot.hero.stage, 'generating');
  assert.equal(midOverview1.mockupJobs[plan.id].progressBySlot.scene.stage, 'queued');

  // 同一张方案卡不允许重复发起（prepareMockup / generateMockup / deleteDesign 全部被拒）
  const dupPrepare = await api.rolePanel(meishuSession.id, 'prepareMockup', { designId: plan.id });
  assert.equal(dupPrepare.ok, false);
  assert.equal(dupPrepare.code, 'MOCKUP_JOB_IN_PROGRESS');
  assert.equal(dupPrepare.inProgress, true);

  const dupFull = await api.rolePanel(meishuSession.id, 'generateMockup', {
    designId: plan.id,
    confirm: true,
    background: true,
  });
  assert.equal(dupFull.ok, false);
  assert.equal(dupFull.code, 'MOCKUP_JOB_IN_PROGRESS');
  assert.equal(dupFull.inProgress, true);

  assert.throws(
    () => deleteDesignPlan({ shop, designId: plan.id }),
    err => err?.code === 'MOCKUP_JOB_IN_PROGRESS',
  );

  // 放行 v1 完成
  slotGates.get('hero').release();
  slotGates.clear();
  slotEntered.clear();

  const waitForJobDone = async (designId, expectedStatus = 'done', timeoutMs = 4000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const jobsRes = await api.rolePanel(meishuSession.id, 'mockupJobs', {});
      const job = jobsRes.jobs?.[designId];
      if (job && job.status === expectedStatus) return job;
      await new Promise(r => setTimeout(r, 15));
    }
    throw new Error(`等待后台生图任务达到 ${expectedStatus} 超时`);
  };

  const fullDoneJob = await waitForJobDone(plan.id, 'done');
  assert.equal(fullDoneJob.resultVersion, 1);

  const afterV1 = await api.rolePanel(meishuSession.id, 'overview', {});
  assert.equal(afterV1.designs.find(d => d.id === plan.id).mockups[0].version, 1);

  // 2) 后台发起选中图局部重绘（hero + scene -> v2），期间切去出货会话并另存新方案
  pushed.length = 0;
  createGate('hero');
  createGate('scene');

  const bgSlotStart = await api.rolePanel(meishuSession.id, 'regenerateMockupSlots', {
    designId: plan.id,
    slotKeys: ['hero', 'scene'],
    feedback: '背景更温暖清爽',
    baseVersion: 1,
    confirm: true,
    background: true,
  });
  assert.equal(bgSlotStart.ok, true);
  assert.equal(bgSlotStart.started, true);
  assert.equal(bgSlotStart.job.kind, 'slots');
  assert.equal(bgSlotStart.job.status, 'running');
  assert.deepEqual(bgSlotStart.job.slotKeys, ['hero', 'scene']);
  assert.equal(bgSlotStart.job.feedback, '背景更温暖清爽');

  await slotEntered.get('hero').entered;

  // 发货员会话仍存在且不受任何阻塞；同时后台运行期间保存另一张新方案不应被写回覆盖
  assert.equal(store.get(shipperSession.id).shopRole, 'shipper');
  const { plan: otherPlan } = await saveDesignPlan({
    shop,
    input: {
      title: '并行新增方案｜不该被覆盖',
      warehouseSku: 'TKLYPCER',
      theme: 'Wedding 婚礼/新婚',
      rows: [{ theme: 'Wedding 婚礼/新婚', scenario: '並行测试', warehouseSkus: ['TKLYPCER'] }],
    },
  });

  // 禁止重复发起局部重绘
  const dupSlot = await api.rolePanel(meishuSession.id, 'regenerateMockupSlots', {
    designId: plan.id,
    slotKeys: ['hero'],
    feedback: '再来一次',
    confirm: true,
    background: true,
  });
  assert.equal(dupSlot.ok, false);
  assert.equal(dupSlot.code, 'MOCKUP_JOB_IN_PROGRESS');
  assert.equal(dupSlot.inProgress, true);
  assert.equal(dupSlot.job.jobId, bgSlotStart.job.jobId);

  // 放行 hero，让 hero 完成而 scene 仍在生成中，模拟此时切回美术对话查进度
  slotGates.get('hero').release();
  await slotEntered.get('scene').entered;

  const midOverview2 = await api.rolePanel(meishuSession.id, 'overview', {});
  const midJob2 = midOverview2.mockupJobs[plan.id];
  assert.equal(midJob2.status, 'running');
  assert.equal(midJob2.kind, 'slots');
  assert.equal(midJob2.progressBySlot.hero.stage, 'done');
  assert.equal(midJob2.progressBySlot.scene.stage, 'generating');
  assert.ok(midJob2.seq > bgSlotStart.job.seq);

  // 放行 scene，后台完成落盘 v2
  slotGates.get('scene').release();
  slotGates.clear();
  slotEntered.clear();

  const slotDoneJob = await waitForJobDone(plan.id, 'done');
  assert.equal(slotDoneJob.resultVersion, 2);

  // 切回查看 overview：v2 已展示，且并行保存的 otherPlan 完整保留
  const afterV2 = await api.rolePanel(meishuSession.id, 'overview', {});
  const updatedPlan = afterV2.designs.find(d => d.id === plan.id);
  assert.equal(updatedPlan.mockups[0].version, 2);
  assert.ok(afterV2.designs.some(d => d.id === otherPlan.id), '并行期间保存的其他方案不能被旧快照覆盖');

  const savedEvts = pushed
    .filter(([sid, evt]) => sid === meishuSession.id && evt.type === 'shop-role-update' && evt.data?.kind === 'mockup-saved');
  assert.ok(savedEvts.some(([, evt]) => evt.data.version === 2));

  // 3) 后台任务全部失败时：切回能看到失败原因，原 v2 保留，且可再次发起
  failNextAllSlots = true;
  const failStart = await api.rolePanel(meishuSession.id, 'regenerateMockupSlots', {
    designId: plan.id,
    slotKeys: ['detail'],
    feedback: '测试后台失败回显',
    baseVersion: 2,
    confirm: true,
    background: true,
  });
  assert.equal(failStart.ok, true);
  assert.equal(failStart.started, true);

  const failedJob = await waitForJobDone(plan.id, 'failed');
  assert.equal(failedJob.status, 'failed');
  assert.match(failedJob.error, /失败/);
  assert.equal(failedJob.keptPrevious, true);
  assert.ok(failedJob.failedBySlot.detail);

  const afterFail = await api.rolePanel(meishuSession.id, 'overview', {});
  assert.equal(afterFail.designs.find(d => d.id === plan.id).mockups[0].version, 2);
  assert.equal(afterFail.mockupJobs[plan.id].status, 'failed');

  // 失败结束后可以重新发起（不再锁死）
  failNextAllSlots = false;
  const retryRes = await api.rolePanel(meishuSession.id, 'regenerateMockupSlots', {
    designId: plan.id,
    slotKeys: ['detail'],
    feedback: '恢复后重试',
    baseVersion: 2,
    confirm: true,
    background: true,
  });
  assert.equal(retryRes.ok, true);
  assert.equal(retryRes.started, true);
  const v3Done = await waitForJobDone(plan.id, 'done');
  assert.equal(v3Done.resultVersion, 3);
});

test('参考图与实拍图编辑 IPC（updateMockupRefs）：候选选择、图册改选、本地上传替换、删除与持久化，并贯通整套与局部重绘', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'meishu-ref-edit-ipc-'));
  const dataDir = path.join(root, 'meishu');
  const workspaceDir = path.join(root, 'workspace');
  const cacheDir = path.join(root, 'shop-cache');
  const storeDir = path.join(root, 'store');
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(storeDir, { recursive: true });

  const sheetPath = path.join(root, 'product-sheet.xlsx');
  writeProductSheetXlsx(sheetPath, [
    ['序号', '销售产品名', '产品定制须知', '订单信息属性参数', '仓库SKU', '不定制成本'],
    ['174', 'Wooden Pizza Cutter', '斧头竹柄切刀/披萨分割器', 'TKLYPCER-B\nTKLYPCER-R', 'TKLYPCER', '4.5'],
  ]);
  const shop = { envId: 'env_demo_01', name: 'DemoKitchen', displayName: 'SHOP01-Demo' };

  const uploadedRef1Bytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('UPLOADED_REF_1')]);
  const uploadedRef2Bytes = Buffer.concat([SAMPLE_PNG_BYTES, Buffer.from('UPLOADED_REF_2')]);
  const uploadedRealBytes = Buffer.concat([SAMPLE_JPG_BYTES, Buffer.from('UPLOADED_REAL_1')]);
  const uploadedRef1DataUrl = `data:image/png;base64,${uploadedRef1Bytes.toString('base64')}`;
  const uploadedRef2DataUrl = `data:image/png;base64,${uploadedRef2Bytes.toString('base64')}`;
  const uploadedRealDataUrl = `data:image/jpeg;base64,${uploadedRealBytes.toString('base64')}`;

  const seenRefBuffers = [];

  const aiImageIo = createAiImageIo({
    checkChannel: async () => ({
      available: true,
      channel: AI_IMAGE_CHANNEL,
      channelLabel: 'Codex CLI（image_generation）',
    }),
    fetchShopListings: async () => ({
      listings: [
        { listingId: '4567878411', title: 'Personalized Pizza Cutter Wedding Favor, Wooden Handle Pizza Wheel', thumbUrl: 'https://i.etsystatic.com/thumb-wheel.jpg' },
        { listingId: '4620007777', title: 'Personalized Kitchen Cutting Board', thumbUrl: 'https://i.etsystatic.com/thumb-board.jpg' },
      ],
      sourceChannel: 'edge-fallback',
      adsAvailable: false,
      edgeAvailable: true,
      adsNotice: '该店铺的 ADS 环境未打开，已使用专用 Edge 公开页兜底读取店铺 Etsy Listing（打开 ADS 后可重新匹配）。',
    }),
    fetchListingGallery: async ({ listingId }) => {
      if (listingId !== '4567878411') return null;
      return {
        listingId: '4567878411',
        title: 'Personalized Pizza Cutter Wedding Favor, Wooden Handle Pizza Wheel',
        url: 'https://www.etsy.com/listing/4567878411',
        sourceChannel: 'edge-fallback',
        images: [
          { position: 1, alt: 'Single pizza cutter on clean white studio backdrop' },
          { position: 8, alt: 'Close-up of wooden handle on kitchen table' },
          { position: 10, alt: 'Fresh pizza sliced on wooden board' },
        ],
        assets: [
          [1, '/67259060/r/il/aaa/101/il_fullxfull.101_a.jpg'],
          [8, '/67259060/r/il/bbb/108/il_fullxfull.108_b.jpg'],
          [10, '/67259060/r/il/ccc/110/il_fullxfull.110_c.jpg'],
        ],
      };
    },
    fetchImageDataUrl: async () => SAMPLE_JPG_DATA_URL,
    generateSlotImage: async ({ refImageBuffer }) => {
      seenRefBuffers.push(Buffer.from(refImageBuffer));
      return { buffer: SAMPLE_PNG_BYTES, mimeType: 'image/png', ext: '.png', bytes: SAMPLE_PNG_BYTES.length };
    },
    checkImageNoText: async () => ({ checked: true, passed: true, hasAnyText: false, detectedText: '' }),
  });

  configureMeishu({
    dataDir,
    workspaceDir,
    cacheDir,
    productSheetPath: sheetPath,
    aiImageIo,
    rateLimit: fn => fn(),
    now: () => new Date('2026-12-10T09:00:00.000Z'),
  });
  t.after(() => {
    resetMeishuConfig();
    setProductSheetPath(null);
    clearProductSheetCache();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const { plan } = await saveDesignPlan({
    shop,
    input: {
      title: '新婚第一场披萨夜｜斧头披萨分割器',
      warehouseSku: 'TKLYPCER',
      theme: 'Wedding 婚礼/新婚',
      rows: [
        {
          theme: 'Wedding 婚礼/新婚',
          scenario: 'Wedding + 斧头竹柄披萨分割器（单件）',
          warehouseSkus: ['TKLYPCER'],
          variantDesign: '竹柄正面刻字，斧形刀头',
          textTemplates: ['Our First Kitchen'],
          bgPrompts: ['婚戒'],
        },
      ],
    },
  });

  const store = openStore(storeDir);
  const api = rolePanelMethods(store, () => {});
  const session = store.createSession({ shop, shopRole: 'meishu' });

  // 1) 初次准备：斧头款在店铺只有滚轮款 -> 不乱配，列出候选 + ADS 未开提示
  const initPrep = await api.rolePanel(session.id, 'prepareMockup', { designId: plan.id });
  assert.equal(initPrep.ok, false);
  assert.equal(initPrep.code, 'NO_REFERENCE_IMAGE');
  assert.equal(initPrep.stage, 'awaiting_confirmation');
  assert.equal(initPrep.matchStatus, 'not_found');
  assert.match(initPrep.adsNotice, /ADS 环境未打开/);
  assert.equal(initPrep.candidateListings.length, 2);
  assert.equal(initPrep.referenceImage, null);

  // 2) 手动选用候选 Listing #4567878411 -> 拉取同 Listing 图册并选出参考图+实拍图
  const selectedPrep = await api.rolePanel(session.id, 'updateMockupRefs', {
    designId: plan.id,
    action: 'selectListing',
    listingId: '4567878411',
  });
  assert.equal(selectedPrep.ok, true);
  assert.equal(selectedPrep.sourceListing.listingId, '4567878411');
  assert.equal(selectedPrep.referenceImage.listingId, '4567878411');
  assert.equal(selectedPrep.realPhotos.length, 2);
  assert.equal(selectedPrep.listingGalleryPhotos.length, 3);

  // 3) 从图册改选参考图为 #8
  const repickedPrep = await api.rolePanel(session.id, 'updateMockupRefs', {
    designId: plan.id,
    action: 'setReferenceFromGallery',
    photo: selectedPrep.listingGalleryPhotos.find(p => p.position === 8),
  });
  assert.equal(repickedPrep.ok, true);
  assert.equal(repickedPrep.referenceImage.imagePosition, 8);

  // 4) 删除第 1 张实拍图，再用本地图片上传替换剩下的实拍图
  const deletedRealPrep = await api.rolePanel(session.id, 'updateMockupRefs', {
    designId: plan.id,
    action: 'deleteRealPhoto',
    index: 0,
    currentRealPhotos: repickedPrep.realPhotos,
  });
  assert.equal(deletedRealPrep.ok, true);
  assert.equal(deletedRealPrep.realPhotos.length, 1);

  const uploadedRealPrep = await api.rolePanel(session.id, 'updateMockupRefs', {
    designId: plan.id,
    action: 'uploadRealPhoto',
    index: 0,
    name: 'my-axe-real.jpg',
    dataUrl: uploadedRealDataUrl,
    currentRealPhotos: deletedRealPrep.realPhotos,
  });
  assert.equal(uploadedRealPrep.ok, true);
  assert.equal(uploadedRealPrep.realPhotos.length, 1);
  assert.equal(uploadedRealPrep.realPhotos[0].source, 'user-upload');

  // 5) 删除参考图 -> ok: false + NO_REFERENCE_IMAGE，但仍停留在确认卡
  const deletedRefPrep = await api.rolePanel(session.id, 'updateMockupRefs', {
    designId: plan.id,
    action: 'deleteReference',
  });
  assert.equal(deletedRefPrep.ok, false);
  assert.equal(deletedRefPrep.code, 'NO_REFERENCE_IMAGE');
  assert.equal(deletedRefPrep.stage, 'awaiting_confirmation');
  assert.equal(deletedRefPrep.referenceImage, null);

  // 6) 上传本地参考图 1 -> 持久化落盘并在整套生图 v1 中真正传给 AI 生图
  const uploadedRef1Prep = await api.rolePanel(session.id, 'updateMockupRefs', {
    designId: plan.id,
    action: 'uploadReference',
    name: 'axe-cutter-v1.png',
    dataUrl: uploadedRef1DataUrl,
  });
  assert.equal(uploadedRef1Prep.ok, true);
  assert.equal(uploadedRef1Prep.referenceImage.source, 'user-upload');
  assert.ok(uploadedRef1Prep.referenceImage.workspaceRelPath);

  const v1 = await api.rolePanel(session.id, 'generateMockup', {
    designId: plan.id,
    confirm: true,
    confirmationToken: uploadedRef1Prep.confirmationToken,
  });
  assert.equal(v1.ok, true);
  assert.equal(v1.mockup.version, 1);
  assert.equal(v1.mockup.summary.realPhotoCount, 1);
  assert.equal(v1.mockup.referenceImage.source, 'user-upload');
  assert.ok(seenRefBuffers.length === 7);
  assert.deepEqual(seenRefBuffers[0], uploadedRef1Bytes);

  // 7) 再次上传替换本地参考图 2 并触发局部重绘 v2 -> 局部重绘必须使用最新的本地参考图 2
  const uploadedRef2Prep = await api.rolePanel(session.id, 'updateMockupRefs', {
    designId: plan.id,
    action: 'uploadReference',
    name: 'axe-cutter-v2.png',
    dataUrl: uploadedRef2DataUrl,
  });
  assert.equal(uploadedRef2Prep.ok, true);

  seenRefBuffers.length = 0;
  const v2 = await api.rolePanel(session.id, 'regenerateMockupSlots', {
    designId: plan.id,
    slotKeys: ['hero'],
    feedback: '按替换后的新参考图重绘主图',
    baseVersion: 1,
    confirm: true,
  });
  assert.equal(v2.ok, true);
  assert.equal(v2.mockup.version, 2);
  assert.equal(seenRefBuffers.length, 1);
  assert.deepEqual(seenRefBuffers[0], uploadedRef2Bytes);
});





