// AdsPower 环境发现：不依赖 API Key，直接读进程命令行 + 浏览器配置目录里的端口文件。
//  - FlowerBrowser(Firefox 内核)：--marionette，BiDi 端口在 <profile>\WebDriverBiDiServer.json
//  - Chromium 内核(SunBrowser 等)：--remote-debugging-port=N；N=0 表示随机端口，
//    实际端口在 <profile>\DevToolsActivePort 第一行（浏览器退出时删除该文件）
// 有 API Key 时（config.json 的 ads.apiKey）额外取环境名称/分组，纯增强，失败不影响发现。
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { registerBidiMarionettePort, withBidi } from './bidi.mjs';
import { cdpPages, cdpAlive } from './cdp.mjs';

let procCache = { at: 0, value: [] };

export function parsePsOutput(stdout) {
  const out = [];
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const cmd = match[2].trim();
    if (!/adspower/i.test(cmd) || / --type=| -contentproc/i.test(cmd)) continue;
    if (!/flowerbrowser|sunbrowser|chrome|chromium|firefox/i.test(cmd)) continue;
    const exeMatch = cmd.match(/(?:^|[\\/])([^\\/\s]+(?:browser|chrome|chromium|firefox)[^\\/\s]*)/i);
    out.push({ ProcessId: pid, Name: exeMatch?.[1] || 'browser', CommandLine: cmd });
  }
  return out;
}

function listProcesses() {
  if (process.platform !== 'win32') {
    return new Promise((resolve) => {
      execFile('ps', ['-axww', '-o', 'pid=,args='], { maxBuffer: 16 * 1024 * 1024, timeout: 15000 }, (err, stdout) => {
        if (err || !stdout.trim()) return resolve([]);
        resolve(parsePsOutput(stdout));
      });
    });
  }
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'adspower' -and $_.CommandLine -notmatch ' --type=| -contentproc' -and $_.Name -match 'flowerbrowser|sunbrowser|chrome|chromium|firefox' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 15000 }, (err, stdout) => {
      if (err || !stdout.trim()) return resolve([]);
      try { const j = JSON.parse(stdout); resolve(Array.isArray(j) ? j : [j]); } catch { resolve([]); }
    });
  });
}

function readJson(file) { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } }

function validPort(value) {
  const port = Number(value);
  return /^\d+$/.test(String(value)) && port > 0 && port < 65536 ? port : null;
}

function readPortFile(udd, filename) {
  if (!udd) return null;
  try {
    return validPort(readFileSync(path.join(udd, filename), 'utf8').split(/\r?\n/, 1)[0].trim());
  } catch { return null; }
}

