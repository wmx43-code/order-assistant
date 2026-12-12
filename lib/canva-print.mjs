// The editor mounts an accessibility layer before it finishes painting the images.
// Verify the live image and text nodes independently before cloning a page for print.
export function printPageReady(number, imageCount, text) {
  const page=document.querySelector(`[id^=accessibility_dom][aria-label="第${number}页"]`);
  let box=page,art;
  while(box && !(art=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  if(!art || box.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]').length!==1)return false;
  const images=[...art.querySelectorAll('img,canvas,svg')].filter(el=>el.tagName.toLowerCase()!=='svg'||(!el.parentElement?.closest('svg')&&el.querySelector('path,circle,rect,polygon,polyline,line,ellipse,use,image')));
  const visible=el=>{
    for(let e=el;e&&e!==art.parentElement;e=e.parentElement){
      const style=getComputedStyle(e);
      if(style.display==='none'||style.visibility==='hidden'||Number(style.opacity)<.1)return false;
    }
    return el.getBoundingClientRect().width>0;
  };
  const words=value=>value.replace(/\s+/gu,'');
  const actual=[...art.querySelectorAll('p[style*="font-family"]')].filter(visible).map(p=>p.innerText).join('');
  return words(actual).includes(words(text)) && images.filter(i=>visible(i)&&(i.tagName==='CANVAS'?i.width>1&&i.height>1:i.tagName.toLowerCase()==='svg'?i.getBoundingClientRect().height>1:i.complete&&i.naturalWidth>1)).length>=imageCount;
}
