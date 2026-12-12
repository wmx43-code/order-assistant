// These two clipboard events are local to the editor. They leave the system clipboard alone.
export function copySelection() {
  const data = new DataTransfer();
  document.activeElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
  const raw = data.getData('application/x-canva');
  if (!raw) throw Error('Canva 未提供所选素材的原生副本');
  return JSON.parse(raw);
}
export function pasteSelection(clip) {
  const data = new DataTransfer();
  data.setData('application/x-canva', JSON.stringify({...clip,b:Date.now()}));
  document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}

export function hasArtworkIcon(item) {
  return item.category !== 'crystal-label' || !item.defaults?.includes('Design');
}

export function templateLayout(pieces,number,withIcon=true) {
  const page = document.querySelector(`[id^=accessibility_dom][aria-label="第${number}页"]`);
  let box=page,canvas;
  while(box && !(canvas=box.querySelector('[lang][style*="width:"][style*="height:"]')))box=box.parentElement;
  if(!canvas || box.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]').length!==1)return null;
  const layers = [...(page?.querySelectorAll('[aria-roledescription]') || [])];
  const countAny = (...types) => layers.filter(el => types.includes(el.ariaRoleDescription)).length;
  const textCount = countAny('文字素材', 'Text');
  const photoLayers = countAny('图片', 'Image');
  const graphicLayers = countAny('图形', 'Graphic');
  const iconCount = withIcon ? pieces : 0;
  const hasIcons = graphicLayers + photoLayers >= 1 + iconCount;
  if (textCount !== pieces || photoLayers < 1 || (!hasIcons && graphicLayers > 0) || (!withIcon && graphicLayers)) return null;
  const paragraphs = [...canvas.querySelectorAll('p[style*="font-family"]')].filter(p => p.getBoundingClientRect().width > 1);
  if (!paragraphs.length) return null;
  let root = paragraphs[0].closest('[style*="touch-action"]');
  while (root && !(root.lang && root.style.width && root.style.height)) root = root.parentElement;
  if (!root) return null;
  const r = root.getBoundingClientRect();
  const rows = [];
  const textFrames=new Set(paragraphs.map(p=>p.closest('[role=presentation][style*="width:"]')||p));
  for (const frame of textFrames) {
    const t = frame.getBoundingClientRect();
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, lineCount = 0;
    for (const p of frame.querySelectorAll('p[style*="font-family"]')) {
      if (!p.innerText.trim()) continue;
      lineCount++;
      const rng = document.createRange();
      rng.selectNodeContents(p);
      const b = rng.getBoundingClientRect();
      if (b.width > 1 && b.height > 1) {
        left = Math.min(left, b.left); right = Math.max(right, b.right);
        top = Math.min(top, b.top); bottom = Math.max(bottom, b.bottom);
      }
    }
    const box = Number.isFinite(left) ? { left, right, top, bottom } : t;
    const x = ((box.left + box.right) / 2 - r.x) / r.width;
    const y = ((box.top + box.bottom) / 2 - r.y) / r.height;
    const w = (box.right - box.left) / r.width;
    const h = (box.bottom - box.top) / r.height;
    // A multiline text object in the example becomes a single line in the proof.
    const prev = rows.find(row => Math.abs(row.x - x) < .015 && Math.abs(row.y - y) < .035);
    if (!prev) rows.push({ x, y, w, h, lines: Math.max(1, lineCount), left: (box.left - r.x) / r.width, right: (box.right - r.x) / r.width, top: (box.top - r.y) / r.height, bottom: (box.bottom - r.y) / r.height });
  }
  rows.sort((a, b) => a.y - b.y || a.x - b.x);
  const tooClose = rows.some((v, i) => rows.slice(0, i).some(prev => Math.hypot(v.x - prev.x, v.y - prev.y) < .05));
  if (rows.length !== pieces || tooClose || rows.some(v => v.x < .05 || v.x > .95 || v.y < 0 || v.y > 1 || v.w > .85)) return null;
  return { rows, parts: pieces, photoCount: hasIcons ? photoLayers + graphicLayers - iconCount : photoLayers, hasIcons, clip: { x:r.x,y:r.y,width:r.width,height:r.height }, point:{x:r.x+rows[0].x*r.width,y:r.y+rows[0].y*r.height} };
}

// Native images retain their transparent border. Position and scale their visible ink.
const fullFrame={left:0,top:0,width:1,height:1};
// A slight overshoot keeps thin graphic strokes legible beside a capital letter.
const singleIconHeight=metrics=>metrics.capHeight*1.06;
function placeIcon(icon,ink,left,centre,height) {
  const scale=height/(icon.C*ink.height), width=icon.D*scale, frameHeight=icon.C*scale;
  for (const key of ['A','B','C','D']) if (typeof icon.a.B.B[key]==='number') icon.a.B.B[key]*=scale;
  Object.assign(icon,{A:centre-frameHeight*(ink.top+ink.height/2),B:left-width*ink.left,C:frameHeight,D:width,E:0});
}

function setTextRuns(text, paragraphs, style, end, compactQuotes) {
  const length=paragraphs.join('').length;
  if(compactQuotes)style.q='none';
  text.a.C={A:paragraphs,B:[length],C:[style,end],D:[0,length]};
  text.b={A:paragraphs.map(p=>p.length)};
}

function collectEngravingLines(clip) {
  const lines = [];
  const visit = (nodes, offsetX = 0, offsetY = 0) => {
    for (const e of nodes) {
      if (e['A?'] === 'H' && Array.isArray(e.c)) visit(e.c, offsetX + (e.B || 0), offsetY + (e.A || 0));
      if (e['A?'] === 'K') lines.push({ text: e, nodes, offsetX, offsetY });
    }
  };
  visit(clip.A);
  return lines;
}

export function elementVisualBounds(e, offsetX = 0, offsetY = 0) {
  const x = (e.B || 0) + offsetX;
  const y = (e.A || 0) + offsetY;
  const w = e.D || 0;
  const h = e.C || 0;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const angle = e.E || 0;
  const rad = angle * Math.PI / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const visW = w * cos + h * sin;
  const visH = w * sin + h * cos;
  return { left: cx - visW / 2, top: cy - visH / 2, right: cx + visW / 2, bottom: cy + visH / 2, width: visW, height: visH, cx, cy, angle };
}

export function collectProductPhotos(clip, iconElements = new Set()) {
  const photos = [];
  const visit = (nodes, offsetX = 0, offsetY = 0) => {
    for (const e of nodes) {
      if (e['A?'] === 'H' && Array.isArray(e.c)) visit(e.c, offsetX + (e.B || 0), offsetY + (e.A || 0));
      if (e['A?'] === 'I' && !iconElements.has(e) && ((e.D || 0) >= clip.B * .16 || (e.C || 0) >= clip.C * .16)) {
        photos.push({ element: e, offsetX, offsetY, bounds: elementVisualBounds(e, offsetX, offsetY) });
      }
    }
  };
  visit(clip.A || []);
  return photos;
}

