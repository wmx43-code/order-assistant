// macOS CI only. Never attach to a configured profile or load a shop URL.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const bundle = '/Applications/Google Chrome.app';
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') {
  console.log('Skipping Chrome smoke test outside macOS GitHub Actions.');
} else {
  await smoke();
}

async function smoke() {
  const { openMacBrowser, inspectMacBrowser } = await import('../../lib/mac-browser.mjs');
  const ports = await import('../../lib/dedicated-port.mjs');
  const { launchEdge, assertDedicatedBrowser } = await import('../../lib/dxm.mjs');
  const { cdpAlive, cdpPages, withCdp } = await import('../../lib/cdp.mjs');
  const { defaultEdgePath, defaultEdgeProfileDir } = await import('../../lib/config.mjs');
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ow-chrome-smoke-'));
  let child;
  try {
    const titles = ['orders', 'projects', 'home'];
    const urls = await Promise.all(titles.map(async name => {
      const file = join(root, name + '.html');
      await writeFile(file, `<!doctype html><title>${name}</title>`);
      return pathToFileURL(file).href;
    }));
    const env = { HOME: root };
    const edgePath = defaultEdgePath('darwin', env, path => path === join(bundle, 'Contents/MacOS/Google Chrome'));
    assert.equal(edgePath, join(bundle, 'Contents/MacOS/Google Chrome'));
    const profileDir = defaultEdgeProfileDir('darwin', env, edgePath);
    assert.equal(profileDir, join(root, 'Library/Application Support/dxm-chrome-profile'));
    const cfg = { dxm: { edgePath, profileDir, get cdpPort() {return ports.dedicatedPort;}, startUrl: urls[0] } };
    const deadline = Date.now() + 25_000;
    const io = {
      sleep: delay, cdpAlive,
      cdpJson: async () => { throw Object.assign(Error('occupied'), {status:404}); },
      launchEdge: (launch, extra) => launchEdge(launch, extra, { spawnImpl(command, args, options) {
        assert.equal(command, edgePath);
        assert(args.includes('--remote-debugging-port=0'));
        assert.deepEqual(args.filter(a => a.startsWith('--user-data-dir=')), ['--user-data-dir=' + profileDir]);
        assert.deepEqual(args.filter(a => !a.startsWith('--')), urls);
        child = spawn(command, [
          '--disable-background-networking', '--disable-component-update', '--disable-sync', '--use-mock-keychain',
          '--host-resolver-rules=MAP * ~NOTFOUND', '--proxy-server=http://127.0.0.1:9',
          ...args,
        ], options);
        return child;
      }}),
    };
    assert.match((await inspectMacBrowser(cfg,io)).conflict,/404/);
    await openMacBrowser(cfg, io, urls.slice(1));
    const cdpPort = cfg.dxm.cdpPort;
    assert(cdpPort > 0 && cdpPort !== 9222);
    assert.ok((await inspectMacBrowser(cfg,io)).version);
    // Budget for cdpAlive's 1.5 s and cdpPages' 2.5 s request timeouts.
    while (Date.now() + 4000 < deadline) {
      assert.equal(child.exitCode ?? child.signalCode, null, 'Dedicated Chrome exited early');
      const version = await cdpAlive(cdpPort);
      if (version) {
        assertDedicatedBrowser(version, cfg);
        assert.match(version.Browser, /^Chrome\/\d/);
        const pages = await cdpPages(cdpPort).catch(() => []);
        if (urls.every((url, i) => pages.some(page => page.url === url && page.title === titles[i]))) {
          const browser = await withCdp(version.webSocketDebuggerUrl, send => send('Browser.getVersion'), 2500);
          assert.match(browser.product, /^Chrome\/\d/);
          console.log('Verified', version.Browser, 'with all three local tabs.');
          return;
        }
      }
      await delay(200);
    }
    throw Error('Dedicated Chrome did not expose all three local tabs in time.');
  } finally {
    try {
      // Use only the process handle captured above, never a browser found via CDP.
      if (child?.pid && child.exitCode === null && child.signalCode === null) {
        child.ref();
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        const force = setTimeout(() => child.kill('SIGKILL'), 3000);
        try { await exited; } finally { clearTimeout(force); }
      }
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
