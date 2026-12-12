import { setTimeout as delay } from 'node:timers/promises';

// Runs in the source tab. Canva can mix remote images and locally painted
// canvas thumbnails in one grid. Copy pixels while each tile is mounted.
export function readGridTiles(known, move) {
  const cards=[];
  for(const button of document.querySelectorAll('button[aria-label]')){
    const match=button.ariaLabel.match(/^(?:第\s*(\d+)\s*页|Page\s+(\d+))$/i);
    if(match)cards.push({button,page:Number(match[1]||match[2])});
  }
  if(!cards.length)return null;
  let scroll=cards[0].button.parentElement;
  while(scroll&&!(scroll.scrollHeight>scroll.clientHeight+20&&/auto|scroll/.test(getComputedStyle(scroll).overflowY)))scroll=scroll.parentElement;
  if(move){
    if(!scroll)return false;
    const previous=scroll.scrollTop;
    scroll.scrollTop=move==='top'?0:previous+scroll.clientHeight*.75;
    return scroll.scrollTop!==previous;
  }

  const {top,bottom}=scroll?.getBoundingClientRect()||{top:0,bottom:innerHeight};
  const rows=[],seen=new Set(known);
  let pending=false;
  for(const {button,page} of cards){
    if(seen.has(page))continue;
    const rect=button.getBoundingClientRect();
    if(rect.width<24||rect.height<24)continue;
    const image=button.querySelector('img[src]');
    if(image?.complete&&image.naturalWidth>24&&image.naturalHeight>24&&(image.currentSrc||image.src)){
      rows.push([page,image.currentSrc||image.src]);
      continue;
    }
    const source=button.querySelector('canvas');
    if(source?.width>24&&source.height>24){
      try {
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=224;
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        ctx.drawImage(source,0,0,224,224);
        // Canva first inserts a transparent canvas, then paints white before
        // the artwork arrives. Neither placeholder is a verified thumbnail.
        const pixels=ctx.getImageData(0,0,224,224).data;
        let painted=false;
        for(let i=0;i<pixels.length;i+=4){
          if(pixels[i+3]>32 && Math.min(pixels[i],pixels[i+1],pixels[i+2])<245){painted=true;break;}
        }
        if(painted){
          ctx.globalCompositeOperation='destination-over';
          ctx.fillStyle='#fff';
          ctx.fillRect(0,0,224,224);
          rows.push([page,canvas.toDataURL('image/png'),true]);
          continue;
        }
        // Offscreen tiles may also be present in a non-virtualized grid.
        pending=true;
      } catch {
        // A tile that cannot be read can still be opened in the normal editor.
      }
    }
    if(rect.bottom>top&&rect.top<bottom)pending=true;
  }
  return {rows,pending};
}

export async function collectGridTiles(total,read,signal,{pause=delay,now=Date.now}={}){
  const found=new Map(),painted=new Map();
  const end=now()+40000;
  let waitUntil=now()+12000,pass=0;
  while(found.size<total && now()<end){
    signal?.throwIfAborted();
    const result=await read([...found.keys()],null);
    let confirming=false;
    for(const [page,url,isCanvas] of result?.rows||[]){
      if(!Number.isSafeInteger(page)||page<1||page>total||!url||found.has(page))continue;
      if(isCanvas && painted.get(page)!==url){
        painted.set(page,url);
        confirming=true;
        continue;
      }
      found.set(page,url);
      if(total-found.size<=4)waitUntil=Math.min(waitUntil,now()+4000);
      painted.delete(page);
    }
    if(found.size===total)break;
    if(!confirming && result?.pending && total-found.size<=4 && now()>=waitUntil)break;
    if(!confirming && ((result && !result.pending) || now()>=waitUntil)){
      // Overlap viewports, then make one more pass for late/virtualized pages.
      if(!await read([],'next')){
        if(pass++ || !await read([],'top'))break;
      }
      waitUntil=now()+3000;
    }
    await pause(200,undefined,{signal});
  }
  signal?.throwIfAborted();
  return Array.from({length:total},(_,i)=>found.get(i+1));
}