function findAnchorProduct(photos, pageBox, clip) {
  if (!photos.length) {
    return { index: -1, photo: null, bounds: { left: 0, top: 0, right: clip.B, bottom: clip.C, width: clip.B, height: clip.C, cx: clip.B / 2, cy: clip.C / 2, angle: 0 } };
  }
  const bx = (pageBox.left + pageBox.right) / 2;
  const by = pageBox.centreY;
  let bestIdx = 0;
  let bestScore = Infinity;
  for (let i = 0; i < photos.length; i++) {
    const b = photos[i].bounds;
    const dx = bx < b.left ? b.left - bx : bx > b.right ? bx - b.right : 0;
    const dy = by < b.top ? b.top - by : by > b.bottom ? by - b.bottom : 0;
    const outsidePenalty = (dx > 0 || dy > 0) ? 10000 + Math.hypot(dx, dy) * 20 : 0;
    const centerDist = Math.abs(by - b.cy) * 2 + Math.abs(bx - b.cx) * .25;
    const score = outsidePenalty + centerDist;
    if (score < bestScore) { bestScore = score; bestIdx = i; }
  }
  return { index: bestIdx, photo: photos[bestIdx], bounds: photos[bestIdx].bounds };
}

export function groupCentreY(clip) {
  let top = Infinity, bottom = -Infinity;
  for (const e of clip.A || []) {
    top = Math.min(top, e.A || 0);
    bottom = Math.max(bottom, (e.A || 0) + (e.C || 0));
  }
  return Number.isFinite(top) && clip.C ? (top + bottom) / 2 / clip.C : 0.5;
}

function findMatchingIcon(text, nodes, clip, used, strict) {
  const leftText = text.B || 0, cy = (text.A || 0) + text.C / 2;
  const candidates = nodes.filter(e => e['A?'] === 'I' && !used.has(e) && e.D < clip.B * .16 && e.C < clip.C * .16 && Math.abs((e.A || 0) + e.C / 2 - cy) < Math.max(text.C * 1.6, (e.C || 0) * 1.6));
  if (strict && candidates.length > 1) throw Error('店铺样例文字旁有多个图案，无法唯一核实对应图层');
  const dist = e => Math.abs((e.A || 0) + e.C / 2 - cy) * 2 + Math.abs((e.B || 0) + e.D / 2 - leftText - text.D / 2);
  return candidates.sort((a, b) => dist(a) - dist(b))[0];
}

// When a valid example page only has product photo + editable text (0 icon layers on the sample),
// synthesize a virtual icon slot anchored to the text so the buyer's selected icon can be inserted cleanly.
function syntheticIconSlot(text) {
  const iconH = Math.max(10, (text.C || 0) * .85);
  const cx = (text.B || 0) + (text.D || 0) / 2;
  const cy = (text.A || 0) + (text.C || 0) / 2;
  const angle = text.E || 0;
  const rad = angle * Math.PI / 180;
  const offset = (text.D || 0) >= iconH * 3
    ? (text.D || 0) / 2 - iconH / 2
    : (text.D || 0) / 2 + iconH * .72;
  const icx = cx + offset * Math.cos(rad);
  const icy = cy + offset * Math.sin(rad);
  return {
    A: icy - iconH / 2,
    B: icx - iconH / 2,
    C: iconH,
    D: iconH,
    E: angle,
    synthetic: true,
  };
}

// Compute each engraving box directly from the example page's original text and icon elements,
// and express it in normalized coordinates relative to its owning product photo.
export function engravingBoxes(clip, exampleRows = null, withIcon = true, strict = false) {
  const lines = collectEngravingLines(clip);
  const used = new Set();
  const usedRows = new Set();
  const matched = lines.map(line => {
    let old = withIcon ? findMatchingIcon(line.text, line.nodes, clip, used, strict) : null;
    if (withIcon && !old) old = syntheticIconSlot(line.text);
    if (old && !old.synthetic) used.add(old);
    return { ...line, old };
  });
  const photos = collectProductPhotos(clip, used);
  return matched.map(({ text, nodes, offsetX, offsetY, old }) => {
    const clipCy = ((text.A || 0) + text.C / 2 + offsetY) / clip.C;
    const clipCx = ((text.B || 0) + text.D / 2 + offsetX) / clip.B;
    const row = Array.isArray(exampleRows)
      ? exampleRows.filter(r => !usedRows.has(r)).sort((a, b) => Math.hypot(a.y - clipCy, (a.x - clipCx) * .25) - Math.hypot(b.y - clipCy, (b.x - clipCx) * .25))[0]
      : null;
    if (row) usedRows.add(row);
    const tLeft = row?.left != null ? row.left * clip.B - offsetX : (text.B || 0);
    const tRight = row?.right != null ? row.right * clip.B - offsetX : (text.B || 0) + text.D;
    const tTop = row?.top != null ? row.top * clip.C - offsetY : (text.A || 0);
    const tBottom = row?.bottom != null ? row.bottom * clip.C - offsetY : (text.A || 0) + text.C;
    const tW = tRight - tLeft, tH = tBottom - tTop, tCy = (tTop + tBottom) / 2;
    const icon = old || { A: tTop, B: tLeft, C: tH, D: tW };
    const iLeft = icon.B || 0, iRight = iLeft + icon.D, iTop = icon.A || 0, iBottom = iTop + icon.C, iCy = (iTop + iBottom) / 2;
    // Require substantial vertical overlap (not a 1px grazing touch) to trust text & icon as co-aligned.
    // When template text has drifted away from its icon (e.g. centered on the canvas), anchor to the icon's band.
    const vOverlap = Math.min(iBottom, tBottom) - Math.max(iTop, tTop);
    const aligned = vOverlap >= Math.min(tH, icon.C) * .35 && Math.abs(iCy - tCy) <= Math.max(tH, icon.C) * .65;
    let left, right, centreY;
    if (aligned) {
      left = Math.min(tLeft, iLeft);
      right = Math.max(tRight, iRight);
      centreY = Math.abs(iCy - tCy) <= Math.max(tH, icon.C) * .35 ? (tCy + iCy) / 2 : tCy;
    } else {
      centreY = iCy;
      if (tLeft + tW / 2 <= iLeft + icon.D / 2) {
        right = iRight;
        left = Math.max(-offsetX, iLeft - tW - icon.D * .35);
      } else {
        left = iLeft;
        right = Math.min(clip.B - offsetX, iRight + tW + icon.D * .35);
      }
    }
    const span = right - left;
    const rawHeight = aligned ? Math.max(tH, icon.C) : icon.C;
    const height = lines.length > 1 && rawHeight < span * .08 ? Math.min(rawHeight * 1.45, span * .09) : rawHeight;
    const multiline = (row?.lines || text.a?.C?.A?.length || 1) > 1;
    const pageBox = { left: left + offsetX, right: right + offsetX, centreY: centreY + offsetY };
    const anchor = findAnchorProduct(photos, pageBox, clip);
    const pb = anchor.bounds;
    const rotation = Math.abs(text.E || 0) <= 25 ? (text.E || 0) : 0;
    const rel = {
      left: pb.width > 0 ? (pageBox.left - pb.left) / pb.width : pageBox.left / clip.B,
      right: pb.width > 0 ? (pageBox.right - pb.left) / pb.width : pageBox.right / clip.B,
      centreY: pb.height > 0 ? (pageBox.centreY - pb.top) / pb.height : pageBox.centreY / clip.C,
      height: pb.height > 0 ? height / pb.height : height / clip.C,
      rotation,
    };
    return { text, nodes, offsetX, offsetY, old, left, right, span, centreY, pageCentreY: (centreY + offsetY) / clip.C, pageLeft: (left + offsetX) / clip.B, pageRight: (right + offsetX) / clip.B, height, multiline, productIndex: anchor.index, product: anchor.photo, productBounds: pb, rel };
  });
}

