import { discoverEnvs } from './ads.mjs';
import { dedicatedPort as LISTING_EDGE_PORT } from './dedicated-port.mjs';
import { decodeEntities } from './dxm.mjs';
import { withBidi } from './bidi.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { cdpAlive, cdpPages, cdpEval, closeCreatedTarget, createBackgroundPage, withCdp } from './cdp.mjs';
import { matchingTab } from './page-url.mjs';
import { crystalChoiceSuffix, crystalFinishOptions, normalizeCrystalFinish } from '../app/sku/crystal-finishes.mjs';

export const artworkSampleFields = ['rotation', 'position', 'size'];

const visualAdjustmentRanges={textScale:[.88,1.12],gapScale:[.75,1.25],offsetX:[-.035,.035],offsetY:[-.035,.035],
  printScale:[.94,1.06],printOffsetX:[-.015,.015],printOffsetY:[-.015,.015]};

export function canvaVisualVerdict(response,previous={}) {
  if(response?.pass===true)return {passed:true};
  if(response?.pass!==false||typeof response.issue!=='string'||!response.issue.trim()){
    return {passed:false,warning:'审美自检未返回有效结论，请查看两页预览，确认是否交付。'};
  }
  const adjustment={...previous};
  let changed=false;
  for(const [field,[min,max]] of Object.entries(visualAdjustmentRanges)){
    const value=response.adjustment?.[field];
    if(!Number.isFinite(value))continue;
    adjustment[field]=Math.max(min,Math.min(max,value));
    if(adjustment[field]!==(previous[field]??(field.endsWith('Scale')?1:0)))changed=true;
  }
  const issue=response.issue.trim().replace(/\s+/gu,' ').slice(0,180);
  return {passed:false,warning:`审美自检发现${issue}。请查看两页预览，确认是否交付。`,...(changed&&{adjustment})};
}

export async function reviewCanvaPreviewPair(initial,review,refine,signal,{onProgress,recoverable}={}) {
  let proof=initial;
  let adjustment={};
  for(let round=0;round<=2;round++){
    const [effect,engraving]=proof.captures;
    let verdict;
    try { verdict=canvaVisualVerdict(await review({effect,engraving,round,adjustment},signal),adjustment); }
    catch(error){
      signal.throwIfAborted();
      verdict={passed:false,warning:'审美自检暂不可用，请查看两页预览，确认是否交付。'};
    }
    const visual={passed:verdict.passed,rounds:round,warning:verdict.warning??null};
    if(verdict.passed||!verdict.adjustment||round===2)return {proof,visual};
    onProgress?.(`审美自检发现可改善的排版，正在进行第 ${round+1} 次微调。`);
    try { proof=await refine(verdict.adjustment); }
    catch(error){
      signal.throwIfAborted();
      if(recoverable&&!recoverable(error))throw error;
      proof=await refine(adjustment);
      visual.warning='审美建议超出可核验的排版范围，已恢复到上一版。请查看两页预览，确认是否交付。';
      return {proof,visual};
    }
    adjustment=verdict.adjustment;
  }
}

export function mergeElementTransform(previous = {}, patch) {
  if (!patch || typeof patch !== 'object') return previous;
  const next = { ...previous };
  const sample = new Set(previous.sample);
  const requested = Array.isArray(patch.sample) ? artworkSampleFields.filter(field => patch.sample.includes(field)) : [];
  for (const field of requested) sample.add(field);
  if (requested.includes('rotation')) {
    delete next.rotation;
    delete next.rotationDelta;
  }
  if (requested.includes('position')) {
    delete next.offsetX;
    delete next.offsetY;
  }
  if (requested.includes('size')) delete next.scale;
  if (Number.isFinite(patch.rotation)) {
    next.rotation = ((patch.rotation % 360 + 540) % 360) - 180;
    delete next.rotationDelta;
    sample.delete('rotation');
  }
  if (Number.isFinite(patch.rotationDelta)) {
    next.rotationDelta = (((next.rotationDelta ?? 0) + patch.rotationDelta) % 360 + 540) % 360 - 180;
  }
  for (const axis of ['offsetX', 'offsetY']) {
    if (Number.isFinite(patch[axis])) next[axis] = Math.max(-.45, Math.min(.45, (next[axis] ?? 0) + patch[axis]));
  }
  if (Number.isFinite(patch.scaleFactor) && patch.scaleFactor > 0) {
    next.scale = Math.max(.25, Math.min(4, (next.scale ?? 1) * patch.scaleFactor));
  }
  if (sample.size) next.sample = [...sample];
  else delete next.sample;
  return next;
}

function listingTab(tabs,url) {
  return matchingTab(tabs,url)||tabs.find(t=>/^https:\/\/(?:www\.)?etsy\.com\//.test(t.url));
}

const FONT_LABEL_RE = /^(?:(?:select|choose)\s+(?:the\s+|a\s+)?|your\s+)?fonts?(?:\s+(?:style|option|choice))?$/;
const DESIGN_LABEL_RE = /^(?:(?:select|choose)\s+(?:the\s+|a\s+)?|your\s+)?(?:designs?|icons?|patterns?)(?:\s+(?:style|option|choice))?$/;
const TEXT_LABEL_RE = /^(?:(?:your|custom|personali[sz]ed)\s+)?(?:names?|text|initials?|monogram|wording)$/;
const COMBINED_TEXT_FONT_RE = /^(?:(?:(?:your|custom|personali[sz]ed)\s+)?(?:names?|text|wording|initials?|monogram)\s*(?:&|and|\/|\+|,)\s*(?:your\s+)?fonts?(?:\s+(?:style|option|choice))?|(?:your\s+)?fonts?(?:\s+(?:style|option|choice))?\s*(?:&|and|\/|\+|,)\s*(?:(?:your|custom|personali[sz]ed)\s+)?(?:names?|text|wording|initials?|monogram))$/;

function normalizeLabel(label) {
  return String(label ?? '').trim().replace(/\s+/g, ' ').replace(/[:：]+$/, '').trim().toLowerCase();
}

function optionKey(label) {
  const key = normalizeLabel(label);
  if (FONT_LABEL_RE.test(key)) return 'font';
  if (DESIGN_LABEL_RE.test(key)) return 'design';
  return key;
}

export function etsyListingId(...links) {
  for (const link of links) {
    let url;
    try { url = new URL(decodeEntities(String(link ?? '').trim())); }
    catch { continue; }
    if (!['https://www.etsy.com','https://etsy.com'].includes(url.origin) || url.username || url.password) continue;
    const id = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)(?:\/|$)/i)?.[1];
    if (id) return id;
  }
  return null;
}

