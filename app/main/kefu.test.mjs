import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { acceptableZh, acceptModelDraft, cachedTranslate, composeReply, createKefuRuntime, draftFromModelText, invokeDraft, invokeModel, liveDeps, messageLanguage, modelChoice, personaFromModelText, POLL_MS, replyPrompt, REPLY_STYLES, tools, translationFromModelText } from './kefu.mjs';
import { cleanHtmlBreaks, extractBuyerOrdersFromShopCache } from './kefu-threads.mjs';
import { cacheFilePath } from '../shops/cache.mjs';
import { translationKey } from '../../lib/etsy-messages.mjs';
import { documentTime, resolveBidiTab } from '../../lib/bidi.mjs';

const shop = { envId: 'shop-a', name: 'Studio' };
const shot = 'data:image/png;base64,aaaa';

function chats() {
  const older = ['1002', '1003', '1004', '1005', '1006'].map((id, index) => ({
    conversationId: id, buyerName: `买家${id}`, preview: `old ${id}`, unread: false, updatedAt: 100 - index, order: index + 1,
    messages: [{ id: `old-${id}`, from: 'buyer', text: `old ${id}`, at: 100 - index }],
  }));
  return [{
    conversationId: '1001', buyerName: 'Jane', preview: 'Where is my order?', unread: true, updatedAt: 500, order: 0,
    messages: [{ id: 'm1', from: 'buyer', text: 'Where is my order?', at: 500 }],
  }, ...older];
}

function setup({ rehearsal = false, thread, readShop, orderHint, notifyDesktop, translate, draftReply, styleFile, boundShop = shop, beforeSend, afterSend, children=[] } = {}) {
  const session = { id: 'kefu-1', shop: boundShop, shopRole: 'kefu', history: [] };
  const events = [];
  const sent = [];
  const notices = [];
  const handle = (name, fn) => { handle.map.set(name, fn); };
  handle.map = new Map();
  const runtime = createKefuRuntime({
    handle, notify: (id, data, unread) => events.push({ id, data, unread }), sessions: () => [session,...children],
  }, {
    autostart: false,
    rehearsal: () => rehearsal,
    notifyDesktop: notifyDesktop || (target => notices.push(target.id)),
    orderHint,
    translate,
    draftReply,
    styleFile,
    async readShop(shop, options) { return readShop ? readShop(shop, options) : { chats: chats(), screenshot: shot, warning: null }; },
    async readThread({ conversationId }) {
      if (thread !== undefined) return thread;
      const chat = chats().find(item => item.conversationId === conversationId);
      return chat ? { messages: chat.messages } : { missing: true };
    },
    async deliver(request) {
      beforeSend?.();
      request.checkAuto?.(thread);
      sent.push(request);
      return afterSend ? afterSend(request) : { submitted: true, thread: { messages: [{ from: 'shop', text: request.text }] } };
    },
  });
  return { session, events, sent, notices, runtime, call: (name, payload) => handle.map.get(name)({ session, shop, payload }) };
}

function autoCase({original='Thank you very much!', age=1000, classify='routine', zh='非常感谢！', enable=true, ...options}={}) {
  const incoming={id:'in-1',from:'buyer',text:original,at:0};
  const thread={conversationId:'1001',messages:[incoming]};
  const ctx=setup({
    readShop:async()=>({chats:[{conversationId:'1001',buyerName:'Jane',unread:true,preview:original,updatedAt:incoming.at}]}),
    translate:async texts=>new Map(texts.map(t=>[translationKey(t),zh])),
    draftReply:async()=>({draft:'You are very welcome!',draftZh:'不客气，很高兴能帮助您！',replyClass:classify}),
    thread,...options,
  });
  if (enable) ctx.runtime.saveSettings(ctx.session,{replyMode:'auto',confirmAuto:true});
  incoming.at=(ctx.session.kefu?.autoReply?.since || Date.now())+age;
  return {...ctx,incoming,thread};
}

test('默认审批，启用须本人确认，开启前已有卡片和更换管家后的消息不自动发送',async()=>{
  const {session,runtime,call,sent}=autoCase({enable:false});
  assert.equal(runtime.settingsState(session).replyMode,'approval');
  assert.throws(()=>runtime.saveSettings(session,{replyMode:'auto'}),/确认/);
  assert.throws(()=>runtime.saveSettings(session,{replyMode:'auto',confirmAuto:true,managerId:'elsewhere'}),/管家/);
  await call('refresh');
  runtime.saveSettings(session,{replyMode:'auto',confirmAuto:true});
  await call('refresh');
  assert.equal(sent.length,0);
  session.parentId='new';
  assert.equal(runtime.settingsState(session).replyMode,'approval');
});

test('托管只发送新普通咨询一次，回读确认后记录',async()=>{
  const {session,call,sent}=autoCase();
  await call('refresh');
  assert.equal(sent.length,1,JSON.stringify(session.kefu.cards));
  assert.equal(session.kefu.autoLog[0].status,'sent');
  await call('refresh');
  assert.equal(sent.length,1);
});

test('托管兼容已打开的买家会话，按实际消息 ID 核对一次，旧审批卡不被挤掉',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'auto-thread-'));
  const prev=process.env.ORDER_ASSISTANT_SHOPS_DIR;
  process.env.ORDER_ASSISTANT_SHOPS_DIR=dir;
  t.after(()=>{
    if (prev===undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR=prev;
    rmSync(dir,{recursive:true,force:true});
  });
  const child={id:'child',taskParentId:'kefu-1',shop,shopRole:'kefu',history:[],taskMeta:{kind:'kefu-thread',conversationId:'1001'}};
  const ctx=autoCase({children:[child],afterSend:({text})=>{
    ctx.thread.messages.push({from:'shop',id:'out-1',text,at:ctx.incoming.at+1000});
    return {submitted:true,thread:ctx.thread};
  }});
  const approvals=Array.from({length:5},(_,i)=>({conversationId:String(2000+i),messageId:'refund-'+i,
    status:'pending',original:'Refund',replyStyle:'warm',draftStyled:true}));
  ctx.session.kefu.cards.push(...approvals);
  await ctx.call('refresh');
  assert.equal(ctx.sent.length,1,JSON.stringify(ctx.session.kefu.cards.slice(-1)));
  assert.equal(child.taskMeta.statusText,'已回复');
  await ctx.call('refresh');
  assert.equal(ctx.sent.length,1);
  assert.deepEqual(ctx.session.kefu.cards.map(c=>c.messageId),approvals.map(c=>c.messageId));
});

test('退款、纠纷、译文风险、附件、旧消息、无分类、演练或已回复都不能自动发送',async()=>{
  for (const options of [{original:'Can I get a refund?'},{original:'I opened a dispute'},{zh:'请取消订单'},
    {age:-1000},{classify:'approval'},{classify:null},{rehearsal:true},{translate:async()=>null},
    {draftReply:async()=>null},{images:true},{answered:true},{earlier:true}]) {
    const {call,thread,incoming,sent}=autoCase(options);
    if (options.images) incoming.images=['photo'];
    if (options.answered) thread.messages.push({from:'shop',text:'Thanks!'});
    if (options.earlier) thread.messages.unshift({from:'buyer',text:'I have another question.'});
    await call('refresh');
    assert.equal(sent.length,0,JSON.stringify(options));
  }
});

test('发送前再次核对买家和设置，结果不明时保留待核对卡且不重发',async()=>{
  for (const off of [true,false]) {
    const ctx=autoCase({beforeSend:()=>{
      if (off) ctx.runtime.saveSettings(ctx.session,{replyMode:'approval'});
      else ctx.incoming.id='new';
    }});
    await ctx.call('refresh');
    assert.equal(ctx.sent.length,0);
    assert.equal(ctx.session.kefu.cards[0].status,'pending');
  }
  const ctx=autoCase({afterSend:req=>({submitted:true,thread:{messages:[{from:'shop',text:req.text},{from:'buyer',text:'Something else'}]}})});
  await ctx.call('refresh');await ctx.call('refresh');
  assert.equal(ctx.sent.length,1);
  assert.equal(ctx.session.kefu.cards[0].status,'unconfirmed');
  assert.equal(ctx.session.kefu.autoLog[0].status,'review');
});

test('ADS 读到未读消息后提醒，卡片带截图、中文翻译和可改的拟回复，最近只留 5 位', async () => {
  const { session, events, runtime, call } = setup({ rehearsal: true });
  const snap = await call('refresh');
  assert.equal(snap.chats.length, 5);
  assert.deepEqual(snap.chats.map(chat => chat.conversationId), ['1001', '1002', '1003', '1004', '1005']);
  assert.equal(snap.cards.length, 1);
  assert.equal(snap.cards[0].buyerName, 'Jane');
  assert.equal(snap.cards[0].screenshot, shot);
  assert.equal(snap.cards[0].translation, '');
  assert.equal(snap.cards[0].translationState, 'pending');
  assert.equal(snap.chats[0].previewZh, '');
  assert.match(snap.cards[0].draft, /tracking/i);
  assert.equal(snap.cards[0].status, 'pending');
  assert.equal(events.at(-1).unread, 1);
  assert.equal(events.at(-1).data.kind, 'kefu');
  assert.equal(session.kefu.cards[0].screenshot, undefined);
  const thread = await call('thread', { conversationId: '1001' });
  assert.equal(thread.conversation.messages[0].text, 'Where is my order?');
  const summary = (await tools[0].run({ sessionId: session.id })).summary;
  assert.equal(summary.chats.length, 5);
  assert.equal(JSON.stringify(summary).includes('base64'), false);
  assert.equal(runtime.snapshot(session).cards[0].messageId, snap.cards[0].messageId);
  assert.equal(POLL_MS, 120_000);
});