// Detect a multi-row 1-piece sample sheet (e.g., 6 stacked Pizza Cutters sharing the same product photo
// asset on one square page) and extract one clean single-piece sample descriptor for `readShopSample`.
export function extractRepeatedSingleSample(clip) {
  if (!clip || !Array.isArray(clip.A) || !clip.A.length || clip.B !== clip.C || !(clip.B > 0)) return null;
  let boxes;
  try {
    boxes = engravingBoxes(clip, null, true, false);
  } catch {
    return null;
  }
  if (boxes.length < 2 || boxes.some(box => !box.product?.element)) return null;
  const distinctPhotos = new Set(boxes.map(box => box.product.element));
  if (distinctPhotos.size !== boxes.length) return null;
  const assetCounts = new Map();
  for (const box of boxes) {
    const asset = box.product.element.a?.B?.A?.A;
    if (asset) assetCounts.set(asset, (assetCounts.get(asset) || 0) + 1);
  }
  let repeatedAsset = null;
  let maxCount = 0;
  for (const [asset, count] of assetCounts) {
    if (count > maxCount) { maxCount = count; repeatedAsset = asset; }
  }
  if (maxCount < 2 || !repeatedAsset) return null;
  const topIndexOf = target => clip.A.findIndex(node => {
    if (node === target) return true;
    if (node?.['A?'] === 'H' && Array.isArray(node.c)) {
      const stack = [...node.c];
      while (stack.length) {
        const cur = stack.pop();
        if (cur === target) return true;
        if (cur?.['A?'] === 'H' && Array.isArray(cur.c)) stack.push(...cur.c);
      }
    }
    return false;
  });
  for (const box of boxes) {
    const photo = box.product.element;
    if (photo.a?.B?.A?.A !== repeatedAsset) continue;
    const photoIdx = clip.A.indexOf(photo);
    if (photoIdx < 0) continue;
    const textTopIdx = topIndexOf(box.text);
    if (textTopIdx < 0 || textTopIdx === photoIdx) continue;
    const hasRealIcon = Boolean(box.old && !box.old.synthetic);
    const iconTopIdx = hasRealIcon ? topIndexOf(box.old) : -1;
    if (hasRealIcon && (iconTopIdx < 0 || iconTopIdx === photoIdx)) continue;
    const indices = [...new Set([photoIdx, textTopIdx, ...(iconTopIdx >= 0 ? [iconTopIdx] : [])])];
    const groupedMark = clip.A[textTopIdx]?.['A?'] === 'H';
    const iconAsset = hasRealIcon && !groupedMark ? (box.old.a?.B?.A?.A || null) : null;
    const singleClip = { ...clip, A: indices.map(i => clip.A[i]) };
    try {
      const verified = engravingBoxes(singleClip, null, true, true);
      if (verified.length !== 1 || !verified[0].product) continue;
    } catch {
      continue;
    }
    return {
      indices,
      photoAsset: repeatedAsset,
      ...(iconAsset && { iconAsset }),
      ...(groupedMark && { groupedMark: true }),
      ...(!hasRealIcon && { noIcon: true }),
    };
  }
  return null;
}

function transformProductPhoto(photo, clip, adjustment) {
  if (!photo?.element) return;
  const dx = (adjustment.productOffsetX || 0) * clip.B;
  const dy = (adjustment.productOffsetY || 0) * clip.C;
  const pScale = Number.isFinite(adjustment.productScale) && adjustment.productScale > 0 ? Math.max(.6, Math.min(1.4, adjustment.productScale)) : 1;
  if (!dx && !dy && pScale === 1) return;
  const e = photo.element;
  const cx = (e.B || 0) + (e.D || 0) / 2 + dx;
  const cy = (e.A || 0) + (e.C || 0) / 2 + dy;
  const newW = (e.D || 0) * pScale;
  const newH = (e.C || 0) * pScale;
  if (pScale !== 1 && e.a?.B?.B) {
    for (const key of ['A', 'B', 'C', 'D']) if (typeof e.a.B.B[key] === 'number') e.a.B.B[key] *= pScale;
  }
  e.B = cx - newW / 2;
  e.A = cy - newH / 2;
  e.D = newW;
  e.C = newH;
}

function artworkBounds(bounds) {
  const left = Math.min(...bounds.map(b => b.left));
  const right = Math.max(...bounds.map(b => b.right));
  const top = Math.min(...bounds.map(b => b.top));
  const bottom = Math.max(...bounds.map(b => b.bottom));
  return { left, top, width:right-left, height:bottom-top, x:(left+right)/2, y:(top+bottom)/2 };
}

// Match the production engraving's span before the switch to the shop sample layout.
const engravingSpan = .825;

function textInkBounds(text, typography) {
  const style=text.a.C.C.find(run=>typeof run.C==='string');
  const paragraphs=text.a.C.A.map(line=>line.replace(/\n$/u,''));
  const lines=paragraphs.map(line=>typography?.[line]).map((ink,i)=>ink??{
    advance:100*text.e/parseFloat(style.G)*Math.min(1,paragraphs[i].length/24),
    left:0,right:100*text.e/parseFloat(style.G)*Math.min(1,paragraphs[i].length/24),
  });
  const scale=parseFloat(style.G)/100*text.D/text.e;
  const align=style.c==='right'?1:style.c==='center'?.5:0;
  const height=text.C/lines.length;
  const edges=lines.flatMap((line,i)=>{
    if (!paragraphs[i].trim()) return [];
    const start=(text.D-line.advance*scale)*align;
    const baseline=(i+.5)*height+((line.fontAscent??80)-(line.fontDescent??20))*scale/2;
    return [{left:start+line.left*scale,right:start+line.right*scale,
      top:baseline-(line.ascent??75)*scale,bottom:baseline+(line.descent??10)*scale}];
  });
  const ink=artworkBounds(edges);
  const angle=(text.E||0)*Math.PI/180;
  const dx=ink.x-text.D/2,dy=ink.y-text.C/2;
  return elementVisualBounds({...text,D:ink.width,C:ink.height,
    B:(text.B||0)+(text.D-ink.width)/2+dx*Math.cos(angle)-dy*Math.sin(angle),
    A:(text.A||0)+(text.C-ink.height)/2+dx*Math.sin(angle)+dy*Math.cos(angle)});
}

function graphicInkBounds(frame,ink) {
  if(!ink||Math.abs((frame.angle-ink.angle+540)%360-180)>.01)return frame;
  const left=frame.left+frame.width*ink.left,top=frame.top+frame.height*ink.top;
  const width=frame.width*ink.width,height=frame.height*ink.height;
  return {left,top,width,height,right:left+width,bottom:top+height,cx:left+width/2,cy:top+height/2};
}

const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));

