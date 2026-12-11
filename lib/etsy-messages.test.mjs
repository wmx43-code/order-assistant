import test from 'node:test';
import assert from 'node:assert/strict';
import {
  READ_EXPR, asScreenshot, chatsFromSnapshot, chooseReplyTab, composeExpr, composeReply, confirmOutgoing, describeReply, replyReadyExpr,
  conversationUrl, inboxFields, isEtsyMessagesUrl, isExactThread, latestMessages, messageKey, orderHintFromShop, orderTags, parseInboxTime, planReply, readEtsyMessagePage, readEtsyThread,
  recentChats, replyBlocked, suggestReply, translationKey, unseenBuyerNotes,
} from './etsy-messages.mjs';

const inbox = {
  ok: true,
  conversationId: null,
  rows: [
    { conversationId: '1001', text: 'Jane Where is my order?', label: 'Conversation with Jane, unread', unread: true },
    { conversationId: '1002', text: 'Ken Thanks for the gift', label: 'Conversation with Ken', unread: false },
    { conversationId: '1003', text: 'Ann hello', unread: false },
    { conversationId: '1004', text: 'Bob shipping', unread: false },
    { conversationId: '1005', text: 'Cara order', unread: false },
    { conversationId: '1006', text: 'Drew too old', unread: true },
  ],
  messages: [],
};

test('只保留最近 5 位，并认出未读买家消息', () => {
  const chats = chatsFromSnapshot(inbox);
  assert.equal(recentChats(chats).length, 5);
  assert.deepEqual(recentChats(chats).map(chat => chat.conversationId), ['1001', '1002', '1003', '1004', '1005']);
  const notes = unseenBuyerNotes(chats, []);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].chat.buyerName, 'Jane');
  assert.match(notes[0].original, /Where is my order/);
  assert.equal(unseenBuyerNotes(chats, [notes[0].messageId]).length, 0);
});

test('有时间戳时按时间取最近 5 位，店铺自己的话不算新消息', () => {
  const chats = [
    { conversationId: '1', order: 0, updatedAt: 10, unread: false, preview: 'old', messages: [{ id: '1:shop', from: 'shop', text: 'We shipped it' }] },
    { conversationId: '2', order: 1, updatedAt: 90, unread: true, preview: 'new', messages: [{ id: '2:b', from: 'buyer', text: 'Where is my order?' }] },
    { conversationId: '3', order: 2, updatedAt: 80, messages: [] },
    { conversationId: '4', order: 3, updatedAt: 70, messages: [] },
    { conversationId: '5', order: 4, updatedAt: 60, messages: [] },
    { conversationId: '6', order: 5, updatedAt: 5, messages: [{ id: '6:b', from: 'buyer', text: 'too old' }] },
  ];
  assert.deepEqual(recentChats(chats).map(chat => chat.conversationId), ['2', '3', '4', '5', '1']);
  assert.deepEqual(unseenBuyerNotes(chats, []).map(note => note.chat.conversationId), ['2']);
  assert.equal(unseenBuyerNotes(chats, ['2:b']).length, 0);
  const later = chats.map(chat => chat.conversationId === '2' ? { ...chat, unread: false, messages: [...chat.messages, { id: '2:c', from: 'buyer', text: 'any update?' }] } : chat);
  assert.deepEqual(unseenBuyerNotes(later, ['2:b']).map(note => note.messageId), ['2:c']);
});

test('接口列表能补上页面上没有的聊天', () => {
  const chats = chatsFromSnapshot({ rows: [], api: { conversations: [{ conversation_id: '555001', buyer_name: 'Mia', preview: 'Where is my order?', unread: true, updated_at: 1_700_000_000, tags: ['Help request', 'system_tag.inbox', 'unread'] }] } });
  assert.equal(chats[0].buyerName, 'Mia');
  assert.equal(chats[0].updatedAt, 1_700_000_000_000);
  assert.equal(chats[0].unread, true);
  assert.deepEqual(chats[0].tags, ['Help request']);
});

