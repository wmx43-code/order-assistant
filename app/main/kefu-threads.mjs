// 客服子智能体的永久本地聊天归档与买家记忆：保存完整 Etsy 对话记录、中文翻译、图片缓存、
// 买家订单简况（含定制要求/国家）、Etsy 公开喜好、AI 人像侧写与本店客服设置。
// 存在 userData/shop-cache/kefu-threads/ 与 kefu-settings/，不进入公开仓库。
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { defaultCacheDir, findCachedShop } from '../shops/cache.mjs';
import { messageKey, normalizeMessages, normalizeTags } from '../../lib/etsy-messages.mjs';

function envHash(envId) {
  if (typeof envId !== 'string' || !envId.trim()) throw Error('需要有效的店铺 envId');
  return createHash('sha256').update(envId.trim()).digest('hex');
}

function validConversationId(id) {
  const s = String(id || '').trim();
  if (!/^\d{3,20}$/.test(s)) throw Error('需要有效的 Etsy 对话 ID');
  return s;
}

function threadDir(envId) {
  return path.join(defaultCacheDir(), 'kefu-threads', envHash(envId));
}

function threadFile(envId, conversationId) {
  return path.join(threadDir(envId), `${validConversationId(conversationId)}.json`);
}

function imagesDir(envId) {
  return path.join(threadDir(envId), 'images');
}

function kefuSettingsFile(envId) {
  return path.join(defaultCacheDir(), 'kefu-settings', `${envHash(envId)}.json`);
}

function safeImageFile(name) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const base = path.basename(name.trim());
  if (base !== name.trim() || !/^[a-z0-9._-]+$/i.test(base)) return null;
  return base;
}

export function cleanHtmlBreaks(text) {
  return String(text || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function readKefuShopSettings(envId) {
  if (!envId) return { customRules: '' };
  try {
    const parsed = JSON.parse(fs.readFileSync(kefuSettingsFile(envId), 'utf8'));
    return {
      customRules: typeof parsed?.customRules === 'string' ? parsed.customRules.replace(/\r\n/g, '\n').trim().slice(0, 4000) : '',
    };
  } catch {
    return { customRules: '' };
  }
}

export function writeKefuShopSettings(envId, patch = {}) {
  const current = readKefuShopSettings(envId);
  const next = {
    customRules: Object.hasOwn(patch, 'customRules')
      ? String(patch.customRules || '').replace(/\r\n/g, '\n').trim().slice(0, 4000)
      : current.customRules,
    updatedAt: new Date().toISOString(),
  };
  const file = kefuSettingsFile(envId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return { customRules: next.customRules };
}

function emptyMemory() {
  return {
    orders: [],
    favorites: { status: 'unknown', profileUrl: '', totalCount: 0, categories: [], items: [], shops: [], summary: '', fetchedAt: null },
    persona: { language: '', traits: '', concerns: '', preferences: '', advice: '', summary: '', updatedAt: null, messageCount: 0 },
    customNote: '',
  };
}

function normalizeMemory(raw) {
  const base = emptyMemory();
  if (!raw || typeof raw !== 'object') return base;
  return {
    orders: Array.isArray(raw.orders) ? raw.orders : [],
    favorites: raw.favorites && typeof raw.favorites === 'object'
      ? {
          status: String(raw.favorites.status || 'unknown'),
          profileUrl: String(raw.favorites.profileUrl || ''),
          totalCount: Number.isFinite(Number(raw.favorites.totalCount)) ? Number(raw.favorites.totalCount) : 0,
          categories: Array.isArray(raw.favorites.categories) ? raw.favorites.categories.slice(0, 10) : [],
          items: Array.isArray(raw.favorites.items) ? raw.favorites.items.slice(0, 20) : [],
          shops: Array.isArray(raw.favorites.shops) ? raw.favorites.shops.slice(0, 10) : [],
          summary: String(raw.favorites.summary || ''),
          fetchedAt: Number.isFinite(raw.favorites.fetchedAt) ? raw.favorites.fetchedAt : null,
        }
      : base.favorites,
    persona: raw.persona && typeof raw.persona === 'object'
      ? {
          language: String(raw.persona.language || ''),
          traits: String(raw.persona.traits || ''),
          concerns: String(raw.persona.concerns || ''),
          preferences: String(raw.persona.preferences || ''),
          advice: String(raw.persona.advice || ''),
          summary: String(raw.persona.summary || ''),
          updatedAt: Number.isFinite(raw.persona.updatedAt) ? raw.persona.updatedAt : null,
          messageCount: Number.isFinite(raw.persona.messageCount) ? raw.persona.messageCount : 0,
        }
      : base.persona,
    customNote: typeof raw.customNote === 'string' ? raw.customNote.replace(/\r\n/g, '\n').trim().slice(0, 2000) : '',
  };
}

export function readKefuThreadArchive(envId, conversationId) {
  const file = threadFile(envId, conversationId);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.messages)) return null;
    return {
      ...parsed,
      buyerUserId: typeof parsed.buyerUserId === 'string' ? parsed.buyerUserId : '',
      buyerLogin: typeof parsed.buyerLogin === 'string' ? parsed.buyerLogin : '',
      profileUrl: typeof parsed.profileUrl === 'string' ? parsed.profileUrl : '',
      memory: normalizeMemory(parsed.memory),
      messages: parsed.messages.map(m => ({ ...m, text: cleanHtmlBreaks(m.text) })),
    };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    return null;
  }
}

