// 本地订单工作台后端（零依赖，Node >= 22）。只监听 127.0.0.1。
// 对 AdsPower 浏览器页面全程只读：不点击、不输入、不导航。
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, rootDir } from './lib/config.mjs';
import { listEnvs, discoverEnvs, adsApiStatus } from './lib/ads.mjs';
import { readEtsyOrders } from './lib/etsy-extract.mjs';
import { dxmPage, dxmStatus, dxmSnapshot, launchEdge, dxmSearch, compareOrders } from './lib/dxm.mjs';
import { browserOpen } from './lib/browser.mjs';

const cfg = loadConfig();
const PUBLIC = path.join(rootDir, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

// ---------- 订单读取（带缓存 + 并发合并） ----------
let chosenEnvId = cfg.ads.defaultEnvId || null;
let cache = { at: 0, key: '', value: null };
let inflight = null;

async function pickEnv(envId) {
  const envs = await discoverEnvs();
  if (envId) return envs.find(e => e.envId === envId) || null;
  if (chosenEnvId) { const e = envs.find(x => x.envId === chosenEnvId); if (e) return e; }
  // 自动选：第一个开着 Etsy 订单页的环境
  const listed = await listEnvs(cfg, { force: true });
  const hit = listed.find(e => e.etsyOrdersTab);
  if (hit) { chosenEnvId = hit.envId; return envs.find(e => e.envId === hit.envId); }
  return null;
}

export async function getOrders({ envId = null, maxAgeMs = 3000 } = {}) {
  const key = envId || '';
  if (cache.value && cache.key === key && Date.now() - cache.at < maxAgeMs) return cache.value;
  if (inflight && inflight.key === key) return inflight.p;
  const p = (async () => {
    const env = await pickEnv(envId);
    if (!env) throw Object.assign(new Error(envId ? `找不到环境 ${envId}（AdsPower 里没打开？）` : '没有发现打开着 Etsy 订单页的 AdsPower 环境'), { code: 'NO_ENV' });
    try {
      const value = await readEtsyOrders(cfg, env);
      cache = { at: Date.now(), key, value };
      return value;
    } catch (e) { if (e.code === 'NO_ORDERS_TAB' && !envId) chosenEnvId = cfg.ads.defaultEnvId || null; throw e; }
  })();
  inflight = { key, p };
  try { return await p; } finally { inflight = null; }
}

// ---------- SSE ----------
const clients = new Set();
let timer = null;
let lastIds = null;
let lastSig = '';

function sse(res, event, data) { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
function broadcast(event, data) { for (const c of clients) sse(c.res, event, data); }

async function tick() {
  try {
    const snap = await getOrders({ maxAgeMs: 0 });
    const ids = snap.orders.map(o => o.orderId);
    const added = lastIds ? ids.filter(i => !lastIds.includes(i)) : [];
    const removed = lastIds ? lastIds.filter(i => !ids.includes(i)) : [];
    const sig = JSON.stringify(snap.orders);
    const changed = lastSig !== '' && sig !== lastSig;
    lastIds = ids; lastSig = sig;
    broadcast('orders', { ts: Date.now(), changed, added, removed, snapshot: snap });
  } catch (e) {
    broadcast('problem', { ts: Date.now(), code: e.code || 'ERR', message: e.message });
  }
}
function startPolling() { if (!timer) { tick(); timer = setInterval(tick, cfg.pollMs); } }
function stopPolling() { if (timer && clients.size === 0) { clearInterval(timer); timer = null; lastIds = null; lastSig = ''; } }

// ---------- HTTP ----------
const json = (res, code, body) => { const s = JSON.stringify(body); res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(s); };

function hostOk(req) {
  const h = (req.headers.host || '').replace(/:\d+$/, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
}

async function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) return json(res, 403, { error: 'forbidden' });
  try {
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  } catch { json(res, 404, { error: 'not found' }); }
}

const server = http.createServer(async (req, res) => {
  if (!hostOk(req)) return json(res, 403, { error: 'bad host' });
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return json(res, 403, { error: 'bad origin' });
    }
    if (p === '/api/health') return json(res, 200, { ok: true, time: new Date().toISOString(), pollMs: cfg.pollMs, sseClients: clients.size });
    if (p === '/api/ads/envs') return json(res, 200, { api: await adsApiStatus(cfg), envs: await listEnvs(cfg, { force: url.searchParams.get('refresh') === '1' }) });
    if (p === '/api/etsy/orders') {
      const snap = await getOrders({ envId: url.searchParams.get('env'), maxAgeMs: url.searchParams.get('fresh') === '1' ? 0 : 3000 });
      return json(res, 200, snap);
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('retry: 3000\n\n');
      const client = { res };
      clients.add(client);
      sse(res, 'hello', { pollMs: cfg.pollMs });
      req.on('close', () => { clients.delete(client); stopPolling(); });
      startPolling();
      return;
    }
    if (p === '/api/dxm/status') return json(res, 200, await dxmStatus(cfg));
    if (p === '/api/dxm/snapshot') return json(res, 200, await dxmSnapshot(cfg));
    if (p === '/api/dxm/launch' && req.method === 'POST') {
      if (process.platform === 'darwin') {
        const { launched } = await browserOpen(cfg);
        return json(res, 200, { launched, status: await dxmStatus(cfg) });
      }
      const st = await dxmStatus(cfg);
      if (st.edgeRunning) {
        await dxmPage(cfg);
        return json(res, 200, { launched: false, reason: 'Edge 已在运行', status: st.dxmTab ? st : await dxmStatus(cfg) });
      }
      return json(res, 200, await launchEdge(cfg));
    }
    // 在店小秘里按订单号查单（只读）
    if (p === '/api/dxm/search') return json(res, 200, await dxmSearch(cfg, url.searchParams.get('orderId')));
    // 按订单号核对 Etsy 合并列表与店小秘，省略订单号时核对列表第一单。
    if (p === '/api/compare') {
      const id = url.searchParams.get('orderId');
      const snap = await getOrders({ envId: url.searchParams.get('env'), maxAgeMs: 0 });
      const o = id ? snap.orders.find(x => x.orderId === id) : snap.orders[0];
      if (!o) return json(res, snap.complete ? 404 : 503, { error: snap.complete ? 'Etsy 订单列表中没有目标订单' : '已取得的部分订单中未找到目标',
        reportedCount: snap.reportedCount, actualCount: snap.actualCount, complete: snap.complete, warnings: snap.warnings, pages: snap.pages });
      const dxm = await dxmSearch(cfg, o.orderId);
      return json(res, 200, { orderId: o.orderId, pageCount: snap.pageCount, pages: snap.pages, reportedCount: snap.reportedCount,
        actualCount: snap.actualCount, complete: snap.complete, warnings: snap.warnings, etsy: o, dxm, compare: dxm.found ? compareOrders(o, dxm) : null });
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'unknown api' });
    return serveStatic(req, res, p);
  } catch (e) {
    const code = e.code === 'NO_ENV' || e.code === 'NO_ORDERS_TAB' ? 404 : e.code === 'BAD_ORDER_NO' ? 400 : String(e.code || '').startsWith('DXM_') ? 503 : 500;
    json(res, code, { error: e.message, code: e.code || 'ERR' });
  }
});

server.listen(cfg.port, cfg.host, () => console.log(`order-workbench: http://${cfg.host}:${cfg.port}`));
server.on('error', (e) => { console.error(e.message); process.exit(1); });
