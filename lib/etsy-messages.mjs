// 只读整理 Etsy 消息页，并判断能不能发送。
// 页面脚本只在已经打开的 etsy.com 里读 DOM，或发一次消息列表 GET。
// 真正往回复框里写字，只能由调用方在用户同意且不是演练时单独执行。

export function rehearsalOn(env = process.env) {
  return env.ORDER_ACTION_REHEARSAL === '1';
}

export function isEtsyHost(hostname) {
  return /(^|\.)etsy\.com$/i.test(String(hostname || ''));
}

export function isEtsyMessagesUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && isEtsyHost(url.hostname) && /\/(?:messages|conversations)(?:\/|$)/i.test(url.pathname);
  } catch { return false; }
}

export function isExactThread(value, conversationId) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !isEtsyHost(url.hostname)) return false;
    const id = (url.pathname.match(/\/(?:messages|conversations)\/(\d+)\/?$/i) || [])[1];
    return id === String(conversationId || '');
  } catch { return false; }
}

export function conversationUrl(conversationId) {
  if (!/^\d{3,20}$/.test(String(conversationId || ''))) return null;
  return `https://www.etsy.com/messages/${conversationId}`;
}

// 已打开的正是这席聊天就直接用，且不改地址。否则只能改我们自己开的后台标签。
export function chooseReplyTab({ tabs, ownedId, conversationId }) {
  const list = Array.isArray(tabs) ? tabs : [];
  const exact = list.find(tab => isExactThread(tab?.url, conversationId));
  if (exact) return { tab: exact, navigate: false };
  const owned = ownedId ? list.find(tab => tab?.id === ownedId) : null;
  if (owned) return { tab: owned, navigate: true };
  return { tab: null, navigate: false };
}

export function asScreenshot(value) {
  if (typeof value !== 'string') return null;
  const compact = value.replace(/\s+/g, '');
  if (!/^data:image\/(?:png|jpeg);base64,[a-z0-9+/=]+$/i.test(compact)) return null;
  if (compact.length > 2_000_000) return null;
  return compact;
}

export function messageKey(conversationId, text, explicitId) {
  const id = String(explicitId || '').trim();
  if (id && /^[\w:.-]{1,80}$/.test(id)) return `${conversationId}:${id}`;
  let hash = 2166136261;
  const source = `${conversationId}\n${String(text || '').trim()}`;
  for (let i = 0; i < source.length; i += 1) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return `${conversationId}:p:${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function clean(value, max = 500) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function buyerNameFrom(row) {
  const label = clean(row?.buyerName || row?.label || '', 80);
  const named = label.match(/(?:conversation|chat|message) with\s+([^,.]{1,40})/i);
  if (named) return clean(named[1], 40);
  const first = clean(row?.text || '', 40);
  if (first && first.length <= 40 && !/[.?!]/.test(first)) return first;
  return `买家 ${row?.conversationId || ''}`.trim();
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

function isTagLine(value) {
  return /^(?:new|unread|help request|order help request|from etsy|starred|spam|potential buyer|custom order|case|completed|canceled|cancelled|新消息|未读|帮助请求|来自\s*etsy|星标)$/i.test(clean(value, 40));
}

export function isInboxTime(value) {
  const text = clean(value, 40);
  if (!text || text.length > 32) return false;
  if (/^(?:yesterday|today|just now|昨天|今天|刚刚)$/i.test(text)) return true;
  if (/^\d{1,2}:\d{2}(?:\s*[ap]m)?$/i.test(text)) return true;
  if (/^\d+\s*(?:m|min|mins|minutes|h|hr|hrs|hours?|days?)\s*ago$/i.test(text)) return true;
  if (/^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,\s*\d{4})?$/i.test(text)) return true;
  if (/^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?$/.test(text)) return true;
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return true;
  if (/^\d{10,13}$/.test(text)) return true;
  return false;
}

export function parseInboxTime(value, now = Date.now()) {
  const text = clean(value, 40);
  if (!text) return null;
  if (/^\d{10,13}$/.test(text)) {
    const stamp = Number(text);
    return stamp < 10_000_000_000 ? stamp * 1000 : stamp;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const ago = text.match(/^(\d+)\s*(m|min|mins|minutes|h|hr|hrs|hours?|days?)\s*ago$/i);
  if (ago) {
    const unit = ago[2].toLowerCase();
    const span = unit.startsWith('d') ? 86_400_000 : unit.startsWith('h') ? 3_600_000 : 60_000;
    return now - Number(ago[1]) * span;
  }
  if (/^(?:yesterday|昨天)$/i.test(text)) return now - 86_400_000;
  if (/^(?:today|just now|今天|刚刚)$/i.test(text)) return now;
  const clock = text.match(/^(\d{1,2}):(\d{2})(?:\s*([ap])m)?$/i);
  if (clock) {
    const date = new Date(now);
    let hours = Number(clock[1]);
    if (clock[3]) {
      hours = hours % 12;
      if (clock[3].toLowerCase() === 'p') hours += 12;
    }
    date.setHours(hours, Number(clock[2]), 0, 0);
    return date.getTime();
  }
  const named = text.match(/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,\s*(\d{4}))?$/i);
  if (named) {
    const year = named[3] ? Number(named[3]) : new Date(now).getFullYear();
    const date = new Date(year, MONTHS[named[1].slice(0, 3).toLowerCase()], Number(named[2]));
    return Number.isNaN(date.getTime()) ? null : date.getTime();
  }
  const slash = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (slash) {
    const year = slash[3] ? Number(slash[3].length === 2 ? `20${slash[3]}` : slash[3]) : new Date(now).getFullYear();
    const date = new Date(year, Number(slash[1]) - 1, Number(slash[2]));
    return Number.isNaN(date.getTime()) ? null : date.getTime();
  }
  return null;
}

export function normalizeTags(value) {
  const out = [];
  for (const entry of Array.isArray(value) ? value : []) {
    const text = clean(typeof entry === 'string' ? entry : (entry?.name || entry?.label || entry?.text || entry?.display_name || ''), 32);
    if (!text || /^(?:unread|未读)$/i.test(text) || /^system_tag\./i.test(text) || out.includes(text)) continue;
    out.push(text);
    if (out.length === 6) break;
  }
  return out;
}

function rowLines(row) {
  const source = Array.isArray(row?.lines) && row.lines.length ? row.lines : String(row?.text || '').split(/\n/);
  return source.map(line => clean(line, 200)).filter(line => line && !/^(?:read message|unread message|you have replied to this message)$/i.test(line)).slice(0, 8);
}

function labelName(row) {
  const named = clean(row?.label || '', 160).match(/(?:conversation|chat|message) with\s+([^,.]{1,40})/i);
  return named ? clean(named[1], 40) : '';
}

// 收件箱一行拆成人名、最后一条摘要、时间和标签。单行旧数据和整段文字仍能用。
export function inboxFields(row) {
  const lines = rowLines(row);
  const explicit = clean(row?.buyerName, 40);
  const fromLabel = labelName(row);
  const timeText = clean(row?.timeText, 40);
  const timeLine = lines.find(line => isInboxTime(line)) || '';
  const timeLabel = timeText && !/^\d{4}-\d{2}-\d{2}/.test(timeText) && !/^\d{10,13}$/.test(timeText) ? timeText : timeLine;
  const updatedAt = parseInboxTime(timeText) || parseInboxTime(timeLine) || (Number.isFinite(row?.updatedAt) ? row.updatedAt : null);
  const tags = normalizeTags([...(Array.isArray(row?.tags) ? row.tags : []), ...lines.filter(isTagLine)]);
  const used = new Set([timeLine, ...lines.filter(isTagLine)]);
  let buyerName = explicit || fromLabel;
  if (!buyerName) {
    const candidate = lines.find(line => !used.has(line) && line.length <= 40 && !/[.?!]/.test(line));
    const rest = lines.filter(line => line !== candidate && !used.has(line));
    if (candidate && rest.length) buyerName = candidate;
  }
  if (buyerName) {
    const exact = lines.find(line => line.toLowerCase() === buyerName.toLowerCase());
    if (exact) used.add(exact);
  }
  const previewLine = lines.find(line => !used.has(line) && line.toLowerCase() !== buyerName.toLowerCase());
  let preview = clean(row?.preview || previewLine || row?.text || '', 500);
  if (buyerName && preview.toLowerCase().startsWith(`${buyerName.toLowerCase()} `)) preview = preview.slice(buyerName.length).trim();
  return {
    buyerName: buyerName || buyerNameFrom(row),
    preview,
    timeLabel: timeLabel.slice(0, 40),
    updatedAt,
    tags,
  };
}

export function latestMessages(messages, limit = 3) {
  const list = Array.isArray(messages) ? messages : [];
  const size = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 30) : 3;
  return list.slice(-size);
}

// 列表摘要会在不同长度被截断，末尾还可能多一个省略号。前 80 个字相同就视为同一句，短句仍用全文。
export function translationKey(text) {
  const normalized = clean(text, 2000).replace(/(?:\s*(?:\.{2,}|…)+)+\s*$/u, '').trim();
  if (normalized.length <= 80) return normalized;
  return normalized.slice(0, 80);
}

function convoArray(value, depth = 0) {
  if (depth > 3 || !value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.some(item => item && typeof item === 'object' && convoId(item)) ? value : [];
  for (const key of ['conversations', 'convos', 'threads', 'list', 'results', 'items', 'message_list', 'data']) {
    const found = convoArray(value[key], depth + 1);
    if (found.length) return found;
  }
  return [];
}

function convoId(item) {
  const id = item?.conversation_id ?? item?.conversationId ?? item?.convo_id ?? item?.id;
  return /^\d{3,20}$/.test(String(id || '')) ? String(id) : '';
}

function tagsFrom(item) {
  return normalizeTags([item?.tags, item?.labels, item?.badges, item?.system_tags].flat());
}

function shipByLabel(value) {
  const stamp = Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return 'Ship by';
  const date = new Date(stamp < 10_000_000_000 ? stamp * 1000 : stamp);
  if (Number.isNaN(date.getTime())) return 'Ship by';
  return `Ship by ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
}