export function writeKefuThreadArchive(envId, thread) {
  const file = threadFile(envId, thread.conversationId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const buyerUserId = String(thread.buyerUserId || '').replace(/\D+/g, '').slice(0, 32);
  const buyerLogin = String(thread.buyerLogin || '').trim().slice(0, 64);
  const profileUrl = String(thread.profileUrl || (buyerLogin ? `https://www.etsy.com/people/${encodeURIComponent(buyerLogin)}` : '')).trim().slice(0, 240);
  const payload = {
    version: 1,
    envId: String(envId).trim(),
    conversationId: validConversationId(thread.conversationId),
    buyerName: String(thread.buyerName || '').trim().slice(0, 80) || `买家 ${thread.conversationId}`,
    buyerUserId,
    buyerLogin,
    profileUrl,
    avatarFile: safeImageFile(thread.avatarFile),
    tags: normalizeTags(thread.tags || []),
    importedAt: Number(thread.importedAt) || Date.now(),
    updatedAt: Date.now(),
    memory: normalizeMemory(thread.memory),
    messages: Array.isArray(thread.messages)
      ? thread.messages.map(m => ({ ...m, text: cleanHtmlBreaks(m.text) }))
      : [],
  };
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  return payload;
}

export function mergeBuyerOrders(...lists) {
  const byId = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const order of list) {
      const id = String(order?.orderId || '').trim();
      if (!id) continue;
      const existing = byId.get(id);
      if (!existing) {
        byId.set(id, { ...order, orderId: id, items: Array.isArray(order.items) ? order.items : [] });
        continue;
      }
      const existingRich = (existing.items || []).some(it => it.personalization || it.props?.length || it.sku);
      const incomingRich = (order.items || []).some(it => it.personalization || it.props?.length || it.sku);
      byId.set(id, {
        orderId: id,
        orderedText: existing.orderedText || order.orderedText || '',
        status: existing.status || order.status || '',
        total: existing.total || order.total || '',
        country: existing.country || order.country || '',
        city: existing.city || order.city || '',
        state: existing.state || order.state || '',
        shippingMethod: existing.shippingMethod || order.shippingMethod || '',
        tracking: existing.tracking || order.tracking || '',
        note: existing.note || order.note || '',
        items: (!existingRich && incomingRich) || (!existing.items?.length && order.items?.length) ? order.items : existing.items,
      });
    }
  }
  return [...byId.values()].slice(0, 8);
}

