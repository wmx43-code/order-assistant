import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cdpJson } from './cdp.mjs';
import { assertDedicatedBrowser } from './dxm.mjs';
import { setDedicatedPort } from './dedicated-port.mjs';

const DEFAULT_PORT = 9222;

// Only trust a dynamic port if the browser endpoint matches both lines of the
// file written by Chrome in the workbench profile. A PID or port can be reused.
async function activeEndpoint(profileDir, read) {
  try {
    const [number, endpoint] = (await read(join(profileDir, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    const port = Number(number);
    if (/^[1-9]\d{0,4}$/.test(number) && port < 65536 && /^\/devtools\/browser\/[a-z0-9-]+$/i.test(endpoint)) {
      return { port, endpoint };
    }
  } catch { /* The browser may be starting or stopped. */ }
}

function matches(version, cfg, port, endpoint) {
  try {
    assertDedicatedBrowser(version, cfg, 'darwin');
    const url = new URL(version.webSocketDebuggerUrl);
    return url.protocol === 'ws:' && !url.username && !url.password && !url.search && !url.hash
      && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
      && Number(url.port) === port && /^\/devtools\/browser\/[a-z0-9-]+$/i.test(url.pathname)
      && (!endpoint || endpoint === url.pathname);
  } catch { return false; }
}

async function fromProfile(cfg, io, dir) {
  const active = await activeEndpoint(dir, io.readFile || readFile);
  if (!active) return null;
  const version = await io.cdpAlive(active.port);
  if (!matches(version, cfg, active.port, active.endpoint)) return null;
  setDedicatedPort(active.port);
  return version;
}

export async function inspectMacBrowser(cfg, io) {
  const dir = cfg.dxm.profileDir;
  for (const profile of [dir, dir + '-auto']) {
    const version = await fromProfile(cfg, io, profile);
    if (version) return { version };
  }
  // Do not confuse a 404, a timeout or an unrelated local service with a free port.
  let status;
  try {
    const version = await (io.cdpJson || cdpJson)(DEFAULT_PORT, '/json/version', 1500);
    if (matches(version, cfg, DEFAULT_PORT)) {
      setDedicatedPort(DEFAULT_PORT);
      return { version };
    }
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED' || error.code === 'ECONNREFUSED') return {};
    status = error.status;
  }
  const detail = status ? '（HTTP ' + status + '）' : '';
  return { conflict: '端口 9222 未提供可用的浏览器接口' + detail + '，点击「打开」将自动改用空闲端口。' };
}

export async function openMacBrowser(cfg, io, urls) {
  // A running profile cannot accept a different debugging port. Never kill it
  // or alter its lock files. Only in that case use a separate recovery profile.
  let profileDir = cfg.dxm.profileDir;
  if (await (io.lstat || lstat)(join(profileDir,'SingletonLock')).catch(() => null)) profileDir += '-auto';
  const launchCfg = { ...cfg, dxm: { ...cfg.dxm, profileDir, cdpPort: 0 } };
  await io.launchEdge(launchCfg, urls);
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await fromProfile(cfg, io, profileDir)) return;
    await io.sleep(250);
  }
  throw Error('专用浏览器已启动，但未能核实调试端口。请退出工作台的专用浏览器窗口后重试，其他浏览器可保持打开。');
}