// 收件箱标签来自订单状态，不是把整行文字拆开。
export function orderTags(item) {
  const tags = [];
  const status = String(item?.order_status?.status || (typeof item?.order_status === 'string' ? item.order_status : '') || '').toLowerCase();
  if (status === 'ship_by') tags.push(shipByLabel(item?.order_status?.date));
  else if (status === 'in_transit') tags.push('In transit');
  else if (status === 'canceled' || status === 'cancelled') tags.push('Canceled');
  else if (status === 'delivered') tags.push('Delivered');
  if (item?.order_has_refund) tags.push('Refunded');
  if (item?.is_order_help_request || item?.new_help_with_order_request) tags.push('Help request');
  if (item?.is_etsy_notification) tags.push('From Etsy');
  for (const tag of tagsFrom(item)) if (!tags.includes(tag)) tags.push(tag);
  return tags.slice(0, 6);
}

function sender(value) {
  const blob = String(value || '');
  if (/buyer|incoming|customer|from_user/i.test(blob)) return 'buyer';
  if (/seller|shop|outgoing|\byou\b|self|from_shop/i.test(blob)) return 'shop';
  return 'unknown';
}

export function parseListPayload(payload) {
  return convoArray(payload).flatMap(item => {
    const conversationId = convoId(item);
    if (!conversationId) return [];
    const other = item.other_user || item.buyer || item.user || {};
    const preview = clean(item.preview || item.snippet || item.last_message || item.text || item.excerpt || other.last_message || '');
    const timeText = clean(typeof item.timestamp === 'string' ? item.timestamp : item.timeLabel || '', 40);
    const updated = Number(item.updated_at || item.updatedAt || item.last_updated || (typeof item.timestamp === 'number' ? item.timestamp : NaN));
    const updatedAt = Number.isFinite(updated) ? (updated < 10_000_000_000 ? updated * 1000 : updated) : parseInboxTime(timeText);
    const unread = Boolean(item.unread || item.is_unread || item.has_unread || item.unread_count > 0);
    const buyerName = clean(item.buyer_name || item.buyerName || other.display_name || other.name || other.login || '', 40) || buyerNameFrom({ conversationId, text: preview });
    return [{ conversationId, buyerName, preview, updatedAt, timeLabel: timeText, tags: orderTags(item), unread, replied: Boolean(item.has_replied || item.replied), messages: [] }];
  });
}

