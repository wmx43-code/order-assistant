import { pageKey } from './page-url.mjs';

// A fixed page number identifies a chart, not the correspondence between two charts.
// Only a merchant can declare the entire chart to be numbered identically.
export function parseChartNumbers(raw = '') {
  if (typeof raw !== 'string' || raw.length > 1000) throw Error('请填写有效的字体和图案编号对应关系');
  const numbers = { font: {}, design: {}, same: false };
  for (const part of raw.normalize('NFKC').trim().split(/[\s,、;]+/).filter(Boolean)) {
    if (part === '同号') { numbers.same = true; continue; }
    const match = /^([FD])([1-9]\d{0,2})=([1-9]\d{0,2})$/i.exec(part);
    if (!match) throw Error('编号格式应为「同号」或「F5=3 D2=7」，左侧是 Etsy 编号');
    const table = numbers[match[1].toUpperCase() === 'F' ? 'font' : 'design'];
    if (Object.hasOwn(table, match[2])) throw Error('同一个 Etsy 编号不能填写两次');
    table[match[2]] = Number(match[3]);
  }
  return numbers;
}

function unique(values) {
  const distinct = new Set(values.filter(v => v != null));
  return distinct.size === 1 ? [...distinct][0] : undefined;
}

export function listingNumbers(item,config) {
  const rules=parseChartNumbers(config?.canvaNumbers);
  return {
    canvaFont:rules.font[item.font] ?? (rules.same ? item.font : undefined),
    canvaDesign:rules.design[item.design] ?? (rules.same ? item.design : undefined),
  };
}

// A legacy record can have a wrong piece count (e.g. a page of six single samples).
// Reuse its verified chart choices, never that count or its sample geometry.
export function configuredCanvaExample(item, card, config, entries, manifest) {
  const pages = config?.canvaPages;
  const source = pageKey(card?.url);
  if (!pages || !card?.projectShop || !source?.startsWith('canva:edit:') || !item.galleryHash ||
      !item.listingId || !item.sku || !card.name ||
      (config.canvaProject && config.canvaProject.trim().toLowerCase() !== card.name.trim().toLowerCase())) return null;
  const choices = listingNumbers(item,config);
  const matches = [...entries].filter(([key, v]) =>
    key.startsWith(item.listingId + '-') && v.sku === item.sku &&
    (!v.projectShop || v.projectShop === card.projectShop) &&
    source === 'canva:edit:' + v.designId && v.gallery === item.galleryHash &&
    v.pages?.[0] === pages.examplePage && v.pages[1] === pages.fontPage && v.pages[2] === pages.designPage
  ).map(([, v]) => v);
  const sample = matches.find(v => v.pieces === item.pieces && v.sample)?.sample;
  const registered = manifest && pageKey(manifest.templateUrl) === source &&
    ['example','font','design'].every(kind => manifest.pageReferences?.[kind]?.number === pages[kind + 'Page'])
    ? manifest : null;
  const result = { template: card.name, templateUrl: card.url, projectShop: card.projectShop, ...pages };
  if (sample || registered?.sample) result.sample = sample || registered.sample;
  for (const kind of ['font', 'design']) {
    const cap = kind === 'font' ? 'Font' : 'Design';
    const number = item[kind];
    if (!Number.isSafeInteger(number) || number < 1) return null;
    const options = matches.filter(v => v['etsy' + cap] === number);
    const selected = choices['canva' + cap];
    const mapped = selected ?? unique([...options.map(v => v['canva' + cap]), registered?.['canva' + cap]]);
    if (!Number.isSafeInteger(mapped) || mapped < 1) return null;
    result['canva' + cap] = mapped;
    // Older grid lookups sometimes attached a neighbouring row's icon to a
    // correct number. A name alone cannot establish a graphic's identity.
    const evidence = options.filter(v => v['canva' + cap] === mapped &&
      (kind==='font' || v.designAsset));
    const name = unique(evidence.map(v => v[kind]));
    if (name) result[kind] = name;
    if (kind === 'font') {
      const family = unique(evidence.map(v => v.family));
      if (family && name) result.fontSelection = { name, family };
      else if (mapped === registered?.canvaFont && registered.fontSelection) result.fontSelection = registered.fontSelection;
    } else {
      const asset = unique(evidence.map(v => v.designAsset));
      if (asset) result.designAsset = asset;
    }
  }
  return result;
}

// Strict subset of the normal inscription review. Never interpret prose, guesses or corrections here.
export function literalInscription(item) {
  const { inputs, issues, lineRequests } = item.inscriptionReview ?? {};
  if (!inputs?.length || !Array.isArray(issues) || issues.length || lineRequests?.length ||
      item.defaults?.length || item.layout || !item.text || item.text.length > 100) return false;
  const fields = inputs.filter(x => !['font', 'design'].includes(x.label));
  if (fields.length !== 1 || !/^(?:text|personalization|name|names|engraving)$/i.test(fields[0].label) ||
      typeof fields[0].value!=='string' || fields[0].value.trim() !== item.text) return false;
  return /^[\p{L}\p{M}\d .,&'’!-]+$/u.test(item.text) && /\p{L}/u.test(item.text) &&
    !/(?:\b(?:font|design|text|line|icon|engrave|please|instead|logo|can you|i would like|i want|change to|no engraving)\b|\b[fd]\s*\d|字体|图案|换行|刻字|请|不要|[.!-]{3})/iu.test(item.text);
}
