import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { dedicatedPort } from './dedicated-port.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Keep the existing edgePath config key. Only these two macOS bundles are supported.
const macBrowsers = ['Microsoft Edge', 'Google Chrome'];
const macExecutable = name => name + '.app/Contents/MacOS/' + name;

export function macBrowserName(executable) {
  return macBrowsers.find(name => executable?.endsWith('/' + macExecutable(name)));
}

export function defaultEdgePath(platform = process.platform, env = process.env, exists = existsSync) {
  if (platform === 'darwin') {
    const dirs = ['/Applications', path.posix.join(env.HOME || os.homedir(), 'Applications')];
    const candidates = macBrowsers.flatMap(name => dirs.map(dir => path.posix.join(dir, macExecutable(name))));
    return candidates.find(p => exists(p)) || '';
  }
  if (platform === 'win32') {
    const candidates = [
      path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    return candidates.find(p => exists(p)) || candidates[0];
  }
  return 'microsoft-edge';
}

export function defaultEdgeProfileDir(platform = process.platform, env = process.env, executable) {
  if (platform === 'darwin') {
    const name = macBrowserName(executable ?? defaultEdgePath(platform, env));
    const folder = name === 'Google Chrome' ? 'dxm-chrome-profile' : 'dxm-edge-profile';
    return path.posix.join(env.HOME || os.homedir(), 'Library', 'Application Support', folder);
  }
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || os.homedir(), 'dxm-edge-profile');
  return path.join(os.homedir(), '.config', 'dxm-edge-profile');
}

const defaults = {
  host: '127.0.0.1',
  port: 8787,
  pollMs: 5000,
  ads: {
    apiBase: 'http://127.0.0.1:50325',
    apiKey: '',            // 可选；不填也能靠进程发现环境
    defaultEnvId: '',      // 为空则取第一个带 Etsy 订单页的环境
  },
  etsy: { ordersUrlMatch: '/your/orders/sold' },
  dxm: {
    startUrl: 'https://www.dianxiaomi.com/web/order/paid',
  },
};

function merge(a, b) {
  const out = { ...a };
  for (const [k, v] of Object.entries(b || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof a[k] === 'object' ? merge(a[k], v) : v;
  }
  return out;
}

export function loadConfig() {
  const file = path.join(root, 'config.json');
  let user = {};
  if (existsSync(file)) {
    try { user = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { console.error('config.json 解析失败，使用默认值:', e.message); }
  }
  const cfg = merge(defaults, user);
  const edgePath = cfg.dxm.edgePath || defaultEdgePath();
  cfg.dxm = { ...cfg.dxm, edgePath, profileDir: cfg.dxm.profileDir || defaultEdgeProfileDir(process.platform, process.env, edgePath) };
  if (!Object.hasOwn(cfg.dxm, 'cdpPort')) {
    cfg.dxm.autoPort = process.platform === 'darwin';
    Object.defineProperty(cfg.dxm, 'cdpPort', { enumerable: true, get: () => dedicatedPort });
  } else {
    cfg.dxm.autoPort = false;
  }
  const port = process.env.PORT?.trim();
  if (port) {
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
      throw new Error('PORT 必须是 1 到 65535 之间的整数');
    }
    cfg.port = Number(port);
  }
  return cfg;
}

export const rootDir = root;