test('同一条消息只截一次并复用，没有新消息不再截，也不报截图失败', async () => {
  const calls = [];
  const extra = [];
  let image = shot;
  const readShop = (_shop, options) => {
    const data = chats();
    if (extra.length) data[0] = { ...data[0], messages: [...data[0].messages, ...extra] };
    if (typeof options?.needsShot === 'function' && !options.needsShot(data)) {
      calls.push('skip');
      return { chats: data, screenshot: null, warning: null };
    }
    calls.push('shot');
    return { chats: data, screenshot: image, warning: null };
  };
  const { call } = setup({ readShop });
  const first = await call('refresh');
  assert.equal(first.warning, null);
  assert.equal(first.cards[0].screenshot, shot);
  const quiet = await call('refresh');
  assert.equal(quiet.warning, null);
  assert.equal(quiet.cards[0].screenshot, shot);
  image = 'data:image/png;base64,bbbb';
  extra.push({ id: 'm2', from: 'buyer', text: 'any update?', at: 800 });
  const again = await call('refresh');
  assert.equal(again.warning, null);
  assert.equal(again.cards[0].screenshot, shot);
  assert.equal(again.cards.at(-1).original, 'any update?');
  assert.equal(again.cards.at(-1).screenshot, image);
  const reused = await call('refresh');
  assert.equal(reused.cards[0].screenshot, shot);
  assert.equal(reused.cards.at(-1).screenshot, image);
  assert.equal(reused.warning, null);
  assert.deepEqual(calls, ['shot', 'skip', 'shot', 'skip']);
});

test('新消息截图失败不在顶部提示，之后没有新消息不再截', async () => {
  const calls = [];
  const readShop = (_shop, options) => {
    const data = chats();
    if (typeof options?.needsShot === 'function' && !options.needsShot(data)) {
      calls.push('skip');
      return { chats: data, screenshot: null, warning: null };
    }
    calls.push('shot');
    return { chats: data, screenshot: null, warning: null };
  };
  const { call } = setup({ readShop });
  const failed = await call('refresh');
  assert.equal(failed.warning, null);
  assert.equal(failed.cards[0].screenshot, null);
  const quiet = await call('refresh');
  assert.equal(quiet.warning, null);
  assert.equal(quiet.cards[0].screenshot, null);
  assert.deepEqual(calls, ['shot', 'skip']);
});

test('演练里点同意也不会调用发送', async () => {
  const { sent, call } = setup({ rehearsal: true });
  const snap = await call('refresh');
  const card = snap.cards[0];
  const result = await call('agree', { conversationId: card.conversationId, messageId: card.messageId, text: 'Hi there', agreed: true });
  assert.equal(result.sent, false);
  assert.equal(result.rehearsal, true);
  assert.match(result.message, /本应发送/);
  assert.equal(result.intended, 'Hi there');
  assert.equal(sent.length, 0);
  const again = await call('snapshot');
  assert.equal(again.cards.length, 1);
});

test('没点同意不发送；同意后只发一次，并回读确认后才算完成', async () => {
  const { sent, call, events } = setup({ rehearsal: false });
  const snap = await call('refresh');
  const card = snap.cards[0];
  await assert.rejects(call('agree', { conversationId: card.conversationId, messageId: card.messageId, text: card.draft, agreed: false }), /同意/);
  assert.equal(sent.length, 0);
  const draft = 'Hi Jane,\n\nI’ll check the tracking for you.\n\nStudio';
  const result = await call('agree', { conversationId: card.conversationId, messageId: card.messageId, text: draft, agreed: true });
  assert.equal(result.confirmed, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, draft);
  const after = await call('snapshot');
  assert.equal(after.cards[0].status, 'sent');
  assert.equal(events.at(-1).unread, 0);
  const thread = await call('thread', { conversationId: '1001' });
  assert.equal(thread.conversation.messages.some(message => message.from === 'shop' && message.text === draft.replace(/\s+/g, ' ')), true);
});

test('回读对不上就停住，不能再发第二次', async () => {
  const session = { id: 'kefu-2', shop, shopRole: 'kefu', history: [] };
  const sent = [];
  const runtime = createKefuRuntime({
    handle() {}, notify() {}, sessions: () => [session],
  }, {
    autostart: false, rehearsal: () => false,
    async readShop() { return { chats: chats(), screenshot: shot }; },
    async deliver(request) { sent.push(request); return { submitted: true, thread: { messages: [{ from: 'buyer', text: 'Where is my order?' }] } }; },
  });
  const snap = await runtime.refresh(session);
  const card = snap.cards[0];
  const result = await runtime.agree(session, { conversationId: card.conversationId, messageId: card.messageId, text: 'Hi there', agreed: true });
  assert.equal(result.confirmed, false);
  assert.match(result.message, /不要重复发送/);
  assert.equal(sent.length, 1);
  await assert.rejects(runtime.agree(session, { conversationId: card.conversationId, messageId: card.messageId, text: 'Hi there', agreed: true }), /不要重复发送/);
  assert.equal(sent.length, 1);
});

test('暂不回复会清掉提醒，工具也不能绕过卡片直接发出去', async () => {
  const { session, sent, call } = setup({ rehearsal: false });
  const snap = await call('refresh');
  const card = snap.cards[0];
  const prepared = await tools[2].run({ sessionId: session.id, args: { conversationId: '1001', draft: 'Hi, I am checking it.' } });
  assert.equal(prepared.summary.sent, false);
  assert.equal(prepared.summary.draft, 'Hi, I am checking it.');
  assert.equal(sent.length, 0);
  const after = await call('dismiss', { conversationId: card.conversationId, messageId: prepared.summary.messageId });
  assert.equal(after.cards.length, 0);
  const again = await call('refresh');
  assert.equal(again.cards.length, 0);
});

test('环境关掉时保留已读到的聊天，不再产生新卡片', async () => {
  let open = true;
  const { call, notices } = setup({
    readShop: () => open
      ? { chats: chats(), screenshot: shot, warning: null }
      : { chats: [], screenshot: null, warning: 'AdsPower 里没有打开这家店', closed: true },
  });
  const first = await call('refresh');
  assert.equal(first.cards.length, 1);
  assert.equal(notices.length, 1);
  open = false;
  const second = await call('refresh');
  assert.equal(second.chats.length, 5);
  assert.equal(second.cards.length, 1);
  assert.equal(second.warning, null);
  assert.equal(notices.length, 1);
});

test('环境没开或连不上时不报错，开着后轮询会更新列表和已回复', async () => {
  let mode = 'closed';
  const { session, events, runtime, call } = setup({
    readShop: () => {
      if (mode === 'closed') return { chats: [], screenshot: null, warning: 'AdsPower 里没有打开这家店', closed: true };
      if (mode === 'down') throw Error('connect ECONNREFUSED 127.0.0.1:9222');
      return {
        chats: [{
          conversationId: '1001', buyerName: 'Jane',
          preview: mode === 'replied' ? 'Thanks, shipped' : 'Where is my order?',
          unread: mode !== 'replied', replied: mode === 'replied', updatedAt: mode === 'replied' ? 900 : 500, order: 0,
          messages: [{ id: 'm1', from: 'buyer', text: 'Where is my order?', at: 500 }],
        }],
        screenshot: null, warning: null,
      };
    },
  });
  const closed = await call('refresh');
  assert.equal(closed.warning, null);
  assert.equal(closed.chats.length, 0);
  assert.equal(events.length, 0);
  mode = 'open';
  await runtime.pollAll();
  const listed = runtime.snapshot(session);
  assert.equal(listed.warning, null);
  assert.equal(listed.chats[0].preview, 'Where is my order?');
  assert.equal(listed.chats[0].replied, false);
  assert.ok(events.some(event => event.data?.kind === 'kefu'));
  mode = 'replied';
  await runtime.pollAll();
  const next = runtime.snapshot(session);
  assert.equal(next.chats[0].replied, true);
  assert.equal(next.chats[0].preview, 'Thanks, shipped');
  assert.equal(next.warning, null);
  const before = events.length;
  mode = 'down';
  await runtime.pollAll();
  const quiet = runtime.snapshot(session);
  assert.equal(quiet.warning, null);
  assert.equal(quiet.chats[0].preview, 'Thanks, shipped');
  assert.equal(events.length, before);
});

test('买家又发了新消息，或这席已经不在，都不发送', async () => {
  const changed = setup({ thread: { messages: [{ id: 'm2', from: 'buyer', text: 'any update?' }] } });
  const snap = await changed.call('refresh');
  const card = snap.cards[0];
  const blocked = await changed.call('agree', { conversationId: card.conversationId, messageId: card.messageId, text: 'Hi there', agreed: true });
  assert.equal(blocked.sent, false);
  assert.match(blocked.message, /新消息/);
  assert.equal(changed.sent.length, 0);
  const gone = setup({ thread: { missing: true } });
  const older = await gone.call('refresh');
  const missing = await gone.call('agree', { conversationId: older.cards[0].conversationId, messageId: older.cards[0].messageId, text: 'Hi there', agreed: true });
  assert.match(missing.message, /读不到/);
  assert.equal(gone.sent.length, 0);
});

