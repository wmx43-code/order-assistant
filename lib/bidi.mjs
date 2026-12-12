// WebDriver BiDi 客户端（AdsPower FlowerBrowser / Firefox 内核）。
// 调用方提供固定的页面操作，用户参数仅作为数据传递。
// 同一个浏览器同一时间只能有一个 BiDi session，所以按端口串行（mutex），
// 并持久化活跃 sessionId，遇到异常重启/超时残留会话时可自动回收。

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { matchingTab } from './page-url.mjs';

const locks = new Map(); // String(port) -> Promise 链
const activeSessions = new Set();
const marionettePorts = new Map(); // String(bidiPort) -> Number(marionettePort)

export function registerBidiMarionettePort(bidiPort, marionettePort) {
  const b = Number(bidiPort);
  const m = Number(marionettePort);
  if (Number.isInteger(b) && b > 0 && Number.isInteger(m) && m > 0) {
    marionettePorts.set(String(b), m);
  }
}

// 通过 Firefox 同进程的 Marionette 端口发送标准 WebDriver:DeleteSession，
// 无需重启浏览器或关闭任何标签页，即可安全释放异常残留的孤儿 WebDriver BiDi 会话。
export function reapBidiViaMarionette(marionettePort, { timeoutMs = 3000 } = {}) {
  const port = Number(marionettePort);
  if (!Number.isInteger(port) || port <= 0) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    let sent = false;
    let buf = Buffer.alloc(0);
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      resolve(ok);
    };
    const sock = net.createConnection({ host: '127.0.0.1', port });
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    sock.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const colon = buf.indexOf(0x3a); // ':'
        if (colon < 0) break;
        const len = Number(buf.subarray(0, colon).toString('ascii'));
        if (!Number.isInteger(len) || len <= 0 || len > 1024 * 1024) return finish(false);
        if (buf.length < colon + 1 + len) break;
        const body = buf.subarray(colon + 1, colon + 1 + len).toString('utf8');
        buf = buf.subarray(colon + 1 + len);
        let parsed;
        try { parsed = JSON.parse(body); } catch { return finish(false); }
        if (!sent) {
          if (parsed?.applicationType !== 'gecko') return finish(false);
          sent = true;
          const payload = JSON.stringify([0, 1, 'WebDriver:DeleteSession', {}]);
          sock.write(`${Buffer.byteLength(payload)}:${payload}`);
        } else {
          // Marionette response tuple: [1, msgId, error, result]
          const ok = Array.isArray(parsed) && parsed[0] === 1 && parsed[1] === 1 && parsed[2] === null;
          return finish(ok);
        }
      }
    });
    sock.on('error', () => finish(false));
    sock.on('close', () => finish(false));
  });
}

function portKey(port) {
  return String(port);
}

function sessionsFile() {
  return process.env.ORDER_WORKBENCH_BIDI_SESSIONS_FILE || path.join(os.tmpdir(), 'order-workbench-bidi-sessions.json');
}

function readPersistedSessions() {
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionsFile(), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedSessions(map) {
  const file = sessionsFile();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {}
}

export function rememberBidiSession(port, sessionId) {
  if (!sessionId || typeof sessionId !== 'string') return;
  const map = readPersistedSessions();
  map[portKey(port)] = { sessionId, pid: process.pid, updatedAt: Date.now() };
  writePersistedSessions(map);
}

export function forgetBidiSession(port, sessionId = null) {
  const key = portKey(port);
  const map = readPersistedSessions();
  if (!map[key]) return;
  if (sessionId && map[key].sessionId !== sessionId) return;
  delete map[key];
  writePersistedSessions(map);
}

export function savedBidiSessionId(port) {
  const entry = readPersistedSessions()[portKey(port)];
  return typeof entry?.sessionId === 'string' && entry.sessionId ? entry.sessionId : null;
}

export function isMaxBidiSessionsError(error) {
  return /Maximum number of active sessions|Session already started/i.test(String(error?.message || error || ''));
}

export function withPortLock(port, fn) {
  const key = portKey(port);
  const prev = locks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  locks.set(key, run.catch(() => {}));
  return run;
}

function waitForSocketClose(ws, timeoutMs = 400) {
  if (!ws || ws.readyState === 3 /* CLOSED */) return Promise.resolve();
  return new Promise(resolve => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    ws.addEventListener?.('close', finish, { once: true });
    try { ws.close(); } catch { finish(); }
  });
}

// 连接到已知残留 sessionId 的 BiDi 端点并发送 session.end，释放被占用的单会话槽。
export async function reapSavedBidiSession(port, { timeoutMs = 3000, WebSocketImpl = WebSocket } = {}) {
  const sessionId = savedBidiSessionId(port);
  if (!sessionId) return false;
  const url = `ws://127.0.0.1:${port}/session/${encodeURIComponent(sessionId)}`;
  let ws;
  const reaped = await new Promise(resolve => {
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    timer.unref?.();
    try {
      ws = new WebSocketImpl(url);
    } catch {
      finish(false);
      return;
    }
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'session.end', params: {} }));
      } catch {
        finish(false);
      }
    };
    ws.onmessage = e => {
      try {
        const m = JSON.parse(e.data);
        if (m.id === 1) finish(m.type === 'success');
      } catch {}
    };
    ws.onerror = () => finish(false);
    ws.onclose = () => finish(false);
  });
  await waitForSocketClose(ws, 300);
  forgetBidiSession(port, sessionId);
  return reaped;
}