export function extractBuyerOrdersFromShopCache(envId, { buyerName = '', buyerLogin = '', conversationId = '' } = {}) {
  if (!envId) return { orders: [], inferredLogin: '' };
  let shop = null;
  try { shop = findCachedShop({ envId }).shop; } catch { shop = null; }
  const allOrders = Array.isArray(shop?.orders) ? shop.orders : [];
  const norm = value => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const wantedName = norm(buyerName);
  const wantedLogin = norm(buyerLogin);
  const wantedFirst = wantedName && !/^买家|^sign in with apple/i.test(wantedName) ? wantedName.split(' ')[0] : '';
  const convId = String(conversationId || '').trim();

  const matched = [];
  let inferredLogin = buyerLogin || '';
  for (const order of allOrders) {
    const bName = norm(order?.buyer?.name);
    const aName = norm(order?.address?.name);
    const bId = norm(order?.buyer?.id);
    const bConv = String(order?.buyer?.conversation || '');
    const convMatch = Boolean(convId && bConv.includes(convId));
    const loginMatch = Boolean(wantedLogin && (bId === wantedLogin || bConv.toLowerCase().includes(`/with/${wantedLogin}`)));
    const exactNameMatch = Boolean(wantedName && (bName === wantedName || aName === wantedName));
    const firstNameMatch = Boolean(wantedFirst && wantedFirst.length >= 3 && (bName.startsWith(`${wantedFirst} `) || aName.startsWith(`${wantedFirst} `)));
    if (!convMatch && !loginMatch && !exactNameMatch && !firstNameMatch) continue;
    if (!inferredLogin && order?.buyer?.id && /^[A-Za-z0-9._-]{2,64}$/.test(String(order.buyer.id).trim())) {
      inferredLogin = String(order.buyer.id).trim();
    }
    const items = (Array.isArray(order.items) ? order.items : []).map(item => ({
      title: String(item.title || item.name || '').trim().slice(0, 140),
      sku: String(item.sku || '').trim().slice(0, 60),
      quantity: Number(item.quantity) || 1,
      personalization: String(item.personalization || '').replace(/\r\n?/g, '\n').trim().slice(0, 400),
      props: (Array.isArray(item.props) ? item.props : [])
        .filter(p => p && p.label && !/^(?:quantity|sku)$/i.test(String(p.label).trim()))
        .map(p => ({ label: String(p.label).trim().slice(0, 40), value: String(p.value ?? '').trim().slice(0, 300) }))
        .slice(0, 10),
    }));
    const tracking = String(order?.shipping?.tracking || order?.trackingNumber || '').trim().slice(0, 60);
    const note = [order?.note, ...(Array.isArray(order?.buyerNotes) ? order.buyerNotes : [])]
      .map(s => String(s || '').trim()).filter(Boolean).join(' / ').slice(0, 300);
    matched.push({
      orderId: String(order.orderId || '').trim(),
      orderedText: String(order.orderedShort || order.orderedText || '').trim().slice(0, 60),
      status: String(order.status || order.group || '').trim().slice(0, 60),
      total: String(order.total || '').trim().slice(0, 40),
      country: String(order?.address?.country || '').trim().slice(0, 60),
      city: String(order?.address?.city || '').trim().slice(0, 60),
      state: String(order?.address?.state || '').trim().slice(0, 40),
      shippingMethod: String(order?.shipping?.method || '').trim().slice(0, 80),
      tracking,
      note,
      items,
    });
  }
  return { orders: matched.slice(0, 8), inferredLogin };
}