test('收件箱一行拆成人名、摘要、时间和标签', () => {
  const row = inboxFields({
    conversationId: '1001',
    lines: ['Jane Doe', 'Where is my order?', 'Dec 8', 'Help request'],
    label: 'Conversation with Jane Doe, unread',
  });
  assert.equal(row.buyerName, 'Jane Doe');
  assert.equal(row.preview, 'Where is my order?');
  assert.equal(row.timeLabel, 'Dec 8');
  assert.deepEqual(row.tags, ['Help request']);
  assert.equal(row.updatedAt, new Date(new Date().getFullYear(), 11, 8).getTime());
  const now = new Date(2026, 11, 10, 15, 0).getTime();
  assert.equal(parseInboxTime('2:14 PM', now), new Date(2026, 11, 10, 14, 14).getTime());
  assert.equal(parseInboxTime('3 hours ago', 1_700_000_000_000), 1_700_000_000_000 - 3 * 3_600_000);
  const chats = chatsFromSnapshot({
    rows: [{ conversationId: '1001', lines: ['Jane Doe', 'Where is my order?', 'Dec 8', 'Help request'], label: 'Conversation with Jane Doe', unread: true }],
  });
  assert.equal(chats[0].buyerName, 'Jane Doe');
  assert.equal(chats[0].preview, 'Where is my order?');
  assert.deepEqual(chats[0].tags, ['Help request']);
});

test('点开只看最近 3 条，包含我的回复', () => {
  const messages = [
    { id: '1', from: 'buyer', text: 'first' },
    { id: '2', from: 'shop', text: 'my reply' },
    { id: '3', from: 'buyer', text: 'Where is my order?' },
    { id: '4', from: 'shop', text: 'tracking is on the way' },
  ];
  assert.deepEqual(latestMessages(messages).map(message => message.from), ['shop', 'buyer', 'shop']);
});

test('拟回复', () => {
  const reply = suggestReply('Where is my order?');
  assert.match(reply.draft, /tracking/i);
  assert.match(reply.draftZh, /物流/);
  const hinted = suggestReply('Where is my order?', { orderId: '999', tracking: 'YT1234567890' });
  assert.match(hinted.draft, /YT1234567890/);
  assert.match(hinted.draftZh, /999/);
  assert.equal(suggestReply('Where is my order?', { tracking: 'not a number!' }).draft.includes('not a number'), false);
  const shop = orderHintFromShop({
    orders: [{ orderId: '999', buyer: { name: 'Jane' }, packages: [{ trackingNumber: 'YT1234567890', buyerName: 'Jane' }] }],
  }, 'Jane');
  assert.equal(shop?.tracking, 'YT1234567890');
  assert.equal(shop?.orderId, '999');
  assert.equal(orderHintFromShop({ orders: [{ buyer: { name: 'Jane' }, buyerName: 'secret@mail.test' }] }, 'Ann'), null);
});

