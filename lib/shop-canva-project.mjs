import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pageKey } from './page-url.mjs';
import { canvaVerificationError, isCanvaVerificationError } from './canva-verification.mjs';

const shopKey = name => String(name || '').trim().toLowerCase();
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const digest = /^[a-f0-9]{64}$/;
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pageFeatureLabels = { text: '标志文字或图层名称', numbers: '编号文字', fonts: '字体族' };
const shopDesigns = {};

export function shopCanvaSource(shopName, name) {
  const fixed = Object.hasOwn(shopDesigns, shopKey(shopName)) ? shopDesigns[shopKey(shopName)] : null;
  return fixed?.name === name ? fixed : { name };
}
export const shopCanvaPageLabels = { example: '实物刻字样例页', font: '字体表', design: '图案表' };

export function galleryAssetSet(listing) {
  if (!listing?.assets?.length) return null;
  return fingerprint([...new Set(listing.assets.map(([, asset]) => asset))].sort());
}

export function isCanvaLoadError(error) {
  if(isCanvaVerificationError(error))return false;
  return Boolean(findCanvaCause(error, e=>e.code==='CDP_TIMEOUT' ||
    /(?:net::)?ERR_[A-Z_]+|ETIMEDOUT|ECONN(?:RESET|REFUSED)|ENOTFOUND|WebSocket is not open|后台标签页已关闭|无法连接标签页|连接已(?:中断|关闭)|未就绪|超时|未加载|加载失败|页面网格只加载|缩略图解码失败|未到达指定页面|未切换至第|素材库页数在比对期间变化/i.test(e.message || '')));
}

export function findCanvaCause(error, predicate) {
  for(let i=0; error && i<10; i++,error=error.cause)if(predicate(error))return error;
}

export function missingCanvaCause(error) {
  if(isCanvaVerificationError(error)||isCanvaLoadError(error))return;
  return findCanvaCause(error,e=>e.code==='CANVA_MATERIAL_MISSING'||e.missingStyle);
}

export function missingShopCanvaMaterial(source, item, detail, cause) {
  if (isCanvaVerificationError(cause)) return canvaVerificationError();
  if (cause && (cause.name==='AbortError' || /登录|权限|无权访问/.test(cause.message))) return cause;
  const shop = source.projectShop ?? source.shopName;
  const design = source.template ?? source.source?.name;
  const sku = item.sku || `商品 ${item.listingId}`;
  const reason = cause?.message ? `（${cause.message}）` : '';
  if (cause && (isCanvaLoadError(cause) || /网络/.test(cause.message))) {
    return new Error(`暂时无法读取店铺 ${shop} 的 Canva 设计《${design}》中 ${sku} 的 ${detail}${reason}`,{cause});
  }
  const error = new Error(`店铺 ${shop} 的 Canva 设计《${design}》里没找到 ${sku} 的 ${detail}${reason}，请补充后重试`, { cause });
  error.code='CANVA_MATERIAL_MISSING';
  return error;
}

export async function readShopCanvaProject(dir, shopName) {
  const key = shopKey(shopName);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(key)) return null;
  try {
    const project = JSON.parse(await readFile(path.join(dir, `canva-project-${key}.json`), 'utf8'));
    const { source } = project ?? {};
    const fixed = shopCanvaSource(shopName, source?.name);
    if (project?.version !== 2 || shopKey(project.shopName) !== key ||
        !source?.name || !source.id || pageKey(source.url) !== `canva:edit:${source.id}` ||
        (fixed.id && fixed.id !== source.id) || !Array.isArray(project.products)) {
      throw Error('清单格式、店铺名称或 Canva 设计无效');
    }
    return project;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`无法读取店铺 ${shopName} 的 Canva 项目清单，请修正后重试`, { cause: error });
  }
}

const matchingProducts = (project,item) => project.products.filter(product => product?.sku === item.sku &&
  product.pieces === item.pieces && item.galleryAssets && product.galleryAssetSet === item.galleryAssets);
