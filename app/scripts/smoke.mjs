import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listModels, runTurn } from '../main/agent/index.mjs';
import { protectDriverOutput, runElectronCheck } from './verification-output.cjs';

async function verifyComparison() {
  const settings = {};
  const models = await listModels(settings);
  const modelId = models.find(m=>m.available)?.id;
  assert.ok(modelId,'需要可用的已登录本机 CLI');
  assert.equal(new Set(models.map(m=>m.id)).size,models.length);
  console.log('模型',modelId);

  const history = [{ role: 'user', text: '把 ADS 里第一单去店小秘找一下' }];
  const calls = [];
  let first, comparison, text = '';
  await runTurn({ session: { modelId, history }, settings, signal: new AbortController().signal, event(e) {
    if (e.type === 'tool-call') {
      calls.push(e.name);
      console.log('tool-call', e.name);
    }
    if (e.type === 'tool-result') {
      if (e.name === 'etsy_list_orders') first = e.data?.orders?.[0]?.orderId;
      if (e.name === 'compare_order') comparison = e.data;
      console.log('tool-result', e.name, { ok: e.ok, orderId: e.data?.orderId, found: e.data?.found, allMatch: e.data?.compare?.allMatch, error: e.error });
    }
    if (e.type === 'text-delta') text += e.text;
  } });
  assert.ok(calls.includes('etsy_list_orders') && calls.indexOf('compare_order') > calls.indexOf('etsy_list_orders'));
  assert.ok(first);
  assert.equal(comparison?.orderId, first);
  assert.equal(comparison.found, true);
  const { rows, mismatchCount, uncheckedCount, allMatch } = comparison.compare;
  assert.ok(rows.length > 0);
  assert.equal(mismatchCount, rows.filter(row => row.match === false).length);
  assert.equal(uncheckedCount, rows.filter(row => row.match === null).length);
  assert.equal(allMatch, mismatchCount === 0);
  if (mismatchCount) assert.match(text, /差异|不一致|不符|不同|不匹配|有误|不相同/);
  assert.match(text, /[一-鿿]/);
  console.log('PASS', modelId, { mismatchCount, uncheckedCount });
}

// 在真实渲染器中订阅终止事件，覆盖 IPC 和历史保存之后的 done/error。
async function queryPending() {
  const api = window.agentApi;
  const { id } = await api.createSession({ title: '状态查询 smoke' });
  const calls = [];
  let states, text = '', unsubscribe;
  try {
    const terminal = new Promise(resolve => {
      unsubscribe = api.onEvent(e => {
        if (e.sessionId !== id) return;
        if (e.type === 'tool-call') calls.push(e.name);
        if (e.type === 'tool-result' && e.name === 'dxm_order_states') states = e.data;
        if (e.type === 'text-delta') text += e.text;
        if (e.type === 'done' || e.type === 'error') resolve(e);
      });
    });
    await api.send(id, '帮我查询下ads中的订单在店小秘中处于未处理的还剩哪些');
    const end = await terminal;
    return { calls, text, end, total: states?.total, checked: states?.checked, count: states?.unprocessedCount,
      notFoundCount: states?.notFoundCount, errorCount: states?.errorCount, pending: states?.orders.filter(o => o.unprocessed).map(o => ({ id: o.orderId, state: o.dxmStateCn })) };
  } finally { unsubscribe?.(); }
}

async function verifyStatusWindow(app) {
  const loaded = new Promise(resolve => app.once('web-contents-created', (_, contents) => {
    contents.once('did-finish-load', () => resolve(contents));
  }));
  await import('../main/index.mjs');
  const contents = await loaded;
  const result = await contents.executeJavaScript(`(${queryPending.toString()})()`);
  assert.equal(result.end.type, 'done', result.end.message);
  assert.deepEqual(result.calls, ['dxm_order_states']);
  assert.ok(Number.isInteger(result.total));
  assert.equal(result.checked + result.errorCount, result.total);
  assert.ok(result.count + result.notFoundCount <= result.checked);
  assert.equal(result.pending.length, result.count);
  assert.match(result.text, /[一-鿿]/);
  const reported = [...new Set(result.text.match(/\d{5,30}/g) || [])].sort();
  assert.deepEqual(reported, result.pending.map(o => o.id).sort());
  for (const order of result.pending) {
    for (const state of order.state.split(' / ')) assert.ok(result.text.includes(state), state);
  }
  console.log('PASS', JSON.stringify(result));
}

if (process.versions.electron) {
  const { app } = await import('electron');
  // Electron emits ready after the entry module finishes evaluating.
  runElectronCheck(app, () => verifyStatusWindow(app));
} else {
  protectDriverOutput();
  await verifyComparison();
  const { default: electron } = await import('electron');
  const profile = await mkdtemp(path.join(os.tmpdir(), 'order-status-smoke-'));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = spawnSync(electron, [fileURLToPath(import.meta.url), `--user-data-dir=${profile}`], { env, stdio: 'inherit', timeout: 340000 });
    if (run.error) throw run.error;
    assert.equal(run.status, 0, '真实窗口批量状态查询失败');
  } finally { await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