test('重新拟稿只改草稿，不发送；有订单物流单号时写进草稿', async () => {
  const { session, sent, call } = setup({
    orderHint: async () => ({ orderId: '999', tracking: 'YT1234567890', state: 'paid' }),
  });
  const snap = await call('refresh');
  assert.match(snap.cards[0].draft, /YT1234567890/);
  await tools[2].run({ sessionId: session.id, args: { conversationId: '1001', draft: 'Custom draft that must not be sent.' } });
  const reset = await call('redraft', { conversationId: '1001', messageId: snap.cards[0].messageId });
  assert.match(reset.cards[0].draft, /YT1234567890/);
  assert.equal(sent.length, 0);
});

test('点开只返回最近 3 条并且包含我的回复，中文用整句翻译', async () => {
  const seen = [];
  const { call } = setup({
    translate(texts) {
      seen.push(...texts);
      const map = new Map();
      for (const text of texts) {
        if (String(text).includes('Where is my order')) map.set(String(text), '我的订单在哪里？');
      }
      return map;
    },
    readShop: async () => ({
      chats: [{
        conversationId: '1001', buyerName: 'Jane Doe', preview: 'Where is my order?', unread: true,
        timeLabel: 'Dec 8', tags: ['Help request', 'unread'], updatedAt: 500, messages: [],
      }],
      screenshot: shot,
    }),
    thread: {
      messages: [
        { id: 'a', from: 'buyer', text: 'hello there' },
        { id: 'b', from: 'shop', text: 'my first reply' },
        { id: 'c', from: 'buyer', text: 'Where is my order?' },
        { id: 'd', from: 'shop', text: 'the tracking is on the way' },
      ],
    },
  });
  const snap = await call('refresh');
  assert.equal(snap.chats[0].buyerName, 'Jane Doe');
  assert.equal(snap.chats[0].previewZh, '我的订单在哪里？');
  assert.equal(snap.chats[0].timeLabel, 'Dec 8');
  assert.deepEqual(snap.chats[0].tags, ['Help request']);
  assert.equal(snap.cards[0].translation, '我的订单在哪里？');
  assert.equal(snap.cards[0].translationComplete, true);
  const opened = await call('thread', { conversationId: '1001' });
  assert.deepEqual(opened.conversation.messages.map(message => message.text), ['my first reply', 'Where is my order?', 'the tracking is on the way']);
  assert.equal(opened.conversation.messages.filter(message => message.from === 'shop').length, 2);
  assert.equal(opened.conversation.messages.find(message => message.text === 'Where is my order?').zh, '我的订单在哪里？');
  assert.equal(seen.some(text => String(text).includes('Where is my order')), true);
});

test('同一句中文只向模型要一次', async () => {
  let calls = 0;
  const translate = cachedTranslate(async texts => {
    calls += 1;
    const map = new Map();
    for (const text of texts) map.set(text, { zh: '整句中文', draft: 'Hi, I am checking it.', draftZh: '我正在帮你看。' });
    return map;
  });
  await translate(['Where is my order?']);
  await translate(['Where is my order?']);
  assert.equal(calls, 1);
  const { call } = setup({
    translate,
    readShop: async () => ({
      chats: [{ conversationId: '1001', buyerName: 'Jane', preview: 'Where is my order?', unread: true, messages: [{ id: 'm1', from: 'buyer', text: 'Where is my order?' }] }],
      screenshot: shot,
    }),
  });
  const snap = await call('refresh');
  assert.equal(snap.cards[0].translation, '整句中文');
  // 旧译文缓存仍能加载，但它的旧草稿不能盖过当前风格的拟稿。
  assert.match(snap.cards[0].draft, /^Hi Jane,/);
  assert.match(snap.cards[0].draftZh, /核对这张订单/);
  assert.equal(calls, 1);
});

test('译文记在磁盘上，换一次调用也不再问模型', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-tr-'));
  const file = path.join(dir, 'kefu-translations.json');
  let calls = 0;
  const invoke = async texts => {
    calls += 1;
    const map = new Map();
    for (const text of texts) map.set(text, '我的订单在哪里？');
    return map;
  };
  await cachedTranslate(invoke, { file })(['Where is my order?']);
  const again = await cachedTranslate(invoke, { file })(['Where is my order?']);
  assert.equal(calls, 1);
  assert.equal(again.get('Where is my order?'), '我的订单在哪里？');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.entries['Where is my order?'], '我的订单在哪里？');
  rmSync(dir, { recursive: true, force: true });
});

test('模型通道只收整句中文，中英夹杂不当成译文', async () => {
  const clis = [
    { id: 'codex', available: false, path: 'x', models: [{ id: 'hidden' }] },
    { id: 'claude', available: true, path: 'y', models: [{ id: 'sonnet' }, { id: 'default' }] },
  ];
  assert.equal(modelChoice(clis, 'claude:sonnet').model, 'sonnet');
  assert.equal(modelChoice(clis, 'missing').model, 'sonnet');
  const calls = [];
  const translated = await invokeModel(['Hello there', 'Bonjour, où est ma commande ?'], 'claude:sonnet', {
    clis,
    async run(options) {
      calls.push(options);
      options.event({ type: 'text-delta', text: '{"lines":["你好。","你好，我的订单在哪里？"],"draft":"I am checking it.","draftZh":"我正在查看。"}' });
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cli.id, 'claude');
  assert.equal(calls[0].model, 'sonnet');
  assert.deepEqual(calls[0].tools, []);
  assert.equal(translated.get('Hello there'), '你好。');
  assert.equal(translated.get('Bonjour, où est ma commande ?').zh, '你好，我的订单在哪里？');
  const ok = translationFromModelText(
    ['Where is my order?'],
    '{"lines":["我的订单在哪里？"],"draft":"I am checking it.","draftZh":"我正在查看。"}',
  );
  assert.deepEqual(ok.get('Where is my order?'), { zh: '我的订单在哪里？', draft: 'I am checking it.', draftZh: '我正在查看。' });
  const mixed = translationFromModelText(['Where is my order?'], '{"lines":["我的订单到哪了？ I need the 物流单号"]}');
  assert.equal(mixed.size, 0);
  const namedZh = '买家订的是 Blue Harmony Tea，物流是 FedEx Ground Economy。';
  assert.equal(acceptableZh(namedZh), namedZh);
  assert.equal(acceptableZh('我的订单到哪了？ I need the 物流单号'), '');
  const named = translationFromModelText(['Where is my Blue Harmony Tea?'], `{"lines":["${namedZh}"]}`);
  assert.equal(named.get('Where is my Blue Harmony Tea?'), namedZh);
  const { call } = setup({
    translate(texts) {
      const map = new Map();
      for (const text of texts) map.set(String(text), '我的订单到哪了？ I need the 物流单号');
      return map;
    },
    readShop: async () => ({
      chats: [{ conversationId: '1001', buyerName: 'Jane', preview: 'Where is my order? I need the tracking number.', unread: true, messages: [] }],
      screenshot: shot,
    }),
  });
  const snap = await call('refresh');
  assert.equal(snap.chats[0].previewZh, '');
  assert.equal(snap.chats[0].translationState, 'failed');
  assert.equal(snap.cards[0].translation, '');
  assert.equal(snap.cards[0].translationState, 'failed');
  assert.equal(snap.cards[0].draftZh.includes('I need'), false);
  const lib = readFileSync(new URL('../../lib/etsy-messages.mjs', import.meta.url), 'utf8');
  const main = readFileSync(new URL('./kefu.mjs', import.meta.url), 'utf8');
  assert.equal(lib.includes('googleapis'), false);
  assert.equal(main.includes('googleapis'), false);
  assert.equal(main.includes("from './agent/cli.mjs'"), false);
  assert.match(main, /import\('\.\/agent\/cli\.mjs'\)/);
  assert.match(main, /options\.run \|\| await loadRunCli\(\)/);
});

test('列表先露出原文和翻译中，模型回来后再换成整句中文', async () => {
  let during = null;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { session, call } = setup({
    translate: async () => {
      during = session.kefu.chats.map(chat => ({ preview: chat.preview, state: chat.translationState, zh: chat.previewZh }));
      await gate;
      return new Map([['Where is my order?', '我的订单在哪里？']]);
    },
    readShop: async () => ({
      chats: [{ conversationId: '1001', buyerName: 'Jane', preview: 'Where is my order?', unread: true, messages: [] }],
      screenshot: shot,
    }),
  });
  const pending = call('refresh');
  for (let i = 0; i < 20 && !during; i += 1) await Promise.resolve();
  assert.equal(during[0].preview, 'Where is my order?');
  assert.equal(during[0].state, 'pending');
  assert.equal(during[0].zh, '');
  release();
  const snap = await pending;
  assert.equal(snap.chats[0].previewZh, '我的订单在哪里？');
  assert.equal(snap.chats[0].translationState, 'ready');
});

test('含专有名词的译文写入磁盘，刷新和重启都不再问模型', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-keep-'));
  const file = path.join(dir, 'kefu-translations.json');
  const zh = '买家订的是 Blue Harmony Tea，物流是 FedEx Ground Economy。';
  let calls = 0;
  const translate = cachedTranslate(async texts => {
    calls += 1;
    const map = new Map();
    for (const text of texts) map.set(text, zh);
    return map;
  }, { file });
  const readShop = async () => ({
    chats: [{ conversationId: '1001', buyerName: 'Jane', preview: 'Where is my Blue Harmony Tea?', unread: true, updatedAt: 500, messages: [{ id: 'm1', from: 'buyer', text: 'Where is my Blue Harmony Tea?' }] }],
    screenshot: shot,
  });
  const { call } = setup({ translate, readShop });
  const snap = await call('refresh');
  assert.equal(snap.chats[0].translationState, 'ready');
  assert.equal(snap.chats[0].previewZh, zh);
  assert.equal(calls, 1);
  const again = await call('refresh');
  assert.equal(again.chats[0].previewZh, zh);
  assert.equal(again.chats[0].translationState, 'ready');
  assert.equal(again.cards[0].translation, zh);
  assert.equal(calls, 1);
  const revived = await cachedTranslate(async () => { calls += 1; return new Map(); }, { file })(['Where is my Blue Harmony Tea?']);
  assert.equal(revived.get('Where is my Blue Harmony Tea?'), zh);
  assert.equal(calls, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('已经译好的句子，下一轮模型失败也仍显示中文', async () => {
  let round = 0;
  const { call } = setup({
    translate(texts) {
      round += 1;
      const map = new Map();
      for (const text of texts) map.set(translationKey(text), round === 1 ? '订单已经发出。' : { translationState: 'failed' });
      return map;
    },
    readShop: async () => ({
      chats: [{ conversationId: '1001', buyerName: 'Jane', preview: 'Where is my order?', unread: true, messages: [{ id: 'm1', from: 'buyer', text: 'Where is my order?' }] }],
      screenshot: shot,
    }),
  });
  const first = await call('refresh');
  assert.equal(first.chats[0].previewZh, '订单已经发出。');
  const second = await call('refresh');
  assert.equal(second.chats[0].previewZh, '订单已经发出。');
  assert.equal(second.chats[0].translationState, 'ready');
  assert.equal(second.chats[0].messages[0].zh, '订单已经发出。');
  assert.equal(second.cards[0].translation, '订单已经发出。');
  assert.equal(second.cards[0].translationState, 'ready');
});

test('一次只译 8 句，还没轮到的显示翻译中，译完的不再问模型', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-batch-'));
  const file = path.join(dir, 'kefu-translations.json');
  const seen = [];
  const translate = cachedTranslate(async texts => {
    seen.push(texts.map(String));
    const map = new Map();
    for (const text of texts) map.set(text, '这是中文译文。');
    return map;
  }, { file });
  const readShop = async () => ({
    chats: [0, 1, 2].map(index => ({
      conversationId: String(3000 + index),
      buyerName: `Buyer ${index}`,
      preview: `preview ${index} asking about the order status`,
      unread: index === 0,
      updatedAt: 300 - index,
      messages: [0, 1, 2].map(n => ({ id: `b-${index}-${n}`, from: 'buyer', text: `detail ${index}-${n} about the package` })),
    })),
    screenshot: shot,
  });
  const { call } = setup({ translate, readShop });
  const snap = await call('refresh');
  assert.equal(seen[0].length, 8);
  assert.equal(snap.chats[0].translationState, 'ready');
  assert.equal(snap.chats[2].translationState, 'pending');
  assert.equal(snap.chats[2].messages.every(message => message.translationState === 'pending'), true);
  const states = snap.chats.flatMap(chat => [chat.translationState, ...chat.messages.map(message => message.translationState)]);
  assert.equal(states.includes('failed'), false);
  await call('refresh');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].some(text => seen[0].includes(text)), false);
  assert.equal(seen[1].length, 4);
  const done = await call('refresh');
  assert.equal(seen.length, 2);
  assert.equal(done.chats.every(chat => chat.translationState === 'ready'), true);
  assert.equal(done.chats[0].previewZh, '这是中文译文。');
  rmSync(dir, { recursive: true, force: true });
});

test('磁盘上已有的译文加载时不再过滤，摘要截断也不再问模型', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-old-'));
  const file = path.join(dir, 'kefu-translations.json');
  const full = `${'Please check order 99887766 for the Blue Harmony Tea. '.repeat(3)}Thanks.`;
  const stored = '我的订单到哪了？ I need the 物流单号';
  writeFileSync(file, JSON.stringify({ version: 1, entries: { [full]: stored } }), 'utf8');
  let calls = 0;
  const hit = await cachedTranslate(async () => { calls += 1; return new Map(); }, { file })([`${full.slice(0, 120)}…`]);
  assert.equal(calls, 0);
  assert.equal(hit.get(translationKey(full)), stored);
  rmSync(dir, { recursive: true, force: true });
});