test('没有同意或处于演练时不发送，同意后才允许，回读必须对上原文', () => {
  assert.equal(planReply({ agreed: true, text: 'Hi', conversationId: '1001', rehearsal: true }).deliver, false);
  assert.equal(planReply({ agreed: false, text: 'Hi', conversationId: '1001', rehearsal: false }).deliver, false);
  assert.equal(planReply({ agreed: true, text: '   ', conversationId: '1001', rehearsal: false }).deliver, false);
  assert.equal(planReply({ agreed: true, text: 'Hi', conversationId: 'nope', rehearsal: false }).deliver, false);
  const previous = process.env.ORDER_ACTION_REHEARSAL;
  process.env.ORDER_ACTION_REHEARSAL = '1';
  try { assert.equal(planReply({ agreed: true, text: 'Hi', conversationId: '1001', rehearsal: false }).deliver, false); }
  finally { if (previous === undefined) delete process.env.ORDER_ACTION_REHEARSAL; else process.env.ORDER_ACTION_REHEARSAL = previous; }
  assert.equal(planReply({ agreed: true, text: 'Hi there', conversationId: '1001', rehearsal: false }).deliver, true);
  assert.equal(confirmOutgoing({ messages: [{ from: 'shop', text: 'Hi there' }] }, 'Hi there').confirmed, true);
  assert.equal(confirmOutgoing({ messages: [{ from: 'buyer', text: 'Hi there' }] }, 'Hi there').confirmed, false);
  assert.equal(confirmOutgoing({ messages: [{ from: 'shop', text: 'other' }] }, 'Hi there').confirmed, false);
  assert.equal(replyBlocked({ missing: true }, { messageId: 'a', original: 'Hi' }).reason, 'gone');
  assert.equal(replyBlocked({ messages: [] }, { messageId: 'a', original: 'Hi' }).block, true);
  assert.equal(replyBlocked({ messages: [{ from: 'buyer', id: 'a', text: 'Hi' }] }, { messageId: 'a', original: 'Hi' }).block, false);
  assert.equal(replyBlocked({ messages: [{ from: 'buyer', id: 'a', text: 'Hi' }, { from: 'buyer', id: 'b', text: 'any update?' }] }, { messageId: 'a', original: 'Hi' }).reason, 'changed');
});

test('回复只走我们自己的后台标签，不改买家正在看的别的页', () => {
  const tabs = [
    { id: 'orders', url: 'https://www.etsy.com/your/orders/sold' },
    { id: 'inbox', url: 'https://www.etsy.com/messages' },
    { id: 'ours', url: 'https://www.etsy.com/messages' },
  ];
  assert.deepEqual(chooseReplyTab({ tabs, ownedId: 'ours', conversationId: '1001' }), { tab: tabs[2], navigate: true });
  const exact = { id: 'open', url: 'https://www.etsy.com/messages/1001' };
  assert.deepEqual(chooseReplyTab({ tabs: [...tabs, exact], ownedId: 'ours', conversationId: '1001' }), { tab: exact, navigate: false });
  assert.equal(chooseReplyTab({ tabs: [tabs[0]], ownedId: '', conversationId: '1001' }).tab, null);
  assert.equal(isEtsyMessagesUrl('https://www.etsy.com/messages/1001'), true);
  assert.equal(isEtsyMessagesUrl('https://evil.etsy.com.example/messages'), false);
  assert.equal(isExactThread('https://www.etsy.com/conversations/1001', '1001'), true);
  assert.equal(conversationUrl('1001'), 'https://www.etsy.com/messages/1001');
  assert.equal(conversationUrl('abc'), null);
});

