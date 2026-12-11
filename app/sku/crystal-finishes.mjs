// Only explicitly selected text/foil colours can determine a production file name.
export const crystalFinishes = Object.freeze({
  镀金: '#b28b30', 镀银: '#a3a8b0', 镀玫瑰金: '#b76e79',
  黑色: '#000000', 白色: '#ffffff', 红色: '#c02026', 粉色: '#de5c8e',
  蓝色: '#245cae', 绿色: '#278552', 紫色: '#7445a4', 黄色: '#eaba20',
});
const aliases = new Map(Object.entries({
  gold: '镀金', 金: '镀金', 金色: '镀金', 'gold foil': '镀金', 'metallic gold': '镀金', 'gold plated': '镀金',
  silver: '镀银', 银: '镀银', 银色: '镀银', 'silver foil': '镀银', 'metallic silver': '镀银', 'silver plated': '镀银',
  'rose gold': '镀玫瑰金', 玫瑰金: '镀玫瑰金', 'rose gold foil': '镀玫瑰金',
  black: '黑色', white: '白色', red: '红色', pink: '粉色', blue: '蓝色',
  green: '绿色', purple: '紫色', yellow: '黄色',
}));

export function normalizeCrystalFinish(value) {
  const normalized = String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/[\s-]+/g, ' ');
  return Object.hasOwn(crystalFinishes, normalized) ? normalized : aliases.get(normalized) || null;
}

function fontNumber(value) {
  const match = /^f[ \t]*([1-9]\d*)$/iu.exec(value.trim());
  const number = Number(match?.[1]);
  return Number.isSafeInteger(number) ? number : null;
}

export function crystalChoiceSuffix(value) {
  const lines = String(value ?? '').trim().split(/\r?\n/u);
  const fonts = [], finishes = [];
  while (lines.length) {
    const line = lines.at(-1).trim();
    const font = fontNumber(line);
    const finish = normalizeCrystalFinish(line);
    if (font || finish) {
      if (font) fonts.unshift(font);
      if (finish) finishes.unshift(finish);
      lines.pop();
      continue;
    }
    const pair = /^(?:(.*?)[/／])?([^/／]+)[/／]([^/／]+)$/u.exec(line);
    if (pair) {
      const pairFont = fontNumber(pair[2]) || fontNumber(pair[3]);
      const pairFinish = normalizeCrystalFinish(pair[2]) || normalizeCrystalFinish(pair[3]);
      if (pairFont && pairFinish) {
        fonts.unshift(pairFont);
        finishes.unshift(pairFinish);
        lines.pop();
        if (pair[1]?.trim()) {
          lines.push(pair[1].trim());
          break;
        }
        continue;
      }
    }
    break;
  }
  const text = lines.join('\n').trim();
  return text && (fonts.length || finishes.length) ? { text, fonts, finishes } : null;
}

const finishFields = /^(?:(?:text|font|lettering|letter|name|vinyl|label|foil|print)\s+colou?r|foil|plating|镀色|字色|文字颜色|字体颜色|水晶标颜色)$/iu;
export function combinedColorOptions(attributes) {
  const field = /^(?:(?:box|item|product)\s+)?colou?r\s*(?:[/&+]|and)\s*(?:(?:font|text)\s+colou?r|foil(?:\s+colou?r)?)$/iu;
  return Object.entries(attributes || {}).flatMap(([label, value]) => {
    if (!field.test(label)) return [];
    const match = /^(.*?)\s*(?:[/&+]|\()\s*([^)/&+]+)\)?$/u.exec(value);
    return match ? [{ productColor: match[1].trim(), finish: match[2].trim() }] : [];
  });
}

function finishOption(line) {
  const option = /^(.+?)\s*[:：]\s*(.+)$/u.exec(line.trim());
  return option && finishFields.test(option[1]) ? option[2] : null;
}

export function crystalArtworkText(text) {
  return text.split(/\r?\n/u).filter(line => !finishOption(line)).join('\n').trim();
}

export function crystalFinishOptions(item, suffixFinishes = []) {
  const attributes = Object.entries(item.customization?.attributes || {});
  const selected = attributes.filter(([label, value]) => finishFields.test(label) && value).map(([, value]) => value);
  selected.push(...combinedColorOptions(item.customization?.attributes).map(option => option.finish), ...suffixFinishes);
  for (const line of (item.customization?.attributes?.personalization || '').split(/\r?\n/)) {
    const option = finishOption(line);
    if (option) selected.push(option);
  }
  return [...new Set(selected.map(value => normalizeCrystalFinish(value) || value.trim()))];
}

export function requestedCrystalFinish(item) {
  const finishes = crystalFinishOptions(item);
  return finishes.length === 1 ? normalizeCrystalFinish(finishes[0]) : null;
}

export function crystalNeedsFinish(item) {
  return item.category === 'crystal-label' && !item.crystalFinish;
}
