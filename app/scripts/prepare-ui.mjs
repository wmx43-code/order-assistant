import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const run = promisify(execFile);
const renderer = new URL('../renderer-orca/', import.meta.url);

async function npm(...args) {
  const options = { cwd: renderer, windowsHide: true, maxBuffer: 4 * 1024 * 1024 };
  if (process.env.npm_execpath) {
    await run(process.execPath, [process.env.npm_execpath, ...args], {
      ...options, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
  } else if (process.platform === 'win32') {
    await run('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], options);
  } else {
    await run('npm', args, options);
  }
}

export async function prepareUi(rebuild) {
  if (!rebuild && existsSync(new URL('dist/index.html', renderer))) return;
  if (!existsSync(new URL('node_modules/vite/package.json', renderer))) await npm('ci');
  await npm('run', 'build');
}