const validSample = (sample,item) => item.pieces === 1 && Array.isArray(sample?.indices) && sample.indices.length === 3 &&
  sample.indices.every(i => Number.isSafeInteger(i) && i >= 0) && new Set(sample.indices).size === 3 &&
  Boolean(sample.photoAsset && sample.iconAsset);
const validFontSelection = option => [option?.name, option?.family].every(value => typeof value === 'string' && value.trim());

export function shopCanvaPreviewHints(project,item,pages) {
  const matches=matchingProducts(project,item);
  if(matches.length!==1)return {};
  const [entry]=matches;
  const sample=entry.pages?.example?.number===pages.examplePage && validSample(entry.sample,item) ? entry.sample : undefined;
  const fontSelections=entry.pages?.font?.number===pages.fontPage
    ? Object.fromEntries(Object.entries(entry.fontSelections||{}).filter(([,option])=>validFontSelection(option))) : undefined;
  return {sample,fontSelections};
}

export function shopCanvaExample(project, item) {
  const missing = detail => missingShopCanvaMaterial(project, item, detail);
  const matches = matchingProducts(project,item);
  if (!matches.length) throw missing('与件数和 Etsy 图册一致的商品素材');
  if (matches.length > 1) throw missing('唯一可核实的商品素材');
  const { pages, options, sample, fontSelections } = matches[0];
  const pageReferences = {};
  const selected = {};
  for (const [kind, label] of Object.entries(shopCanvaPageLabels)) {
    const reference = pages?.[kind];
    if (!positiveInteger(reference?.number) || !digest.test(reference?.signature)) throw missing(label);
    const { features, assets = [] } = reference;
    if (!Array.isArray(assets) || assets.some(asset => typeof asset !== 'string' || !asset)) throw missing(label);
    if (features !== undefined && !Object.keys(pageFeatureLabels).every(key => digest.test(features?.[key]))) throw missing(label);
    pageReferences[kind] = { number: reference.number, signature: reference.signature, assets, ...(features && { features }) };
    if (kind === 'example') continue;
    const mapping = options?.[kind];
    const number = item[kind];
    const canva = positiveInteger(number) && mapping && Object.hasOwn(mapping, number) && mapping[number];
    if (!positiveInteger(canva)) throw missing(`Etsy ${label} ${number} 号的 Canva 编号对应`);
    selected[kind === 'font' ? 'canvaFont' : 'canvaDesign'] = canva;
  }
  if (sample !== undefined && !validSample(sample,item)) throw missing(shopCanvaPageLabels.example);
  const fontSelection = fontSelections?.[selected.canvaFont];
  if (fontSelection !== undefined && !validFontSelection(fontSelection)) {
    throw missing(`字体表 ${selected.canvaFont} 号的已核实字体`);
  }
  return {
    template: project.source.name,
    templateUrl: project.source.url,
    projectShop: project.shopName,
    pageReferences,
    ...(sample && { sample }),
    ...(fontSelection && { fontSelection }),
    ...selected,
  };
}

// Runs within the editor. Include layer positions for charts where numbering depends on placement.
export function shopCanvaPageContent(number) {
  const page = document.querySelector(`[id^=accessibility_dom][aria-label="第${number}页"]`);
  let box = page, art;
  while (box && !(art = box.querySelector('[lang][style*="width:"][style*="height:"]'))) box = box.parentElement;
  if (!art || box.querySelectorAll('[id^=accessibility_dom][aria-label^="第"]').length !== 1) return null;
  const layers = [...page.querySelectorAll('[aria-roledescription]')].map(el => [el.ariaRoleDescription, el.ariaLabel]);
  const position = el => {
    const frame = el.closest('[role=presentation][style*="width:"][style*="touch-action"]') || el;
    const { width, height, transform } = frame.style;
    return [width, height, transform];
  };
  const text = [...art.querySelectorAll('p[style*="font-family"]')].map(el =>
    [el.textContent.trim(), el.style.fontFamily.split(',')[0], position(el)]);
  const images = [...art.querySelectorAll('img')].map(el => /\/uri:([^/]+)/.exec(el.getAttribute('src') || '')?.[1]).filter(Boolean);
  return { layers, text, images };
}

