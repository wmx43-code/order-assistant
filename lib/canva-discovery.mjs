// Page numbers are only hints. Compare the shop's current contact sheet with
// the actual Etsy gallery, then check the original chart at the chosen cell.
import sharp from 'sharp';

const decode=url=>Buffer.from(url.split(',')[1], 'base64');
const raw=image=>image.removeAlpha().toColourspace('srgb').raw().toBuffer({resolveWithObject:true});

function thumbnail({data,info}, {x,y,w,h=w}) {
  if(!(w>0&&h>0&&x>=0&&y>=0&&x+w<=info.width&&y+h<=info.height))return null;
  const pixels=new Float32Array(32*32*3);
  let white=0,light=0,dark=0;
  for(let j=0;j<32;j++)for(let i=0;i<32;i++){
    const k=(j*32+i)*3;
    for(let dy=0;dy<4;dy++)for(let dx=0;dx<4;dx++){
      const row=Math.floor(y+(j+(dy+.5)/4)*h/32);
      const col=Math.floor(x+(i+(dx+.5)/4)*w/32);
      const start=(row*info.width+col)*3;
      for(let c=0;c<3;c++)pixels[k+c]+=data[start+c]/16;
    }
    const min=Math.min(pixels[k],pixels[k+1],pixels[k+2]);
    if(min>=247)white++;
    if(min>207&&pixels[k]>239)light++;
    if(pixels[k+1]<180)dark++;
  }
  return {pixels,white,light,dark};
}

function distance(a,b) {
  let delta=0;
  for(let i=0;i<a.length;i++)delta+=Math.abs(a[i]-b[i]);
  return delta/a.length;
}

export function chartGalleryIndices(listing) {
  const find=re=>{
    const indices=listing.images.flatMap(({alt},i)=>re.test(alt||'')?[i]:[]);
    return indices.length===1?indices[0]:-1;
  };
  const font=find(/\b(?:font|typeface) (?:options?|choices?|chart|styles?)\b|字体表/i);
  const design=find(/\b(?:design|icon|symbol|pattern) (?:options?|choices?|chart|styles?)\b|图案表/i);
  return font>=0&&design>=0&&font!==design?{font,design}:null;
}

// The first rows of readListing's sheet contain every photo, in gallery order.
const galleryRect=i=>({x:(i%5)*280,y:Math.floor(i/5)*318,w:280});
export async function discoveryCandidates(listing, {total,images}) {
  const indices=chartGalleryIndices(listing);
  if(!indices)return null;
  const gallery=await raw(sharp(decode(listing.dataUrl)));
  if(gallery.info.width!==1400)return null;
  const pages=[];
  if(!Number.isInteger(total)||total<1||images.length!==Math.ceil(total/16))throw Error('Canva 缩略图数量不完整');
  for(const [i,image] of images.entries()){
    const sheet=await raw(sharp(decode(image)));
    const count=Math.min(total-i*16,16);
    if(sheet.info.width!==896||sheet.info.height!==Math.ceil(count/4)*252)throw Error('Canva 缩略图尺寸不完整');
    for(let k=0;k<count;k++){
      const rect={n:i*16+k+1,x:k%4*224+2,y:Math.floor(k/4)*252+2,w:220};
      const entry=thumbnail(sheet,rect);
      if(entry?.dark>=12)pages.push({...entry,page:rect.n});
    }
  }
  const nearest=i=>{
    const source=thumbnail(gallery,galleryRect(i));
    if(!source||source.dark<12)return [];
    return pages.map(p=>({page:p.page,delta:distance(p.pixels,source.pixels)}))
      .sort((a,b)=>a.delta-b.delta);
  };
  const charts=kind=>nearest(indices[kind]).filter(p=>p.delta<14).map(p=>p.page);
  // Look for a close, unambiguous gallery image with a light background.
  // Its native product media ID has to recur on the editable sample page.
  const photos=[];
  for(let i=0;i<listing.images.length;i++){
    if(i===indices.font||i===indices.design)continue;
    const [best,next]=nearest(i);
    if(best?.delta<8&&(!next||next.delta-best.delta>3)&&pages.find(p=>p.page===best.page).light>250)photos.push({...best,index:i});
  }
  const samples=pages.filter(p=>p.white>=100&&p.dark>=45)
    .sort((a,b)=>Math.min(b.white,b.dark)-Math.min(a.white,a.dark)).map(p=>p.page);
  return {font:charts('font'),design:charts('design'),photos:photos.sort((a,b)=>a.delta-b.delta),samples};
}

export async function sameGalleryPhoto(listing,index,pageImage) {
  const [gallery,page]=await Promise.all([raw(sharp(decode(listing.dataUrl))),raw(sharp(decode(pageImage)))]);
  const actual=thumbnail(page,{x:0,y:0,w:page.info.width,h:page.info.height});
  const expected=thumbnail(gallery,galleryRect(index));
  return !!actual&&!!expected&&distance(expected.pixels,actual.pixels)<8;
}

function inkSimilarity(a,b,x=.5,y=.5,radius=.5) {
  let aa=0,bb=0,ab=0;
  for(let j=Math.max(0,Math.round(128*(y-radius)));j<Math.min(128,Math.round(128*(y+radius)));j++){
    for(let i=Math.max(0,Math.round(128*(x-radius)));i<Math.min(128,Math.round(128*(x+radius)));i++){
      const k=j*128+i,u=Math.max(0,210-a[k]),v=Math.max(0,210-b[k]);
      aa+=u*u;bb+=v*v;ab+=u*v;
    }
  }
  return aa&&bb?ab/Math.sqrt(aa*bb):0;
}

export async function sameChartOption(listing,kind,pageImage,point) {
  const index=chartGalleryIndices(listing)?.[kind];
  if(index==null||!(point?.x>0&&point.x<1&&point.y>0&&point.y<1))return false;
  const {x:left,y:top,w:width}=galleryRect(index);
  // JPEG decoder subsampling can erase tiny number strokes (e.g. F5).
  // Resample both crops from full resolution before comparing their ink.
  const ink=image=>image.resize(128,128,{fit:'fill',fastShrinkOnLoad:false}).greyscale().raw().toBuffer();
  const [a,b]=await Promise.all([
    ink(sharp(decode(listing.dataUrl)).extract({left,top,width,height:width})),
    ink(sharp(decode(pageImage))),
  ]);
  return inkSimilarity(a,b)>.94&&inkSimilarity(a,b,point.x,point.y,.075)>.95&&
    (!point.label||inkSimilarity(a,b,point.label.x,point.label.y,.028)>.90);
}