export function chatsFromSnapshot(snapshot) {
  const source = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const byId = new Map();
  const rows = Array.isArray(source.rows) ? source.rows : [];
  rows.forEach((row, order) => {
    const conversationId = String(row?.conversationId || '');
    if (!/^\d{3,20}$/.test(conversationId) || byId.has(conversationId)) return;
    const fields = inboxFields(row);
    const messages = Array.isArray(row.messages) ? normalizeMessages(conversationId, row.messages) : [];
    byId.set(conversationId, {
      conversationId, order, buyerName: fields.buyerName, preview: fields.preview,
      timeLabel: fields.timeLabel, tags: fields.tags, updatedAt: fields.updatedAt,
      unread: Boolean(row.unread), replied: Boolean(row.replied), messages,
    });
  });
  for (const chat of parseListPayload(source.api)) {
    const existing = byId.get(chat.conversationId);
    if (!existing) {
      byId.set(chat.conversationId, { ...chat, order: byId.size });
      continue;
    }
    const messy = /read message|you have replied/i.test(`${existing.buyerName} ${existing.preview}`);
    // 只有人名、没有时间和独立摘要的行，是页内跳转链接，不能挡住列表接口里的真人名。
    const thin = !existing.timeLabel && (!existing.preview || existing.preview.toLowerCase() === String(existing.buyerName || '').toLowerCase());
    const apiNewer = Number.isFinite(chat.updatedAt) && (!Number.isFinite(existing.updatedAt) || chat.updatedAt > existing.updatedAt);
    if (apiNewer || thin || messy) {
      const previousName = existing.buyerName;
      if (chat.buyerName) existing.buyerName = chat.buyerName;
      if (chat.preview) existing.preview = chat.preview;
      else if (thin && String(existing.preview || '').toLowerCase() === String(previousName || '').toLowerCase()) existing.preview = '';
      if (chat.timeLabel) existing.timeLabel = chat.timeLabel;
      if (Number.isFinite(chat.updatedAt) && (apiNewer || !Number.isFinite(existing.updatedAt))) existing.updatedAt = chat.updatedAt;
      existing.replied = apiNewer || thin ? Boolean(chat.replied) : Boolean(chat.replied || existing.replied);
    } else if (!(Number.isFinite(existing.updatedAt) && Number.isFinite(chat.updatedAt) && existing.updatedAt > chat.updatedAt)) {
      if (chat.buyerName && !existing.buyerName) existing.buyerName = chat.buyerName;
      if (chat.preview && !existing.preview) existing.preview = chat.preview;
      if (chat.timeLabel && !existing.timeLabel) existing.timeLabel = chat.timeLabel;
      if (chat.updatedAt && !existing.updatedAt) existing.updatedAt = chat.updatedAt;
      existing.replied = Boolean(chat.replied || existing.replied);
    }
    if (chat.tags?.length) existing.tags = chat.tags;
    existing.unread = chat.unread;
  }
  const current = String(source.conversationId || '');
  if (/^\d{3,20}$/.test(current)) {
    const messages = normalizeMessages(current, source.messages);
    const existing = byId.get(current) || { conversationId: current, order: -1, buyerName: `买家 ${current}`, preview: '', timeLabel: '', tags: [], updatedAt: null, unread: false, messages: [] };
    if (messages.length) {
      existing.messages = messages;
      const latest = messages[messages.length - 1];
      existing.preview = existing.preview || latest.text;
    }
    byId.set(current, existing);
  }
  return [...byId.values()];
}

export function normalizeMessages(conversationId, messages, { limit = 30, preserveNewlines = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const message of Array.isArray(messages) ? messages : []) {
    const rawText = String(message?.text ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 2000);
    const text = preserveNewlines && rawText.includes('\n')
      ? rawText.split('\n').map(l => l.replace(/[ \t]+/g, ' ').trimEnd()).join('\n').trim()
      : clean(rawText, 2000);
    const images = Array.isArray(message?.images)
      ? message.images.map(u => String(u || '').trim()).filter(u => /^https?:\/\//i.test(u) || /^[a-z0-9._-]+$/i.test(u)).slice(0, 8)
      : [];
    if (!text && !images.length) continue;
    const id = messageKey(conversationId, text || images.join(','), message?.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const at = Number(message?.at);
    const dateLabel = clean(message?.dateLabel, 40);
    out.push({
      id, from: sender(message?.from || message?.sender || ''), text, at: Number.isFinite(at) ? at : null,
      timeLabel: clean(message?.timeLabel, 40),
      ...(dateLabel ? { dateLabel } : {}),
      ...(images.length ? { images } : {}),
    });
  }
  const max = Number.isSafeInteger(limit) && limit > 0 ? limit : 30;
  return out.slice(-max);
}

export function recentChats(chats, limit = 5) {
  const copy = [...(Array.isArray(chats) ? chats : [])];
  if (copy.some(chat => Number.isFinite(chat.updatedAt))) copy.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0) || (a.order || 0) - (b.order || 0));
  else copy.sort((a, b) => (a.order || 0) - (b.order || 0));
  const size = Number.isSafeInteger(limit) && limit > 0 ? limit : 5;
  return copy.slice(0, size);
}

export function orderHintFromShop(entry, buyerName) {
  const wanted = clean(buyerName, 80).toLowerCase();
  if (!wanted) return null;
  const orders = Array.isArray(entry?.orders) ? entry.orders : [];
  for (const order of orders) {
    const packages = Array.isArray(order?.packages) ? order.packages : [];
    const names = [order?.buyerName, order?.buyer?.name, ...packages.map(pkg => pkg?.buyerName)];
    if (!names.some(name => clean(name, 80).toLowerCase() === wanted)) continue;
    const tracking = [order?.trackingNumber, order?.shipping?.tracking, ...packages.map(pkg => pkg?.trackingNumber)]
      .map(value => clean(value, 40))
      .find(value => /^[A-Za-z0-9-]{6,40}$/.test(value)) || '';
    return {
      orderId: clean(order?.orderId, 24),
      state: clean(order?.status || order?.orderState || packages[0]?.orderState, 40),
      tracking,
    };
  }
  return null;
}

