import { artworkCategories } from './artwork-categories.mjs';
import { combinedColorOptions, crystalChoiceSuffix } from './crystal-finishes.mjs';

const one = values => {
  const unique = [...new Set(values.map(value => String(value ?? '').trim()).filter(Boolean))];
  return unique.length === 1 ? unique[0] : '';
};
const inline = value => String(value ?? '').replace(/\s+/gu, ' ').trim();
const matchingValues = (fields, pattern) => Object.entries(fields || {}).filter(([key]) => pattern.test(key)).map(([, value]) => value);
const productColors = new Map(Object.entries({
  pink: '粉色', beige: '米色', black: '黑色', white: '白色', cream: '奶油色', ivory: '象牙白',
  blue: '蓝色', navy: '藏蓝色', red: '红色', burgundy: '酒红色', green: '绿色',
  purple: '紫色', lilac: '浅紫色', yellow: '黄色', brown: '棕色', gray: '灰色', grey: '灰色',
  orange: '橙色', clear: '透明色', transparent: '透明色', gold: '金色', silver: '银色',
  'rose gold': '玫瑰金色', 'light pink': '浅粉色', 'light blue': '浅蓝色', 'dark green': '深绿色',
  粉: '粉色', 米: '米色', 黑: '黑色', 白: '白色', 蓝: '蓝色', 红: '红色', 绿: '绿色', 紫: '紫色',
}));
const productColorField = /^(?:(?:primary|product|box|gift box|cup|item|base|body|main)\s+)?colou?r$|^(?:产品|盒子|礼盒|杯身|杯子)?颜?色$/iu;
const sizeField = /^(?:(?:product|box|gift box|item)\s+)?size$|^(?:产品|商品|礼盒|盒子)?(?:尺寸|规格)$/iu;
const dimensionPattern = /(?<![a-z\d.])(?:\d+(?:\.\d+)?\s*[×xX*]\s*){1,2}\d+(?:\.\d+)?\s*(?:cm|mm|inches|inch|in|厘米|毫米|英寸)(?![a-z])/giu;
const sizeOptions = new Map([['small','S'],['medium','M'],['large','L'],['s','S'],['m','M'],['l','L']]);
const colorSizeSuffix = /\s*[（(](s|m|l|small|medium|large)[）)]$/iu;
const placementField = /^(?:customi[sz]ation style|(?:customi[sz]ation|personali[sz]ation|printing|print) (?:position|location)|定制位置|印刷位置)$/iu;

function dimensions(value) {
  return [...String(value ?? '').matchAll(dimensionPattern)].map(([size])=>size.toLowerCase().replace(/\s+/gu,'').replace(/[×x]/gu,'*'));
}

function productColorOptions(attributes) {
  return [...matchingValues(attributes, productColorField), ...combinedColorOptions(attributes).map(option => option.productColor)];
}

function chosenSize(attributes, sku, cells) {
  const value = one(matchingValues(attributes, sizeField)).toLowerCase();
  if (value) return sizeOptions.get(value) || '';
  const colorSize = one(productColorOptions(attributes).map(color => sizeOptions.get(inline(color).match(colorSizeSuffix)?.[1].toLowerCase())));
  if (colorSize) return colorSize;
  const variant = /^(.+[-_])([sml])([a-z][a-z\d]*)$/i.exec(sku || '');
  if (!variant) return '';
  const pairs = String(cells?.I || '').split(/\r?\n/u).flatMap(line => {
    const entry = /^\s*([\w-]+)\s*(\p{Script=Han}+)(?:\s|$)/u.exec(line);
    return entry ? [[entry[1].toLowerCase(),entry[2]]] : [];
  });
  const colors = new Map(pairs);
  const color = colors.get(sku.toLowerCase());
  const base = `${variant[1]}${variant[3]}`.toLowerCase();
  return color && color === colors.get(base) ? variant[2].toUpperCase() : '';
}

function productSize(item, attributes) {
  const { cells, values } = item.product || {};
  if (!cells && !values) return '';
  const markers = [];
  const declared = matchingValues(values, /^(?:(?:产品|商品)(?:尺寸|规格)|规格尺寸|尺寸|规格)(?:\s|$)/u);
  const options = String(cells?.H || '').split(/\r?\n/u);
  const selectedSize = chosenSize(attributes,item.sku,cells);
  if (selectedSize) {
    const line = one(options.filter(line => new RegExp(`^\\s*${selectedSize}\\s*[:：]`, 'i').test(line)));
    markers.push(...dimensions(line));
  }
  const orderedDimensions = one(matchingValues(attributes, sizeField).flatMap(dimensions));
  const tableDimensions = options.filter(line => !/雕刻|定制|印刷|印区|开窗|设计面积|包装|不带|不含/u.test(line));
  if (orderedDimensions && [...declared, ...tableDimensions].flatMap(dimensions).includes(orderedDimensions)) return orderedDimensions;
  return one(markers) || one(declared.flatMap(dimensions)) || one(dimensions(item.product.salesName)) || one(tableDimensions.flatMap(dimensions));
}

