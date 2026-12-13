import { Readable } from 'node:stream';

// Electron net.fetch cancels manual redirects. Return the redirect from
// net.request instead, so the updater validates every Location before following it.
function systemRequest(net, url, { headers = {}, signal }) {
  return new Promise((resolve, reject) => {
    const request = net.request({ url, method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store' });
    for (const [key, value] of Object.entries(headers)) request.setHeader(key, value);
    let incoming;
    const abort = error => {
      cleanup();
      reject(error);
      incoming?.destroy(error);
      request.abort();
    };
    const cancel = () => abort(signal.reason || new DOMException('已取消下载', 'AbortError'));
    const timeout = setTimeout(() => abort(Error('ERR_CONNECTION_TIMED_OUT')), 15000);
    const cleanup = () => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    request.on('error', error => {
      cleanup();
      incoming?.destroy(error);
      reject(error);
    });
    request.once('redirect', (status, _method, location) => {
      cleanup();
      try { resolve(new Response(null, {status, headers: {location}})); }
      catch (error) { reject(error); }
    });
    request.once('response', response => {
      clearTimeout(timeout);
      incoming = response;
      response.once('close', cleanup);
      response.once('end', cleanup);
      response.once('aborted', () => response.destroy(Error('ERR_CONNECTION_CLOSED')));
      const status = response.statusCode;
      const empty = [204, 205, 304].includes(status);
      if (empty) response.resume();
      try { resolve(new Response(empty ? null : Readable.toWeb(response), {status, headers:response.headers})); }
      catch (error) { abort(error); }
    });
    request.end();
  });
}

function reason(error) {
  return String(error?.cause?.code || error?.code || error?.message || '').match(/\b(?:ERR_[A-Z0-9_]+|UND_ERR_[A-Z_]+|E[A-Z]{3,})\b/)?.[0] || '连接中断';
}

export function macUpdateFetch(net, fallbackFetch = fetch) {
  return async (url, options = {}) => {
    const { signal } = options;
    signal?.throwIfAborted();
    try {
      const response = await systemRequest(net, url, options);
      if (![408, 502, 503, 504].includes(response.status)) return response;
      await response.body?.cancel().catch(() => {});
      throw Error('ERR_HTTP_' + response.status);
    } catch (primary) {
      signal?.throwIfAborted();
      try {
        return await fallbackFetch(url, { ...options, redirect: 'manual', credentials: 'omit' });
      } catch (secondary) {
        signal?.throwIfAborted();
        throw Error('无法连接 ' + new URL(url).hostname + '（系统网络 ' + reason(primary) +
          '，备用连接 ' + reason(secondary) + '）。请检查网络或代理设置后重试。');
      }
    }
  };
}