function fitShopMark(text,icon,originalIcon,lines,advance,metrics,sourceTypography,style,end,aesthetic) {
  const sourceSize=parseFloat(style.G);
  const referenceStyle=text.a.C.C.find(run=>typeof run.C==='string');
  const referenceLines=text.a.C.A.map(line=>line.replace(/\n$/u,''));
  const referenceInk=textInkBounds(text,sourceTypography?.[JSON.stringify([referenceStyle.C,referenceLines])]);
  const referenceIcon=elementVisualBounds(originalIcon);
  const region=artworkBounds([referenceInk,referenceIcon]);
  const leftGap=Math.max(referenceIcon.left-referenceInk.right,referenceInk.left-referenceIcon.right);
  const spacing=originalIcon.synthetic?.22:clamp(leftGap/referenceInk.height,.14,.36);
  const vertical=clamp((referenceIcon.cy-referenceInk.cy)/referenceInk.height,-.12,.12);
  const nativeScale=text.D/text.e;
  const sampleLineHeight=text.f/referenceLines.length/sourceSize;
  const typography=Object.fromEntries(lines.map(line=>[line,metrics.inkLines?.[line]??{advance,left:0,right:advance}]));
  const inkSize=Math.max(...Object.values(typography).map(line=>(line.ascent??75)+(line.descent??10)));
  const lineHeight=lines.length===1?sampleLineHeight:Math.max(sampleLineHeight,(metrics.lineHeight??0)/100,inkSize/100*1.15);
  if(lines.length>1)style.Y=`${lineHeight}em`;
  const textHeight=(inkSize/100+(lines.length-1)*lineHeight)*nativeScale;
  // Short names can use the full height of the reference artwork band. Longer
  // names use the same band and shrink by width without reflowing in Canva.
  const targetHeight=Math.max(referenceInk.height,Math.min(referenceIcon.height*.9,referenceInk.height*1.3));
  let size=targetHeight/textHeight*(aesthetic?.textScale??1);
  let iconBounds=elementVisualBounds(icon);
  const gapRatio=clamp(spacing*(aesthetic?.gapScale??1),.06,.55);
  const setSize=()=>{
    text.e=Math.ceil(advance*size/100*1.12+2);
    text.D=text.e*nativeScale;
    text.f=lineHeight*lines.length*size;
    text.C=text.f*nativeScale;
    style.G=`${size}px`;
    setTextRuns(text,lines.map(line=>line+'\n'),style,end,metrics.compactQuotes);
  };
  setSize();
  let ink=textInkBounds(text,typography);
  // A long inscription can make the original icon dominate the whole line.
  // Fit both together, maintaining aspect ratio and the original text breaks.
  const lineWidth=ink.width+ink.height*gapRatio;
  const fit=Math.min(1,region.height/ink.height);
  const iconCap=1.65*ink.height/iconBounds.height;
  const scale=Math.min(fit,Math.max((region.width-iconBounds.width)/lineWidth,
    region.width/(lineWidth+iconBounds.width*iconCap)));
  const iconScale=Math.min(1,scale*iconCap);
  if(iconScale<1){
    icon.D*=iconScale;
    icon.C*=iconScale;
    iconBounds=elementVisualBounds(icon);
  }
  size*=scale;
  if(!(size>0&&Number.isFinite(size)))throw Error('无法在样例可刻区域内排入订单文字');
  setSize();
  ink=textInkBounds(text,typography);
  const riseRoom=Math.max(0,region.height-(iconBounds.height+ink.height)/2);
  const dy=clamp(vertical*ink.height,-riseRoom,riseRoom);
  icon.B+=ink.right+ink.height*gapRatio-iconBounds.left;
  icon.A+=ink.cy+dy-iconBounds.cy;
  const pair=artworkBounds([ink,elementVisualBounds(icon)]);
  const widthRoom=Math.max(0,(region.width-pair.width)/2);
  const dx=clamp((aesthetic?.offsetX??0)*region.width,-widthRoom,widthRoom);
  const heightRoom=Math.max(0,(region.height-pair.height)/2);
  const shiftY=clamp((aesthetic?.offsetY??0)*region.height,-heightRoom,heightRoom);
  for(const layer of [text,icon]){
    layer.B=(layer.B||0)+region.x-pair.x+dx;
    layer.A=(layer.A||0)+region.y-pair.y+shiftY;
  }
  return typography;
}

function scaleEngravingLayer(layer, scale) {
  layer.D *= scale;
  layer.C *= scale;
  if (layer['A?'] === 'K') {
    layer.e *= scale;
    layer.f *= scale;
    const style = layer.a.C.C[0];
    style.G = `${parseFloat(style.G)*scale}px`;
  } else {
    const crop = layer.a.B.B;
    for (const key of ['A','B','C','D']) if (typeof crop[key] === 'number') crop[key] *= scale;
  }
}

function fitSampleIcon(icon, slot, catalogIcon, kind) {
  const replacement = structuredClone(icon);
  const original = elementVisualBounds(slot);
  const asset = catalogIcon.a?.B?.A?.A;
  const sampleAngle = slot.E ?? 0;
  const rotatedSample = asset && asset===slot.a?.B?.A?.A && sampleAngle%360!==0;
  replacement.E = rotatedSample ? sampleAngle : catalogIcon.E ?? 0;
  const visible = elementVisualBounds(replacement);
  const factor = Math.min(original.width/visible.width,original.height/visible.height);
  replacement.D *= factor;
  replacement.C *= factor;
  replacement.B = original.cx-replacement.D/2;
  replacement.A = original.cy-replacement.C/2;
  if (!slot.synthetic) {
    Object.assign(replacement,{ _:slot._, T:slot.T, F:kind==='effect'?slot.F:0 });
  } else if (kind !== 'effect' && 'F' in replacement) {
    replacement.F = 0;
  }
  return replacement;
}

function applySampleGeometry(layer, adjustment, transform, box, target, side) {
  const bounds = elementVisualBounds(layer,box.offsetX,box.offsetY);
  const source = box.productBounds;
  const relX = (bounds.cx-source.left)/source.width;
  const relY = (bounds.cy-source.top)/source.height;
  const x = target.left + (relX+(adjustment.relOffsetX ?? 0))*target.width
    + ((adjustment.offsetX ?? 0)+(transform.offsetX ?? 0))*side;
  const y = target.top + (relY+(adjustment.relOffsetY ?? 0))*target.height
    + ((adjustment.offsetY ?? 0)+(transform.offsetY ?? 0))*side;
  layer.D *= target.width/source.width*(transform.scale ?? 1);
  layer.C *= target.height/source.height*(transform.scale ?? 1);
  layer.B = x-box.offsetX-layer.D/2;
  layer.A = y-box.offsetY-layer.C/2;
  layer.E = ((transform.rotation ?? bounds.angle)+(transform.rotationDelta ?? 0))%360;
}

const sourceLayerName = layer => layer['A?']==='K'?'文字':layer['A?']==='I'?'图片或图案':layer['A?']==='H'?'分组':'形状';

// Older previews could contain screenshots or rewritten JPEG density metadata.
export const shopArtworkLayoutVersion = 8;
export const isCurrentShopArtwork = proof => proof?.sampleLayout?.verified===true &&
  proof.sampleLayout.version===shopArtworkLayoutVersion;

// Inspect the actual native readback, independently of the expected-vs-actual
// comparison. A faithfully reproduced but unbalanced layout still needs review.
export function engravingLayoutWarning([effect,print]) {
  const marks=effect?.[0]?.pairs;
  const master=print?.[0]?.pairs?.[0];
  if(!marks?.length || !master) return '请核对实物和刻字稿上的文字、图案位置。';
  const notes=[];
  if(marks.some(p=>p.x-p.width/2<-.01 || p.x+p.width/2>1.01 || p.y-p.height/2<-.01 || p.y+p.height/2>1.01))
    notes.push('实物图文靠近或超出产品边缘');
  if(Math.abs(master.x-.5)>.02 || Math.abs(master.y-.5)>.02 || Math.max(master.width,master.height)>.95)
    notes.push('刻字稿偏心或留白不足');
  const pairs=[...marks,master];
  if(pairs.some(p=>p.gapRatio<.05 || p.gapRatio>.6 || Math.abs(p.riseRatio)>.35))
    notes.push('请核对图文间距和上下对齐');
  if(pairs.some(p=>p.iconHeight>2*p.textHeight) || master.textHeight/master.textLines<.025)
    notes.push('文字偏小，请核对字号或分行');
  return notes.join('，') || null;
}