export function suggestReply(text, hint) {
  const source = String(text || '').toLowerCase();
  const orderId = clean(hint?.orderId, 24);
  const tracking = /^[A-Za-z0-9-]{6,40}$/.test(hint?.tracking || '') ? hint.tracking : '';
  if (/where|tracking|shipped|arrive|delivery|shipping/.test(source)) {
    if (tracking) return {
      draft: `Hi, thanks for your message. The tracking number for ${orderId ? `order ${orderId}` : 'your order'} is ${tracking}.`,
      draftZh: `你好，感谢来信。${orderId ? `订单 ${orderId}` : '这张订单'}的物流单号是 ${tracking}。`,
    };
    if (orderId) return {
      draft: `Hi, thanks for your message. I am checking order ${orderId} now and will send the tracking details here as soon as they are available.`,
      draftZh: `你好，感谢来信。我正在核对订单 ${orderId}，有物流单号后会在这里发给你。`,
    };
    return {
      draft: 'Hi, thanks for your message. I am checking this order now and will send the tracking details here as soon as they are available.',
      draftZh: '你好，感谢来信。我正在核对这张订单，有物流单号后会在这里发给你。',
    };
  }
  if (/address/.test(source)) return {
    draft: 'Hi, thanks for writing. If the order has not shipped, please reply with the full new address and I will check whether it can be updated.',
    draftZh: '你好，感谢来信。如果还没发货，请把完整的新地址发我，我再看能不能改。',
  };
  if (/cancel|refund|damaged|wrong/.test(source)) return {
    draft: 'Hi, I am sorry about this. I am checking the order now and will reply here with what I can do.',
    draftZh: '你好，很抱歉。我正在核对这张订单，确认能怎么处理后再在这里回复你。',
  };
  if (/thank/.test(source)) return {
    draft: 'Hi, thank you for the kind message. I am glad to hear from you.',
    draftZh: '你好，谢谢你的留言，很高兴收到你的消息。',
  };
  return {
    draft: 'Hi, thanks for reaching out. I have received your message and will look into it for you.',
    draftZh: '你好，感谢来信。我已经收到你的消息，正在帮你查看。',
  };
}

// 未读，或这位买家之前已经在看、又来了新的一句，才提醒。历史里的旧话和店铺自己的话不算。
export function unseenBuyerNotes(chats, seen) {
  const known = new Set(Array.isArray(seen) ? seen : []);
  const notes = [];
  for (const chat of recentChats(chats, 5)) {
    const buyerLines = (chat.messages || []).filter(message => message.from === 'buyer');
    const fresh = buyerLines.filter(message => message.id && !known.has(message.id));
    const watched = buyerLines.some(message => known.has(message.id)) || [...known].some(id => String(id).startsWith(`${chat.conversationId}:`));
    if (fresh.length && (chat.unread || watched)) {
      const message = fresh[fresh.length - 1];
      notes.push({ chat, message, original: message.text, messageId: message.id });
      continue;
    }
    if (!chat.unread || !chat.preview || buyerLines.length) continue;
    const messageId = messageKey(chat.conversationId, chat.preview);
    if (known.has(messageId)) continue;
    notes.push({ chat, message: { id: messageId, from: 'buyer', text: chat.preview, at: chat.updatedAt }, original: chat.preview, messageId });
  }
  return notes;
}

export function planReply({ agreed, text, rehearsal, conversationId } = {}) {
  const body = String(text || '').trim().slice(0, 2000);
  if (!conversationUrl(conversationId)) return { deliver: false, reason: 'conversation', text: body };
  if (!body) return { deliver: false, reason: 'empty', text: body };
  if (rehearsal || rehearsalOn()) return { deliver: false, reason: 'rehearsal', text: body };
  if (agreed !== true) return { deliver: false, reason: 'consent', text: body };
  return { deliver: true, text: body };
}

// 回读时最后一条买家消息必须还是卡片上的那句。中间又来了新消息，或这席已经读不到，都不发。
export function replyBlocked(thread, { messageId, original } = {}) {
  if (!thread || thread.missing) return { block: true, reason: 'gone' };
  const messages = Array.isArray(thread.messages) ? thread.messages : null;
  if (!messages) return { block: true, reason: 'gone' };
  const wanted = clean(original, 2000);
  const buyers = messages.filter(message => message?.from === 'buyer' && clean(message.text, 2000));
  if (!buyers.length) return { block: true, reason: 'gone' };
  const latest = buyers[buyers.length - 1];
  const same = (messageId && latest.id === messageId) || clean(latest.text, 2000) === wanted;
  return same ? { block: false } : { block: true, reason: 'changed' };
}

export function confirmOutgoing(thread, text) {
  const wanted = clean(text, 2000);
  const messages = Array.isArray(thread?.messages) ? thread.messages : Array.isArray(thread) ? thread : [];
  const confirmed = Boolean(wanted) && messages.some(message => (message.from === 'shop' || message.from === 'seller') && clean(message.text, 2000) === wanted);
  return { confirmed };
}