export function hasArtworkInscription(props) {
  return props.some(({label,value}) => {
    const key = normalizeLabel(label);
    return !!value.trim() && (key === 'personalization' || TEXT_LABEL_RE.test(key) || COMBINED_TEXT_FONT_RE.test(key) || `${key}:`.search(lineMarker) === 0);
  });
}

function optionNumber(key, raw, required = true) {
  const prefix = key === 'design' ? '(?:design|icon|pattern|d)' : '(?:font|f)';
  const match = new RegExp(`^(?:${prefix}\\s*[:：#-]?\\s*)?#?\\s*(\\d+)$`, 'i').exec(String(raw ?? '').trim());
  const number = Number(match?.[1]);
  if (Number.isSafeInteger(number) && number > 0) return number;
  if (required) throw Error(`商品的 ${key} 选择无法辨认：${raw}`);
  return null;
}

// Number ranges verified on the Etsy charts for these listings. A different
// listing can use a different chart even if it has the same SKU.
const inscriptionOptionLimits = new Map([
  ['4558458033', { font: 12, design: 15 }],
  ['4571863048', { font: 12, design: 15 }],
  ['4560489572', { font: 12, design: 20 }],
  ['4567206369', { font: 12, design: 20 }],
  ['4569432914', { font: 12, design: 20 }],
]);
const inlineChoice = /(?<![\p{L}\p{M}\p{N}\p{Pc}-])(fonts?(?:[ \t]+(?:style|option|choice))?|designs?(?:[ \t]+(?:style|option|choice))?|[fd])[ \t]*[:：#-]?[ \t]*(\d+)(?![\p{L}\p{M}\p{N}\p{Pc}-]|\.\d)/giu;
const leadingChoiceSeparator = /^[ \t]*(?:[,，;；/／|-][ \t]*)?/u;
const trailingChoiceSeparator = /[ \t]*(?:[,，;；/／|-][ \t]*)?$/u;
const choiceKey = label => /^f/i.test(label) ? 'font' : 'design';

function stripInlineChoices(line, limits, addOption) {
  if (!limits) return line;
  const parts = [];
  let end = 0;
  for (const match of line.matchAll(inlineChoice)) {
    const [token, label, digits] = match;
    const key = choiceKey(label), number = Number(digits);
    if (!Number.isSafeInteger(number) || number < 1 || number > limits[key]) continue;
    const start = match.index;
    let before = line.slice(end, start);
    const opening = /\([ \t]*$/.exec(before);
    const closing = /^[ \t]*\)/.exec(line.slice(start + token.length));
    if (opening && closing) before = before.slice(0, opening.index);
    if (end) before = before.replace(leadingChoiceSeparator, '');
    before = before.replace(trailingChoiceSeparator, '');
    if (before) parts.push(before);
    end = start + token.length + (opening && closing ? closing[0].length : 0);
    addOption(key, number);
  }
  if (!end) return line;
  const tail = line.slice(end).replace(leadingChoiceSeparator, '');
  if (tail) parts.push(tail);
  return parts.join(' ').trim();
}

// Keep existing blank lines while omitting lines made empty by removing options.
function inscriptionLines(value, clean) {
  return value.split(/\r\n?|\n/u).flatMap((line, index) => {
    const text = clean(line, index);
    return text.trim() || !line.trim() ? [text] : [];
  });
}

const labeledChoiceLine = /^(fonts?|designs?|icons?|patterns?)(?:\s+(?:option|choice|style))?\s*[:：]\s*(.*)$/i;
const standaloneChoiceLine = /^(fonts?|designs?)\s*[:：#-]?\s*(\d+)$/i;
const crystalFontLine = /^(f)\s*[:：#-]?\s*(\d+)$/i;

function parseCombinedTextFont(label, raw) {
  const value = String(raw ?? '').trim();
  const match =
    /^([\s\S]+?)[\s,|/;:\-，：]+font(?:\s+(?:style|option|choice))?\s*[:：#-]?\s*(\d+)$/i.exec(value) ||
    /^([\s\S]+?)\s*\(\s*font(?:\s+(?:style|option|choice))?\s*[:：#-]?\s*(\d+)\s*\)$/i.exec(value);
  const text = match?.[1]?.replace(/[\s,|/;:\-，：]+$/, '').trim();
  const font = Number(match?.[2]);
  if (!text || !Number.isSafeInteger(font) || font < 1 || /\bfonts?\b/i.test(text)) {
    throw Error(`商品合并定制字段「${label}」无法拆分文字和字体，请人工核对：${value}`);
  }
  return { text, font };
}

function numberedChoices(value, addOption) {
  const match = /^1[.．、]\s*(\d+)[\s,，;；]+2[.．、]\s*(\d+)[\s,，;；]+3[.．、]\s*([\s\S]*)$/u.exec(value.trim());
  if (!match) return null;
  addOption('font', Number(match[1]));
  addOption('design', Number(match[2]));
  return match[3].trim();
}

const lineNumberWords = ['first', 'second', 'third', 'fourth', 'fifth'];
const lineMarker = /(?:^|[ \t\n/／]+|[,，;；][ \t]*)(?:line[ \t]*(\d+)|(first|second|third|fourth|fifth)[ \t]+line|第[ \t]*([\d一二三四五]+)[ \t]*行)(?:[ \t]*[:：][ \t]*|[ \t]+)/giu;
const lineRequestCue = /\b(?:line\s*(?:[1-9]|breaks?)|(?:first|second|third|fourth|fifth|two|three|separate|different|next)\s+lines?|new\s*lines?|one\s+per\s+line)\b|第\s*[\d一二三四五]+\s*行|[两三四五2-5]\s*行|分行|断行|换行/iu;
const slashCue = /[/／]|\b(?:forward )?slash(?:es)?\b|斜杠/iu;
const slashLiteral = /\b(?:keep|include|engrave|print)\s+(?:the\s+)?(?:forward\s+)?slash(?:es)?\b|(?:保留|刻上)(?:原文中的)?斜杠/iu;
const slashBreak = /\b(?:split|separat|break|delimit)\w*\b|\b(?:means?|indicates?|represents?)\b|分隔|隔开|分行|分成|分为|断行|换行/iu;
const lineRequest = value => lineRequestCue.test(value) && (
  /\b(?:please|engrave|place|put|split|separat\w*|break|delimit\w*|means?|indicates?|represents?|keep)\b|请|要求|刻在|分隔|分别|分行|断行|换行/iu.test(value) ||
  value.search(lineMarker) === 0
);

function labeledInscriptionLines(value) {
  value = value.replace(/^(?:(?:please\s+)?(?:engrave|write|text)|I (?:would like|want) the (?:writing|engraving)|请(?:刻|写))\s*[:：]\s*/iu, '');
  const markers = [...value.matchAll(lineMarker)];
  if (markers.length < 2 || markers[0].index !== 0) return null;
  const lines = markers.map((marker, index) => {
    const [, number, ordinal, chinese] = marker;
    const position = Number(number || chinese) || (ordinal ? lineNumberWords.indexOf(ordinal.toLowerCase()) + 1 : '一二三四五'.indexOf(chinese) + 1);
    const line = value.slice(marker.index + marker[0].length, markers[index + 1]?.index).trim();
    return position === index + 1 && line && !line.includes('\n') ? line : null;
  });
  return lines.every(Boolean) ? lines.join('\n') : null;
}

function extractLineRequests(value, requests) {
  return inscriptionLines(value, raw => {
    const line = raw.trim();
    const inline = /[ \t]+\(([^()]*)\)$/u.exec(line);
    if (inline && (slashLiteral.test(inline[1]) || lineRequest(inline[1]))) {
      requests.push(inline[1]);
      return raw.slice(0, raw.lastIndexOf(inline[0]));
    }
    // Keep labeled lines together until the complete sequence can be validated.
    if (!labeledInscriptionLines(line) && (slashLiteral.test(line) || lineRequest(line) && line.search(lineMarker) !== 0)) {
      requests.push(line);
      return '';
    }
    return raw;
  }).join('\n').trim();
}

function clarifyLineBreaks(text, requests, uncertain) {
  let lines = labeledInscriptionLines(text);
  const pending = [];
  const literal = requests.some(request => slashLiteral.test(request));
  const requestedSplit = requests.some(request => slashCue.test(request) && slashBreak.test(request) && !slashLiteral.test(request));
  if (literal && requestedSplit) uncertain('备注同时要求保留斜杠和按斜杠分行，请确认每行刻字');
  for (const request of requests) {
    if (slashLiteral.test(request)) continue;
    let requested = labeledInscriptionLines(request);
    if (!requested && slashCue.test(request) && slashBreak.test(request)) {
      const value = request.match(/[:：]\s*(.+)$/su)?.[1] || (request !== text && text);
      const split = value ? value.split(/[/／]/u).map(line => line.trim()) : [];
      const countHint = /\b([2-9]|two|three|four|five)\s+lines\b|([2-9两二三四五])\s*行/iu.exec(request);
      const count = countHint?.[1]?.toLowerCase() || countHint?.[2];
      const expected = Number(count) || {two:2,three:3,four:4,five:5,两:2,二:2,三:3,四:4,五:5}[count];
      if (split.length > 1 && split.every(line => line && !line.includes('\n'))) {
        if (expected && split.length !== expected) uncertain('备注指定的行数与斜杠分隔的段数不一致，请确认每行刻字');
        requested = split.join('\n');
      }
    }
    if (!requested) {
      pending.push(request);
      continue;
    }
    const previous = lines || text;
    if (previous.includes('\n') && previous !== requested) {
      uncertain('定制文字与备注指定的断行不一致，请确认每行刻字');
    }
    lines ||= requested;
  }
  if (!lines && !text.includes('\n') && !literal && !requestedSplit && /[^\s/／]\s*[/／]\s*[^\s/／]/u.test(text) &&
      !/^(?:\d+(?:[/／]\d+){1,2}|https?:\/\/\S+)$/iu.test(text)) {
    uncertain('定制原文中的斜杠可能表示分行，也可能是刻字内容，请确认');
  }
  if (!requests.length && lineRequest(text) && !lines) pending.push(text);
  return { text: lines || text, pending };
}

export function artworkItems(packages, order, { includeCustomization = false, classifyItem, numberedInscription = false, includeInscriptionReview = false, processOnly = false } = {}) {
  const remaining = order ? [...(order.items || [])] : null;
  const singleLine = packages.reduce((count, pkg) => count + (pkg.productList?.length || 0), 0) === 1;
  const items = packages.flatMap(p => (p.productList || []).map(item => {
    const sku=item.productDisplaySku || item.productSubSku;
    const listingId = etsyListingId(item.productUrl, item.productSnapUrl);
    const limits = inscriptionOptionLimits.get(listingId);
    let buyerItem;
    if (remaining) {
      const ids=[item.transactionId,item.eBayTransactionId].filter(Boolean).map(String);
      let candidates=remaining.filter(row=>row.transactionId && ids.includes(String(row.transactionId)));
      if (!candidates.length) {
        candidates=remaining.filter(row=>sku && row.sku===sku);
        if (candidates.length>1) {
          const attrs=new Map((item.attrList || []).map(a=>[optionKey(a.pName),decodeEntities(String(a.pValue ?? '')).trim()]));
          candidates=candidates.filter(row=>(row.props || []).every(({label,value})=>{
            const key=optionKey(label);
            return !attrs.has(key) || attrs.get(key)===decodeEntities(String(value ?? '')).trim();
          }));
        }
      }
      if (candidates.length!==1) throw Error(`无法将商品 ${sku || ''} 唯一对应到 Etsy 订单明细，请核对商品行后再出图`);
      buyerItem=candidates[0];
      remaining.splice(remaining.indexOf(buyerItem),1);
    }
    const pairs=buyerItem ? (buyerItem.props || []).map(a=>[a.label,a.value]) : (item.attrList || []).map(a=>[a.pName,a.pValue]);
    const fields = pairs.map(([rawLabel, rawValue]) => ({
      rawLabel, key: optionKey(rawLabel), value: decodeEntities(String(rawValue ?? '')).trim(),
    }));
    if (processOnly) return {
      sku, title: item.productName, warehouseSku: item.productSubSku, etsySku: buyerItem?.sku,
      transactionId: buyerItem?.transactionId || item.transactionId || item.eBayTransactionId,
      options: buyerItem ? fields : [],
    };
    const attrs = Object.fromEntries(fields.map(({ key, value }) => [key, value]));
    if (buyerItem?.personalization) attrs.personalization=buyerItem.personalization;
    const classification = classifyItem?.({ sku, title: item.productName, customization: { attributes: attrs } });
    const crystal = classification?.category === 'crystal-label';
    const reviewBreaks = includeInscriptionReview && !crystal;
    const rawNote = attrs.personalization || '';
    const noteSuffix = crystal ? crystalChoiceSuffix(rawNote) : null;
    const note = noteSuffix?.text || rawNote;
    const suffixFinishes = [...(noteSuffix?.finishes || [])];
    const crystalFonts = new Set(noteSuffix?.fonts);
    const fieldOptions = new Map();
    const textOptions = new Map();
    const fieldTexts = [];
    const labeledFields = [];
    const lineRequests = [];
    const reviewInputs = [];
    const issues = new Set();
    function uncertain(message) {
      if (!includeInscriptionReview) throw Error(message);
      issues.add(message);
    }
    function addFieldOption(key, number) {
      if (crystal && key === 'font') {
        crystalFonts.add(number);
        return;
      }
      if (fieldOptions.has(key) && fieldOptions.get(key) !== number) {
        return uncertain(`商品包含多个不一致的 ${key} 选项`);
      }
      fieldOptions.set(key, number);
    }
    function addTextOption(key, number) {
      if (crystal && key === 'font') {
        crystalFonts.add(number);
        return;
      }
      if (textOptions.has(key) && textOptions.get(key) !== number) {
        return uncertain(`商品定制说明包含多个 ${key} 选择`);
      }
      textOptions.set(key, number);
    }
    function readNumbered(value, addOption) {
      if (!numberedInscription || crystal) return null;
      return numberedChoices(value, (key, number) => {
        if (Number.isSafeInteger(number) && number >= 1) addOption(key, number);
        else uncertain(`商品定制说明的 ${key} 编号无效`);
      });
    }
    for (const { rawLabel, key, value } of fields) {
      if (!value) continue;
      if (key === 'font' || key === 'design') {
        reviewInputs.push({ label: key, value });
        const number = optionNumber(key, value, false);
        if (number) addFieldOption(key, number);
        else uncertain(`商品的 ${key} 选择无法辨认：${value}`);
        continue;
      }
      const label = normalizeLabel(rawLabel);
      const labeledLine = `${label}: ${value}`;
      if (reviewBreaks && labeledLine.search(lineMarker) === 0) {
        labeledFields.push(labeledLine);
        reviewInputs.push({ label, value });
        continue;
      }
      const combined = COMBINED_TEXT_FONT_RE.test(label);
      if (!combined && !TEXT_LABEL_RE.test(label)) continue;
      reviewInputs.push({ label, value });
      const numbered = readNumbered(value, addTextOption);
      if (numbered !== null) {
        fieldTexts.push(numbered);
        continue;
      }
      const suffix = crystal ? crystalChoiceSuffix(value) : null;
      if (suffix) {
        for (const font of suffix.fonts) crystalFonts.add(font);
        suffixFinishes.push(...suffix.finishes);
      }
      let hasFont = false;
      const text = inscriptionLines(suffix?.text ?? value, line => stripInlineChoices(line, limits, (kind, number) => {
        if (kind === 'font') hasFont = true;
        addTextOption(kind, number);
      })).join('\n').trim();
      if (combined && !suffix && !hasFont) {
        try {
          const parsed = parseCombinedTextFont(String(rawLabel ?? '').trim(), value);
          addFieldOption('font', parsed.font);
          fieldTexts.push(parsed.text);
        } catch (error) {
          uncertain(error.message);
          fieldTexts.push(value);
        }
      } else if (text) {
        fieldTexts.push(text);
      }
    }
    if (labeledFields.length) {
      const labeled = labeledInscriptionLines(labeledFields.join('\n'));
      if (labeled) fieldTexts.unshift(labeled);
      else uncertain('商品的刻字行编号不完整或顺序不明，请确认每行刻字');
    }
    const uniqueFieldTexts = [...new Set(reviewBreaks ? fieldTexts.map(text => extractLineRequests(text, lineRequests)).filter(Boolean) : fieldTexts)];
    if (uniqueFieldTexts.length > 1) uncertain('商品包含多个不一致的定制文字字段');
    const fieldText = uniqueFieldTexts[0] || '';
    function stripNoteChoices(rawLine, addOption, personalization = false) {
      const line = rawLine.trim();
      const labeled = labeledChoiceLine.exec(line);
      const explicit = labeled || (!limits && standaloneChoiceLine.exec(line)) || (crystal && crystalFontLine.exec(line));
      if (explicit) {
        const key = choiceKey(explicit[1]);
        const number = optionNumber(key, explicit[2], false);
        if (number && (!limits || number <= limits[key])) {
          addOption(key, number);
          return '';
        }
        if (includeInscriptionReview && labeled && number && limits) {
          uncertain(`${key} ${number} 超出已核实图表范围（1–${limits[key]}）`);
        }
      }
      const text = stripInlineChoices(line, limits, addOption);
      if (personalization && labeled && labeledChoiceLine.test(text) && !optionNumber(choiceKey(labeled[1]), labeled[2], false)) {
        uncertain(`商品的 ${choiceKey(labeled[1])} 选择无法辨认：${labeled[2]}`);
      }
      return text;
    }
    if (rawNote) reviewInputs.push({ label: 'personalization', value: rawNote });
    const numberedNote = readNumbered(note, addTextOption);
    const noteLines = note.split(/\r\n?|\n/u).map(line => line.trim());
    const instruction = numberedNote === null ? noteLines.findIndex(line => /^I (?:would like|want) the (?:writing|engraving)\s*:/i.test(line)) : -1;
    const noteContent = numberedNote ?? inscriptionLines(note, (line, index) => {
      const text = stripNoteChoices(line, addTextOption, true);
      return instruction >= 0 && index >= instruction ? '' : text;
    }).join('\n').trim();
    const content = reviewBreaks ? extractLineRequests(noteContent, lineRequests) : noteContent;
    // An order-level buyer note cannot be assigned to a specific item in a multi-line order.
    const rawRemark = order ? order.note : p.buyerMessage || p.ebayOrderMessage;
    const decodeRemark = value => decodeEntities(String(value ?? '')).replace(/\r\n?/gu, '\n').trim();
    const remark = decodeRemark(rawRemark);
    const buyerNotes = order ? order.buyerNotes ?? [rawRemark] : [p.buyerMessage, p.ebayOrderMessage];
    const remarkRequests = reviewBreaks ? [...new Set(buyerNotes.map(decodeRemark).filter(value=>lineRequest(value) || slashLiteral.test(value)))] : [];
    for (const value of remarkRequests) reviewInputs.push({ label: 'buyer note', value });
    let remarkedText = '';
    if (singleLine) {
      const numbered = readNumbered(remark, addTextOption);
      let hasOption = numbered !== null;
      if (numbered !== null) remarkedText = numbered;
      else if (limits) {
        const text = inscriptionLines(remark, line => stripNoteChoices(line, (key, number) => {
          hasOption = true;
          addTextOption(key, number);
        })).join('\n');
        if (hasOption) remarkedText = text;
      }
      if (hasOption && !remarkRequests.includes(remark)) reviewInputs.push({ label: 'buyer note', value: remark });
      lineRequests.push(...remarkRequests);
    } else if (remarkRequests.length) {
      uncertain('订单备注指定了断行，请确认适用的商品和每行刻字');
    }
    const defaults = [];
    function option(key) {
      const selected=fieldOptions.get(key) ?? null;
      const inline=!limits && note.match(new RegExp(`\\b${key}(?:\\s+(?:style|option|choice))?\\s*[:：#-]?\\s*(\\d+)\\b`, 'i'));
      const fromNote=textOptions.get(key) ?? (inline ? optionNumber(key,inline[1]) : null);
      if (crystal && key === 'font') {
        if (fromNote) crystalFonts.add(fromNote);
        if (crystalFonts.size) return crystalFonts.size === 1 ? crystalFonts.values().next().value : null;
      }
      if(selected && fromNote && selected!==fromNote)uncertain(`商品的 ${key} 选项与定制说明不一致`);
      const number = selected ?? fromNote;
      if (number) {
        if (includeInscriptionReview && limits && number > limits[key]) uncertain(`${key} ${number} 超出已核实图表范围（1–${limits[key]}）`);
        return number;
      }
      defaults.push(key === 'font' ? 'Font' : 'Design');return 1;
    }
    const noteText = numberedNote !== null ? content :
      content.match(/^(?:(?:your|custom|personali[sz]ed)\s+)?(?:names?|text|initials?|monogram|wording)\s*[:：]\s*(.*)$/is)?.[1] ??
      content.match(/\btext\s*[:：]\s*(.+)/is)?.[1] ??
      (limits || !/\b(?:font|design)\s*[:#]?\s*\d/i.test(content) ? content : '');
    const candidate = (fieldText || noteText || remarkedText).replace(/\r\n?/gu, '\n');
    if (reviewBreaks && fieldText && lineRequest(content)) lineRequests.push(content);
    let layout;
    if (instruction >= 0) {
      const lines = candidate.trim().split('\n');
      const request = noteLines.slice(instruction).join('\n');
      const lower = request.toLowerCase();
      if (lines.length === 2 && lines.every(line => lower.includes(line.toLowerCase())) &&
          /then.*(?:emblem|icon|design).*under.*cent(?:er|re)/is.test(request)) layout = 'icon-on-first-line';
      else if (reviewBreaks && lineRequestCue.test(request)) lineRequests.push(request);
      else uncertain('商品包含需要人工核对的刻字排版要求');
    }
    const { text, pending } = reviewBreaks ? clarifyLineBreaks(candidate, lineRequests, uncertain) : {text:candidate,pending:[]};
    if (!listingId) throw Error('商品缺少可核实的 Etsy 链接');
    if (!text.trim() && !pending.length) uncertain('店小秘商品没有可辨认的客户定制文字');
    const selection=Object.entries(attrs).find(([k])=>/single|piece|pcs|set type/i.test(k))?.[1] || sku || '';
    const pieces=Number(
      selection.match(/(\d+)\s*[- ]?\s*(?:pieces?|pcs?|tools?)\b/i)?.[1] ||
      selection.match(/\bset\s+of\s+(\d+)\b/i)?.[1] ||
      sku.match(/(?:bbq|set|kit|pack)(\d+)(?=-|$|\b)/i)?.[1] ||
      1
    );
    if(buyerItem?.listingId && String(buyerItem.listingId)!==listingId)throw Error(`商品 ${sku} 的 Etsy listing 与店小秘不一致，请核对商品行`);
    const artwork = {listingId, title:item.productName, sku, pieces, font:option('font'), design:option('design'), text:text.trim(), defaults,...(layout?{layout}:{}),...(buyerItem?{transactionId:buyerItem.transactionId,image:buyerItem.image}: {}), ...classification};
    if (crystal) {
      const finishes = crystalFinishOptions({ customization: { attributes: attrs } }, suffixFinishes);
      artwork.crystalFinish = finishes.length === 1 ? normalizeCrystalFinish(finishes[0]) : null;
      if (crystalFonts.size > 1) artwork.fontConflict = [...crystalFonts];
      if (finishes.length > 1) artwork.finishConflict = finishes;
    }
    if (includeInscriptionReview) {
      artwork.inscriptionReview = { inputs: reviewInputs, issues: [...issues], limits: limits ?? null,
        ...(pending.length ? { lineRequests: pending } : {}) };
    }
    if (includeCustomization) {
      const quantity = Number(buyerItem?.quantity ?? (!buyerItem ? item.quantity : undefined));
      artwork.customization = { attributes: attrs, quantity: Number.isSafeInteger(quantity) && quantity > 0 ? quantity : null };
    }
    return artwork;
  }));
  if(remaining?.length)throw Error('Etsy 订单仍有未对应的商品行，请核对后再出图');
  return items;
}

async function readListing(id, shopName, alreadyNavigated) {
  const etsyOrigins = ['https://www.etsy.com','https://etsy.com'];
  const listingId = pathname => pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?listing\/(\d+)(?:\/|$)/i)?.[1];
  function pageFailure(doc, url, status) {
    const description = doc.querySelector('[data-product-details-description-text-content], [data-id="description-text"]');
    const pageText = description ? '' : (doc.body?.innerText || doc.body?.textContent || '').slice(0, 4000);
    if (url.protocol === 'chrome-error:' || doc.querySelector('#main-frame-error')) return 'network';
    if (/(?:^|\.)captcha-delivery\.com$/i.test(url.hostname) ||
        doc.querySelector('iframe[src*="captcha-delivery.com"]') ||
        /verify (?:that )?you are (?:a )?human|access to this page has been denied/i.test(pageText)) return 'challenge';
    if (etsyOrigins.includes(url.origin) && (status === 401 ||
        /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:signin|sign-in|login|join)(?:\/|$)/i.test(url.pathname) ||
        (!description && doc.querySelector('form input[type="password"]') && /sign in|log in/i.test(doc.title)))) return 'login';
    if (status === 403 || status === 429) return 'challenge';
    if (status === 404 || status === 410 || /this (?:item|listing) is (?:currently )?unavailable|\b(?:item|listing) is (?:no longer|not) available\b/i.test(pageText)) return 'unavailable';
    if (status >= 500) return 'service';
    if (!etsyOrigins.includes(url.origin) || status >= 400) return 'unexpected-page';
    return null;
  }
  if (document.readyState === 'loading') {
    await new Promise(resolve => document.addEventListener('DOMContentLoaded',resolve,{once:true}));
  }
  let doc = document;
  let url = new URL(location.href);
  let error = pageFailure(doc, url, performance.getEntriesByType('navigation')[0]?.responseStatus);
  if (error) return { listingFailure: error };
  if (listingId(url.pathname) !== id) {
    // Edge opens the requested listing directly. Only a pre-existing ADS tab may fetch from another Etsy page.
    if (alreadyNavigated) return { listingFailure: 'unexpected-page' };
    let response;
    try {
      response = await fetch(`/listing/${id}`,{mode:'same-origin',signal:AbortSignal.timeout(10000)});
      doc = new DOMParser().parseFromString(await response.text(),'text/html');
    } catch {
      return { listingFailure: 'network' };
    }
    url = new URL(response.url);
    error = pageFailure(doc, url, response.status);
    if (error) return { listingFailure: error };
    if (listingId(url.pathname) !== id) return { listingFailure: 'unexpected-page' };
  }
  const links = [...doc.querySelectorAll('a[href]')];
  const shops = new Set(links.flatMap(a => {
    try {
      const target = new URL(a.getAttribute('href'),url.origin);
      const match = target.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?shop\/([^/]+)\/?$/i);
      return etsyOrigins.includes(target.origin) && match ? [decodeURIComponent(match[1]).toLowerCase()] : [];
    } catch { return []; }
  }));
  const description = doc.querySelector('[data-product-details-description-text-content]')?.textContent?.trim()
    || doc.querySelector('[data-id="description-text"]')?.textContent?.trim();
  if (!shops.has(String(shopName).trim().toLowerCase())) {
    return { listingFailure: shops.size === 1 && description ? 'wrong-shop' : 'shop-missing' };
  }
  if (!description) return { listingFailure: 'description-missing' };
  const gallery=new Map();
  for(const image of doc.querySelectorAll('img[data-index][data-src-zoom-image]')) {
    const position=Number(image.dataset.index)+1;
    const url=image.getAttribute('src') || image.getAttribute('data-src-zoom-image');
    if(!Number.isInteger(position)||position<1||gallery.has(position)||!url)continue;
    const u=new URL(url,location.origin);
    const original=new URL(image.getAttribute('data-src-zoom-image'),location.origin);
    if(u.origin==='https://i.etsystatic.com'&&original.origin===u.origin)gallery.set(position,{position,url:u.href,alt:image.alt,asset:original.pathname});
  }
  const images=[...gallery.values()].sort((a,b)=>a.position-b.position);
  if(!images.length)throw Error('商品详情页没有可读的图片');
  const charts=images.filter(i=>/\b(?:font|design|icon|symbol|pattern|style|personaliz|customiz|engrav|guide|chart|options?|choices?)|typefaces|字体|图案|图标|定制|刻字/i.test(i.alt));
  const cell=280,width=1400,large=700,caption=38;
  const sheet=document.createElement('canvas');sheet.width=width;
  sheet.height=Math.ceil(images.length/5)*(cell+caption)+Math.ceil(charts.length/2)*(large+caption);
  const ctx=sheet.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,sheet.width,sheet.height);
  const downloads = await Promise.all(images.map(async i => {
    let blob;
    try {
      const response = await fetch(i.url,{credentials:'omit',redirect:'error',signal:AbortSignal.timeout(12000)});
      if (!response.ok) return { error: response.status >= 500 ? 'service' : 'image-invalid' };
      blob = await response.blob();
    } catch {
      return { error: 'image-network' };
    }
    try { return { bitmap: await createImageBitmap(blob) }; }
    catch { return { error: 'image-invalid' }; }
  }));
  const failed = downloads.find(download => download.error);
  if (failed) {
    downloads.forEach(download => download.bitmap?.close());
    return { listingFailure: failed.error };
  }
  const bitmaps = downloads.map(download => download.bitmap);
  function draw(i,x,y,size) {
    const source=bitmaps[images.indexOf(i)],scale=Math.min(size/source.width,size/source.height);
    ctx.drawImage(source,x+(size-source.width*scale)/2,y+(size-source.height*scale)/2,source.width*scale,source.height*scale);
    ctx.fillStyle='#202020';ctx.font='bold 20px sans-serif';ctx.fillText(`图册 ${i.position}`,x+8,y+size+26);
  }
  images.forEach((i,n)=>draw(i,(n%5)*cell,Math.floor(n/5)*(cell+caption),cell));
  const y=Math.ceil(images.length/5)*(cell+caption);
  charts.forEach((i,n)=>draw(i,(n%2)*large,y+Math.floor(n/2)*(large+caption),large));
  bitmaps.forEach(b=>b.close());
  return {title:doc.title,description,assets:images.map(i=>[i.position,i.asset]),images:images.map(({position,alt})=>({position,alt})),dataUrl:sheet.toDataURL('image/jpeg',.92)};
}
const needsEtsyVerification = reason => reason === 'challenge' || reason === 'login';

export class ArtworkListingError extends Error {
  constructor(listingId, reason, { browser = 'Edge', cause, adsError, verification = false } = {}) {
    const browserName = browser==='Edge' ? '专用浏览器' : '该店铺的 ADS 浏览器';
    const details = {
      'edge-closed': '专用浏览器未打开。请打开专用浏览器后回复「重试」。',
      network: '连不上 Etsy，可能是网络或代理问题。请检查网络和代理后回复「重试」。',
      challenge: verification ? 'Etsy 要求人机验证或限制了访问。' : `Etsy 要求人机验证或限制了访问。请在${browserName}中手动打开此商品页，按页面提示处理，确认能看到商品后回复「重试」。`,
      login: verification ? 'Etsy 要求登录。' : `Etsy 要求登录。请在${browserName}中手动登录，确认能看到商品后回复「重试」。`,
      service: 'Etsy 服务暂时异常。请稍后打开商品页确认可访问后回复「重试」。',
      'image-network': '连不上 Etsy 图片服务，可能是网络或代理问题。请检查网络和代理后回复「重试」。',
      unavailable: '商品页不存在、已下架或不再公开，已停止出图。请核对订单商品链接。',
      'wrong-shop': '商品页显示的店铺与当前订单店铺不一致，已停止出图。请核对订单商品链接。',
      'shop-missing': '商品页缺少可核实的本店链接，已停止出图。请核对商品页上的店铺。',
      'description-missing': '商品页缺少可读取的商品描述，已停止出图。请检查商品说明是否正常显示。',
      'unexpected-page': 'Etsy 返回的页面与订单商品不一致，已停止出图。请核对订单商品链接。',
      'image-invalid': 'Etsy 图册有无法读取的图片，已停止出图。请检查商品图片是否正常显示。',
    };
    const detail = Object.hasOwn(details, reason) ? details[reason] : cause?.message || '无法读取商品详情，已停止出图。';
    super(`读取 Etsy 商品页 ${listingId} 失败：${detail}${adsError?`（ADS：${adsError.message}）`:''}`,{cause});
    this.listingId = listingId;
    this.reason = reason;
    this.requiresVerification = needsEtsyVerification(reason);
    this.retryable = ['edge-closed','network','challenge','login','service','image-network'].includes(reason);
  }
}

// 商品图册只在 app 进程内存里缓存，app 重启即清空。
const listingMemory=new Map();
export { LISTING_EDGE_PORT };
export function clearListingMemory(){listingMemory.clear();}

const etsyListingUrl = id => `https://www.etsy.com/listing/${id}`;
// Entries can only come from createBackgroundPage. An already open user tab never grants ownership.
const verificationPages = new Map();

async function findVerificationPage(listingId, {pages=cdpPages}={}) {
  const opening=verificationPages.get(listingId);
  if (!opening) return null;
  const opened=await opening;
  const tab=(await pages(LISTING_EDGE_PORT)).find(page=>page.id===opened.id);
  if (!tab && verificationPages.get(listingId)===opening) verificationPages.delete(listingId);
  return tab;
}

function openVerificationPage(listingId, {open=createBackgroundPage}={}) {
  if (!verificationPages.has(listingId)) {
    const opening=open(LISTING_EDGE_PORT,etsyListingUrl(listingId)).catch(error=>{
      if (verificationPages.get(listingId)===opening) verificationPages.delete(listingId);
      throw error;
    });
    verificationPages.set(listingId,opening);
  }
  return verificationPages.get(listingId);
}

async function activateVerificationPage(tab) {
  await withCdp(tab.ws, async send=>{
    const {windowId,bounds}=await send('Browser.getWindowForTarget');
    if (bounds.windowState==='minimized') {
      await send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}});
    }
    await send('Page.bringToFront');
  });
}

export async function showEtsyVerificationPage(listingId, deps={}) {
  if (!/^\d+$/.test(listingId)) throw Error('Etsy 商品编号无效');
  const {alive=cdpAlive,activate=activateVerificationPage}=deps;
  if (!await alive(LISTING_EDGE_PORT)) throw Error('请先打开专用浏览器，再点击「打开验证页」。');
  const tab=await findVerificationPage(listingId,deps) || await openVerificationPage(listingId,deps);
  await activate(tab);
}

async function readEdgePage(tab,expression,{evaluate=cdpEval,wait=delay}={}) {
  const deadline=Date.now()+30000;
  for(;;){
    const state=await evaluate(tab.ws,'location.origin+"|"+(location.href==="about:blank"?"loading":document.readyState)',5000).catch(()=>'');
    if (/\|(?:interactive|complete)$/.test(state)) break;
    if(Date.now()>deadline)return { listingFailure:'network' };
    await wait(400);
  }
  return JSON.parse(await evaluate(tab.ws,expression,40000,true));
}

async function closeVerificationPage(listingId,tab,close) {
  // Keep the receipt if closing fails, so a later successful retry can still clean it up.
  const opening=verificationPages.get(listingId);
  if ((await opening)?.id!==tab.id) return;
  const result=await close(LISTING_EDGE_PORT,tab.id).catch(()=>({success:false}));
  if (result?.success!==false && verificationPages.get(listingId)===opening) verificationPages.delete(listingId);
}

async function readListingInEdge(listingId,expression,deps={},verifyInEdge=false) {
  const {alive=cdpAlive,open=createBackgroundPage,close=closeCreatedTarget}=deps;
  if(!await alive(LISTING_EDGE_PORT))return { listingFailure:'edge-closed' };
  const existing=verifyInEdge ? await findVerificationPage(listingId,deps) : null;
  if (existing) {
    const listing=await readEdgePage(existing,expression,deps);
    if (!listing.listingFailure) await closeVerificationPage(listingId,existing,close);
    return listing;
  }
  const tab=await open(LISTING_EDGE_PORT,etsyListingUrl(listingId));
  let retained=false;
  try {
    const listing=await readEdgePage(tab,expression,deps);
    if (verifyInEdge && needsEtsyVerification(listing.listingFailure) && !verificationPages.has(listingId)) {
      verificationPages.set(listingId,Promise.resolve(tab));
      retained=true;
    }
    return listing;
  } finally {
    if (!retained) await close(LISTING_EDGE_PORT,tab.id).catch(()=>{});
  }
}

export async function listingOptions(envId,listingId,shopName,{allowMissing=false,skipAds=false,verifyInEdge=false,deps={}}={}) {
  if (!/^\d+$/.test(listingId)) throw Error('Etsy 商品编号无效');
  const key=JSON.stringify([shopName,listingId]);
  const hasVerificationPage=verifyInEdge && verificationPages.has(listingId);
  if(!hasVerificationPage && listingMemory.has(key))return listingMemory.get(key);
  const expression = navigated => `(${readListing})(${JSON.stringify(listingId)},${JSON.stringify(shopName)},${navigated}).then(JSON.stringify)`;
  const url = etsyListingUrl(listingId);
  let listing,adsError;
  if (!skipAds && !hasVerificationPage) {
    try { listing=await (deps.readFromAds||listingFromAds)(envId,url,expression(false)); }
    catch(error){adsError=error;}
    if (listing?.listingFailure) {
      const reason=listing.listingFailure;
      adsError=new ArtworkListingError(listingId,reason,{browser:'ADS'});
      if (['challenge','login','unavailable','wrong-shop'].includes(reason)) {
        if(allowMissing)return null;
        if (verifyInEdge && needsEtsyVerification(reason)) {
          await openVerificationPage(listingId,deps.edge).catch(()=>{});
          throw new ArtworkListingError(listingId,reason,{verification:true,cause:adsError});
        }
        throw adsError;
      }
      listing=null;
    }
  }
  if(!listing){
    try { listing=await readListingInEdge(listingId,expression(true),deps.edge,verifyInEdge && !allowMissing); }
    catch(error){
      if(allowMissing)return null;
      const reason=/超时|ERR_(?:INTERNET|CONNECTION|NAME|PROXY|TIMED_OUT)|Failed to fetch|NetworkError/i.test(error.message)?'network':'read';
      throw new ArtworkListingError(listingId,reason,{cause:error,adsError});
    }
    if (listing?.listingFailure) {
      if(allowMissing)return null;
      throw new ArtworkListingError(listingId,listing.listingFailure,{adsError,verification:verifyInEdge});
    }
  }
  listingMemory.set(key,listing);
  return listing;
}

async function listingFromAds(envId,url,expression) {
  const env=(await discoverEnvs()).find(e=>e.envId===envId);
  let listing=null;
  if(env?.kernel==='flower') {
    for(let attempt=0;;attempt++) {
      try {
        listing=await withBidi(env.bidiPort,async s=>{
          const tab=listingTab(await s.tabs(),url);
          return tab ? JSON.parse(await s.evaluate(tab.id,expression,undefined,true)) : null;
        },{timeoutMs:18000});
        break;
      }
      catch(e){if(attempt>=3||!e.message.includes('Maximum number of active sessions'))throw e;await new Promise(resolve=>setTimeout(resolve,350*(attempt+1)));}
    }
  } else if(env?.kernel==='chromium') {
    const tab=listingTab(await cdpPages(env.cdpPort),url);
    if(tab)listing=JSON.parse(await cdpEval(tab.ws,expression,18000,true));
  }
  return listing;
}
