import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCanvaTabCleanup } from './canva-tab-cleanup.mjs';

function fixture() {
  const reg = createCanvaTabCleanup(), closed = [];
  const slots = { 'shopSearch:0':'search', 'shopProduction:0':'draft', 'shopSearch:1':'other',
    'shopProduction:1':'next', shopSearch:'library', production:'manual', shopHome:'changed' };
  const urls = { search:'projects/search?query=40001', draft:'design/one/edit',
    other:'projects/search?query=40002', next:'design/two/edit', library:'projects/search?query=test',
    manual:'design/one/edit', changed:'' };
  const pages = Object.entries(urls).map(([id, url]) => ({id, url:'https://www.canva.com/'+url}));
  for (const page of pages) {
    if (page.id !== 'manual') reg.created(page.id);
    reg.arrived(page);
  }
  pages.at(-1).url = 'https://www.canva.com/design/manual/edit';
  return { reg, closed, slots, clean: overrides => reg.clean({
    orderId:'40001',designPath:'/design/one/edit',pages:async()=>pages,slots,
    protectedTab:()=>false,saved:async()=>true,close:async tab=>{closed.push(tab.id);return true;},...overrides,
  }) };
}

test('已保存订单只清理工作台创建的匹配页面，保留同地址手动页、预热页、其他订单及手动切换页',async()=>{
  const {clean,closed,slots}=fixture();
  await clean();
  await clean();
  assert.deepEqual(closed,['search','draft','library']);
  assert.equal(slots.production,'manual');
  assert.equal(slots['shopProduction:0'],null);
  assert.equal(slots['shopProduction:1'],'next');
});
test('并行调用、尚未保存和受保护页面都留在浏览器内，关闭异常不影响保存结果',async()=>{
  const {reg,clean,closed}=fixture();
  await reg.using(['shopSearch:0','shopSearch'],()=>clean({saved:async()=>false}));
  await clean({protectedTab:id=>id==='draft',close:async()=>{throw Error('closed elsewhere');}});
  assert.deepEqual(closed,[]);
  await clean({protectedTab:id=>id==='draft'});
  assert.deepEqual(closed,['search','library']);
  await clean();
  assert.deepEqual(closed,['search','library','draft']);
});