test('列表接口补上人名、时间和订单标签，读屏文字不当成名字', () => {
  const shipBy = new Date(1797310740 * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  assert.deepEqual(orderTags({ order_status: { status: 'ship_by', date: 1797310740 }, is_order_help_request: true }), [`Ship by ${shipBy}`, 'Help request']);
  assert.deepEqual(orderTags({ order_status: { status: 'canceled' }, order_has_refund: true }), ['Canceled', 'Refunded']);
  assert.deepEqual(orderTags({ order_status: { status: 'in_transit' } }), ['In transit']);
  const chats = chatsFromSnapshot({
    rows: [{ conversationId: '1001', text: 'read message Tiffany Thank you', unread: false }],
    api: { conversations: [{ conversation_id: '1001', other_user: { display_name: 'Tiffany gabriel' }, excerpt: 'Thank you for following up!', timestamp: '1 hour ago', is_unread: false, has_replied: true, order_status: { status: 'in_transit' } }] },
  });
  assert.equal(chats[0].buyerName, 'Tiffany gabriel');
  assert.equal(chats[0].preview, 'Thank you for following up!');
  assert.equal(chats[0].timeLabel, '1 hour ago');
  assert.equal(chats[0].replied, true);
  assert.deepEqual(chats[0].tags, ['In transit']);
  assert.equal(chats[0].buyerName.startsWith('read'), false);
  const kept = chatsFromSnapshot({
    rows: [{ conversationId: '1001', buyerName: 'Tiffany gabriel', preview: 'Thank you', timeText: '42 minutes ago', unread: false }],
    api: { conversations: [{ conversation_id: '1001', other_user: { display_name: 'Tiffany gabriel' }, excerpt: 'older excerpt', timestamp: '2 hours ago', order_status: { status: 'in_transit' } }] },
  });
  assert.equal(kept[0].timeLabel, '42 minutes ago');
  assert.equal(kept[0].preview, 'Thank you');
  assert.deepEqual(kept[0].tags, ['In transit']);
  const now = Date.now();
  const fresh = chatsFromSnapshot({
    rows: [{ conversationId: '1001', buyerName: 'Jane', preview: 'old hello', timeText: '3 hours ago', replied: false, unread: true }],
    api: { conversations: [{ conversation_id: '1001', buyer_name: 'Jane', excerpt: 'any update?', updated_at: Math.floor(now / 1000), has_replied: true, unread: false }] },
  });
  assert.equal(fresh[0].preview, 'any update?');
  assert.equal(fresh[0].replied, true);
  assert.equal(fresh[0].unread, false);
  const thin = chatsFromSnapshot({
    rows: [{ conversationId: '1001', buyerName: 'Skip to Content', preview: 'Skip to Content', text: 'Skip to Content' }],
    api: { conversations: [{ conversation_id: '1001', buyer_name: 'Jane', excerpt: 'Where is my order?', timestamp: '2 hours ago' }] },
  });
  assert.equal(thin[0].buyerName, 'Jane');
  assert.equal(thin[0].preview, 'Where is my order?');
  assert.equal(JSON.stringify(thin).includes('Skip to Content'), false);
});

test('聊天页按卡片结构取人名，不把 read message 拼进名字', async () => {
  const card = {
    attrs: { href: '/messages/1001' },
    innerText: 'read message Tiffany gabriel Thank you for following up! 1 hour ago',
    classList: { contains: name => name === 'convo-card-link' },
    matches: selector => selector === 'a.convo-card-link',
    getAttribute(name) { return this.attrs[name] || ''; },
    querySelector(selector) {
      if (selector === '.fs-mask') return { textContent: 'Tiffany gabriel', classList: { contains: () => false } };
      if (selector === '.wt-text-body-smaller') return { textContent: '1 hour ago' };
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'h3 span') return [{ textContent: 'Tiffany gabriel', classList: { contains: name => name === 'fs-mask' } }, { textContent: 'Thank you for following up!', classList: { contains: () => false } }];
      if (selector === '.screen-reader-only') return [{ textContent: 'read message' }];
      return [];
    },
  };
  const previous = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch };
  globalThis.document = { querySelectorAll: selector => selector === 'a[href]' ? [card] : [] };
  globalThis.location = { href: 'https://www.etsy.com/messages' };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ conversations: [] }) });
  try {
    const page = await readEtsyMessagePage();
    assert.equal(page.rows[0].buyerName, 'Tiffany gabriel');
    assert.equal(page.rows[0].preview, 'Thank you for following up!');
    assert.equal(page.rows[0].timeText, '1 hour ago');
    assert.equal(page.rows[0].text.includes('read message'), false);
  } finally {
    globalThis.document = previous.document;
    globalThis.location = previous.location;
    globalThis.fetch = previous.fetch;
  }
});

