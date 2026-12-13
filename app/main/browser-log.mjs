import { appendFile, lstat, rename } from 'node:fs/promises';
import { join } from 'node:path';

const limit = 128 * 1024;
const flag = value => typeof value === 'boolean' ? value : null;

// Hints and exceptions can contain local paths, URLs or account details.
// Classify them here; never serialize those inputs or an entire browser state.
function diagnostic(state, error) {
  if (state?.canva?.verificationRequired === true) return 'CANVA_VERIFICATION_REQUIRED';
  const text = error?.message ?? error ?? state?.hint ?? '';
  if (error?.status === 404 || /\bHTTP\s*404\b/i.test(text)) return 'HTTP_404';
  if (/^(CDP_TIMEOUT|ETIMEDOUT)$/.test(error?.code) || error?.name === 'TimeoutError' ||
      /timeout|timed out|超时/i.test(text)) return 'TIMEOUT';
  if (error?.code === 'DXM_BROWSER_MISMATCH' || /端口.*(?:占用|未提供)/.test(text)) return 'PORT_CONFLICT';
  if (/未能核实调试端口/.test(text)) return 'PORT_UNVERIFIED';
  if (/未找到专用浏览器/.test(text)) return 'NOT_INSTALLED';
  if (/无法读取.*标签页|未能打开/.test(text)) return 'TAB_ERROR';
  return error ? 'ERROR' : null;
}

export function createBrowserLog(directory) {
  const file = join(directory, 'browser-status.log');
  let pending = Promise.resolve(), previous;
  return function record(action, state, error) {
    pending = pending.then(async () => {
      if (action !== 'open' && action !== 'status') return;
      const port = state?.edge?.port;
      const fields = {
        action, port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : null,
        connected: flag(state?.edge?.running),
        dxmLogin: flag(state?.dxm?.loggedIn), canvaLogin: flag(state?.canva?.loggedIn),
        dxmTab: flag(state?.dxm?.tab), materialsTab: flag(state?.canva?.materialsTab),
        makeTab: flag(state?.canva?.makeTab), code: diagnostic(state, error),
      };
      const key = JSON.stringify(fields);
      if (action === 'status' && key === previous) return;
      const line = JSON.stringify({ time: new Date().toISOString(), ...fields }) + '\n';
      const info = await lstat(file).catch(err => { if (err.code !== 'ENOENT') throw err; });
      if (info && !info.isFile()) return;
      if (info && info.size + Buffer.byteLength(line) > limit) await rename(file, file + '.1');
      await appendFile(file, line, { mode: 0o600 });
      previous = key;
    }).catch(() => {}); // Diagnostics must not interfere with browser operations.
    return pending;
  };
}