// 下面两个函数会被整段送到页面里执行，不能引用本文件的其他函数。
export async function readEtsyMessagePage() {
  const root = globalThis.document;
  const here = globalThis.location;
  const fetchPage = globalThis.fetch;
  const result = { ok: false, url: '', conversationId: null, rows: [], messages: [], api: null, apiError: null };
  try { result.url = String(here?.href || ''); } catch { result.url = ''; }
  let parsed;
  try { parsed = new URL(result.url); } catch { return { ...result, apiError: '无法读取页面地址' }; }
  if (parsed.protocol !== 'https:' || !/(^|\.)etsy\.com$/i.test(parsed.hostname)) return { ...result, apiError: '不是 Etsy 页面' };
  result.ok = true;
  const current = parsed.pathname.match(/\/(?:messages|conversations)\/(\d+)\/?$/i);
  result.conversationId = current ? current[1] : null;
  // 收件箱卡片才是会话。页内跳转（Skip to content 这类，不限这句文案）只有锚点或 skip 类名，没有人名和摘要。
  function isInboxCard(link) {
    if (link.matches?.('a.convo-card-link')) return true;
    const href = String(link.getAttribute?.('href') || '');
    const cls = `${link.className || ''} ${link.getAttribute?.('class') || ''} ${link.getAttribute?.('id') || ''}`;
    if (href.includes('#') || /(?:^|[\s_-])skip(?:[\s_-]|$)|skip-to|skipto/i.test(cls)) return false;
    if (typeof link.querySelector === 'function' && link.querySelector('.fs-mask, time, .wt-text-body-smaller, h3')) return true;
    const label = String(link.getAttribute?.('aria-label') || '');
    if (/(?:conversation|chat|message)\s+with\s+\S/i.test(label)) return true;
    const lines = String(link.innerText || '').split(/\n/).map(line => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
    return lines.length >= 2;
  }
  const seen = new Set();
  const links = [...root.querySelectorAll('a[href]')].sort((a, b) => (a.matches?.('a.convo-card-link') ? 0 : 1) - (b.matches?.('a.convo-card-link') ? 0 : 1));
  for (const link of links) {
    let url;
    try { url = new URL(link.getAttribute('href'), parsed.href); } catch { continue; }
    if (url.origin !== parsed.origin) continue;
    const match = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:messages|conversations)\/(\d+)\/?$/i);
    if (!match || seen.has(match[1]) || !isInboxCard(link)) continue;
    seen.add(match[1]);
    const row = link.closest?.('[data-conversation-id], li, [role="row"], [role="listitem"], article') || link;
    const card = link.matches?.('a.convo-card-link') ? link : (link.querySelector?.('a.convo-card-link') || link);
    const label = `${link.getAttribute('aria-label') || ''} ${row?.getAttribute?.('aria-label') || ''}`;
    const ownText = node => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
    const nameNode = typeof card.querySelector === 'function' ? card.querySelector('.fs-mask') : null;
    const buyerName = ownText(nameNode).slice(0, 40);
    const previewNode = typeof card.querySelectorAll === 'function' ? [...card.querySelectorAll('h3 span')].find(node => !(node.classList?.contains?.('fs-mask'))) : null;
    const preview = ownText(previewNode).slice(0, 200);
    const timeNode = typeof card.querySelector === 'function' ? (card.querySelector('.wt-text-body-smaller') || card.querySelector('time')) : null;
    const timeText = String(timeNode?.getAttribute?.('datetime') || ownText(timeNode) || '').slice(0, 40);
    const readers = typeof card.querySelectorAll === 'function' ? [...card.querySelectorAll('.screen-reader-only')].map(ownText) : [];
    const replied = readers.some(text => /replied/i.test(text));
    let lines = [buyerName, preview, timeText].filter(Boolean);
    if (!buyerName && !preview) {
      lines = String(card?.innerText || link.innerText || '').split(/\n/).map(line => line.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).slice(0, 8);
    }
    const unread = /\bunread\b/i.test(`${label} ${readers.join(' ')}`) || Boolean(card.querySelector?.('[class*="unread" i], [data-unread="true"]'));
    const tagLike = /^(?:help request|order help request|from etsy|refunded|in transit|delivered|canceled|cancelled|completed|custom order|potential buyer|starred|spam|case|new|ship by [a-z]{3,9}\.?\s+\d{1,2})$/i;
    const tags = lines.filter(line => tagLike.test(line)).slice(0, 6);
    result.rows.push({
      conversationId: match[1], buyerName, preview, timeText, replied, lines,
      text: [buyerName, preview].filter(Boolean).join(' ').slice(0, 600) || lines.filter(line => !tagLike.test(line)).join(' ').slice(0, 600),
      label: label.trim().slice(0, 160), unread, tags,
    });
  }
  const seenMessage = new Set();
  function takeMessage(node) {
    if (!node || node.querySelector?.('textarea')) return;
    const id = String(node.getAttribute?.('data-message-id') || '').trim();
    const caption = typeof node.querySelector === 'function' ? node.querySelector('[class*="caption" i], [class*="sender" i], [data-sender]') : null;
    const who = `${caption?.textContent || ''} ${node.getAttribute?.('data-sender') || ''} ${node.className || ''} ${node.getAttribute?.('aria-label') || ''}`;
    let from = 'unknown';
    if (/buyer|incoming|customer/i.test(who)) from = 'buyer';
    else if (/seller|shop|outgoing|\byou\b/i.test(who)) from = 'shop';
    let text = String(node.innerText || '').replace(/\s+/g, ' ').trim();
    const cap = String(caption?.innerText || caption?.textContent || '').replace(/\s+/g, ' ').trim();
    if (cap && text.toLowerCase().startsWith(cap.toLowerCase())) text = text.slice(cap.length).trim();
    text = text.slice(0, 2000);
    if (!text) return;
    const key = id || `${from}:${text}`;
    if (seenMessage.has(key)) return;
    seenMessage.add(key);
    result.messages.push(id ? { id, from, text } : { from, text });
  }
  for (const node of root.querySelectorAll('[data-message-id]')) takeMessage(node);
  if (result.conversationId) {
    let extra = [];
    try { extra = root.querySelectorAll('[data-testid*="message"], [class*="message-text"]'); } catch { extra = []; }
    for (const node of extra) takeMessage(node);
  }
  if (result.messages.length && !result.rows.length) return result;
  try {
    const list = new URL('/api/v3/ajax/bespoke/member/conversations/message-list-data', parsed.origin);
    list.searchParams.set('tag', 'system_tag.inbox');
    list.searchParams.set('is_search', 'false');
    list.searchParams.set('search_query', '');
    list.searchParams.set('page', '1');
    const response = await fetchPage(list.href, { method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) result.apiError = `消息列表 HTTP ${response.status}`;
    else result.api = await response.json();
  } catch (error) { result.apiError = error.message || '消息列表没有读到'; }
  return result;
}