test('翻译失败会退避后重试，不会写进磁盘', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-retry-'));
  const file = path.join(dir, 'kefu-translations.json');
  let now = 1_000_000;
  let calls = 0;
  const translate = cachedTranslate(async texts => {
    calls += 1;
    if (calls < 2) return new Map();
    return new Map([[texts[0], '订单在路上。']]);
  }, { file, now: () => now });
  const first = await translate(['Where is my order?']);
  assert.equal(first.get('Where is my order?').translationState, 'failed');
  const held = await translate(['Where is my order?']);
  assert.equal(calls, 1);
  assert.equal(held.get('Where is my order?').translationState, 'failed');
  now += 61_000;
  const second = await translate(['Where is my order?']);
  assert.equal(calls, 2);
  assert.equal(second.get('Where is my order?'), '订单在路上。');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(saved.entries['Where is my order?'], '订单在路上。');
  rmSync(dir, { recursive: true, force: true });
});

test('重新读到消息后清掉上次失败的提示', async () => {
  let fail = true;
  const { session, runtime, call } = setup({
    readShop: () => {
      if (fail) throw Error('no such frame: Browsing Context with id old not found');
      return { chats: chats(), screenshot: shot, warning: null };
    },
  });
  await runtime.pollAll();
  assert.match(session.kefu.warning, /no such frame/);
  fail = false;
  const again = await call('refresh');
  assert.equal(again.warning, null);
  assert.equal(again.chats.length, 5);
  assert.equal(again.chats[0].conversationId, '1001');
});

function flowerBrowsers(docs, calls, options = {}) {
  let generation = 0;
  function session() {
    generation += 1;
    const gen = generation;
    const tabs = () => docs.map(doc => ({ id: `${gen}:${doc.key}`, url: doc.url, key: doc.key }));
    return {
      async tabs() { return tabs().map(({ id, url }) => ({ id, url })); },
      async evaluate(id, expression) {
        const tab = tabs().find(item => item.id === id);
        if (!tab) throw Error(`no such frame: Browsing Context with id ${id} not found`);
        const doc = docs.find(item => item.key === tab.key);
        if (String(expression).includes('timeOrigin')) return doc.time;
        calls.push(`eval:${tab.key}`);
        const thread = /\/messages\/1731211124\/?$/.test(tab.url);
        return JSON.stringify(thread ? {
          ok: true, url: tab.url, conversationId: '1731211124', rows: [],
          messages: [{ id: 'm1', from: 'buyer', text: 'Where is my order?' }], api: null,
        } : {
          ok: true, url: tab.url, conversationId: null,
          rows: [{ conversationId: '1731211124', text: 'Where is my order?', label: 'conversation with Jane', unread: true }],
          messages: [], api: null,
        });
      },
      async send(method, params) {
        const tab = tabs().find(item => item.id === params?.context);
        if (!tab) throw Error(`no such frame: Browsing Context with id ${params?.context} not found`);
        if (method === 'browsingContext.captureScreenshot') {
          calls.push(`shot:${tab.key}`);
          if (options.captureError) throw Error(options.captureError);
          return { data: 'aaaa' };
        }
        if (method === 'browsingContext.navigate') {
          const doc = docs.find(item => item.key === tab.key);
          doc.url = params.url;
          doc.time = String(Number(doc.time) + 1);
          calls.push(`nav:${tab.key}`);
          return { url: params.url };
        }
        throw Error(method);
      },
      async createPage(url) {
        const key = `owned-${docs.length}`;
        docs.push({ key, url, time: '9' });
        calls.push(`create:${key}`);
        return { id: `${gen}:${key}`, url };
      },
    };
  }
  return {
    ads: {
      async discoverEnvs() { return [{ envId: 'shop-a', kernel: 'flower', bidiPort: 58554 }]; },
      async envTabs() {
        calls.push('envTabs');
        return docs.map(doc => ({ id: `stale-${doc.key}`, url: doc.url }));
      },
    },
    cdp: {},
    bidi: {
      documentTime, resolveBidiTab,
      async withBidi(_port, fn) { return fn(session()); },
    },
  };
}