test('页内跳转链接不是会话，收件箱卡片和列表接口仍在', async () => {
  function link(href, text, extra = {}) {
    return {
      attrs: { href, class: extra.className || '', 'aria-label': extra.label || '' },
      className: extra.className || '',
      innerText: text,
      matches: selector => selector === 'a.convo-card-link' && extra.card === true,
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      getAttribute(name) { return this.attrs[name] || ''; },
    };
  }
  const skip = link('/messages/1001#content', 'Skip to Content', { className: 'wt-screen-reader-only' });
  const jump = link('/messages/2002', 'Aller au contenu', { className: 'skip-link' });
  const card = link('/messages/1001', 'Jane\nWhere is my order?\n2 hours ago', { card: true, label: 'Conversation with Jane' });
  card.querySelector = selector => (selector === '.fs-mask' ? { textContent: 'Jane' } : selector === '.wt-text-body-smaller' ? { textContent: '2 hours ago' } : null);
  card.querySelectorAll = selector => (selector === 'h3 span' ? [{ textContent: 'Where is my order?', classList: { contains: () => false } }] : []);
  const previous = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch };
  globalThis.document = { querySelectorAll: selector => (selector === 'a[href]' ? [skip, jump, card] : []) };
  globalThis.location = { href: 'https://www.etsy.com/messages' };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ conversations: [
    { conversation_id: '1001', buyer_name: 'Jane', excerpt: 'Where is my order?', timestamp: '2 hours ago' },
    { conversation_id: '2002', buyer_name: 'Ken', excerpt: 'Thanks for the gift', timestamp: '1 hour ago' },
  ] }) });
  try {
    const page = await readEtsyMessagePage();
    assert.equal(page.rows.length, 1);
    assert.equal(page.rows[0].conversationId, '1001');
    assert.equal(page.rows[0].buyerName, 'Jane');
    assert.equal(page.rows.some(row => /skip to content|aller au contenu/i.test(`${row.buyerName} ${row.text}`)), false);
    const chats = chatsFromSnapshot(page);
    assert.equal(chats.find(item => item.conversationId === '2002').buyerName, 'Ken');
    assert.equal(JSON.stringify(chats).includes('Skip to Content'), false);
    assert.equal(JSON.stringify(chats).includes('Aller au contenu'), false);
  } finally {
    globalThis.document = previous.document;
    globalThis.location = previous.location;
    globalThis.fetch = previous.fetch;
  }
});

test('点开一席只读拉取最近消息，能分出我和买家', async () => {
  const previous = { location: globalThis.location, fetch: globalThis.fetch };
  globalThis.location = { href: 'https://www.etsy.com/messages' };
  globalThis.fetch = async url => {
    assert.match(String(url), /detail-view-data/);
    assert.match(String(url), /conversation_id=1001/);
    return { ok: true, json: async () => ({ user_data: { user_id: 9 }, detail: { other_user: { user_id: 3, display_name: 'Jane' }, messages: [
      { conversation_message_id: '1', sender_id: 3, message: 'first', create_date: 10, message_date_hm: '1:00 PM' },
      { conversation_message_id: '2', sender_id: 9, message: 'my reply', create_date: 11, message_date_hm: '1:05 PM' },
      { conversation_message_id: '3', sender_id: 3, message: 'thanks', create_date: 12, message_date_hm: '1:06 PM' },
      { conversation_message_id: '4', sender_id: 9, message: 'you are welcome', create_date: 13, message_date_hm: '1:07 PM' },
    ] } }) };
  };
  try {
    const thread = await readEtsyThread('1001');
    assert.equal(thread.buyerName, 'Jane');
    assert.equal(thread.messages.at(-1).from, 'shop');
    assert.equal(thread.messages[1].from, 'shop');
    assert.equal(thread.messages[0].timeLabel, '1:00 PM');
    assert.equal(latestMessages(thread.messages).length, 3);
    assert.equal(latestMessages(thread.messages).some(message => message.from === 'shop'), true);
  } finally {
    globalThis.location = previous.location;
    globalThis.fetch = previous.fetch;
  }
});