// 自包含：会被送进页面执行。只判断回复框和 Send，不写入、不点击。
export function describeReply(doc, here, { conversationId } = {}) {
  let parsed;
  try { parsed = new URL(String(here?.href || '')); }
  catch { return { ok: false, retry: true, error: '无法确认当前页面，未发送' }; }
  if (parsed.protocol !== 'https:' || !/(^|\.)etsy\.com$/i.test(parsed.hostname)) {
    const loading = parsed.protocol === 'about:' || parsed.protocol === 'chrome-error:' || parsed.protocol === 'chrome:';
    return { ok: false, retry: loading, error: loading ? '聊天页还在打开，未发送' : '不是 Etsy 页面，未发送' };
  }
  const pathId = (parsed.pathname.match(/\/(?:messages|conversations)\/(\d+)\/?$/i) || [])[1];
  if (!pathId || pathId !== String(conversationId || '')) return { ok: false, retry: true, error: '当前不是这位买家的聊天页，未发送' };
  if (doc.querySelector?.('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="captcha"]')) return { ok: false, retry: false, error: '页面有验证码，请你自己在浏览器里完成。助手不会填写或绕过验证码。' };
  const areas = [...(doc.querySelectorAll?.('textarea') || [])].filter(area => {
    const blob = `${area.getAttribute?.('placeholder') || ''} ${area.getAttribute?.('name') || ''} ${area.getAttribute?.('aria-label') || ''} ${area.getAttribute?.('id') || ''} ${area.id || ''} ${area.className || ''}`;
    if (area.disabled || area.readOnly) return false;
    if (/password|passwd|otp|cvv|card|secret|cookie/i.test(blob)) return false;
    return /message|reply|composer|convo|new-message/i.test(blob);
  });
  const area = areas[0] || null;
  if (!area) {
    const text = String(doc.body?.innerText || doc.body?.textContent || '').replace(/\s+/g, ' ');
    if (/marked as spam|this message is in spam/i.test(text)) return { ok: false, retry: false, error: '这封在垃圾消息里，Etsy 没有回复框，未发送' };
    return { ok: false, retry: true, error: `已打开 ${parsed.pathname}，但没有出现回复框，未发送` };
  }
  let scope = area;
  let button = null;
  for (let i = 0; i < 12 && scope; i += 1) {
    const buttons = typeof scope.querySelectorAll === 'function' ? [...scope.querySelectorAll('button')] : [];
    button = buttons.find(item => !item.disabled && /^send$/i.test(String(item.innerText || item.textContent || '').replace(/\s+/g, ' ').trim())) || null;
    if (button) break;
    scope = scope.parentElement || null;
  }
  if (!button) return { ok: false, retry: true, error: '找到了回复框，但没有找到发送按钮，未发送' };
  return { ok: true, retry: false, error: '', area, button };
}

export function composeReply(doc, here, { conversationId, text } = {}) {
  const seen = describeReply(doc, here, { conversationId });
  if (!seen.ok) return { ok: false, error: seen.error || '未发送' };
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  if (!body || body.length > 2000) return { ok: false, error: '回复是空的，或超过 2000 字，未发送' };
  const area = seen.area;
  const owner = typeof HTMLTextAreaElement === 'function' ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value') : null;
  if (owner?.set) owner.set.call(area, body);
  else area.value = body;
  if (typeof area.dispatchEvent === 'function' && typeof Event === 'function') area.dispatchEvent(new Event('input', { bubbles: true }));
  seen.button.click();
  return { ok: true, submitted: true };
}

