import test from 'node:test';
import assert from 'node:assert/strict';
import {collectGridTiles,readGridTiles} from './canva-grid.mjs';

const instant={pause:async()=>{}};
test('同一网格 1 张图片加 34 个绘制较晚的 canvas，按实际页码合并，拒绝透明帧',async t=>{
  const original=globalThis.document;
  t.after(()=>{if(original)globalThis.document=original;else delete globalThis.document;});
  let round=0;
  const scroll={scrollTop:0,scrollHeight:1600,clientHeight:900,getBoundingClientRect:()=>({top:0,bottom:900})};
  const before=globalThis.getComputedStyle;
  globalThis.getComputedStyle=()=>({overflowY:'auto'});
  t.after(()=>{if(before)globalThis.getComputedStyle=before;else delete globalThis.getComputedStyle;});
  const cards=Array.from({length:35},(_,i)=>({
    ariaLabel:'第'+(i+1)+'页',parentElement:scroll,
    getBoundingClientRect:()=>({top:100,bottom:304,width:204,height:204}),
    querySelector:selector=>selector==='canvas' && i ? {page:i+1,width:204,height:204} :
      !i && selector.startsWith('img') ? {src:'image1',complete:true,naturalHeight:447,naturalWidth:447}:null,
  })).reverse();
  globalThis.document={querySelectorAll:()=>cards,createElement:()=>{
    let page;
    return {getContext:()=>({
      drawImage:c=>{page=c.page;},fillRect(){},
      getImageData:()=>({data:round<=3?[255,255,255,round===1?0:255]:[0,0,0,255]})
    }),toDataURL:()=>round===4?'stale':'canvas'+page};
  }};
  const pages=await collectGridTiles(35,(known,move)=>{
    assert.equal(move,null);
    round++;
    if(round>1)assert.deepEqual(known,[1]);
    return readGridTiles(known,move);
  },undefined,instant);
  assert.equal(round,6);
  assert.deepEqual(pages,Array.from({length:35},(_,i)=>i?'canvas'+(i+1):'image1'));
});

test('滚动合并分散的页码，保留缺口，禁止拿邻页或超范围页填充',async()=>{
  let position=0;
  const pages=await collectGridTiles(4,async(_known,move)=>{
    if(move==='top'){position=0;return true;}
    if(move==='next')return ++position<2;
    return {rows:position?[[4,'four'],[5,'other']]:[[1,'one'],[3,'three']]};
  },undefined,instant);
  assert.deepEqual(pages,['one',undefined,'three','four']);
});

test('网格加载期间停止应立即退出，未加载页面不加入结果',async()=>{
  const ctl=new AbortController();
  await assert.rejects(collectGridTiles(2,async()=>{ctl.abort();return {rows:[[1,'one']],pending:true};},ctl.signal,instant),{name:'AbortError'});
});

test('白色占位持续存在时只把空缺页交回原稿核实，不污染其他 34 页',async()=>{
  let clock=0;
  const pages=await collectGridTiles(35,async known=>{
    const rows=Array.from({length:35},(_,i)=>[i+1,'tile'+(i+1),true])
      .filter(([n])=>n!==31&&!known.includes(n));
    return {rows,pending:true};
  },undefined,{now:()=>clock,pause:async ms=>{clock+=ms;}});
  assert.deepEqual(pages.flatMap((url,i)=>url?[]:[i+1]),[31]);
  assert.equal(pages[31],'tile32');
  assert.ok(clock>=4000 && clock<5000);
});