test('读消息脚本只发 GET，页面上已有聊天时仍只请求一次列表', async () => {
  assert.match(READ_EXPR, /method: 'GET'/);
  assert.doesNotMatch(READ_EXPR, /POST/);
  const anchors = [
    { href: '/messages/1001', attrs: { href: '/messages/1001', 'aria-label': 'Conversation with Jane, unread' }, innerText: 'Jane Where is my order?', closest: null, querySelector: () => null, getAttribute(name) { return this.attrs[name] || null; } },
  ];
  anchors[0].closest = () => anchors[0];
  const fetched = [];
  const previous = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch };
  globalThis.document = { querySelectorAll: selector => selector === 'a[href]' ? anchors : [] };
  globalThis.location = { href: 'https://www.etsy.com/messages' };
  globalThis.fetch = async url => { fetched.push(url); return { ok: true, json: async () => ({}) }; };
  try {
    const page = await readEtsyMessagePage();
    assert.equal(page.rows[0].conversationId, '1001');
    assert.equal(page.rows[0].unread, true);
    assert.equal(fetched.length, 1);
    assert.match(String(fetched[0]), /message-list-data/);
  } finally {
    globalThis.document = previous.document;
    globalThis.location = previous.location;
    globalThis.fetch = previous.fetch;
  }
});

test('聊天页能读到我的回复，收件箱保留分行', async () => {
  const caption = { innerText: 'You', textContent: 'You' };
  const mine = {
    attrs: { 'data-message-id': 's1' }, className: '', innerText: 'You Thanks, it has shipped',
    getAttribute(name) { return this.attrs[name] || ''; },
    querySelector(selector) { return String(selector).includes('textarea') ? null : caption; },
  };
  const buyer = {
    attrs: { 'data-message-id': 'b1', 'data-sender': 'buyer' }, className: 'incoming', innerText: 'Where is my order?',
    getAttribute(name) { return this.attrs[name] || ''; },
    querySelector() { return null; },
  };
  const row = {
    attrs: { 'aria-label': 'Conversation with Jane Doe' },
    innerText: 'Jane Doe\nWhere is my order?\nDec 8\nHelp request',
    getAttribute(name) { return this.attrs[name] || ''; },
    querySelector() { return null; },
    querySelectorAll() { return [{ innerText: 'Help request' }]; },
  };
  const link = {
    attrs: { href: '/messages/1001', 'aria-label': '' },
    innerText: row.innerText,
    closest: () => row,
    getAttribute(name) { return this.attrs[name] || ''; },
  };
  const previous = { document: globalThis.document, location: globalThis.location, fetch: globalThis.fetch };
  globalThis.document = {
    querySelectorAll: selector => {
      if (selector === 'a[href]') return [link];
      if (selector === '[data-message-id]') return [buyer, mine];
      return [];
    },
  };
  globalThis.location = { href: 'https://www.etsy.com/messages/1001' };
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    const page = await readEtsyMessagePage();
    assert.deepEqual(page.rows[0].lines.slice(0, 2), ['Jane Doe', 'Where is my order?']);
    assert.deepEqual(page.rows[0].tags, ['Help request']);
    assert.equal(page.messages.find(message => message.id === 's1').from, 'shop');
    assert.equal(page.messages.find(message => message.id === 's1').text, 'Thanks, it has shipped');
    assert.equal(page.messages.find(message => message.id === 'b1').from, 'buyer');
  } finally {
    globalThis.document = previous.document;
    globalThis.location = previous.location;
    globalThis.fetch = previous.fetch;
  }
});