export function parseEnvProcess(p) {
  const cmd = p.CommandLine || '';
  // Only a whole switch can name a profile: --force-color-profile=srgb is common
  // before --user-data-dir. macOS ps also strips quotes from Application Support.
  const profiles = new Set();
  const switches = /(?:^|\s)["']?(?:--user-data-dir|--?profile)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(.+?)(?=\s+["']?(?:--?[a-z]|https?:\/\/)|$))/gi;
  for (const [, quoted, single, raw] of cmd.matchAll(switches)) {
    profiles.add(quoted || single || raw.trim().replace(/["']$/, ''));
  }
  if (profiles.size > 1) return null;
  const [udd = ''] = profiles;

  // Never bind a port to an ID from a different command-line path or startup page.
  const ids = new Set();
  const cacheId = /[\\/]cache[\\/]([a-z0-9]+)_/i.exec(udd)?.[1];
  if (cacheId) ids.add(cacheId);
  for (const [, query] of cmd.matchAll(/(?:^|\s)["']?(?:https?:\/\/)?start\.adspower\.net\/?\?([^\s"'#]+)/gi)) {
    for (const id of new URLSearchParams(query).getAll('id')) ids.add(id);
  }
  const [envId] = ids;
  if (ids.size !== 1 || !/^[a-z0-9_-]+$/i.test(envId)) return null;
  const env = { envId, pid: p.ProcessId, exe: p.Name, profileDir: udd, kernel: null, bidiPort: null, cdpPort: null };
  const m = cmd.match(/(?:^|\s)["']?--remote-debugging-port(?:=|\s+)["']?(\d+)["']?(?=\s|$)/i);
  const isGecko = /(?:^|\s)["']?--?marionette["']?(?=\s|$)/i.test(cmd) || /flowerbrowser|firefox/i.test(p.Name);
  if (m && !isGecko) {
    env.kernel = 'chromium';
    env.cdpPort = m[1] === '0' ? readPortFile(udd, 'DevToolsActivePort') : validPort(m[1]);
  }
  else if (isGecko) {
    env.kernel = 'flower';
    if (udd) {
      const j = readJson(path.join(udd, 'WebDriverBiDiServer.json'));
      env.bidiPort = validPort(j?.ws_port);
      const marionettePort = readPortFile(udd, 'MarionetteActivePort');
      if (marionettePort) env.marionettePort = marionettePort;
      if (env.bidiPort && env.marionettePort) registerBidiMarionettePort(env.bidiPort, env.marionettePort);
    }
  }
  return env;
}

export async function discoverEnvs({ force = false } = {}) {
  if (!force && Date.now() - procCache.at < 8000) return procCache.value;
  const procs = await listProcesses();
  const byId = new Map();
  for (const p of procs) {
    const e = parseEnvProcess(p);
    if (e && (e.bidiPort || e.cdpPort) && !byId.has(e.envId)) byId.set(e.envId, e);
  }
  procCache = { at: Date.now(), value: [...byId.values()] };
  return procCache.value;
}

// 读取某环境的标签页（只读）
export async function envTabs(env) {
  if (env.kernel === 'flower') return withBidi(env.bidiPort, async (s) => (await s.tabs()).map(t => ({ id: t.id, url: t.url })));
  if (env.kernel === 'chromium') return (await cdpPages(env.cdpPort)).map(t => ({ id: t.id, url: t.url, ws: t.ws, title: t.title }));
  return [];
}

export async function apiNames(cfg) {
  if (!cfg.ads.apiKey) return {};
  try {
    const r = await fetch(`${cfg.ads.apiBase}/api/v1/user/list?page_size=100`, { headers: { Authorization: `Bearer ${cfg.ads.apiKey}` }, signal: AbortSignal.timeout(3000) });
    const j = await r.json();
    const out = {};
    for (const u of j?.data?.list || []) out[u.user_id] = { name: u.name, group: u.group_name, remark: u.remark };
    return out;
  } catch { return {}; }
}

export async function adsApiStatus(cfg) {
  try {
    const r = await fetch(`${cfg.ads.apiBase}/status`, { signal: AbortSignal.timeout(1500) });
    return { reachable: true, hasKey: !!cfg.ads.apiKey, body: await r.json() };
  } catch { return { reachable: false, hasKey: !!cfg.ads.apiKey }; }
}

// 发现环境 + 标签页 + 是否有 Etsy 订单页
export async function listEnvs(cfg, opts) {
  const [envs, names] = await Promise.all([discoverEnvs(opts), apiNames(cfg)]);
  const out = [];
  for (const env of envs) {
    const item = { envId: env.envId, kernel: env.kernel, pid: env.pid, bidiPort: env.bidiPort, cdpPort: env.cdpPort, ...(names[env.envId] || {}) };
    try {
      const tabs = await envTabs(env);
      item.tabs = tabs.map(({ id, url, title }) => ({ id, url, title }));
      item.etsyOrdersTab = tabs.find(t => t.url.includes(cfg.etsy.ordersUrlMatch)) ? tabs.find(t => t.url.includes(cfg.etsy.ordersUrlMatch)).url : null;
    } catch (e) { item.error = e.message; item.tabs = []; item.etsyOrdersTab = null; }
    out.push(item);
  }
  return out;
}

export async function resolveEnv(cfg, envId) {
  const envs = await discoverEnvs();
  const wanted = envId || cfg.ads.defaultEnvId;
  if (wanted) return envs.find(e => e.envId === wanted) || null;
  return envs[0] || null; // 具体选哪个带 Etsy 订单页的环境，由 server 层探测后决定
}

export { cdpAlive };