export async function readEtsyThread(conversationId) {
  const id = String(conversationId || '');
  const result = { ok: false, messages: [], buyerName: '', buyerUserId: '', buyerLogin: '', profileUrl: '', avatarUrl: '', orders: [], shopFavorites: [] };
  if (!/^\d{3,20}$/.test(id)) return result;
  let parsed;
  try { parsed = new URL(String(globalThis.location?.href || 'https://www.etsy.com/messages')); } catch { return result; }
  if (parsed.protocol !== 'https:' || !/(^|\.)etsy\.com$/i.test(parsed.hostname)) return result;
  const decodeMessageText = raw => String(raw || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 2000);
  try {
    const url = new URL('/api/v3/ajax/bespoke/member/conversations/detail-view-data', parsed.origin);
    url.searchParams.set('conversation_id', id);
    url.searchParams.set('load_shop_convos', 'true');
    const response = await globalThis.fetch(url.href, { method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) return result;
    const data = await response.json();
    const detail = data?.detail || {};
    const other = detail?.other_user || {};
    const buyerProfile = data?.buyer_info?.buyer_profile || {};
    const buyerId = String(other.user_id || data?.buyer_info?.buyer_user_id || '');
    const shopId = String(data?.user_data?.user_id || '');
    result.buyerUserId = buyerId;
    result.buyerName = String(other.display_name || buyerProfile.display_name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const login = String(other.username || buyerProfile.username || other.login_name || other.login || '').replace(/\s+/g, '').slice(0, 60);
    const rawProfile = String(other.profile_url || buyerProfile.profile_url || other.url || '').trim();
    if (login) result.buyerLogin = login;
    if (/^https?:\/\/(?:www\.)?etsy\.com\/people\//i.test(rawProfile)) {
      result.profileUrl = rawProfile;
      if (!result.buyerLogin) {
        const m = /\/people\/([^/?#]+)/i.exec(rawProfile);
        if (m) result.buyerLogin = m[1];
      }
    } else if (result.buyerLogin) {
      result.profileUrl = `https://www.etsy.com/people/${encodeURIComponent(result.buyerLogin)}`;
    }
    const avatar = other.avatar_url || buyerProfile.avatar_url || other.image_url_75x75 || other.avatar || '';
    if (typeof avatar === 'string' && /^https?:\/\//i.test(avatar)) result.avatarUrl = avatar;

    // 提取订单简况（即使订单已取消、已退款或已完成，detail-view-data 也直接带完整地址、国家与定制选项）
    const seenOrders = new Set();
    const orderInfo = data?.order_details?.order_info;
    const shipInfo = data?.order_details?.order_shipping_status || {};
    const receiptList = Array.isArray(data?.buyer_info?.receipt_history)
      ? data.buyer_info.receipt_history
      : (Array.isArray(detail?.receipt_history) ? detail.receipt_history : []);
    if (orderInfo && orderInfo.order_id) {
      const oid = String(orderInfo.order_id);
      seenOrders.add(oid);
      const addr = orderInfo.to_address || orderInfo.buyer_address || {};
      const matchedReceipt = receiptList.find(r => String(r?.receipt_id || '') === oid);
      let orderedText = String(matchedReceipt?.date || '').trim();
      if (!orderedText && Number.isFinite(Number(orderInfo.order_date))) {
        const ms = Number(orderInfo.order_date) < 10_000_000_000 ? Number(orderInfo.order_date) * 1000 : Number(orderInfo.order_date);
        try { orderedText = new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); } catch {}
      }
      const statusParts = [
        shipInfo.tracking_status || (orderInfo.is_shipped ? 'Shipped' : ''),
        orderInfo.refunded ? `Refunded ${orderInfo.refunded}` : '',
      ].filter(Boolean);
      const items = (Array.isArray(orderInfo.order_transactions) ? orderInfo.order_transactions : []).map(tx => {
        const vars = Array.isArray(tx.variations) ? tx.variations : [];
        const props = vars
          .filter(v => v && (v.variation || v.name) && v.value != null && String(v.value).trim() !== '')
          .map(v => ({ label: String(v.variation || v.name).trim().slice(0, 40), value: String(v.value).trim().slice(0, 300) }));
        const persVar = props.find(p => /^personalization$/i.test(p.label));
        return {
          title: String(tx.title || '').trim().slice(0, 140),
          sku: String(tx.sku || '').trim().slice(0, 60),
          quantity: Number(tx.quantity) || 1,
          personalization: persVar ? persVar.value : '',
          props: props.slice(0, 12),
        };
      });
      const note = String(orderInfo.notes?.note_from_buyer || '').trim().slice(0, 300);
      result.orders.push({
        orderId: oid,
        orderedText: orderedText.slice(0, 60),
        status: statusParts.join(' · ').slice(0, 60),
        total: String(orderInfo.order_total || matchedReceipt?.value || '').trim().slice(0, 40),
        country: String(addr.country || '').trim().slice(0, 60),
        city: String(addr.city || '').trim().slice(0, 60),
        state: String(addr.state || '').trim().slice(0, 40),
        shippingMethod: String(shipInfo.shipping_method_name || '').trim().slice(0, 80),
        tracking: String(shipInfo.tracking_number || '').trim().slice(0, 60),
        note,
        items,
      });
    }
    for (const rec of receiptList) {
      const oid = String(rec?.receipt_id || '');
      if (!oid || seenOrders.has(oid)) continue;
      seenOrders.add(oid);
      result.orders.push({
        orderId: oid,
        orderedText: String(rec.date || '').trim().slice(0, 60),
        status: rec.state === 'dead' ? 'Canceled' : (rec.is_shipped ? 'Shipped' : String(rec.state || '')),
        total: String(rec.value || '').trim().slice(0, 40),
        country: '',
        city: '',
        state: '',
        shippingMethod: '',
        tracking: '',
        note: '',
        items: (Array.isArray(rec.transactions) ? rec.transactions : []).map(tx => ({
          title: String(tx.title || '').trim().slice(0, 140),
          sku: '',
          quantity: Number(tx.quantity) || 1,
          personalization: '',
          props: [],
        })),
      });
      if (result.orders.length >= 8) break;
    }
    const favList = data?.buyer_info?.favorite_listings?.favorite_listings;
    if (Array.isArray(favList)) {
      result.shopFavorites = favList
        .map(item => String(item?.title || '').replace(/\s+/g, ' ').trim().slice(0, 120))
        .filter(Boolean)
        .slice(0, 10);
    }

    const extractImages = item => {
      const lists = [item?.images, item?.image_urls, item?.attachments, item?.attachment_urls, item?.image_data];
      const urls = [];
      for (const list of lists) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          const u = typeof entry === 'string'
            ? entry
            : (entry?.url_fullxfull || entry?.url_570xN || entry?.url_340x270 || entry?.full_url || entry?.url || entry?.src || '');
          if (typeof u === 'string' && /^https?:\/\//i.test(u) && !urls.includes(u)) urls.push(u);
        }
      }
      return urls.slice(0, 8);
    };
    for (const item of Array.isArray(detail?.messages) ? detail.messages : []) {
      const text = decodeMessageText(item?.message);
      const images = extractImages(item);
      if (!text && !images.length) continue;
      const sender = String(item?.sender_id || '');
      const from = sender && sender === buyerId ? 'buyer' : sender && sender === shopId ? 'shop' : 'unknown';
      const at = Number(item?.create_date);
      const ms = Number.isFinite(at) ? (at < 10_000_000_000 ? at * 1000 : at) : null;
      const timeLabel = String(item?.message_date_hm || item?.message_date_friendly || '').replace(/\s+/g, ' ').trim().slice(0, 40);
      let dateLabel = '';
      if (ms) {
        try { dateLabel = new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); } catch {}
      }
      result.messages.push({
        id: String(item?.conversation_message_id || ''),
        from,
        text,
        at: ms,
        timeLabel,
        ...(dateLabel ? { dateLabel } : {}),
        ...(images.length ? { images } : {}),
      });
    }
    result.ok = result.messages.length > 0;
  } catch { return { ok: false, messages: [], buyerName: '', buyerUserId: '', buyerLogin: '', profileUrl: '', avatarUrl: '', orders: [], shopFavorites: [] }; }
  return result;
}

export async function readEtsyBuyerFavorites(profileInput, buyerUserId = '') {
  const raw = String(profileInput || '').trim();
  const out = { ok: false, status: 'unknown', profileUrl: '', totalCount: 0, categories: [], items: [], shops: [], summary: '' };
  if (!raw && !buyerUserId) return out;
  let parsed;
  try { parsed = new URL(String(globalThis.location?.href || 'https://www.etsy.com/messages')); } catch { return out; }
  if (parsed.protocol !== 'https:' || !/(^|\.)etsy\.com$/i.test(parsed.hostname)) return out;
  let targetUrl = '';
  if (/^https?:\/\/(?:www\.)?etsy\.com\/people\/[^/?#]+/i.test(raw)) {
    targetUrl = raw;
  } else if (/^[A-Za-z0-9._-]{2,64}$/.test(raw)) {
    targetUrl = `${parsed.origin}/people/${encodeURIComponent(raw)}`;
  }
  out.profileUrl = targetUrl;

  let resolvedUserId = String(buyerUserId || '').replace(/\D+/g, '');
  const categories = [];
  const shops = [];
  const seenShops = new Set();
  const items = [];
  const seenItems = new Set();
  let totalCount = 0;
  let pageEmpty = false;

  try {
    if (targetUrl) {
      const response = await globalThis.fetch(targetUrl, {
        method: 'GET',
        mode: 'same-origin',
        credentials: 'same-origin',
        redirect: 'follow',
        cache: 'no-store',
        headers: { Accept: 'text/html,application/xhtml+xml' },
      });
      if (!response.ok) {
        if (!resolvedUserId) {
          return { ...out, status: response.status === 404 ? 'empty' : 'error', summary: response.status === 404 ? '买家主页未公开或不存在' : `读取主页返回 HTTP ${response.status}` };
        }
      } else {
        const html = await response.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const scripts = [...doc.querySelectorAll('script')].map(s => s.textContent || '');
        for (const text of scripts) {
          const trimmed = text.trim();
          if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue;
          try {
            const obj = JSON.parse(trimmed);
            if (!resolvedUserId && obj?.profileOwnerUserId) resolvedUserId = String(obj.profileOwnerUserId);
            if (Number.isFinite(Number(obj?.totalCount)) && obj?.profileOwnerUserId) totalCount = Number(obj.totalCount);
            if (Array.isArray(obj?.categoryPills)) {
              for (const c of obj.categoryPills) {
                const label = String(c || '').trim().slice(0, 60);
                if (label && !categories.includes(label)) categories.push(label);
              }
            }
            if (Array.isArray(obj?.shops) && obj.shops.some(s => s && typeof s.shop_name === 'string')) {
              for (const s of obj.shops) {
                const name = String(s?.shop_name || '').trim().slice(0, 60);
                if (name && !seenShops.has(name.toLowerCase())) {
                  seenShops.add(name.toLowerCase());
                  shops.push(name);
                }
              }
            }
          } catch { /* 忽略非 JSON 脚本 */ }
        }
        const bodyText = String(doc.body?.innerText || doc.body?.textContent || '').replace(/\s+/g, ' ');
        pageEmpty = /nothing to see here yet|hasn['’]t added any favorite/i.test(bodyText);
      }
    }

    if (resolvedUserId && !pageEmpty) {
      try {
        const favUrl = `${parsed.origin}/api/v3/ajax/public/users/${encodeURIComponent(resolvedUserId)}/favorites/listings?limit=20&offset=0`;
        const favResp = await globalThis.fetch(favUrl, {
          method: 'GET',
          mode: 'same-origin',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        if (favResp.ok) {
          const favData = await favResp.json();
          const list = Array.isArray(favData) ? favData : (Array.isArray(favData?.results) ? favData.results : []);
          for (const entry of list) {
            const title = String(entry?.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
            if (title && !seenItems.has(title.toLowerCase())) {
              seenItems.add(title.toLowerCase());
              items.push(title);
            }
            const sName = String(entry?.shop_name || '').trim().slice(0, 60);
            if (sName && !seenShops.has(sName.toLowerCase()) && shops.length < 10) {
              seenShops.add(sName.toLowerCase());
              shops.push(sName);
            }
            if (items.length >= 20) break;
          }
          if (!totalCount && items.length) totalCount = items.length;
        }
      } catch { /* 公开收藏接口不可用时保留主页提取到的类目与店铺 */ }
    }

    if (!items.length && !shops.length && !categories.length) {
      return {
        ok: true,
        status: 'empty',
        profileUrl: targetUrl,
        totalCount: 0,
        categories: [],
        items: [],
        shops: [],
        summary: pageEmpty ? '对方暂未公开收藏任何商品（Nothing to see here yet）' : '未读取到公开收藏商品',
      };
    }
    const parts = [];
    if (totalCount > items.length) parts.push(`共 ${totalCount} 件公开收藏（展示最近 ${items.length} 件）`);
    else if (items.length) parts.push(`已读取 ${items.length} 件公开收藏商品`);
    if (shops.length) parts.push(`${shops.length} 家收藏店铺`);
    if (categories.length) parts.push(`偏好类目：${categories.slice(0, 6).join('、')}`);
    return {
      ok: true,
      status: 'ready',
      profileUrl: targetUrl,
      totalCount: totalCount || items.length,
      categories: categories.slice(0, 10),
      items: items.slice(0, 20),
      shops: shops.slice(0, 10),
      summary: parts.join(' · '),
    };
  } catch (error) {
    return { ...out, status: 'error', summary: error?.message || '读取买家喜好失败' };
  }
}

export const READ_EXPR = `(async () => JSON.stringify(await (${readEtsyMessagePage.toString()})()))()`;

export function threadExpr(conversationId) {
  return `(async () => JSON.stringify(await (${readEtsyThread.toString()})(${JSON.stringify(String(conversationId))})))()`;
}

export function favoritesExpr(profileInput, buyerUserId = '') {
  return `(async () => JSON.stringify(await (${readEtsyBuyerFavorites.toString()})(${JSON.stringify(String(profileInput || ''))}, ${JSON.stringify(String(buyerUserId || ''))})))()`;
}

export function replyReadyExpr(conversationId) {
  return `JSON.stringify((() => { const describeReply = ${describeReply.toString()}; const seen = describeReply(document, location, ${JSON.stringify({ conversationId: String(conversationId) })}); return { ready: seen.ok === true, retry: seen.retry === true, error: seen.error || '' }; })())`;
}

export function composeExpr(conversationId, text) {
  const payload = JSON.stringify({ conversationId: String(conversationId) });
  const body = JSON.stringify(String(text));
  return `JSON.stringify((() => { const describeReply = ${describeReply.toString()}; const seen = describeReply(document, location, ${payload}); if (!seen.ok) return { ok: false, error: seen.error || '未发送' }; const body = String(${body}).trim(); if (!body || body.length > 2000) return { ok: false, error: '回复是空的，或超过 2000 字，未发送' }; const area = seen.area; const owner = typeof HTMLTextAreaElement === 'function' ? Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value') : null; if (owner && owner.set) owner.set.call(area, body); else area.value = body; if (typeof area.dispatchEvent === 'function' && typeof Event === 'function') area.dispatchEvent(new Event('input', { bubbles: true })); seen.button.click(); return { ok: true, submitted: true }; })())`;
}