test('只写入 Type your reply，只点旁边的 Send，不点搜索', () => {
  const clicks = [];
  const search = { disabled: false, innerText: '', textContent: '', getAttribute: () => 'submit', click() { clicks.push('search'); } };
  const order = { disabled: false, innerText: 'Create custom order', textContent: 'Create custom order', click() { clicks.push('order'); } };
  const send = { disabled: false, innerText: 'Send', textContent: 'Send', click() { clicks.push('send'); } };
  const composer = {
    parentElement: null,
    querySelectorAll(selector) { return String(selector).includes('button') ? [order, send] : []; },
  };
  const area = {
    id: 'message-uuid', className: 'wt-textarea new-message-textarea-min-height', disabled: false, readOnly: false, value: '',
    attrs: { placeholder: 'Type your reply' }, parentElement: composer,
    getAttribute(name) { return this.attrs[name] || null; },
    dispatchEvent() {},
  };
  const password = { id: 'secret', className: '', disabled: false, readOnly: false, value: '', attrs: { name: 'password' }, getAttribute(name) { return this.attrs[name] || null; } };
  const doc = {
    querySelector: selector => (String(selector).includes('iframe') ? null : search),
    querySelectorAll: selector => (selector === 'textarea' ? [password, area] : [search]),
    body: { innerText: 'Message history' },
  };
  const sent = composeReply(doc, { href: 'https://www.etsy.com/messages/1001' }, { conversationId: '1001', text: 'Hi there' });
  assert.equal(sent.ok, true);
  assert.equal(area.value, 'Hi there');
  assert.equal(password.value, '');
  assert.deepEqual(clicks, ['send']);
  assert.equal(composeReply(doc, { href: 'https://example.com/messages/1001' }, { conversationId: '1001', text: 'Hi' }).ok, false);
  const opening = describeReply(doc, { href: 'about:blank' }, { conversationId: '1001' });
  assert.match(opening.error, /还在打开/);
  assert.equal(opening.retry, true);
  const blocked = { querySelector: selector => selector.includes('iframe') ? { src: 'https://www.google.com/recaptcha/api2' } : null, querySelectorAll: () => [area] };
  assert.match(composeReply(blocked, { href: 'https://www.etsy.com/messages/1001' }, { conversationId: '1001', text: 'Hi' }).error, /验证码/);
  const missing = { querySelector: () => null, querySelectorAll: () => [], body: { innerText: 'Message history' } };
  assert.match(describeReply(missing, { href: 'https://www.etsy.com/messages/1001' }, { conversationId: '1001' }).error, /\/messages\/1001.*没有出现回复框/);
  const spam = { querySelector: () => null, querySelectorAll: () => [], body: { innerText: 'Marked as spam by Etsy Not spam Message: hello' } };
  const spamSeen = describeReply(spam, { href: 'https://www.etsy.com/messages/1001' }, { conversationId: '1001' });
  assert.match(spamSeen.error, /垃圾消息/);
  assert.equal(spamSeen.retry, false);
  assert.equal(replyReadyExpr('1001').includes('.click'), false);
  assert.match(composeExpr('1001', 'Hi "there"'), /Hi \\"there\\"/);
  assert.match(composeExpr('1001', 'Hi'), /\.click\(\)/);
  assert.equal(asScreenshot('data:image/png;base64,aaaa'), 'data:image/png;base64,aaaa');
  assert.equal(asScreenshot('javascript:alert(1)'), null);
  assert.match(messageKey('1001', 'same'), /^1001:p:/);
  assert.equal(messageKey('1001', 'same'), messageKey('1001', 'same'));
});

test('摘要截断或带省略号时翻译键不变', () => {
  const full = 'Could you please check order 99887766 for the Blue Harmony Tea I bought last Tuesday from your shop? It still has not arrived and I need the tracking number today.';
  assert.ok(full.length > 140);
  assert.equal(translationKey(full), translationKey(`${full.slice(0, 110)}...`));
  assert.equal(translationKey(full), translationKey(`${full.slice(0, 140)}…`));
  assert.equal(translationKey('Where is my order?'), 'Where is my order?');
  assert.equal(translationKey('Where   is my order?'), 'Where is my order?');
});
