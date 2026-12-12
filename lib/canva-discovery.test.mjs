import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { chartGalleryIndices, discoveryCandidates, sameChartOption, sameGalleryPhoto } from './canva-discovery.mjs';

const images=[{alt:'A table of Font Options'},{alt:'Design Option'},{alt:'Item size'}];
const png=async image=>'data:image/png;base64,'+(await image.png().toBuffer()).toString('base64');
const blank=(width,height)=>sharp({create:{width,height,channels:3,background:'#fff'}});

test('只接受能在 Etsy 图册中唯一定位的两张表',()=>{
  assert.deepEqual(chartGalleryIndices({images}),{font:0,design:1});
  assert.equal(chartGalleryIndices({images:images.slice(1)}),null);
  assert.equal(chartGalleryIndices({images:[...images,images[1]]}),null);
});

test('缩略图数量或行数不完整就停止比对',async()=>{
  const dataUrl=await png(blank(1400,318));
  await assert.rejects(discoveryCandidates({images,dataUrl},{total:17,images:[dataUrl]}),/数量不完整/);
  await assert.rejects(discoveryCandidates({images,dataUrl},{total:15,images:[await png(blank(896,252))]}),/尺寸不完整/);
});

test('页码变化时从图册重新选择，整页相似但目标格被换过不能通过',async()=>{
  const chart=async (kind,changed=false)=>{
    const data=Buffer.alloc(280*280*3);
    for(let y=0;y<280;y++)for(let x=0;x<280;x++){
      const stripe=kind===0?x%60<12:kind===1?y%60<12:x+y<185;
      const mark=changed&&x>112&&x<168&&y>112&&y<168?!stripe:stripe;
      data.writeUIntBE(mark?0x202020:0xfff6e8,(y*280+x)*3,3);
    }
    return sharp(data,{raw:{width:280,height:280,channels:3}}).png().toBuffer();
  };
  const tiles=await Promise.all([chart(0),chart(1),chart(2)]);
  const listing={images,dataUrl:await png(blank(1400,318).composite(tiles.map((input,i)=>({input,left:280*i,top:0}))))};
  const grid=async order=>png(blank(896,252).composite(await Promise.all(order.map(async(n,i)=>({
    input:await sharp(tiles[n]).resize(220).png().toBuffer(),left:i*224+2,top:2,
  })))));
  for(const order of [[1,0,2],[2,1,0]]){
    const result=await discoveryCandidates(listing,{total:3,images:[await grid(order)]});
    assert.equal(result.font[0],order.indexOf(0)+1);
    assert.equal(result.design[0],order.indexOf(1)+1);
    assert.equal(result.photos[0].page,order.indexOf(2)+1);
  }
  const point={x:.5,y:.5};
  assert.equal(await sameGalleryPhoto(listing,2,await png(sharp(tiles[2]))),true);
  assert.equal(await sameGalleryPhoto(listing,2,await png(sharp(tiles[0]))),false);
  assert.equal(await sameChartOption(listing,'design',await png(sharp(tiles[1])),point),true);
  assert.equal(await sameChartOption(listing,'design',await png(sharp(await chart(1,true))),point),false);
  // Same selected artwork, but a replacement at its number position.
  const withLabel={x:.25,y:.25,label:{x:.5,y:.5}};
  assert.equal(await sameChartOption(listing,'design',await png(sharp(tiles[1])),withLabel),true);
  assert.equal(await sameChartOption(listing,'design',await png(sharp(await chart(1,true))),withLabel),false);
  assert.equal(await sameChartOption(listing,'design',await png(blank(640,640)),point),false);
});
