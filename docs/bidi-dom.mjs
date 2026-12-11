// Read-only: dump DOM structure of first Etsy order card
const port = process.argv[2] || '59313';
const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
let id = 0; const pending = new Map();
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.type === 'error' ? p.rej(new Error(m.error + ': ' + m.message)) : p.res(m.result); } };
const expr = `(() => {
  const cb = [...document.querySelectorAll('input[type=checkbox]')].filter(i => /Select this order/.test(i.getAttribute('aria-label')||'') || /Select this order/.test(i.closest('label')?.innerText||''));
  const out = { checkboxes: cb.length };
  // climb from first order number text to a container holding exactly one order number
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n, first=null; while ((n = walker.nextNode())) { if (/^#\\d{9,}$/.test(n.nodeValue.trim())) { first = n.parentElement; break; } }
  if (!first) return JSON.stringify(out);
  let el = first; while (el.parentElement && (el.parentElement.innerText.match(/#\\d{9,}/g)||[]).length <= 1) el = el.parentElement;
  out.containerTag = el.tagName; out.containerClass = el.className; out.attrs = [...el.attributes].map(a=>a.name+'='+a.value).join(' ');
  out.html = el.outerHTML.replace(/<svg[\\s\\S]*?<\\/svg>/g,'<svg/>').replace(/\\s(class|style)="[^"]*"/g, (m)=> m.length>80? m.slice(0,80)+'…"' : m).slice(0, 14000);
  return JSON.stringify(out);
})()`;
ws.onopen = async () => {
  try {
    await send('session.new', { capabilities: {} });
    const tree = await send('browsingContext.getTree', { maxDepth: 0 });
    const orders = tree.contexts.find(c => c.url.includes('/your/orders/sold'));
    const r = await send('script.evaluate', { expression: expr, target: { context: orders.context }, awaitPromise: false });
    const o = JSON.parse(r.result.value);
    console.log(o.checkboxes, o.containerTag, o.attrs); console.log(o.html);
    await send('session.end');
  } catch (err) { console.error('ERR', err.message); }
  ws.close();
};