export function shopArtworkLayout(clip, productLinks = [], engraving = false, markPairs = []) {
  const pageLayers = new Map();
  const visit = (layers, width, height, frame, prefix = '') => layers.map((layer,i)=>{
    const geometry = {
      x:(layer.B ?? 0)/width,y:(layer.A ?? 0)/height,
      width:layer.D/width,height:layer.C/height,rotation:layer.E ?? 0,
    };
    if (!Object.values(geometry).every(Number.isFinite) || geometry.width<=0 || geometry.height<=0) {
      throw Error(`无法核实店铺样例或订单${sourceLayerName(layer)}图层的几何数据`);
    }
    const entry={type:layer['A?'],name:sourceLayerName(layer),...geometry};
    if(layer['A?']==='I')entry.asset=layer.a?.B?.A?.A;
    if(layer['A?']==='K'){
      const attrs=layer.a?.C?.C?.find(run=>typeof run.C==='string');
      const fontSize=parseFloat(attrs?.G);
      if(!attrs||!(fontSize>0))throw Error('无法核实文字图层的原生排版');
      Object.assign(entry,{lines:layer.a.C.A.length,alignment:attrs.c??'left',fontSize,font:attrs.C,text:layer.a.C.A.join('').replace(/\n$/u,'')});
    }
    const path=`${prefix}${i}`;
    const pageFrame={x:frame.x+frame.width*entry.x,y:frame.y+frame.height*entry.y,
      width:frame.width*entry.width,height:frame.height*entry.height};
    pageLayers.set(path,{entry,frame:pageFrame,layer});
    if(layer['A?']==='H')entry.children=visit(layer.c,layer.b,layer.a,pageFrame,`${path}.`);
    return entry;
  });
  const layout=visit(clip.A,clip.B,clip.C,{x:0,y:0,width:clip.B,height:clip.C});
  const visualBounds = ({entry,frame})=>elementVisualBounds({A:frame.y,B:frame.x,C:frame.height,D:frame.width,E:entry.rotation});
  const linkToBounds = (mark,bounds)=>{
    const {x,y,width,height}=mark.frame;
    mark.entry.relative={x:(x-bounds.left)/bounds.width,y:(y-bounds.top)/bounds.height,width:width/bounds.width,height:height/bounds.height};
  };
  for(const [markPath,photoPath] of productLinks){
    const mark=pageLayers.get(markPath),photo=pageLayers.get(photoPath);
    if(mark && photo?.entry.type==='I')linkToBounds(mark,visualBounds(photo));
  }
  if(markPairs.length && layout.length===1){
    layout[0].pairs=markPairs.map(pair=>{
      const text=pageLayers.get(pair.text),icon=pageLayers.get(pair.icon),product=pageLayers.get(pair.product);
      if(text?.entry.type!=='K'||icon?.entry.type!=='I'||(pair.product&&product?.entry.type!=='I'))return null;
      const ink=textInkBounds(text.layer,pair.typography);
      const xScale=text.frame.width/text.layer.D,yScale=text.frame.height/text.layer.C;
      const t={left:text.frame.x+(ink.left-(text.layer.B||0))*xScale,right:text.frame.x+(ink.right-(text.layer.B||0))*xScale,
        top:text.frame.y+(ink.top-(text.layer.A||0))*yScale,bottom:text.frame.y+(ink.bottom-(text.layer.A||0))*yScale};
      t.height=t.bottom-t.top;t.cy=(t.top+t.bottom)/2;
      const graphic=graphicInkBounds(visualBounds(icon),pair.iconInk);
      const {x,y,width,height}=artworkBounds([t,graphic]);
      const reference=product?visualBounds(product):{left:0,top:0,width:clip.B,height:clip.C};
      text.entry.paired=true;icon.entry.paired=true;
      return {x:(x-reference.left)/reference.width,y:(y-reference.top)/reference.height,
        width:width/reference.width,height:height/reference.height,textHeight:t.height/reference.height,textLines:text.entry.lines,text:text.entry.text,
        gapRatio:(graphic.left-t.right)/t.height,riseRatio:(graphic.cy-t.cy)/t.height,
        iconWidth:graphic.width/reference.width,iconHeight:graphic.height/reference.height};
    });
    if(engraving)layout[0].markBounds=layout[0].pairs[0];
  }else if(engraving && layout.length===1 && layout[0].children?.length===2){
    const marks=[pageLayers.get('0.0'),pageLayers.get('0.1')];
    const {x,y,width,height,left,top}=artworkBounds(marks.map(visualBounds));
    layout[0].markBounds={x:x/clip.B,y:y/clip.C,width:width/clip.B,height:height/clip.C};
    for(const mark of marks)linkToBounds(mark,{left,top,width,height});
  }
  return layout;
}

function geometryDifferences(want, got, label) {
  const fields={x:'X',y:'Y',width:'宽度',height:'高度',rotation:'角度',textHeight:'字高',
    gapRatio:'图文间距比例',riseRatio:'图文垂直偏移比例',iconWidth:'图案宽度',iconHeight:'图案高度'};
  const differences=[];
  for(const [field,name] of Object.entries(fields)){
    if(!(field in want))continue;
    const before=want[field],after=got[field];
    const rotation=field==='rotation';
    const delta=rotation?Math.abs((((after-before)%360+540)%360)-180):Math.abs(after-before);
    const tolerance=rotation?1:['width','height','textHeight','iconWidth','iconHeight'].includes(field)?Math.abs(before)*.025:
      ['gapRatio','riseRatio'].includes(field)?.06:.01;
    if(delta<=tolerance+1e-8)continue;
    const format=value=>rotation?`${value.toFixed(2)}°`:`${(value*100).toFixed(2)}%`;
    differences.push(`${label}${name}：应为 ${format(before)}，读回 ${format(after)}`);
  }
  return differences;
}

export function shopArtworkDifferences(expected, actual, replaceableAsset, prefix = '', relativeTo = '实物') {
  if (expected.length !== actual.length) return [`${prefix}图层数量：样例 ${expected.length}，导出 ${actual.length}`];
  const results = [];
  for (const [i, want] of expected.entries()) {
    const got=actual[i], label=`${prefix}${i+1} ${want.name}`;
    if (want.type !== got.type) {
      results.push(`${label}图层类型：样例 ${want.name}，导出 ${got.name}`);
      continue;
    }
    // Canva can assign another media ID to the verified graphic on save.
    if (want.asset !== got.asset && want.asset !== replaceableAsset) results.push(`${label}素材与核实的图层不同`);
    if (want.font !== got.font || want.text !== got.text) results.push(`${label}的定制文字或字体与订单不同`);
    if (want.lines !== got.lines) results.push(`${label}行数：应为 ${want.lines}，读回 ${got.lines}`);
    if (want.alignment !== got.alignment) results.push(`${label}对齐方式：应为 ${want.alignment}，读回 ${got.alignment}`);
    if (want.fontSize && Math.abs(want.fontSize - got.fontSize) > want.fontSize*.01) {
      results.push(`${label}字级：应为 ${want.fontSize.toFixed(2)}，读回 ${got.fontSize.toFixed(2)}`);
    }
    // Canva can rebase an engraving group to its children's frame when pasting.
    // Its page-space pairs below still verify the visible layout, including translation and scale.
    if(want.paired||want.markBounds&&want.pairs){
      results.push(...geometryDifferences({rotation:want.rotation},got,`${label} `));
    }else{
      if(want.relative&&!got.relative)results.push(`${label}缺少${relativeTo}的参考边界`);
      const relative=want.relative&&got.relative;
      results.push(...geometryDifferences(
        relative?{...want.relative,rotation:want.rotation}:want,
        relative?{...got.relative,rotation:got.rotation}:got,
        `${label}${relative?`相对${relativeTo} `:''}`,
      ));
    }
    if(want.pairs){
      for(const [index,reference] of want.pairs.entries()){
        const read=got.pairs?.[index];
        const group=`${label} 图文整组 ${index+1} `;
        if(reference&&read)results.push(...geometryDifferences(reference,read,group));
        else results.push(`${group}缺少图文可见边界`);
      }
    }else if(want.markBounds){
      if(got.markBounds)results.push(...geometryDifferences(want.markBounds,got.markBounds,`${label} 图文整组 `));
      else results.push(`${label}缺少刻字稿图文整组的边界`);
    }
    if(want.children)results.push(...shopArtworkDifferences(want.children,got.children,replaceableAsset,`${label}内 `,want.markBounds?'图文整组':relativeTo));
  }
  return results;
}