// Older local manifests contain this exact DOM digest. Keep it readable during migration.
export function shopCanvaPageSignature(content) {
  if (!content?.layers?.length) return null;
  return fingerprint({ layers: content.layers, text: content.text, images: [] });
}

export function shopCanvaPageFeatures(content) {
  if (!content?.layers?.length) return null;
  const normalize = value => (value || '').normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
  const number = value => /^([fd] *)?0*([1-9]\d*)$/.exec(value)?.[2];
  const text = content.text.map(([label, family]) => [normalize(label), family.trim()]).filter(([label]) => label);
  const markers = new Set([...content.layers.map(([, label]) => normalize(label)), ...text.map(([label]) => label)]);
  return {
    text: fingerprint([...markers].filter(label => label && !number(label)).sort()),
    numbers: fingerprint(text.map(([label]) => number(label)).filter(Boolean).sort()),
    fonts: fingerprint([...new Set(text.map(([, family]) => family))].sort()),
  };
}

export function shopCanvaPageMismatch(reference, page) {
  if (!page?.signature && !page?.features) return '页面图层未加载';
  const differences = reference.features
    ? Object.entries(pageFeatureLabels).filter(([key]) => reference.features[key] !== page.features?.[key]).map(([, label]) => label)
    : reference.signature === page.signature ? [] : ['旧版页面内容签名'];
  if (reference.assets.some(asset => !page.assets?.includes(asset))) differences.push('图片资源');
  return differences.length ? `${differences.join('、')}不符` : '';
}

export async function resolveShopCanvaPages(source, item, total, readPage, signal) {
  const observations = new Map();
  const pages = {};
  const moved = [];
  const read = async (number, reference) => {
    signal?.throwIfAborted();
    const page = await readPage(number, reference);
    observations.set(number, page);
    return page;
  };
  const failure = (kind, reason) => missingShopCanvaMaterial(source, item, shopCanvaPageLabels[kind], reason);
  for (const [kind, reference] of Object.entries(source.pageReferences)) {
    const { number } = reference;
    let reason = `当前设计只有 ${total} 页`;
    if (number <= total) {
      try {
        reason = shopCanvaPageMismatch(reference, await read(number));
        if (reason) reason = shopCanvaPageMismatch(reference, await read(number, reference));
      } catch (error) {
        signal?.throwIfAborted();
        throw failure(kind, new Error(`登记的第 ${number} 页读取失败：${error.message}`, { cause: error }));
      }
    }
    if (reason) moved.push({ kind, reference, reason });
    else pages[`${kind}Page`] = number;
  }
  const scanOrder = [];
  const seen = new Set();
  const addPage = n => { if (n >= 1 && n <= total && !seen.has(n)) { seen.add(n); scanOrder.push(n); } };
  // Check nearby shifted pages first (e.g. when pages were inserted/deleted at the front) before scanning the full deck.
  for (let delta = 1; delta <= 15; delta++) {
    for (const { reference } of moved) {
      addPage(reference.number + delta);
      addPage(reference.number - delta);
    }
  }
  for (let n = 1; n <= total; n++) addPage(n);
  for (const number of scanOrder) {
    if (!moved.length) break;
    let page;
    try { page = observations.has(number) ? observations.get(number) : await read(number); }
    catch (error) {
      signal?.throwIfAborted();
      throw failure(moved[0].kind, new Error(`重新定位时读取第 ${number} 页失败：${error.message}`, { cause: error }));
    }
    for (let index=moved.length-1; index>=0; index--) {
      const { kind, reference } = moved[index];
      if (shopCanvaPageMismatch(reference, page)) continue;
      pages[`${kind}Page`] = number;
      moved.splice(index, 1);
    }
  }
  if (moved.length) {
    const { kind, reference, reason } = moved[0];
    throw failure(kind, new Error(`登记的第 ${reference.number} 页${reason}，扫描 ${total} 页后仍无匹配素材`));
  }
  return { ...source, ...pages };
}