export function formatBuyerMemoryForPrompt(archive, shopSettings = null) {
  if (!archive) return '';
  const mem = normalizeMemory(archive.memory);
  const sections = [];
  if (mem.orders.length) {
    const orderLines = mem.orders.map(o => {
      const loc = [o.country, o.state, o.city].filter(Boolean).join(' / ');
      const itemText = (o.items || []).map(it => {
        const customParts = [];
        if (it.personalization) customParts.push(`定制内容: ${it.personalization}`);
        for (const p of (it.props || [])) {
          if (p.value && (!it.personalization || !/personalization/i.test(p.label))) {
            customParts.push(`${p.label}: ${p.value}`);
          }
        }
        return `${it.sku || it.title} ×${it.quantity}${customParts.length ? `（${customParts.join('；')}）` : ''}`;
      }).join(' | ');
      const bits = [
        `#${o.orderId}`,
        o.orderedText && `下单:${o.orderedText}`,
        o.status && `状态:${o.status}`,
        loc && `国家地区:${loc}`,
        o.total && `金额:${o.total}`,
        o.shippingMethod && `物流:${o.shippingMethod}`,
        o.tracking && `单号:${o.tracking}`,
        itemText && `商品:${itemText}`,
        o.note && `买家备注:${o.note}`,
      ].filter(Boolean);
      return `- ${bits.join('；')}`;
    });
    sections.push(`【买家订单简况】\n${orderLines.join('\n')}`);
  }
  if (mem.persona.summary || mem.persona.traits || mem.persona.concerns || mem.persona.advice) {
    const pBits = [
      mem.persona.language && `语言：${mem.persona.language}`,
      mem.persona.traits && `沟通风格：${mem.persona.traits}`,
      mem.persona.concerns && `核心诉求：${mem.persona.concerns}`,
      mem.persona.preferences && `偏好/场景：${mem.persona.preferences}`,
      mem.persona.advice && `回复注意点：${mem.persona.advice}`,
      mem.persona.summary && `综合侧写：${mem.persona.summary}`,
    ].filter(Boolean);
    sections.push(`【买家画像侧写】\n${pBits.join('\n')}`);
  }
  if (mem.favorites.status === 'ready' && (mem.favorites.items.length || mem.favorites.shops.length || mem.favorites.categories.length)) {
    const favBits = [
      mem.favorites.categories.length && `偏好类目：${mem.favorites.categories.slice(0, 8).join('、')}`,
      mem.favorites.items.length && `收藏商品：${mem.favorites.items.slice(0, 10).join('；')}`,
      mem.favorites.shops.length && `收藏店铺：${mem.favorites.shops.slice(0, 6).join('、')}`,
    ].filter(Boolean);
    sections.push(`【买家 Etsy 公开喜好】\n${favBits.join('\n')}`);
  } else if (mem.favorites.summary) {
    sections.push(`【买家 Etsy 公开喜好】\n${mem.favorites.summary}`);
  }
  if (mem.customNote) {
    sections.push(`【店主补充备注】\n${mem.customNote}`);
  }
  if (shopSettings?.customRules) {
    sections.push(`【本店客服规则】\n${shopSettings.customRules}`);
  }
  return sections.join('\n\n');
}