export function copyShopArtwork(source, typeSample, iconSample, customerText, pieces, metrics, adjustment = {}, kind = 'effect', catalogIcon = iconSample.A?.[0], sourceTypography, catalogInk) {
  const clip = structuredClone(source);
  const font = typeSample.A?.[0];
  const fontStyle = font?.a?.C?.C?.find(run => typeof run.C === 'string');
  const icon = iconSample.A?.[0];
  const boxes = engravingBoxes(clip, null, true, true);
  if (!fontStyle || !icon?.a?.B?.B || !(icon.D>0 && icon.C>0) || clip.B !== clip.C || boxes.length !== pieces || boxes.some(box=>!box.product)) {
    throw Error('无法从店铺样例逐项核实文字、图案和实物图层');
  }
  const effect = kind === 'effect';
  const selected = effect ? boxes : boxes.slice(0, 1);
  const marks = new Map();
  const pairs = [];
  const photos = collectProductPhotos(clip,new Set(boxes.map(box=>box.old)));
  const moved = new Map();
  let centre = effect ? artworkBounds(photos.map(photo=>photo.bounds)) : null;
  let engravingScale = 1;
  for (const box of selected) {
    const { text, old, nodes, offsetX, offsetY } = box;
    const attrs = text.a?.C?.C?.find(run => typeof run.C === 'string');
    const sourceSize = parseFloat(attrs?.G);
    if (!(sourceSize > 0 && text.D > 0 && text.C > 0 && text.e > 0 && text.f > 0 && old.D > 0 && old.C > 0)) {
      throw Error('店铺样例的文字或图案缺少可核实的尺寸');
    }
    const lineCount = adjustment.lineMode === 'single' ? 1 : adjustment.lineMode === 'two' ? 2 : text.a.C.A.length;
    const explicit = customerText.split(/\r\n?|\n/u);
    const split = lineCount===2?metrics.split:metrics.splits?.[lineCount];
    if (explicit.length===1 && lineCount>1 && !split) throw Error(`订单文字无法按店铺样例排为 ${lineCount} 行`);
    const lines = explicit.length>1?explicit:split?.lines??explicit;
    const advance = explicit.length>1
      ? Math.max(...lines.map(line=>metrics.inkLines?.[line]?.advance??0)) || metrics.explicitLines?.advance
      : split?.advance??metrics.advance;
    if(!(advance>0))throw Error('无法在样例文字框内排入订单文字');
    const textTransform = adjustment.textTransform || {};
    const iconTransform = adjustment.iconTransform || {};
    const replacement = fitSampleIcon(icon,old,catalogIcon,kind);
    const textStyle = { ...attrs, C: fontStyle.C, q: 'normal' };
    if (explicit.length > 1) textStyle.c = 'center';
    if (Number.isFinite(adjustment.align)) textStyle.c = adjustment.align<.25?'left':adjustment.align>.75?'right':'center';
    if (adjustment.markColor || kind === 'engraving') textStyle.M = adjustment.markColor || '#000000';
    const typography=fitShopMark(text,replacement,old,lines,advance,metrics,sourceTypography,textStyle,font.a.C.C.at(-1),adjustment.aesthetic);
    const product = box.product.element;
    if(effect && !moved.has(product)){
      transformProductPhoto(box.product,clip,adjustment);
      moved.set(product,elementVisualBounds(product,box.product.offsetX,box.product.offsetY));
    }
    const target = moved.get(product) ?? box.productBounds;
    const photoScale = target.width/box.productBounds.width;
    const fontScale = photoScale * (textTransform.scale ?? 1) * (adjustment.textScale ?? 1);
    const markAdjustment=effect?adjustment:{};
    applySampleGeometry(text,markAdjustment,{...textTransform,scale:(textTransform.scale ?? 1)*(adjustment.textScale ?? 1)},box,target,clip.B);
    applySampleGeometry(replacement,markAdjustment,{...iconTransform,scale:(iconTransform.scale ?? 1)*(adjustment.iconScale ?? 1)},box,target,clip.B);
    text.e *= fontScale;
    text.f *= fontScale;
    textStyle.G=`${parseFloat(textStyle.G)*fontScale}px`;
    const iconInk=effect?undefined:catalogInk;
    if(!effect){
      const positionedText={...text,A:(text.A||0)+offsetY,B:(text.B||0)+offsetX};
      const iconBounds=graphicInkBounds(elementVisualBounds(replacement,offsetX,offsetY),iconInk);
      centre=artworkBounds([textInkBounds(positionedText,typography),iconBounds]);
      const span=engravingSpan*(adjustment.aesthetic?.printScale??1);
      engravingScale=Math.min(clip.B*span/centre.width,clip.C*span/centre.height);
    }
    const crop = replacement.a.B.B;
    for (const key of ['A','C']) if (typeof crop[key] === 'number') crop[key] *= replacement.C / icon.C;
    for (const key of ['B','D']) if (typeof crop[key] === 'number') crop[key] *= replacement.D / icon.D;
    const oldIndex = nodes.indexOf(old);
    if (oldIndex >= 0) nodes[oldIndex] = replacement;
    else {
      const textIndex = nodes.indexOf(text);
      nodes.splice(textIndex >= 0 ? textIndex + 1 : nodes.length, 0, replacement);
    }
    marks.set(text,product);
    marks.set(replacement,product);
    pairs.push({text,icon:replacement,product,typography,iconInk});
  }
  const children = clip.A.flatMap(group=>{
    const pair = group['A?']==='H' && !group.E && group.D===group.b && group.C===group.a &&
      group.c?.length===2 && group.c.every(layer=>marks.has(layer));
    if(pair){
      for(const layer of group.c){
        layer.A=(layer.A||0)+(group.A||0);
        layer.B=(layer.B||0)+(group.B||0);
      }
      return group.c;
    }
    return effect||marks.has(group)?[group]:[];
  });
  if(!effect && children.length!==2)throw Error('无法从店铺样例原样提取刻字稿');
  const side = 20*96/2.54;
  // Paste enlarged text and graphics in destination-page units. Canva can clamp
  // a textbox from a larger source to 80% of the destination width before applying the group scale.
  const printScale=engravingScale*side/clip.B;
  for(const layer of children){
    if(effect){
      layer.B=(layer.B||0)+clip.B/2-centre.x;
      layer.A=(layer.A||0)+clip.C/2-centre.y;
    }else{
      const box=selected[0].productBounds;
      layer.B=side*(.5+(adjustment.offsetX??0)+(adjustment.aesthetic?.printOffsetX??0))+
        ((layer.B||0)-centre.x+(adjustment.relOffsetX??0)*box.width)*printScale;
      layer.A=side*(.5+(adjustment.offsetY??0)+(adjustment.aesthetic?.printOffsetY??0))+
        ((layer.A||0)-centre.y+(adjustment.relOffsetY??0)*box.height)*printScale;
      scaleEngravingLayer(layer,printScale);
    }
  }
  clip.A = [{ 'A?':'H', A:0,B:0,D:side,C:side,b:effect?clip.B:side,a:effect?clip.C:side,c:children }];
  clip.B=side;
  clip.C=side;
  clip.j=[...(clip.j||[]),...(iconSample.j||[]),...(typeSample.j||[])];
  const paths=new Map();
  const indexLayers=(layers,prefix='')=>layers.forEach((layer,i)=>{
    const path=`${prefix}${i}`;
    paths.set(layer,path);
    if(layer['A?']==='H')indexLayers(layer.c,`${path}.`);
  });
  indexLayers(clip.A);
  const productLinks=effect?[...marks].map(([mark,photo])=>[paths.get(mark),paths.get(photo)]):[];
  const markPairs=pairs.map(({text,icon,product,typography,iconInk})=>({text:paths.get(text),icon:paths.get(icon),
    product:effect?paths.get(product):null,typography,...(iconInk&&{iconInk})}));
  return {clip,productLinks,markPairs};
}