function chineseProductName(item) {
  if (item.productName) return inline(item.productName);
  const { cells, values, salesName } = item.product || {};
  const declared = matchingValues(values, /^(?:产品中文名|商品中文名|中文品名|中文名称)(?:\s|[（(]|$)/u);
  const sources = [...declared, ...String(salesName || '').split(/[\r\n/]+/u)];
  const chinese = sources.map(inline).find(name => /\p{Script=Han}/u.test(name));
  if (chinese) return chinese;
  const category = inline(cells?.C).replace(/^(?:激光雕刻|雕刻|水晶标)[\s，,：:]+/u,'');
  // Some sheets put the Chinese product noun in the unnamed column C beside an English sales name.
  return /\p{Script=Han}/u.test(category) && category.length <= 20 &&
    !/雕刻|水晶标|印刷|打印|刺绣|烫金|转印|[，,。；;、]/u.test(category) ? category : '';
}

function orderColor(attributes) {
  const translated = productColorOptions(attributes).map(value => {
    const normalized = inline(value).toLowerCase().replace(colorSizeSuffix, '').replace(/[-_]/gu, ' ');
    return productColors.get(normalized) || (/^[\p{Script=Han}]{1,12}色$/u.test(normalized) ? normalized : '');
  });
  return translated.every(Boolean) ? one(translated) : '';
}

function customizationNote(attributes, artworkText, crystal) {
  const personalization = String(attributes?.personalization || '');
  const raw = (crystal ? crystalChoiceSuffix(personalization)?.text : null) ?? personalization;
  const privateLabel = /(?:^|\s)(?:phone|tel(?:ephone)?|e-?mail|address|电话|邮箱|地址)\s*[:：]/iu;
  const parts = raw.split(/\r?\n/u).map(line => line.trim()).filter(line => line && !privateLabel.test(line));
  const note = inline(parts.join(' / '));
  return note && ![inline(artworkText), inline(artworkText?.split(/\r?\n/u).join(' / '))].includes(note) ? note : '';
}

export function orderCustomizationText(orderId, items, proofs) {
  const summaries = [], details = [], missing = [];
  for (const [index, item] of items.entries()) {
    const proof = proofs[index] || {};
    const { attributes = {}, quantity } = item.customization || {};
    const pending = [];
    const required = (value, field) => {
      if (value) return value;
      pending.push(field);
      return `${field}待确认`;
    };
    const name = required(chineseProductName(item), '中文品名');
    const size = required(productSize(item, attributes), '尺寸');
    const color = required(orderColor(attributes), '颜色');
    const count = required(Number.isSafeInteger(quantity) && quantity > 0 ?
      item.pieces > 1 ? `${quantity}套（每套${item.pieces}件）` : `${quantity}个` : '', '数量');
    const process = required(item.category === 'crystal-label' ? item.crystalFinish :
      artworkCategories[item.category] || (proof.engravingHash ? artworkCategories.engraving : ''), '工艺');
    summaries.push(`${name}（${size}）${count}${color}（${process}）`);
    const text = required(inline(item.text), '定制文字');
    const font = required(proof.font || (!item.defaults?.includes('Font') && item.font ? `订单 Font ${item.font}` : ''), '字体');
    const design = item.category === 'crystal-label' && item.defaults?.includes('Design') ? '' :
      required(proof.design || (!item.defaults?.includes('Design') && item.design ? `订单 Design ${item.design}` : ''), '图案');
    const crystal = item.category === 'crystal-label';
    const note = customizationNote(attributes,item.text,crystal);
    const positions = crystal ? [...new Set(matchingValues(attributes, placementField).map(inline).filter(Boolean))] : [];
    const position = positions.length ? `印刷位置「${positions.join(' / ')}」` : '';
    const requirements = [`文字「${text}」`, `字体 ${font}`, design && `图案 ${design}`, position, note && `买家备注「${note}」`].filter(Boolean);
    details.push(`第 ${index+1} 件${item.sku?`（SKU ${inline(item.sku)}）`:''}，${requirements.join('，')}`);
    if (pending.length) missing.push(`第 ${index+1} 件 ${pending.join('、')}`);
  }
  return { text: `${orderId}，${summaries.join('，')}\r\n\r\n${details.join('\r\n')}${missing.length ? `\r\n\r\n待确认：${missing.join('；')}` : ''}\r\n`, missing };
}