export function readKefuThreadImageDataUrl(envId, filename) {
  const safe = safeImageFile(filename);
  if (!safe) return null;
  try {
    const buf = fs.readFileSync(path.join(imagesDir(envId), safe));
    if (!buf.length) return null;
    return `data:image/jpeg;base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function cacheKefuThreadImage(envId, url, { maxSide = 1000, fetchImpl = fetch } = {}) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return null;
  const hash = createHash('sha1').update(url.trim()).digest('hex').slice(0, 16);
  const filename = `img-${hash}.jpg`;
  const dir = imagesDir(envId);
  const target = path.join(dir, filename);
  if (fs.existsSync(target)) return filename;
  try {
    const response = await fetchImpl(url.trim(), { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    const raw = Buffer.from(await response.arrayBuffer());
    if (!raw.length || raw.length > 15 * 1024 * 1024) return null;
    const jpeg = await sharp(raw)
      .rotate()
      .resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${target}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, jpeg, { mode: 0o600 });
      fs.renameSync(tmp, target);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return filename;
  } catch {
    return null;
  }
}

function messageSignature(msg) {
  const from = msg.from === 'seller' ? 'shop' : (msg.from || 'unknown');
  const normText = cleanHtmlBreaks(msg.text).replace(/\s+/g, ' ').trim();
  const imgKey = Array.isArray(msg.images) && msg.images.length ? `[img:${msg.images.length}]` : '';
  return `${from}::${normText}::${imgKey}`;
}

export function mergeKefuThreadMessages(conversationId, existingMessages = [], incomingMessages = []) {
  const existing = Array.isArray(existingMessages) ? existingMessages.map(m => ({ ...m, text: cleanHtmlBreaks(m.text) })) : [];
  const cleanedIncoming = (Array.isArray(incomingMessages) ? incomingMessages : []).map(m => ({ ...m, text: cleanHtmlBreaks(m?.text) }));
  const normalizedIncoming = normalizeMessages(conversationId, cleanedIncoming, { limit: 500, preserveNewlines: true });
  const byId = new Map();
  const bySig = new Map();
  for (const m of existing) {
    if (m.id) byId.set(m.id, m);
    bySig.set(messageSignature(m), m);
  }
  const newMessages = [];
  const newBuyerMessages = [];

  for (const inc of normalizedIncoming) {
    const sig = messageSignature(inc);
    const match = (inc.id && byId.get(inc.id)) || bySig.get(sig);
    if (match) {
      if (!match.at && inc.at) match.at = inc.at;
      if (!match.timeLabel && inc.timeLabel) match.timeLabel = inc.timeLabel;
      if (!match.dateLabel && inc.dateLabel) match.dateLabel = inc.dateLabel;
      if (match.from === 'unknown' && inc.from !== 'unknown') match.from = inc.from;
      if (inc.images?.length && !match.images?.length) match.images = [...inc.images];
      if (inc.text && inc.text.length > (match.text || '').length) match.text = inc.text;
      continue;
    }
    const entry = {
      id: inc.id || messageKey(conversationId, inc.text || (inc.images || []).join(',')),
      from: inc.from === 'seller' ? 'shop' : inc.from,
      text: inc.text || '',
      zh: '',
      translationState: inc.text ? 'pending' : 'ready',
      at: inc.at ?? null,
      timeLabel: inc.timeLabel || '',
      dateLabel: inc.dateLabel || '',
      ...(inc.images?.length ? { images: [...inc.images] } : {}),
      ...(inc.localImages?.length ? { localImages: [...inc.localImages] } : {}),
    };
    existing.push(entry);
    byId.set(entry.id, entry);
    bySig.set(sig, entry);
    newMessages.push(entry);
    if (entry.from === 'buyer') newBuyerMessages.push(entry);
  }

  existing.sort((a, b) => {
    if (Number.isFinite(a.at) && Number.isFinite(b.at) && a.at !== b.at) return a.at - b.at;
    return 0;
  });

  return { messages: existing, newMessages, newBuyerMessages };
}

export async function cacheThreadMedia(envId, thread, { avatarUrl = '', fetchImpl = fetch } = {}) {
  let changed = false;
  if (avatarUrl && !thread.avatarFile) {
    const file = await cacheKefuThreadImage(envId, avatarUrl, { maxSide: 160, fetchImpl });
    if (file) {
      thread.avatarFile = file;
      changed = true;
    }
  }
  for (const msg of (thread.messages || [])) {
    if (!Array.isArray(msg.images) || !msg.images.length) continue;
    const existingLocal = Array.isArray(msg.localImages) ? msg.localImages.filter(Boolean) : [];
    if (existingLocal.length >= msg.images.length) continue;
    const localImages = [];
    for (const img of msg.images) {
      if (safeImageFile(img)) {
        localImages.push(img);
      } else {
        const cached = await cacheKefuThreadImage(envId, img, { maxSide: 1000, fetchImpl });
        if (cached) localImages.push(cached);
      }
    }
    if (localImages.length) {
      msg.localImages = localImages;
      changed = true;
    }
  }
  return changed;
}

export function hydrateKefuThreadForUi(envId, thread) {
  if (!thread) return null;
  const avatarDataUrl = readKefuThreadImageDataUrl(envId, thread.avatarFile);
  return {
    conversationId: thread.conversationId,
    buyerName: thread.buyerName,
    buyerUserId: thread.buyerUserId || '',
    buyerLogin: thread.buyerLogin || '',
    profileUrl: thread.profileUrl || '',
    avatarDataUrl,
    tags: thread.tags || [],
    importedAt: thread.importedAt || null,
    updatedAt: thread.updatedAt || null,
    memory: normalizeMemory(thread.memory),
    messages: (thread.messages || []).map(msg => ({
      id: msg.id,
      from: msg.from,
      text: cleanHtmlBreaks(msg.text),
      zh: msg.zh || '',
      translationState: msg.translationState || (msg.zh ? 'ready' : (msg.text ? 'pending' : 'ready')),
      at: msg.at ?? null,
      timeLabel: msg.timeLabel || '',
      dateLabel: msg.dateLabel || '',
      imageDataUrls: (msg.localImages || []).map(f => readKefuThreadImageDataUrl(envId, f)).filter(Boolean),
    })),
  };
}

export function syncKefuThreadIntoSession(session, thread) {
  if (!session || !thread) return false;
  const nonEtsy = (session.history || []).filter(row => !row?.kefuMessage);
  const etsyRows = (thread.messages || []).map(msg => {
    const isSeller = msg.from === 'shop' || msg.from === 'seller';
    const role = isSeller ? 'user' : 'assistant';
    const speakerTag = isSeller ? '我（店铺回复）' : `买家 ${thread.buyerName}`;
    const cleanText = cleanHtmlBreaks(msg.text);
    const imgNote = msg.localImages?.length || msg.images?.length
      ? `[附图片 ${msg.localImages?.length || msg.images?.length} 张]`
      : '';
    const textParts = [cleanText, imgNote].filter(Boolean).join('\n');
    const memoryText = `[${speakerTag}${msg.dateLabel || msg.timeLabel ? ` · ${[msg.dateLabel, msg.timeLabel].filter(Boolean).join(' ')}` : ''}]\n${textParts}${msg.zh ? `\n中文：${msg.zh}` : ''}`;
    return {
      id: `kefu-${msg.id}`,
      role,
      ts: msg.at || thread.updatedAt || Date.now(),
      text: memoryText,
      kefuMessage: {
        id: msg.id,
        conversationId: thread.conversationId,
        buyerName: thread.buyerName,
        from: isSeller ? 'shop' : 'buyer',
        text: cleanText,
        zh: msg.zh || '',
        translationState: msg.translationState || (msg.zh ? 'ready' : (cleanText ? 'pending' : 'ready')),
        at: msg.at ?? null,
        timeLabel: msg.timeLabel || '',
        dateLabel: msg.dateLabel || '',
        localImages: msg.localImages || [],
      },
    };
  });
  const nextHistory = [...etsyRows, ...nonEtsy];
  const before = JSON.stringify(session.history || []);
  const after = JSON.stringify(nextHistory);
  if (before === after) return false;
  session.history = nextHistory;
  return true;
}

export function formatKefuHistoryForDraft(thread, limit = 30) {
  const list = Array.isArray(thread?.messages) ? thread.messages.slice(-limit) : [];
  return list.map(m => {
    const who = (m.from === 'shop' || m.from === 'seller') ? '我(卖家)' : `买家(${thread.buyerName})`;
    const body = cleanHtmlBreaks(m.text) || (m.localImages?.length || m.images?.length ? '[图片]' : '');
    const zh = m.zh ? `（中文：${m.zh}）` : '';
    return `${who}: ${body}${zh}`;
  }).filter(Boolean);
}
