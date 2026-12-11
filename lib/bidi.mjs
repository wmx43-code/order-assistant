// WebDriver BiDi 客户端（AdsPower FlowerBrowser / Firefox 内核）。
// 调用方提供固定的页面操作，用户参数仅作为数据传递。
// 同一个浏览器同一时间只能有一个 BiDi session，所以按端口串行（mutex）。

import { matchingTab } from './page-url.mjs';

const locks = new Map(); // port -> Promise 链

export function withPortLock(port, fn) {
  const prev = locks.get(port) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  locks.set(port, run.catch(() => {}));
  return run;
}

export class BidiSession {
  constructor(port, { timeoutMs = 8000 } = {}) {
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.id = 0;
    this.pending = new Map();
    this.ws = null;
    this.started = false;
    this.createdContexts = new Set();
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.port}/session`);
      this.ws = ws;
      const timer = setTimeout(() => { reject(new Error(`BiDi 连接超时 (port ${this.port})`)); try { ws.close(); } catch {} }, this.timeoutMs);
      ws.onopen = async () => {
        try {
          await this.send('session.new', { capabilities: {} });
          this.started = true;
          clearTimeout(timer);
          resolve(this);
        } catch (e) { clearTimeout(timer); try { ws.close(); } catch {} reject(e); }
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error(`BiDi 无法连接 127.0.0.1:${this.port}`)); };
      ws.onclose = () => {
        for (const p of this.pending.values()) p.rej(new Error('BiDi 连接已关闭'));
        this.pending.clear();
      };
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id); this.pending.delete(m.id);
          clearTimeout(p.timer);
          if (m.type === 'error') p.rej(new Error(`${m.error}: ${m.message}`)); else p.res(m.result);
        }
      };
    });
  }

  async send(method, params = {}) {
    if(method==='browsingContext.close'&&!this.createdContexts.has(params.context)){
      const reason=`已拒绝关闭非本会话创建的 FlowerBrowser 标签（${params.context}）`;
      console.warn(reason);throw Error(reason);
    }
    const result=await new Promise((res, rej) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`BiDi ${method} 超时`)); }, this.timeoutMs);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
    if(method==='browsingContext.create')this.createdContexts.add(result.context);
    if(method==='browsingContext.close')this.createdContexts.delete(params.context);
    return result;
  }

  async tabs() {
    const tree = await this.send('browsingContext.getTree', { maxDepth: 0 });
    return tree.contexts.map(c => ({ id: c.context, url: c.url }));
  }

  async pageForUrl(url) {
    const existing = matchingTab(await this.tabs(), url);
    return existing || this.createPage(url);
  }

  async createPage(url) {
    const { context } = await this.send('browsingContext.create', { type: 'tab', background: true });
    try {
      const page = await this.send('browsingContext.navigate', { context, url, wait: 'interactive' });
      return { id: context, url: page.url };
    } catch (error) {
      await this.send('browsingContext.close', { context }).catch(() => {});
      throw error;
    }
  }

  // 表达式必须返回字符串（通常是 JSON.stringify(...)）
  async evaluate(contextId, expression, sandbox, awaitPromise = false) {
    const r = await this.send('script.evaluate', { expression, target: { context: contextId, ...(sandbox ? {sandbox} : {}) }, awaitPromise });
    if (r.type === 'exception') throw new Error('页面脚本异常: ' + (r.exceptionDetails?.text || 'unknown'));
    return r.result?.value;
  }

  async close() {
    try { if (this.started) await this.send('session.end'); } catch {}
    try { this.ws?.close(); } catch {}
  }
}

// FlowerBrowser 每次 session.new 都分配新的 browsing context id。
// 上一次会话留下的 id 不能再用；同一张标签要靠网址和 performance.timeOrigin 对上。
export async function documentTime(session, contextId) {
  try {
    const value = await session.evaluate(contextId, 'String(performance.timeOrigin)');
    if (value == null || value === '') return null;
    return String(value);
  } catch {
    return null;
  }
}

export async function resolveBidiTab(session, hint, tabs) {
  const list = Array.isArray(tabs) ? tabs : await session.tabs();
  if (hint?.id) {
    const current = list.find(tab => tab?.id === hint.id);
    if (current) return current;
  }
  if (!hint?.url) return null;
  const candidates = list.filter(tab => tab?.url === hint.url);
  if (hint.time != null && hint.time !== '') {
    const wanted = String(hint.time);
    const matched = [];
    for (const candidate of candidates) {
      if (await documentTime(session, candidate.id) === wanted) matched.push(candidate);
    }
    if (matched.length === 1) return matched[0];
    if (matched.length > 1) throw Object.assign(new Error('有多个相同的页面，请重新选择标签'), { code: 'BIDI_TAB_AMBIGUOUS' });
    return null;
  }
  return candidates.length === 1 ? candidates[0] : null;
}

// 一次性：连接 -> 执行 fn(session) -> 关闭。按端口串行。
export function withBidi(port, fn, opts) {
  return withPortLock(port, async () => {
    const s = new BidiSession(port, opts);
    await s.open();
    try { return await fn(s); } finally { await s.close(); }
  });
}
