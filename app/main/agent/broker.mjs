import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import { posix } from 'node:path';

// Darwin has 104 bytes in sockaddr_un.sun_path, including the terminating NUL.
// mkdtemp appends six ASCII characters and creates a private directory (0700).
const socketName = 'mcp';
export function brokerPrefix(tmp) {
  const prefix = posix.join(tmp, 'ow-');
  const candidate = posix.join(prefix + 'XXXXXX', socketName);
  return posix.isAbsolute(tmp) && Buffer.byteLength(candidate) < 104 ? prefix : '/tmp/ow-';
}

export async function broker(call, signal, maxSteps, names) {
  signal.throwIfAborted();
  const nonce = randomUUID();
  const sockets = new Set();
  let calls = 0, comparisons = 0;
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setEncoding('utf8');
    let pending = '';
    const receive = async chunk => {
      pending += chunk;
      if (pending.length > 800000) return socket.destroy();
      if (!pending.includes('\n')) return;
      socket.off('data', receive);
      try {
        const msg = JSON.parse(pending);
        if (msg.token !== nonce || !names.has(msg.name)) return socket.destroy();
        signal.throwIfAborted();
        if (calls >= maxSteps || (msg.name === 'compare_order' && comparisons >= 3)) {
          throw Error('已到本轮工具上限，请立即用已有结果总结。');
        }
        calls++;
        if (msg.name === 'compare_order') comparisons++;
        const result = await call(randomUUID(), msg.name, msg.args);
        socket.end(JSON.stringify(result));
      } catch (e) {
        socket.end(JSON.stringify({ ok: false, error: e.message }));
      }
    };
    socket.on('data', receive);
  });

  const directory = process.platform === 'win32' ? null : await mkdtemp(brokerPrefix(os.tmpdir()));
  const pipe = directory ? posix.join(directory, socketName) : '\\\\.\\pipe\\order-assistant-' + randomUUID();
  let closing;
  async function shutdown() {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
    if (directory) await rm(directory, { recursive: true, force: true });
  }
  try {
    server.listen(pipe);
    await once(server, 'listening');
    signal.throwIfAborted();
  } catch (error) {
    await shutdown();
    throw error;
  }
  return {
    env: { ELECTRON_RUN_AS_NODE: '1', ORDER_ASSISTANT_PIPE: pipe, ORDER_ASSISTANT_NONCE: nonce },
    close() { return closing ??= shutdown(); },
  };
}