test('FlowerBrowser 换了标签 id 后仍能读到消息和截图，不用上一次会话的 id', async () => {
  const calls = [];
  const docs = [
    { key: 'orders', url: 'https://www.etsy.com/your/orders/sold', time: '1' },
    { key: 'messages', url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav', time: '2' },
  ];
  const deps = liveDeps({ browsers: flowerBrowsers(docs, calls), wait: async () => {} });
  const read = await deps.readShop({ envId: 'shop-a' });
  assert.equal(read.chats[0].conversationId, '1731211124');
  assert.match(read.screenshot, /^data:image\/png;base64,aaaa$/);
  assert.equal(read.warning, null);
  const again = await deps.readShop({ envId: 'shop-a' });
  assert.equal(again.chats.length, 1);
  assert.match(again.screenshot, /^data:image\/png;base64,/);
  assert.equal(calls.includes('envTabs'), false);
  assert.deepEqual(calls.filter(item => item.startsWith('eval') || item.startsWith('shot')), ['eval:messages', 'shot:messages', 'eval:messages', 'shot:messages']);
});

test('客服列表行直接以人名开头，名字前没有首字母', () => {
  const panel = readFileSync(new URL('../renderer-orca/src/KefuPanel.tsx', import.meta.url), 'utf8');
  const card = readFileSync(new URL('../renderer-orca/src/KefuCard.tsx', import.meta.url), 'utf8');
  assert.equal(/\bfunction initial\b/.test(panel), false);
  assert.equal(panel.includes('initial('), false);
  assert.match(panel, /<span>\{chat\.buyerName\}/);
  assert.equal(/<h3>\{[^}]*initial/.test(card), false);
  assert.match(card, /<h3>\{card\.buyerName\}<\/h3>/);
  assert.match(panel, /刷新消息/);
  assert.match(panel, /shop-role-update/);
});

test('没有新消息时不调用截图，就算截图会失败也不提示', async () => {
  const calls = [];
  const docs = [
    { key: 'orders', url: 'https://www.etsy.com/your/orders/sold', time: '1' },
    { key: 'messages', url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav', time: '2' },
  ];
  const deps = liveDeps({ browsers: flowerBrowsers(docs, calls, { captureError: 'tab 关了' }), wait: async () => {} });
  const quiet = await deps.readShop({ envId: 'shop-a' }, { needsShot: () => false });
  assert.equal(quiet.chats[0].conversationId, '1731211124');
  assert.equal(quiet.screenshot, null);
  assert.equal(quiet.warning, null);
  assert.equal(calls.some(item => item.startsWith('shot')), false);
  const failed = await deps.readShop({ envId: 'shop-a' }, { needsShot: () => true });
  assert.equal(failed.screenshot, null);
  assert.equal(failed.warning, null);
  assert.deepEqual(calls.filter(item => item.startsWith('shot')), ['shot:messages']);
});

test('店铺环境没开或端口连不上时不读页面，也不带回错误', async () => {
  const quiet = liveDeps({
    browsers: {
      ads: { async discoverEnvs() { return []; } },
      cdp: {},
      bidi: { async withBidi() { throw Error('should not connect'); } },
    },
    wait: async () => {},
  });
  const closed = await quiet.readShop({ envId: 'shop-a' });
  assert.equal(closed.closed, true);
  assert.equal(closed.warning ?? null, null);
  assert.deepEqual(closed.chats, []);
  const down = liveDeps({
    browsers: {
      ads: { async discoverEnvs() { return [{ envId: 'shop-a', kernel: 'flower', bidiPort: 1 }]; } },
      cdp: {},
      bidi: { async withBidi() { throw Error('connect ECONNREFUSED 127.0.0.1:1'); } },
    },
    wait: async () => {},
  });
  const refused = await down.readShop({ envId: 'shop-a' });
  assert.equal(refused.closed, true);
  assert.equal(refused.warning ?? null, null);
  const broken = liveDeps({
    browsers: {
      ads: { async discoverEnvs() { return [{ envId: 'shop-a', kernel: 'flower', bidiPort: 1 }]; } },
      cdp: {},
      bidi: { async withBidi() { throw Error('no such frame: Browsing Context with id old not found'); } },
    },
    wait: async () => {},
  });
  await assert.rejects(broken.readShop({ envId: 'shop-a' }), /no such frame/);
});

test('FlowerBrowser 自己打开的消息页在下一次会话里按页面找回去，不新开、不改别人的标签', async () => {
  const calls = [];
  const docs = [{ key: 'orders', url: 'https://www.etsy.com/your/orders/sold', time: '1' }];
  const deps = liveDeps({ browsers: flowerBrowsers(docs, calls), wait: async () => {} });
  const read = await deps.readShop({ envId: 'shop-a' });
  assert.equal(read.chats[0].conversationId, '1731211124');
  assert.equal(calls.includes('envTabs'), false);
  const thread = await deps.readThread({ shop: { envId: 'shop-a' }, conversationId: '1731211124' });
  assert.equal(thread.messages[0].text, 'Where is my order?');
  assert.equal(calls.filter(item => item.startsWith('create')).length, 1);
  assert.equal(calls.includes('nav:orders'), false);
  assert.equal(calls.some(item => item.startsWith('nav:owned-')), true);
});

function chromiumSendBrowsers(calls, respond) {
  const docs = [];
  return {
    ads: {
      async discoverEnvs() { return [{ envId: 'shop-a', kernel: 'chromium', cdpPort: 1 }]; },
      async envTabs() { return docs.map(doc => ({ id: doc.id, url: doc.url, ws: doc.ws })); },
    },
    cdp: {
      async cdpEval(_ws, expression) {
        const source = String(expression);
        if (source.includes('readEtsyMessagePage')) {
          calls.push('read');
          return JSON.stringify({ ok: true, url: docs[0]?.url || '', conversationId: '1001', rows: [], messages: [{ from: 'shop', text: 'Hi there' }], api: null });
        }
        if (source.includes('.click')) {
          calls.push('compose');
          return JSON.stringify({ ok: true, submitted: true });
        }
        calls.push('ready');
        return JSON.stringify(respond(calls.filter(item => item === 'ready').length));
      },
      async withCdp(ws, fn) {
        return fn(async (method, params) => {
          if (method !== 'Page.navigate') throw Error(method);
          calls.push(`nav:${params.url}`);
          const doc = docs.find(item => item.ws === ws);
          doc.url = params.url;
          return {};
        });
      },
      async createBackgroundPage(_port, url) {
        calls.push('create');
        const doc = { id: 'owned', url, ws: 'ws://127.0.0.1/devtools/page/owned' };
        docs.push(doc);
        return { id: doc.id, url: doc.url, ws: doc.ws };
      },
    },
    bidi: {},
  };
}

async function withSend(run) {
  const previous = process.env.ORDER_ACTION_REHEARSAL;
  delete process.env.ORDER_ACTION_REHEARSAL;
  try { return await run(); }
  finally {
    if (previous === undefined) delete process.env.ORDER_ACTION_REHEARSAL;
    else process.env.ORDER_ACTION_REHEARSAL = previous;
  }
}

test('同意并发送会先打开聊天页，等到回复框出现才写入', async () => {
  await withSend(async () => {
    const calls = [];
    const deps = liveDeps({
      browsers: chromiumSendBrowsers(calls, count => (count >= 2
        ? { ready: true, retry: false, error: '' }
        : { ready: false, retry: true, error: '已打开 /messages/1001，但没有出现回复框，未发送' })),
      wait: async () => {},
    });
    const result = await deps.deliver({ shop: { envId: 'shop-a' }, conversationId: '1001', text: 'Hi there' });
    assert.equal(result.submitted, true);
    assert.equal(calls.includes('nav:https://www.etsy.com/messages/1001'), true);
    assert.deepEqual(calls.filter(item => item === 'ready' || item === 'compose'), ['ready', 'ready', 'compose']);
  });
});

test('回复框一直不出现或在垃圾消息里时不写入', async () => {
  await withSend(async () => {
    const calls = [];
    const missing = liveDeps({
      browsers: chromiumSendBrowsers(calls, () => ({ ready: false, retry: true, error: '已打开 /messages/1001，但没有出现回复框，未发送' })),
      wait: async () => {},
    });
    const result = await missing.deliver({ shop: { envId: 'shop-a' }, conversationId: '1001', text: 'Hi there' });
    assert.equal(result.submitted, false);
    assert.match(result.error, /没有出现回复框/);
    assert.equal(calls.includes('compose'), false);
    assert.equal(calls.filter(item => item === 'ready').length, 12);

    const spamCalls = [];
    const spam = liveDeps({
      browsers: chromiumSendBrowsers(spamCalls, () => ({ ready: false, retry: false, error: '这封在垃圾消息里，Etsy 没有回复框，未发送' })),
      wait: async () => {},
    });
    const blocked = await spam.deliver({ shop: { envId: 'shop-a' }, conversationId: '1001', text: 'Hi there' });
    assert.match(blocked.error, /垃圾消息/);
    assert.equal(spamCalls.filter(item => item === 'ready').length, 1);
    assert.equal(spamCalls.includes('compose'), false);
  });
});

const giftNote = 'Bonjour, c\'est un cadeau. Pourriez-vous faire un emballage soigné et graver des deux côtés ? J\'espère que ça ne prendra pas trop longtemps. Envoyez-moi une photo avant de l\'emballer, s\'il vous plaît.';

test('拟回复像真人：跟买家语言，点名回应，四种风格不同，不编造日期', () => {
  assert.deepEqual(REPLY_STYLES.map(item => item.id), ['warm', 'concise', 'lively', 'formal']);
  assert.equal(messageLanguage(giftNote), 'fr');
  assert.equal(messageLanguage('Where is my order?'), 'en');
  const drafts = REPLY_STYLES.map(item => composeReply({
    text: giftNote, buyerName: 'Camille Martin', shopName: 'North Kitchen', style: item.id,
  }));
  assert.equal(new Set(drafts.map(item => item.draft)).size, 4);
  for (const item of drafts) {
    assert.match(item.draft, /Camille/);
    assert.match(item.draft, /North Kitchen/);
    assert.match(item.draft, /cadeau/);
    assert.match(item.draft, /gravure sur les deux faces/);
    assert.match(item.draft, /emballage soigné/);
    assert.match(item.draft, /si une photo est possible avant l’emballage/);
    assert.match(item.draft, /délai/);
    assert.match(item.draftZh, /两面刻字|刻两面/);
    assert.match(item.draftZh, /能否在包装前拍照/);
    assert.equal(messageLanguage(item.draft), 'fr');
    assert.equal(/\b(demain|tomorrow|within \d+|dans \d+ jours?|三天|明天)\b/i.test(item.draft), false);
    assert.equal(item.draft.includes('gift'), false);
    assert.match(item.draftZh, /[一-鿿]/);
    assert.equal(/\b(I|the|and)\b/.test(item.draftZh), false);
  }
  assert.match(drafts[0].draft, /plaisir|Belle journée/);
  assert.match(drafts[1].draft, /bien reçu|Cadeau noté/);
  assert.match(drafts[2].draft, /Ça me fait plaisir/);
  assert.match(drafts[3].draft, /Cordialement/);
  const wrapping = composeReply({ text: 'Bonjour, merci pour un emballage soigné.' });
  assert.doesNotMatch(wrapping.draft, /photo/);
  assert.doesNotMatch(wrapping.draftZh, /照片|拍照/);
  assert.equal(messageLanguage('Hola, ¿podría añadir José al pedido?'), 'es');
  assert.equal(messageLanguage('Hi, could you engrave Chloé on the gift?'), 'en');
  assert.equal(composeReply({ text: '写真を送っていただけますか？' }).draft, '');
  assert.ok(acceptModelDraft('写真を送っていただけますか？', { draft: '写真について確認いたします。', draftZh: '我会核对拍照一事。' }));
  const tracking = composeReply({
    text: 'Where is my order?', hint: { orderId: '999', tracking: 'YT1234567890' }, buyerName: 'Jane', shopName: 'Studio', style: 'warm',
  });
  assert.match(tracking.draft, /tracking/i);
  assert.match(tracking.draft, /YT1234567890/);
  assert.match(tracking.draft, /Jane/);
  assert.match(tracking.draft, /Studio/);
  const prompt = replyPrompt({ style: 'warm', buyerName: 'Camille Martin', shopName: 'North Kitchen', hint: {} });
  assert.match(prompt, /温暖亲切/);
  assert.match(prompt, /法语/);
  assert.match(prompt, /不要编造/);
  assert.match(prompt, /Camille/);
  assert.match(prompt, /North Kitchen/);
  assert.match(replyPrompt({ style: 'lively' }), /热情活泼/);
  assert.match(replyPrompt({ style: 'formal' }), /正式礼貌/);
  assert.match(replyPrompt({ style: 'concise' }), /专业简洁/);
  assert.equal(acceptModelDraft(giftNote, { draft: 'Of course, we will send a photo.', draftZh: '我们会发照片。' }), null);
  const kept = acceptModelDraft(giftNote, { draft: 'Bonjour Camille, je prépare le cadeau avec soin.', draftZh: '我会用心准备这份礼物。' });
  assert.equal(kept.draft.includes('Bonjour'), true);
});

test('切换语言风格只重写草稿，不发送，并记住这家店', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-style-'));
  const styleFile = path.join(dir, 'kefu-reply-styles.json');
  const readShop = async () => ({
    chats: [{
      conversationId: '1001', buyerName: 'Camille', preview: giftNote, unread: true, updatedAt: 500,
      messages: [{ id: 'm1', from: 'buyer', text: giftNote }],
    }],
    screenshot: shot,
  });
  const first = setup({ styleFile, readShop });
  const snap = await first.call('refresh');
  assert.equal(snap.replyStyle, 'warm');
  assert.equal(snap.cards[0].replyStyle, 'warm');
  assert.equal(messageLanguage(snap.cards[0].draft), 'fr');
  const formal = await first.call('redraft', { conversationId: '1001', messageId: snap.cards[0].messageId, style: 'formal' });
  assert.equal(first.sent.length, 0);
  assert.equal(formal.replyStyle, 'formal');
  assert.equal(formal.cards[0].replyStyle, 'formal');
  assert.notEqual(formal.cards[0].draft, snap.cards[0].draft);
  assert.match(formal.cards[0].draft, /Cordialement/);
  const again = await first.call('redraft', { conversationId: '1001', messageId: snap.cards[0].messageId });
  assert.equal(again.cards[0].replyStyle, 'formal');
  assert.equal(first.sent.length, 0);
  const saved = JSON.parse(readFileSync(styleFile, 'utf8'));
  assert.equal(saved.shops['shop-a'], 'formal');
  const other = setup({ styleFile, readShop, boundShop: { envId: 'shop-b', shopName: 'Other Studio' } });
  const separate = await other.call('refresh');
  assert.equal(separate.cards[0].replyStyle, 'warm');
  assert.match(separate.cards[0].draft, /Other Studio$/);
  const second = setup({ styleFile, readShop });
  const revived = await second.call('refresh');
  assert.equal(revived.replyStyle, 'formal');
  assert.equal(revived.cards[0].replyStyle, 'formal');
  assert.match(revived.cards[0].draft, /Cordialement/);
  rmSync(dir, { recursive: true, force: true });
});

test('换风格和重新拟稿都调用模型，延迟返回的初稿不会覆盖新稿', async () => {
  const started = Promise.withResolvers();
  const initial = Promise.withResolvers();
  const calls = [];
  const { call, sent } = setup({
    draftReply(input) {
      calls.push(input.style);
      if (input.style === 'warm') {
        started.resolve();
        return initial.promise;
      }
      return { draft: 'Dear Jane, I’ll check your order.\n\nSincerely,\nStudio', draftZh: 'Jane，您好。我会核对您的订单。此致，Studio' };
    },
  });
  const refreshing = call('refresh');
  try {
    await started.promise;
    const { cards: [card] } = await call('snapshot');
    const ids = { conversationId: card.conversationId, messageId: card.messageId };
    const formal = await call('redraft', { ...ids, style: 'formal' });
    assert.match(formal.cards[0].draft, /\n\nSincerely,\nStudio$/);
    const regenerated = await call('redraft', ids);
    assert.equal(regenerated.cards[0].replyStyle, 'formal');
    assert.equal(regenerated.cards[0].draftRevision, 2);
  } finally {
    initial.resolve({ draft: 'Hi Jane, thanks for writing.', draftZh: 'Jane，谢谢你写信。' });
  }
  const { cards: [final] } = await refreshing;
  assert.equal(final.replyStyle, 'formal');
  assert.match(final.draft, /^Dear Jane/);
  assert.match(final.draftZh, /核对您的订单/);
  assert.deepEqual(calls, ['warm', 'formal', 'formal']);
  assert.deepEqual(sent, []);
});

test('模型若答成另一种语言就不用，同语言才换上，而且只问一次', async () => {
  let drafts = 0;
  const english = setup({
    draftReply() {
      drafts += 1;
      return { draft: 'Of course, we will send a photo and wrap the gift.', draftZh: '我们会拍照再包装。' };
    },
    readShop: async () => ({
      chats: [{ conversationId: '1001', buyerName: 'Camille', preview: giftNote, unread: true, messages: [{ id: 'm1', from: 'buyer', text: giftNote }] }],
      screenshot: shot,
    }),
  });
  const rejected = await english.call('refresh');
  assert.equal(drafts, 1);
  assert.equal(messageLanguage(rejected.cards[0].draft), 'fr');
  await english.call('refresh');
  assert.equal(drafts, 1);
  const french = setup({
    draftReply() {
      return { draft: 'Bonjour Camille, je prépare votre cadeau avec soin.', draftZh: '我会用心准备这份礼物。' };
    },
    readShop: async () => ({
      chats: [{ conversationId: '1001', buyerName: 'Camille', preview: giftNote, unread: true, messages: [{ id: 'm1', from: 'buyer', text: giftNote }] }],
      screenshot: shot,
    }),
  });
  const used = await french.call('refresh');
  assert.equal(used.cards[0].draft, 'Bonjour Camille, je prépare votre cadeau avec soin.');
  assert.equal(used.cards[0].draftZh, '我会用心准备这份礼物。');
  const clis = [{ id: 'claude', available: true, path: 'y', models: [{ id: 'sonnet' }] }];
  const got = await invokeDraft({
    original: giftNote, buyerName: 'Camille', shopName: 'North Kitchen', style: 'warm', modelId: 'claude:sonnet',
  }, {
    clis,
    async run(options) {
      assert.equal(options.tools.length, 0);
      assert.match(options.messages[0].content, /温暖亲切/);
      assert.match(options.messages[0].content, /不要编造/);
      options.event({ type: 'text-delta', text: '{"draft":"Bonjour Camille, avec plaisir.","draftZh":"你好，很乐意。"}' });
    },
  });
  assert.equal(got.draft, 'Bonjour Camille, avec plaisir.');
  assert.equal(draftFromModelText('{"draft":"Hi","draftZh":"I need the 物流"}'), null);
  assert.deepEqual(draftFromModelText('{"draft":"Hi, Jane!\\n\\nStudio","draftZh":"Jane，你好！Studio"}'), {
    draft: 'Hi, Jane!\n\nStudio', draftZh: 'Jane，你好！Studio',
  });
});

test('客服子智能体按买家名创建，永久导入完整记录与翻译，新消息自动落盘并带完整上下文生成建议回复', async t => {
  const prevDir = process.env.ORDER_ASSISTANT_SHOPS_DIR;
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-thread-sub-'));
  process.env.ORDER_ASSISTANT_SHOPS_DIR = dir;
  t.after(() => {
    if (prevDir === undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR = prevDir;
    rmSync(dir, { recursive: true, force: true });
  });

  const parent = { id: 'kefu-parent-1', shop: { envId: 'env-demo-kefu', name: 'Studio' }, shopRole: 'kefu', modelId: 'codex:gpt-5', history: [] };
  const allSessions = [parent];
  const handlers = new Map();
  const events = [];
  let threadReads = 0;
  let draftInputs = [];
  let remoteMessages = [
    { id: 'm1', from: 'shop', text: 'Here is your proof photo.', at: 1733890000000, timeLabel: '2:10 AM', dateLabel: 'Fri, Dec 11' },
    { id: 'm2', from: 'buyer', text: 'Fantastic! Approves. Please proceed.', at: 1733892600000, timeLabel: '2:54 AM', dateLabel: 'Fri, Dec 11' },
  ];

  const runtime = createKefuRuntime({
    handle(name, fn) { handlers.set(name, fn); },
    sessions: () => allSessions,
    createChildSession(parentSession, opts) {
      const child = {
        id: `child-${allSessions.length}`,
        taskParentId: parentSession.id,
        shop: parentSession.shop,
        shopRole: 'kefu',
        modelId: parentSession.modelId,
        title: opts.title,
        taskMeta: opts.taskMeta,
        history: [],
      };
      allSessions.push(child);
      return child;
    },
    saveSession() {},
    emitSessionEvent(sid, payload) { events.push({ sid, payload }); },
    notify(sid, data, unread) { events.push({ sid, notify: true, data, unread }); },
  }, {
    rehearsal: () => false,
    styleFile: path.join(dir, 'styles.json'),
    readShop: async () => ({
      chats: [{
        conversationId: '88812345',
        buyerName: 'Amy',
        preview: remoteMessages.at(-1).text,
        updatedAt: remoteMessages.at(-1).at,
        unread: true,
        tags: ['Delivered', 'Help request'],
        messages: remoteMessages,
      }],
    }),
    readThread: async () => {
      threadReads += 1;
      return { buyerName: 'Amy', messages: remoteMessages };
    },
    translate: async texts => {
      const map = new Map();
      for (const text of texts) {
        if (text.includes('proof')) map.set(translationKey(text), '这是您的效果图。');
        else if (text.includes('Fantastic')) map.set(translationKey(text), '太棒了！确认通过，请继续制作。');
        else if (text.includes('tracking')) map.set(translationKey(text), '能把物流单号发我吗？');
        else map.set(translationKey(text), `译文：${text}`);
      }
      return map;
    },
    draftReply: async input => {
      draftInputs.push(input);
      return {
        draft: `Hi Amy, thank you for confirming! We will proceed right away.\n\nStudio`,
        draftZh: '你好 Amy，谢谢确认！我们马上安排制作。Studio',
      };
    },
    deliver: async ({ text }) => {
      const sent = { id: 'm4', from: 'shop', text, at: 1733900000000, timeLabel: '4:00 AM', dateLabel: 'Fri, Dec 11' };
      remoteMessages = [...remoteMessages, sent];
      return { submitted: true, thread: { messages: remoteMessages } };
    },
  });

  // 1) 打开完整界面：创建以买家名命名的子智能体，导入全部记录 + 翻译并生成建议回复
  const opened = await handlers.get('openThread')({
    session: parent,
    payload: { conversationId: '88812345', buyerName: 'Amy', tags: ['Delivered'] },
  });
  assert.equal(threadReads, 1);
  assert.equal(allSessions.length, 2);
  const child = allSessions[1];
  assert.equal(child.title, 'Amy');
  assert.equal(child.taskParentId, parent.id);
  assert.equal(child.history.length, 2);
  assert.equal(child.history[0].role, 'user'); // 卖家（我）在右侧
  assert.equal(child.history[0].kefuMessage.zh, '这是您的效果图。');
  assert.equal(child.history[1].role, 'assistant'); // 买家在左侧
  assert.equal(child.history[1].kefuMessage.zh, '太棒了！确认通过，请继续制作。');
  assert.ok(opened.card?.draft.includes('Hi Amy'));
  assert.equal(draftInputs.at(-1).history?.length, 2);

  // 2) 再次点击打开完整界面：复用原本地永久记录，不重复创建子智能体，也不必重抓 ADS
  const reopened = await handlers.get('openThread')({
    session: parent,
    payload: { conversationId: '88812345', buyerName: 'Amy' },
  });
  assert.equal(reopened.sessionId, child.id);
  assert.equal(allSessions.length, 2);
  assert.equal(threadReads, 1);

  // 3) ADS 收到该买家新消息 -> 刷新时自动追加到 Amy 子智能体并生成新建议回复
  remoteMessages = [
    ...remoteMessages,
    { id: 'm3', from: 'buyer', text: 'Could you share the tracking number?', at: 1733896000000, timeLabel: '3:30 AM', dateLabel: 'Fri, Dec 11' },
  ];
  await runtime.refresh(parent);
  assert.equal(child.history.length, 3);
  assert.equal(child.history[2].role, 'assistant');
  assert.equal(child.history[2].kefuMessage.zh, '能把物流单号发我吗？');
  assert.equal(child.taskMeta.statusText, '有新消息');
  assert.equal(draftInputs.at(-1).history?.length, 3);

  // 4) 点击同意并发送 -> 确认回复后永久追加到右侧（user）记录
  const stateBefore = handlers.get('threadState')({ session: parent, callerSession: child, payload: { conversationId: '88812345' } });
  const sentRes = await handlers.get('agree')({
    session: parent,
    payload: { conversationId: '88812345', messageId: stateBefore.card.messageId, text: 'Hi Amy, here is your tracking update.', agreed: true },
  });
  assert.equal(sentRes.confirmed, true);
  assert.equal(child.history.length, 4);
  assert.equal(child.history[3].role, 'user');
  assert.equal(child.taskMeta.statusText, '已回复');
});

test('客服买家记忆：自动整合订单定制要求与国家、Etsy 喜好、人像侧写和客服规则，并带入 AI 生成回复', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-memory-'));
  const prevCache = process.env.ORDER_ASSISTANT_SHOPS_DIR;
  process.env.ORDER_ASSISTANT_SHOPS_DIR = dir;
  t.after(() => {
    if (prevCache === undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  });

  // 写入本地店铺订单缓存（含国家、定制要求与 Etsy 登录名）
  writeFileSync(cacheFilePath(), JSON.stringify({
    version: 1,
    shops: {
      'env-mem-1': {
        envId: 'env-mem-1',
        name: 'DemoKitchen',
        orders: [{
          orderId: '4299001122',
          orderedShort: 'Dec 11',
          status: '未发货',
          total: '$38.50',
          buyer: { name: 'Joan Smith', id: 'demo_buyer01', conversation: '/conversations/with/demo_buyer01' },
          address: { name: 'Joan Smith', city: 'Munich', state: 'BY', country: 'Germany' },
          shipping: { method: 'Standard', tracking: 'YT2500112233' },
          note: 'Christmas gift please',
          items: [{
            title: 'Personalized Wooden Whisk',
            sku: 'TKWHISK-01',
            quantity: 1,
            personalization: 'Font 3, Oma',
            props: [{ label: 'Color', value: 'Beechwood' }],
          }],
        }],
      },
    },
  }));

  const extracted = extractBuyerOrdersFromShopCache('env-mem-1', { buyerName: 'Joan' });
  assert.equal(extracted.orders.length, 1);
  assert.equal(extracted.orders[0].country, 'Germany');
  assert.equal(extracted.orders[0].items[0].personalization, 'Font 3, Oma');
  assert.equal(extracted.inferredLogin, 'demo_buyer01');
  assert.equal(cleanHtmlBreaks('Hello<br /><br />Need help'), 'Hello\n\nNeed help');

  const handlers = new Map();
  const parent = { id: 'kefu-mem', shop: { envId: 'env-mem-1', shopName: 'DemoKitchen' }, shopRole: 'kefu', modelId: 'codex:gpt-5.4' };
  const allSessions = [parent];
  const draftInputs = [];
  let favCalls = 0;
  let personaCalls = 0;

  createKefuRuntime({
    handle(name, fn) { handlers.set(name, fn); },
    sessions: () => allSessions,
    createChildSession(parentSession, opts) {
      const child = {
        id: `child-mem-${allSessions.length}`,
        taskParentId: parentSession.id,
        shop: parentSession.shop,
        shopRole: 'kefu',
        modelId: parentSession.modelId,
        title: opts.title,
        taskMeta: opts.taskMeta,
        history: [],
      };
      allSessions.push(child);
      return child;
    },
    saveSession() {},
    emitSessionEvent() {},
    notify() {},
  }, {
    rehearsal: () => false,
    styleFile: path.join(dir, 'styles.json'),
    readThread: async () => ({
      buyerName: 'Joan',
      buyerLogin: 'demo_buyer01',
      profileUrl: 'https://www.etsy.com/people/demo_buyer01',
      messages: [
        { id: 'jm1', from: 'buyer', text: 'Hallo,<br />kann es vor Weihnachten ankommen?', at: 1733890000000 },
      ],
    }),
    readFavorites: async ({ profileInput }) => {
      favCalls += 1;
      assert.match(profileInput, /demo_buyer01/);
      return {
        status: 'ready',
        profileUrl: 'https://www.etsy.com/people/demo_buyer01',
        items: ['Handmade Wooden Spoon', 'Christmas Baking Apron'],
        shops: ['WoodCraftDE'],
        summary: '公开收藏了 2 件商品',
      };
    },
    profilePersona: async ({ orders, favorites }) => {
      personaCalls += 1;
      assert.equal(orders[0].country, 'Germany');
      assert.equal(favorites.items.length, 2);
      return {
        language: '德语',
        traits: '客气直接，注重节前送达时效',
        concerns: '担心圣诞节前无法收到',
        preferences: '偏爱木质手工厨具与圣诞烘焙礼品',
        advice: '用德语明确说明物流现状，不承诺具体送达日期',
        summary: '德国买家，购买木质打蛋器作圣诞礼物，高度关注节前物流时效。',
      };
    },
    translate: async texts => new Map(texts.map(t => [translationKey(t), '你好，圣诞节前能送到吗？'])),
    draftReply: async input => {
      draftInputs.push(input);
      return {
        draft: 'Hallo Joan, ich prüfe den Versandstatus Ihrer Bestellung.\n\nDemoKitchen',
        draftZh: '你好 Joan，我会核对您订单的发货进度。DemoKitchen',
      };
    },
  });

  // 先保存本店客服设置
  const savedCfg = handlers.get('saveSettings')({
    session: parent,
    payload: { replyStyle: 'formal', customRules: '定制单不承诺具体送达日，可提供物流单号追踪。' },
  });
  assert.equal(savedCfg.replyStyle, 'formal');
  assert.match(savedCfg.customRules, /不承诺具体送达日/);

  // 打开 Joan 子智能体 -> 自动汇聚订单、喜好、人像侧写并带入 AI 生成回复
  const opened = await handlers.get('openThread')({
    session: parent,
    payload: { conversationId: '99123456', buyerName: 'Joan' },
  });
  assert.equal(favCalls, 1);
  assert.equal(personaCalls, 1);
  assert.equal(opened.thread.messages[0].text, 'Hallo,\nkann es vor Weihnachten ankommen?');
  assert.equal(opened.thread.memory.orders[0].country, 'Germany');
  assert.equal(opened.thread.memory.orders[0].items[0].personalization, 'Font 3, Oma');
  assert.equal(opened.thread.memory.favorites.items[0], 'Handmade Wooden Spoon');
  assert.match(opened.thread.memory.persona.summary, /德国买家/);

  // 验证 draftReply 收到的 buyerMemory 包含订单、定制、国家、画像侧写、喜好与店铺规则
  const lastDraftInput = draftInputs.at(-1);
  assert.match(lastDraftInput.buyerMemory, /Germany/);
  assert.match(lastDraftInput.buyerMemory, /Font 3, Oma/);
  assert.match(lastDraftInput.buyerMemory, /德国买家/);
  assert.match(lastDraftInput.buyerMemory, /Handmade Wooden Spoon/);
  assert.match(lastDraftInput.buyerMemory, /不承诺具体送达日/);

  // 验证 replyPrompt 会把 buyerMemory 写入 system prompt
  const promptText = replyPrompt({ style: 'formal', buyerName: 'Joan', shopName: 'DemoKitchen', buyerMemory: lastDraftInput.buyerMemory });
  assert.match(promptText, /Handmade Wooden Spoon/);
  assert.match(promptText, /Font 3, Oma/);

  // 保存店主备注并在 settingsState 中可查
  const afterNote = handlers.get('saveBuyerNote')({
    session: parent,
    payload: { conversationId: '99123456', customNote: '老客户，可优先加急打包' },
  });
  assert.equal(afterNote.threads.length, 1);
  assert.equal(afterNote.threads[0].memory.customNote, '老客户，可优先加急打包');
  assert.equal(personaFromModelText('{"summary":"测试画像","traits":"温和"}').summary, '测试画像');

  // 确认右侧栏过滤了已打开子智能体的 AI 回复卡，并存在「客服设置」面板标签
  const panelSrc = readFileSync(new URL('../renderer-orca/src/KefuPanel.tsx', import.meta.url), 'utf8');
  const panelsSrc = readFileSync(new URL('../renderer-orca/src/Panels.tsx', import.meta.url), 'utf8');
  assert.match(panelSrc, /!openedSubByConv\.has/);
  assert.match(panelsSrc, /kefu-settings/);
  assert.match(panelsSrc, /客服设置/);
});

test('AdsPower 未打开店铺时手动同步明确报错，收到买家新消息时子智能体自动更新', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kefu-autosync-'));
  const prevCache = process.env.ORDER_ASSISTANT_SHOPS_DIR;
  process.env.ORDER_ASSISTANT_SHOPS_DIR = dir;
  t.after(() => {
    if (prevCache === undefined) delete process.env.ORDER_ASSISTANT_SHOPS_DIR;
    else process.env.ORDER_ASSISTANT_SHOPS_DIR = prevCache;
    rmSync(dir, { recursive: true, force: true });
  });

  const handlers = new Map();
  const parent = { id: 'kefu-auto', shop: { envId: 'env-auto-1', shopName: 'DemoShop' }, shopRole: 'kefu', modelId: 'codex:gpt-5.4' };
  const allSessions = [parent];
  const emitted = [];
  const notified = [];
  let adsOpen = false;
  let delivered = 0;
  let threadMessages = [
    { id: 'm1', from: 'buyer', text: 'Hi, is this available?', at: 1733890000000 },
  ];

  const runtime = createKefuRuntime({
    handle(name, fn) { handlers.set(name, fn); },
    sessions: () => allSessions,
    createChildSession(parentSession, opts) {
      const child = {
        id: `child-auto-${allSessions.length}`,
        taskParentId: parentSession.id,
        shop: parentSession.shop,
        shopRole: 'kefu',
        modelId: parentSession.modelId,
        title: opts.title,
        taskMeta: opts.taskMeta,
        history: [],
      };
      allSessions.push(child);
      return child;
    },
    saveSession() {},
    emitSessionEvent(sessionId, payload) { emitted.push({ sessionId, payload }); },
    notify(sessionId, data, unread) { notified.push({ sessionId, data, unread }); },
  }, {
    rehearsal: () => false,
    styleFile: path.join(dir, 'styles.json'),
    isShopOpen: async () => adsOpen,
    deliver: async () => {
      delivered += 1;
      return { submitted: true, thread: { messages: [] } };
    },
    readShop: async () => {
      if (!adsOpen) return { chats: [], screenshot: null, closed: true };
      const latest = threadMessages[threadMessages.length - 1];
      const filler = [1, 2, 3, 4, 5].map(i => ({
        conversationId: String(80000 + i),
        buyerName: `Other ${i}`,
        preview: `Other message ${i}`,
        unread: false,
        updatedAt: latest.at + 10_000 + i,
        messages: [],
      }));
      const targetRow = {
        conversationId: '777001',
        buyerName: 'Clara',
        preview: latest.text,
        unread: false, // 即使在 Etsy 里已读，也能靠内容/时间变化自动更新
        updatedAt: latest.at,
        messages: [],
      };
      return {
        chats: filler,
        allChats: [...filler, targetRow],
        screenshot: null,
      };
    },
    readThread: async () => {
      if (!adsOpen) return { closed: true, reason: 'AdsPower 里没有打开这家店的浏览器窗口' };
      return {
        buyerName: 'Clara',
        messages: threadMessages,
      };
    },
    translate: async texts => new Map(texts.map(text => [translationKey(text), `译:${text}`])),
    draftReply: async input => ({
      draft: `Hi Clara, reply to: ${input.original}`,
      draftZh: `你好 Clara，已回复。`,
    }),
  });

  // 1) AdsPower 打开时先打开子智能体导入首条消息
  adsOpen = true;
  const opened = await handlers.get('openThread')({
    session: parent,
    payload: { conversationId: '777001', buyerName: 'Clara' },
  });
  assert.equal(opened.liveSynced, true);
  assert.equal(opened.thread.messages.length, 1);
  const child = allSessions.find(s => s.taskParentId === parent.id);

  // 2) 关闭 AdsPower 后点击「同步最新消息」「刷新订单与喜好」以及「同意并发送」，必须报错且状态标记为未连接
  adsOpen = false;
  const offlineSnap = await handlers.get('snapshot')({ session: parent });
  assert.equal(offlineSnap.adsConnected, false);
  const offlineState = await handlers.get('threadState')({ session: parent, callerSession: child, payload: { conversationId: '777001' } });
  assert.equal(offlineState.adsConnected, false);
  assert.ok(offlineState.card);
  await assert.rejects(
    () => handlers.get('agree')({ session: parent, payload: { conversationId: '777001', messageId: offlineState.card.messageId, text: 'Hi Clara', agreed: true } }),
    /AdsPower/,
  );
  assert.equal(delivered, 0);
  // 卡片草稿保留为 pending，不会被破坏成 stale
  const afterRejected = await handlers.get('threadState')({ session: parent, callerSession: child, payload: { conversationId: '777001' } });
  assert.equal(afterRejected.card?.status, 'pending');
  await assert.rejects(
    () => handlers.get('syncThread')({ session: parent, callerSession: child, payload: { conversationId: '777001' } }),
    /AdsPower/,
  );
  await assert.rejects(
    () => handlers.get('refreshBuyerMemory')({ session: parent, payload: { conversationId: '777001', fetchLive: true, refreshFavorites: true } }),
    /AdsPower/,
  );

  // 3) 重新打开 AdsPower 且买家发来第 2 条消息（即使排在第 6 位且未标未读），pollAll 自动同步并更新子智能体
  adsOpen = true;
  threadMessages = [
    ...threadMessages,
    { id: 'm2', from: 'buyer', text: 'Can you engrave my name?', at: 1733893600000 },
  ];
  emitted.length = 0;
  notified.length = 0;
  await runtime.pollAll();

  const onlineState = await handlers.get('threadState')({ session: parent, callerSession: child, payload: { conversationId: '777001' } });
  assert.equal(onlineState.adsConnected, true);
  assert.equal(child.history.filter(row => row.kefuMessage).length, 2);
  assert.equal(child.taskMeta.messageCount, 2);
  assert.equal(child.taskMeta.statusText, '有新消息');
  assert.ok(emitted.some(e => e.sessionId === child.id && e.payload?.type === 'history-reload'));
  assert.ok(notified.some(n => n.sessionId === child.id && n.data?.autoSynced === true && n.data?.newCount === 1));
});
