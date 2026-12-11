const port = process.argv[2] || '59313';
const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
let id = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.type === 'error' ? p.rej(new Error(m.error + ': ' + m.message)) : p.res(m.result); } };
ws.onerror = (e) => { console.error('ws error', e.message || e); process.exit(1); };
ws.onopen = async () => {
  try {
    const s = await send('session.new', { capabilities: {} });
    console.log('session', s.sessionId, s.capabilities?.browserName, s.capabilities?.browserVersion);
    const tree = await send('browsingContext.getTree', { maxDepth: 0 });
    for (const c of tree.contexts) console.log(c.context, c.url);
    const orders = tree.contexts.find(c => c.url.includes('/your/orders/sold'));
    if (orders) {
      const r = await send('script.evaluate', { expression: 'document.title + " | " + document.body.innerText.slice(0, 3000)', target: { context: orders.context }, awaitPromise: false });
      console.log('---ORDERS---\n' + r.result?.value);
    }
    await send('session.end');
  } catch (err) { console.error('ERR', err.message); }
  ws.close();
};