export function personalizeCopy(clip, typeSample, iconSample, customerText, pieces, metrics, adjustment = {}, exampleRows = null, ink = fullFrame) {
  const style = typeSample.A?.[0]?.a?.C?.C?.find(run => typeof run.C === 'string');
  const icon = iconSample?.A?.[0];
  if (!style || iconSample && (!icon || iconSample.A.length !== 1 || !icon.a?.B?.B || !Number.isFinite(icon.D / icon.C)) || !(metrics.advance > 0 && metrics.inkHeight > 0)) throw Error('无法读取选定字体或图案的原始尺寸');
  const boxes = engravingBoxes(clip, exampleRows, !!icon);
  if (boxes.length !== pieces || clip.B !== clip.C) throw Error('样例页上的可编辑刻字或画布比例不匹配');
  // Apply optional product photo move/scale first; engraving coordinates are always derived from current product bounds.
  const movedProducts = new Set();
  for (const box of boxes) {
    if (box.product && !movedProducts.has(box.product.element)) {
      movedProducts.add(box.product.element);
      transformProductPhoto(box.product, clip, adjustment);
    }
  }
  for (let boxIdx = 0; boxIdx < boxes.length; boxIdx++) {
    const box = boxes[boxIdx];
    const { text, nodes, old, offsetX, offsetY, multiline } = box;
    const attrs = text.a.C.C.find(run => typeof run.C === 'string');
    if (!attrs || !text.e || !text.f || Math.abs(text.E || 0) > 25) throw Error('当前刻字样例不支持排版');
    const pb = box.product ? elementVisualBounds(box.product.element, box.product.offsetX, box.product.offsetY) : box.productBounds;
    const relOverride = Array.isArray(adjustment.relBoxes) ? adjustment.relBoxes[boxIdx] : null;
    const rel = relOverride ? { ...box.rel, ...relOverride } : box.rel;
    const relDx = (adjustment.relOffsetX || 0) + (pb.width > 0 ? ((adjustment.offsetX || 0) * clip.B) / pb.width : 0);
    const relDy = (adjustment.relOffsetY || 0) + (pb.height > 0 ? ((adjustment.offsetY || 0) * clip.C) / pb.height : 0);
    const left = pb.left + (rel.left + relDx) * pb.width - offsetX;
    const right = pb.left + (rel.right + relDx) * pb.width - offsetX;
    const span = Math.max(10, right - left);
    const centreY = pb.top + (rel.centreY + relDy) * pb.height - offsetY;
    const height = Math.max(6, rel.height * pb.height);
    const angle = Number.isFinite(rel.rotation) && Math.abs(rel.rotation) <= 25 ? rel.rotation : 0;
    const scale = text.D / text.e;
    const iconRatio = icon ? icon.D * ink.width / (icon.C * ink.height) : 0, gapUnits = icon ? metrics.charWidth / 2 : 0;
    const lineStep = metrics.inkHeight * (multiline ? .95 : 1.12);
    const iconFactor = Math.max(.4, Math.min(1.8, adjustment.iconScale ?? 1));
    const pieceScale = Array.isArray(adjustment.pieceTextScales) && Number.isFinite(adjustment.pieceTextScales[boxIdx]) ? adjustment.pieceTextScales[boxIdx] : 1;
    const textScale = Math.max(.4, Math.min(1.8, (adjustment.textScale ?? 1) * pieceScale));
    const widthSize = (advance, iconHeight) => span * 100 / (scale * (advance + gapUnits + iconHeight * iconFactor * iconRatio));
    const maxHeightSize = Math.max(height * .92, relOverride ? height * .92 : (old?.C ?? height) * .95) * 100 / (metrics.inkHeight * scale);
    const cap = singleIconHeight(metrics);
    const lineMode = adjustment.lineMode || 'auto';
    const allowAutoSplit = lineMode === 'two' || (lineMode !== 'single' && multiline && widthSize(metrics.advance, cap) < maxHeightSize * .87) || (lineMode !== 'single' && !multiline && widthSize(metrics.advance, cap) < maxHeightSize * .55);
    const split = metrics.explicitLines || (allowAutoSplit && metrics.split ? metrics.split : null);
    const values = split ? split.lines : [customerText], advance = split ? split.advance : metrics.advance;
    const iconUnits = split && !metrics.explicitLines ? metrics.inkHeight + lineStep : cap;
    const maxWidthSize = widthSize(advance, iconUnits);
    const heightLimit = split ? height * .96 * 100 / ((metrics.inkHeight + lineStep) * scale) : maxHeightSize;
    const baseSize = Math.min(maxWidthSize * .96, heightLimit);
    const scaleUp = Math.max(1, textScale);
    const size = Math.min(baseSize * textScale, maxWidthSize * Math.min(scaleUp, 1.35), heightLimit * Math.min(scaleUp, 1.6));
    if (!(size > 0)) throw Error('文字与图案超出可用刻字范围');
    const unit = size * scale / 100, textWidth = advance * unit, tw = textWidth * 1.08;
    const step = split ? lineStep * unit : 0, th = metrics.lineHeight * unit + step;
    const gap = gapUnits * unit, ih = iconUnits * iconFactor * unit;
    const x = left + (span - textWidth - gap - ih * iconRatio) * (adjustment.align ?? .5);
    const paragraphs = values.map(value => value + '\n');
    const textStyle = { ...style, M: adjustment.markColor || attrs.M || '#000000', G: `${size}px`, c: 'center' };
    if (split) textStyle.Y = `${lineStep / 100}em`;
    setTextRuns(text, paragraphs, textStyle, typeSample.A[0].a.C.C.at(-1), metrics.compactQuotes);
    text.A = centreY - metrics.inkCentre / 100 * size * scale - step / 2; text.B = x - (tw - textWidth) / 2; text.C = th; text.D = tw; text.e = tw / scale; text.f = th / scale;
    const replacement = icon ? structuredClone(icon) : null;
    text.E = angle;
    const iconY = centreY - (metrics.explicitLines ? step / 2 : 0);
    if (replacement) {
      placeIcon(replacement, ink, x + textWidth + gap, iconY, ih);
      replacement.E = angle;
    }
    if (Math.abs(angle) > .4) {
      const pivotX = x + (textWidth + gap + ih * iconRatio) / 2;
      const pivotY = centreY;
      const rad = angle * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
      for (const item of replacement ? [text, replacement] : [text]) {
        const cx = item.B + item.D / 2 - pivotX, cy = item.A + item.C / 2 - pivotY;
        item.B = pivotX + cx * cos - cy * sin - item.D / 2;
        item.A = pivotY + cx * sin + cy * cos - item.C / 2;
      }
    }
    if (replacement) {
      if (!old.synthetic) Object.assign(replacement, { _: old._, T: old.T, F: old.F });
      const oldIndex = nodes.indexOf(old);
      if (oldIndex >= 0) nodes[oldIndex] = replacement;
      else {
        const textIndex = nodes.indexOf(text);
        nodes.splice(textIndex >= 0 ? textIndex + 1 : nodes.length, 0, replacement);
      }
    }
  }
  // A page-sized native group keeps the example's margins, including empty space above
  // the first handle. Pasting a bare selection makes Canva centre its content bounds.
  // Preserve each engraving's position without nesting the example's translated text/icon pair
  // inside the new page group. Canva can display that nested pair before rejecting its save.
  const children=clip.A.flatMap(group=>{
    const pair=group['A?']==='H'&&!group.E&&group.D===group.b&&group.C===group.a&&group.c?.length===2&&group.c.some(e=>e['A?']==='K')&&group.c.some(e=>e['A?']==='I');
    return pair?group.c.map(child=>({...child,A:(child.A||0)+(group.A||0),B:(child.B||0)+(group.B||0)})):[group];
  });
  const side=20*96/2.54;
  clip.A=[{'A?':'H',A:0,B:0,D:side,C:side,b:clip.B,a:clip.C,c:children}];
  clip.B=side;clip.C=side;
  clip.j=[...(clip.j||[]),...(iconSample?.j||[]),...(typeSample.j||[])];
  return clip;
}