export class BidiSession {
  constructor(port, { timeoutMs = 8000, WebSocketImpl = WebSocket } = {}) {
    this.port = port;
    this.timeoutMs = timeoutMs;
    this.WebSocketImpl = WebSocketImpl;
    this.id = 0;
    this.pending = new Map();
    this.ws = null;
    this.started = false;
    this.sessionId = null;
    this.createdContexts = new Set();
  }

  open() {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      const ws = new this.WebSocketImpl(`ws://127.0.0.1:${this.port}/session`);
      this.ws = ws;
      const finishReject = err => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };
      const timer = setTimeout(() => {
        timedOut = true;
        finishReject(new Error(`BiDi 连接超时 (port ${this.port})`));
        try { ws.close(); } catch {}
      }, this.timeoutMs);
      ws.onopen = async () => {
        if (timedOut) {
          try { ws.close(); } catch {}
          return;
        }
        try {
          const result = await this.send('session.new', { capabilities: {} });
          this.sessionId = typeof result?.sessionId === 'string' ? result.sessionId : null;
          this.started = true;
          if (this.sessionId) rememberBidiSession(this.port, this.sessionId);
          if (timedOut) {
            await this.close();
            return;
          }
          activeSessions.add(this);
          settled = true;
          clearTimeout(timer);
          resolve(this);
        } catch (e) {
          try { ws.close(); } catch {}
          finishReject(e);
        }
      };
      ws.onerror = () => finishReject(new Error(`BiDi 无法连接 127.0.0.1:${this.port}`));
      ws.onclose = () => {
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.rej(new Error('BiDi 连接已关闭'));
        }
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

  async send(method, params = {}, timeoutOverride) {
    if (method === 'browsingContext.close' && !this.createdContexts.has(params.context)) {
      const reason = `已拒绝关闭非本会话创建的 FlowerBrowser 标签（${params.context}）`;
      console.warn(reason);
      throw Error(reason);
    }
    const ms = timeoutOverride ?? this.timeoutMs;
    const result = await new Promise((res, rej) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`BiDi ${method} 超时`)); }, ms);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
    if (method === 'browsingContext.create') this.createdContexts.add(result.context);
    if (method === 'browsingContext.close') this.createdContexts.delete(params.context);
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
    const r = await this.send('script.evaluate', { expression, target: { context: contextId, ...(sandbox ? { sandbox } : {}) }, awaitPromise });
    if (r.type === 'exception') throw new Error('页面脚本异常: ' + (r.exceptionDetails?.text || 'unknown'));
    return r.result?.value;
  }

  async close() {
    activeSessions.delete(this);
    let ended = false;
    if (this.started && this.ws?.readyState === 1 /* OPEN */) {
      try {
        await this.send('session.end', {}, Math.min(this.timeoutMs, 3000));
        ended = true;
      } catch {}
    }
    await waitForSocketClose(this.ws, 400);
    if (ended) {
      this.started = false;
      forgetBidiSession(this.port, this.sessionId);
    } else if (this.started && this.sessionId) {
      // session.end 未确认完成，先尝试用 sessionId 单独补发一次回收，避免残留会话锁死浏览器。
      this.started = false;
      await reapSavedBidiSession(this.port, { WebSocketImpl: this.WebSocketImpl }).catch(() => {});
    }
  }
}

export async function closeActiveBidiSessions() {
  await Promise.allSettled([...activeSessions].map(s => s.close()));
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

// 一次性：连接 -> 执行 fn(session) -> 关闭。按端口串行，并自动重试/回收残留会话。
export function withBidi(port, fn, opts = {}) {
  const retryDelays = Array.isArray(opts.retryDelays) ? opts.retryDelays : [350, 800];
  return withPortLock(port, async () => {
    let reapedSaved = false;
    let reapedMarionette = false;
    let lastError;
    for (let attempt = 0; attempt <= retryDelays.length + 1; attempt++) {
      const s = new BidiSession(port, opts);
      try {
        await s.open();
      } catch (error) {
        if (!isMaxBidiSessionsError(error)) throw error;
        lastError = error;
        if (!reapedSaved && savedBidiSessionId(port)) {
          reapedSaved = true;
          const reaped = await reapSavedBidiSession(port, { WebSocketImpl: opts.WebSocketImpl || WebSocket });
          if (reaped) continue;
        }
        if (attempt < retryDelays.length) {
          await delay(retryDelays[attempt]);
          continue;
        }
        const mPort = opts.marionettePort ?? marionettePorts.get(portKey(port));
        if (!reapedMarionette && mPort) {
          reapedMarionette = true;
          const reaped = await reapBidiViaMarionette(mPort);
          if (reaped) {
            forgetBidiSession(port);
            continue;
          }
        }
        throw Object.assign(
          new Error('AdsPower 浏览器（FlowerBrowser）存在残留的旧调试会话，请重启该店铺的 AdsPower 浏览器窗口后重试。'),
          { code: 'BIDI_MAX_SESSIONS', cause: lastError },
        );
      }
      try {
        return await fn(s);
      } finally {
        await s.close();
      }
    }
    throw lastError;
  });
}
