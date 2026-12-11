import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function defaultEdgePath(platform = process.platform, env = process.env) {
  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      path.join(os.homedir(), 'Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'),
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ];
    return candidates.find(p => existsSync(p)) || candidates[0];
  }
  if (platform === 'win32') {
    const candidates = [
      path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ];
    return candidates.find(p => existsSync(p)) || candidates[0];
  }
  return 'microsoft-edge';
}

export function defaultEdgeProfileDir(platform = process.platform, env = process.env) {
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'dxm-edge-profile');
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
    cdpPort: 9222,
    edgePath: defaultEdgePath(),
    profileDir: defaultEdgeProfileDir(),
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