export function centeredCrystalLabel(artwork, iconId, adjustment = {}) {
  const print = structuredClone(artwork);
  const group = print.A[0];
  const line = collectEngravingLines({ A: group.c })[0];
  if (!line) throw Error('水晶标缺少可编辑文字');
  const icon = iconId && line.nodes.find(e => e['A?'] === 'I' && e.a?.B?.A?.A === iconId);
  if (iconId && !icon) throw Error('水晶标缺少所选图案');
  const layers = icon ? [line.text, icon] : [line.text];
  for (const layer of layers) {
    layer.A += line.offsetY;
    layer.B += line.offsetX;
    layer.E = 0;
  }
  // Keep the sample's mark at its existing pixel scale, centred on the production page.
  const left = Math.min(...layers.map(layer => layer.B));
  const right = Math.max(...layers.map(layer => layer.B + layer.D));
  const top = Math.min(...layers.map(layer => layer.A));
  const bottom = Math.max(...layers.map(layer => layer.A + layer.C));
  const width = (right - left) * group.D / group.b, height = (bottom - top) * group.C / group.a;
  const scale = Math.min(adjustment.textScale ?? 1, group.D / width, group.C / height);
  const dx = (adjustment.offsetX || 0) + (adjustment.relOffsetX || 0);
  const dy = (adjustment.offsetY || 0) + (adjustment.relOffsetY || 0);
  const x = Math.max(0, Math.min(group.D - width * scale, (group.D - width * scale) * (adjustment.align ?? .5) + dx * group.D));
  const y = Math.max(0, Math.min(group.C - height * scale, (group.C - height * scale) / 2 + dy * group.C));
  group.b *= group.D / group.b;
  group.a *= group.C / group.a;
  for (const layer of layers) {
    layer.B = x + (layer.B - left) * scale * group.D / artwork.A[0].b;
    layer.A = y + (layer.A - top) * scale * group.C / artwork.A[0].a;
    layer.D *= scale * group.D / artwork.A[0].b;
    layer.C *= scale * group.C / artwork.A[0].a;
    if (layer === icon) {
      const crop = layer.a.B.B;
      for (const key of ['A', 'C']) if (typeof crop[key] === 'number') crop[key] *= scale * group.C / artwork.A[0].a;
      for (const key of ['B', 'D']) if (typeof crop[key] === 'number') crop[key] *= scale * group.D / artwork.A[0].b;
    }
  }
  group.c = layers;
  return print;
}

export function centeredEngraving(artwork, iconId, metrics, customerText, ink=fullFrame, adjustment={}) {
  const iconFactor=typeof adjustment==='number'?adjustment:Math.max(.4,Math.min(1.8,adjustment?.iconScale??1));
  const textScale=typeof adjustment==='number'?1:Math.max(.5,Math.min(1.2,adjustment?.textScale??1));
  const engraving=structuredClone(artwork), group=engraving.A[0];
  const text=group.c.find(e=>e['A?']==='K');
  const icon=group.c.find(e=>e['A?']==='I'&&e.a?.B?.A?.A===iconId);
  if(!text||!icon)throw Error('刻字稿缺少可编辑文字或图案');
  const side=group.b,spanRatio=Math.max(.45,Math.min(.9,engravingSpan*textScale));
  const dx=(adjustment?.offsetX||0)+(adjustment?.relOffsetX||0);
  const dy=(adjustment?.offsetY||0)+(adjustment?.relOffsetY||0);
  const mid=side*(.5+Math.max(-.25,Math.min(.25,dy)));
  const start=side*Math.max(0,Math.min(1-spanRatio,(1-spanRatio)*(adjustment?.align??.5)+dx));
  const iconRatio=icon.D*ink.width/(icon.C*ink.height), gapUnits=metrics.charWidth/2;
  const iconUnits=singleIconHeight(metrics)*iconFactor;
  const lines=metrics.explicitLines||(adjustment?.lineMode==='two'?metrics.split:null);
  const advance=lines?.advance??metrics.advance;
  // The Aniyah Canva text frame includes a leading margin in addition to its ink.
  // Measured on both native pizza proofs: the margin is ~5% of the text advance.
  const leading=metrics.name==='Aniyah'?advance*.05:0;
  const unit=side*spanRatio/(advance-leading+gapUnits+iconUnits*iconRatio);
  const frameStart=start-leading*unit;
  const size=unit*100, textWidth=advance*unit, gap=gapUnits*unit;
  const values=(lines?.lines||[customerText??text.a.C.A.join('').trimEnd()]).map(s=>s+'\n');
  const step=lines?metrics.inkHeight*1.12*unit:0;
  const style=text.a.C.C.find(run=>typeof run.C==='string');
  Object.assign(style,{G:`${size}px`,M:'#000000',c:'center'});
  if(step)style.Y=`${metrics.inkHeight*1.12/100}em`;
  setTextRuns(text,values,style,text.a.C.C.at(-1),metrics.compactQuotes);
  const frameWidth=textWidth*1.08, frameHeight=size*metrics.lineHeight/100+step;
  Object.assign(text,{A:mid-size*metrics.inkCentre/100-step/2,B:frameStart-(frameWidth-textWidth)/2,D:frameWidth,C:frameHeight,e:frameWidth,f:frameHeight,E:0});
  placeIcon(icon,ink,frameStart+textWidth+gap,mid-step/2,iconUnits*unit);
  icon.E=0;
  icon.F=0;
  group.c=[text,icon];
  return engraving;
}
