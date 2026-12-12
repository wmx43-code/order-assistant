import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { configureShopCacheDir } from '../app/shops/cache.mjs';
import { writeShopSettings, saveListingExample, findListingExample } from '../app/shops/shop-settings.mjs';
import { galleryAssetSet } from './shop-canva-project.mjs';

const actionsUrl = new URL('../app/tools/order-actions.mjs', import.meta.url).href;
const listing = { assets: [[1, '/one']], title: 'Scoop', images: [], dataUrl: 'data:image/jpeg;base64,AA==' };
const item = { sku: 'TKCOOK-CS', pieces: 1, listingId: '4571863048', font: 9, design: 2, text: 'Sample', defaults: [] };

test('复用本店已核对样例，缺素材登记时回到同一设计的原图比对', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'shop-canva-flow-test-'));
  const seen = [];
  configureShopCacheDir(dir);
  globalThis.shopProjectFlowTest = {
    listing,
    read: async (example, artwork) => {
      seen.push({example, artwork});
      if(globalThis.shopProjectFlowTest.stale)throw Error('旧版页面内容签名不符');
      return { ...example, font: 'Sample font', design: 'Sample icon', dataUrl: listing.dataUrl };
    },
  };
  const hooks = registerHooks({ resolve(specifier, context, next) {
    const result = next(specifier, context);
    if (context.parentURL !== actionsUrl) return result;
    let overrides;
    if (specifier.endsWith('/canva-editor.mjs')) {
      overrides = `export const readShopCanvaExample=(...args)=>globalThis.shopProjectFlowTest.read(...args);
        export const reviewedExample=()=>{throw Error('unscoped sample called');};
        export const canvaProjects=async ()=>globalThis.shopProjectFlowTest.cards ?? (globalThis.shopProjectFlowTest.allowSearch ? [{name:'DemoTemplate1.0',label:'DemoTemplate1.0',url:'https://www.canva.com/design/DADemoSource1/edit'}] : (()=>{throw Error('global search called');})());
        export const discoverShopExample=async card=>globalThis.shopProjectFlowTest.discover?.(card) ?? null;
        export const canvaPageIndex=async card=>{globalThis.shopProjectFlowTest.card=card;return {total:20,images:[]};};
        export const previewCanvaExample=async (template,item,signal,templateUrl,selected,scope)=>({
          template,templateUrl,projectShop:scope.projectShop,examplePage:selected.examplePage,
          charts:{font:{page:selected.fontPage},design:{page:selected.designPage}},dataUrl:globalThis.shopProjectFlowTest.listing.dataUrl,
        });
        export const resolveCanvaOptions=async (preview,canvaFont,canvaDesign)=>({canvaFont,canvaDesign,font:'Compared font',design:'Compared icon'});
        export const rememberCanvaExample=(...args)=>{globalThis.shopProjectFlowTest.saved=args;};
        export const createCanvaProof=(...args)=>globalThis.shopProjectFlowTest.prove(...args);`;
    } else if (specifier.endsWith('/order-artwork.mjs')) {
      overrides = 'export const listingOptions=async()=>globalThis.shopProjectFlowTest.listing;';
    }
    return overrides ? {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`export * from ${JSON.stringify(result.url)};${overrides}`)} : result;
  }});
  t.after(async () => {
    hooks.deregister();
    delete globalThis.shopProjectFlowTest;
    configureShopCacheDir(undefined);
    await rm(dir, { recursive: true, force: true });
  });
  const source = { id: 'DADemoSource1', name: 'DemoTemplate1.0', url: 'https://www.canva.com/design/DADemoSource1/edit' };
  const product = {
    sku: item.sku, pieces: 1, listingIds: [item.listingId], galleryAssetSet: galleryAssetSet(listing),
    pages: {example:{number:7,signature:'a'.repeat(64)},font:{number:12,signature:'b'.repeat(64)},design:{number:15,signature:'c'.repeat(64)}},
    options: {font:{9:4},design:{2:7}},
  };
  await writeFile(path.join(dir, 'canva-project-demokitchen.json'), JSON.stringify({
    version: 2, shopName: 'DemoKitchen', source, products: [product],
  }));
  writeShopSettings('env_demo_01', { canvaProject: source.name });
  const { orderActionStep } = await import(actionsUrl);
  const signal = new AbortController().signal;
  const session = (overrides={}) => ({
    history: [{role:'user',id:'current',text:'同意'}],
    orderAction: { action:'ship', stage:'listingApproval', envId:'env_demo_01', shopName:'DemoKitchen',
      orderId:'4274563743', index:0, items:[{...item,...overrides}], proofs:[], files:[],
      reviewed:{template:'旧素材',canvaFont:9,canvaDesign:2},
    },
  });
  const output = await orderActionStep(session(), {}, dir, signal);
  assert.equal(output.summary.stage, 'exampleApproval');
  assert.equal(output.summary.templateUrl, source.url);
  assert.equal(seen[0].example.canvaFont, 4);
  assert.equal(seen[0].example.canvaDesign, 7);
  globalThis.shopProjectFlowTest.stale=true;
  const stale = await orderActionStep(session(), {}, dir, signal);
  assert.deepEqual(stale.summary.projects,[source.name]);
  assert.equal(stale.summary.stage,'chooseTemplate');
  globalThis.shopProjectFlowTest.stale=false;
  const missing = session({design:3});
  const step = args => orderActionStep(missing,args,dir,signal,{batch:true});
  const comparison = await step({});
  assert.equal(comparison.summary.stage,'chooseTemplate');
  assert.deepEqual(comparison.summary.projects,[source.name]);
  await assert.rejects(step({template:'其他店铺素材'}),/请选择项目里与该商品匹配的模板/);
  await step({template:source.name});
  assert.deepEqual(globalThis.shopProjectFlowTest.card,{name:source.name,label:source.name,url:source.url,projectShop:'DemoKitchen'});
  await step({template:source.name,examplePage:7,fontPage:12,designPage:15});
  const verified = await step({canvaFont:4,canvaDesign:5});
  assert.equal(verified.summary.stage,'exampleApproval');
  assert.equal(verified.summary.projectShop,'DemoKitchen');
  assert.equal(verified.summary.templateUrl,source.url);
  assert.equal(verified.summary.canvaDesign,5);
  assert.equal(globalThis.shopProjectFlowTest.saved,undefined);
  assert.equal(findListingExample('env_demo_01',item.listingId),null);
  writeShopSettings('env_demo_01', { canvaProject: '另一份素材' });
  await assert.rejects(step({}),/店铺 Canva 项目设置已变更/);
  writeShopSettings('env_demo_01', { canvaProject: source.name });
  const pins={examplePage:7,fontPage:12,designPage:15};
  saveListingExample('env_demo_01',{listingId:item.listingId,canvaProject:source.name,canvaPages:pins,canvaNumbers:'F9=6 D2=3'});
  const pinned=session();
  const advance=()=>orderActionStep(pinned,{},dir,signal,{batch:true,reviewVisual:assert.fail});
  const selected=await advance();
  assert.equal(selected.summary.stage,'exampleApproval');
  assert.equal(selected.summary.canvaFont,6);
  assert.equal(selected.summary.canvaDesign,3);
  assert.equal(seen.length,3);
  assert.deepEqual([seen[2].example.canvaFont,seen[2].example.canvaDesign],[6,3]);
  globalThis.shopProjectFlowTest.prove=()=>{throw Error('原生图层未就绪');};
  await assert.rejects(advance(),/原生图层未就绪/);
  assert.equal(globalThis.shopProjectFlowTest.saved,undefined);
  globalThis.shopProjectFlowTest.prove=(...args)=>{
    assert.equal(args.at(-1),undefined);
    assert.deepEqual([args[1].font,args[1].design,args[1].pieces],[6,3,1]);
    return {dataUrl:listing.dataUrl,engravingUrl:listing.dataUrl,designName:pinned.orderAction.orderId,
      parts:1,font:'Script',family:'abc',design:'Star',designAsset:'star',sampleLayout:{verified:true}};
  };
  const preview=await advance();
  assert.equal(preview.summary.stage,'sample');
  assert.equal(preview.extraCaptures.length,1);
  assert.equal(globalThis.shopProjectFlowTest.saved[3].designAsset,'star');
  assert.equal(findListingExample('env_demo_01',item.listingId).canvaNumbers,'F9=6 D2=3');
  saveListingExample('env_demo_01',{listingId:item.listingId,remove:true});
  await rm(path.join(dir,'canva-project-demokitchen.json'));
  globalThis.shopProjectFlowTest.allowSearch=true;
  const noRegistry = await orderActionStep(session(),{},dir,signal);
  globalThis.shopProjectFlowTest.allowSearch=false;
  assert.deepEqual(noRegistry.summary.projects,[source.name]);
  const cards=[1,2].map(n=>({name:source.name,label:source.name+' ('+n+')',url:'https://www.canva.com/design/DAOther'+n+'/edit'}));
  globalThis.shopProjectFlowTest.cards=cards;
  const checked=[];
  const grid=Object.assign(Error('Canva 页面网格只加载了 0 / 35 页'),{code:'CANVA_GRID_INCOMPLETE'});
  globalThis.shopProjectFlowTest.discover=card=>{
    checked.push(card.label);
    if(card.label===cards[0].label)throw grid;
    return {template:card.name,templateUrl:card.url,projectShop:'DemoKitchen',examplePage:3,fontPage:7,designPage:10,canvaFont:1,canvaDesign:2};
  };
  const fallback=await orderActionStep(session({design:3}),{},dir,signal,{batch:true});
  assert.deepEqual(checked,cards.map(c=>c.label));
  assert.equal(fallback.summary.stage,'exampleApproval');
  assert.equal(fallback.summary.templateUrl,cards[1].url);
  globalThis.shopProjectFlowTest.discover=card=>{if(card.label===cards[0].label)throw grid;return null;};
  await assert.rejects(orderActionStep(session({design:3}),{},dir,signal,{batch:true}),err=>err.cause===grid && err.message.includes(cards[0].label));
  delete globalThis.shopProjectFlowTest.cards;
  writeShopSettings('env_demo_01', { canvaProject: null });
  const legacy = await orderActionStep(session(), {}, dir, signal);
  assert.equal(legacy.summary.template, '旧素材');
  assert.equal(seen.length,3);
});
