// Run on Windows with Node.js 22.12+, installed Electron, and the live local services.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { protectDriverOutput } from '../../app/scripts/verification-output.cjs';

protectDriverOutput();

const output = import.meta.dirname;
const appDir = path.resolve(output, '../../app');
const profile = await mkdtemp(path.join(os.tmpdir(), 'order-e2e-'));
const workbench = 'http://127.0.0.1:8787';
const workspace = path.join(profile, 'workspace');
const filename = 'e2e-test.txt';
const artifactPath = path.join(workspace, filename);
const chatPrompt = '你好，请用一句话打个招呼。';
const comparePrompt = '把 ADS 里第一单去店小秘找一下';
const statusPrompt = 'ADS 里还有哪些订单没交运';
const writePrompt = `请用应用的 write_file 工具在工作区新建 ${filename}，内容为 HELLO。`;
const cliIds = ['codex', 'claude', 'antigravity', 'grok', 'opencode', 'dsh'];
const result = { startedAt: new Date().toISOString(), checks: {}, screenshots: [], rendererErrors: [], turns: {} };
const windowStopFile = path.join(profile, 'stop-window-observer');
const sessionSelector = '.session-item';
const activeSession = () => document.querySelector('.session-item.active')?.dataset.sessionId;
const terminalTimeout = Number(process.env.E2E_TURN_TIMEOUT) || 180_000;

function check(name, passed, detail) {
  result.checks[name] = { passed: Boolean(passed), detail };
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`, detail ?? '');
}

async function waitFor(description, read, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  do {
    const ready = await read();
    if (ready) return ready;
    await delay(200);
  } while (Date.now() < deadline);
  throw new Error(`等候超时：${description}`);
}

async function json(url, timeout = 20_000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const detail = [body.code, body.error].filter(Boolean).join(' / ');
    throw new Error(`${new URL(url).pathname} HTTP ${response.status}${detail ? ` (${detail})` : ''}`);
  }
  return response.json();
}

async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, 'open', { signal: AbortSignal.timeout(10_000) });
  let id = 0;
  return {
    socket,
    async send(method, params = {}) {
      const requestId = ++id;
      return new Promise((resolve, reject) => {
        const signal = AbortSignal.timeout(20_000);
        const cleanup = () => {
          socket.removeEventListener('message', receive);
          socket.removeEventListener('close', closed);
          signal.removeEventListener('abort', timedOut);
        };
        const fail = message => { cleanup(); reject(new Error(`${method} ${message}`)); };
        const closed = () => fail('CDP 已关闭');
        const timedOut = () => fail('CDP 命令超时');
        const receive = event => {
          const reply = JSON.parse(event.data);
          if (reply.id !== requestId) return;
          cleanup();
          if (reply.error) reject(new Error(`${method}: ${reply.error.message}`));
          else resolve(reply.result);
        };
        socket.addEventListener('message', receive);
        socket.addEventListener('close', closed);
        signal.addEventListener('abort', timedOut);
        socket.send(JSON.stringify({ id: requestId, method, params }));
      });
    },
  };
}

async function observeWindows() {
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(output, 'watch-windows.ps1'),
    '-DriverId', String(process.pid), '-StopFile', windowStopFile,
  ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  try {
    await Promise.race([
      waitFor('Windows 桌面监测启动', () => stdout.startsWith('READY'), 15_000),
      closed.then(([code]) => { throw new Error(`窗口监测提前退出 ${code} ${stderr}`); }),
    ]);
  } catch (error) {
    if (child.exitCode === null) child.kill();
    throw error;
  }
  return async () => {
    await writeFile(windowStopFile, '');
    const [code] = await closed;
    assert.equal(code, 0, `窗口监测失败 ${stderr}`);
    return JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
  };
}

async function launch() {
  await rm(path.join(profile, 'DevToolsActivePort'), { force: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const exe = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe');
  const child = spawn(exe, ['.', '--remote-debugging-port=0', `--user-data-dir=${profile}`], {
    cwd: appDir, env, windowsHide: false, stdio: ['ignore', 'ignore', 'pipe'],
  });
  const closed = once(child, 'close').catch(error => error);
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-1500); });
  let browser;
  let cdp;
  async function close() {
    if (browser?.socket.readyState === WebSocket.OPEN) {
      browser.socket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    } else if (child.pid && child.exitCode === null) {
      child.kill();
    }
    const exited = await Promise.race([closed, delay(5000, 'timeout', { ref: false })]);
    if (exited === 'timeout' && child.pid) child.kill();
    await closed;
    cdp?.socket.close();
    browser?.socket.close();
  }
  try {
    const target = await waitFor('订单助手 BrowserWindow', async () => {
      if (!child.pid) throw await closed;
      if (child.exitCode !== null) throw new Error(`Electron 提前退出 ${child.exitCode} ${stderr}`);
      const active = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '');
      const [port, browserPath] = active.split(/\r?\n/);
      if (!port || !browserPath) return null;
      const targets = await json(`http://127.0.0.1:${port}/json/list`, 2000).catch(() => []);
      const page = targets.find(item => item.type === 'page' && item.url.endsWith('/renderer/index.html'));
      return page && { page, browserUrl: `ws://127.0.0.1:${port}${browserPath}` };
    });
    browser = await connect(target.browserUrl);
    cdp = await connect(target.page.webSocketDebuggerUrl);
  } catch (error) {
    await close();
    throw error;
  }

  async function evaluate(fn, ...args) {
    const reply = await cdp.send('Runtime.evaluate', {
      expression: `(${fn})(${args.map(value => JSON.stringify(value)).join(',')})`, returnByValue: true,
    });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  }

  async function click(selector) {
    await evaluate(sel => {
      const node = document.querySelector(sel);
      if (!node || node.disabled || !node.getClientRects().length) throw new Error(`控件不可点击 ${sel}`);
      node.scrollIntoView({ block: 'nearest' });
      node.focus({ preventScroll: true });
      node.click();
    }, selector);
  }

  async function screenshot(name, target, tall = false) {
    if (tall) await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1340, deviceScaleFactor: 1, mobile: false });
    try {
      await evaluate(sel => {
        const selectors = [
          '.cmp tbody td:nth-child(2)', '.cmp tbody td:nth-child(3)', '.cmp tbody td:nth-child(5)',
          '.cmp-dxm-meta span:not(:first-child)', '.cmp-warn', '.order-list-table tbody td:nth-child(2)',
          '.order-list-table tbody td:nth-child(4)', '.order-list-head .order-tag', '.tool-arg-preview',
          '.assistant-text', '.turn-error', '.toast', '.cli-path-value', '.dxm-err-cell', '.order-amount',
          '#ws-path-text', '.perm-summary', '.perm-v', '.perm-btn-rule', '.file-path-link',
        ];
        for (const node of document.querySelectorAll(selectors.join(','))) {
          node.style.setProperty('visibility', 'hidden', 'important');
          node.dataset.e2eRedacted = 'true';
        }
        document.querySelector(sel ?? '#status-panel')?.scrollIntoView({ block: 'start', behavior: 'instant' });
      }, target ?? null);
      const image = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
      await writeFile(path.join(output, name), Buffer.from(image.data, 'base64'));
      result.screenshots.push(name);
      console.log(`截图 ${name}`);
    } finally {
      await evaluate(() => {
        for (const node of document.querySelectorAll('[data-e2e-redacted]')) {
          node.style.removeProperty('visibility');
          delete node.dataset.e2eRedacted;
        }
      });
      if (tall) await cdp.send('Emulation.clearDeviceMetricsOverride');
    }
  }

  try {
    await cdp.send('Runtime.enable');
    cdp.socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') result.rendererErrors.push('Uncaught renderer exception');
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') result.rendererErrors.push('Renderer console.error');
    });
    await waitFor('窗口完成初始化', () => evaluate(() => document.readyState === 'complete' && !!document.querySelector('.session-item.active')), 90_000);
    const real = await evaluate(() => {
      if (!window.agentApi || window.__AGENT_DEV_MOCK__ || typeof window.require === 'function') return false;
      window.e2eEvents = [];
      window.agentApi.onEvent(event => {
        const { sessionId, type, name, ok, message, error, data, args, requestId, category, tool, decision, by, path } = event;
        const orders = data?.orders?.map(({ orderId, unprocessed, dxmStatus }) => ({ id: String(orderId), unprocessed, label: dxmStatus?.label }));
        const onlyUnprocessed = name === 'dxm_order_states' && args ? args.onlyUnprocessed : undefined;
        window.e2eEvents.push({ sessionId, type, name, ok, message, error, orders, orderId: data?.orderId, found: data?.found,
          onlyUnprocessed, lookupErrors: data?.errorCount, requestId, category, tool, decision, by, path });
      });
      return true;
    });
    assert.ok(real, '实际 Electron preload 未连接');
    return { evaluate, click, screenshot, close, insertText: text => cdp.send('Input.insertText', { text }) };
  } catch (error) {
    await close();
    throw error;
  }
}

async function newSession(ui) {
  const previous = await ui.evaluate(activeSession);
  await ui.click('#btn-new-session');
  return waitFor('新会话', () => ui.evaluate(before => {
    const current = document.querySelector('.session-item.active')?.dataset.sessionId;
    return current && current !== before ? current : null;
  }, previous));
}

async function toggleModelPicker(ui, open) {
  const isOpen = () => ui.evaluate(() => !document.querySelector('#model-menu').hidden);
  if (await isOpen() !== open) await ui.click('#model-trigger');
  await waitFor(`模型菜单${open ? '打开' : '关闭'}`, async () => await isOpen() === open);
}

async function selectModel(ui, model) {
  await toggleModelPicker(ui, true);
  const selector = `.model-option[data-model-id=${JSON.stringify(model.id)}]`;
  await ui.click(selector);
  await waitFor(model.id, () => ui.evaluate(sel => {
    return document.querySelector('#model-menu').hidden && document.querySelector(sel)?.getAttribute('aria-selected') === 'true';
  }, selector));
}

async function readModelPicker(ui) {
  await toggleModelPicker(ui, true);
  const picker = await ui.evaluate(() => {
    const menu = document.querySelector('#model-menu');
    const options = [...menu.querySelectorAll('[data-model-id]')];
    return {
      open: !menu.hidden && menu.getClientRects().length > 0,
      groups: [...menu.querySelectorAll('.model-group')].map(group => ({ cli: group.dataset.cliId, label: group.getAttribute('aria-label') })),
      options: options.map(option => ({
        id: option.dataset.modelId, cli: option.closest('.model-group')?.dataset.cliId,
        label: option.querySelector('.model-option-name').textContent.trim(), available: !option.disabled,
        reason: option.querySelector('.model-option-reason')?.textContent.trim() ?? '',
      })),
      selected: options.filter(option => option.getAttribute('aria-selected') === 'true').map(option => option.dataset.modelId),
    };
  });
  await ui.screenshot('04-model-picker.png', '#model-trigger');
  if (picker.options.some(option => !option.available)) {
    await ui.screenshot('04-model-picker-unavailable.png', '.model-option:disabled');
  }
  await toggleModelPicker(ui, false);
  return picker;
}

async function preloadRead(ui, method) {
  await ui.evaluate(method => { window.e2eRead = {};
    window.agentApi[method]().then(value => { window.e2eRead = { value }; }, error => { window.e2eRead = { error: error.message }; });
  }, method);
  const response = await waitFor(method, () => ui.evaluate(() => 'value' in window.e2eRead || 'error' in window.e2eRead ? window.e2eRead : null), 60_000);
  if (response.error) throw new Error(response.error);
  return response.value;
}

async function readCliPanel(ui) {
  const rescan = '#btn-rescan-clis-sidebar';
  await ui.click(rescan);
  const sawScanning = await ui.evaluate(sel => document.querySelector(sel)?.disabled, rescan);
  await waitFor('重新检测完成', () => ui.evaluate(sel => document.querySelector(sel)?.disabled === false, rescan), 90_000);
  const notices = await ui.evaluate(() => [...document.querySelectorAll('.toast')].map(toast => toast.textContent.trim()));
  await ui.click('#btn-open-cli-settings');
  await waitFor('CLI 检测页可见', () => ui.evaluate(() => Boolean(document.querySelector('#settings-cli-list .cli-row')?.getClientRects().length)));
  const panel = await ui.evaluate(() => ({
    rows: [...document.querySelectorAll('#settings-cli-list .cli-row')].map(row => ({
      id: row.dataset.cliId, available: row.dataset.cliAvailable === 'true',
      name: row.querySelector('.cli-row-name').textContent.trim(),
      reason: row.querySelector('.cli-row-reason')?.textContent.trim() ?? '',
      modelCount: Number.parseInt(row.querySelector('.cli-models-pill').textContent, 10),
    })),
  }));
  await ui.screenshot('05-detected-clis.png', '#settings-cli-list');
  if (await ui.evaluate(() => !document.querySelector('#settings-modal').hidden)) await ui.click('#btn-close-settings');
  return { ...panel, sawScanning, notices };
}

async function switchSession(ui, id) {
  if ((await ui.evaluate(activeSession)) === id) return;
  await ui.evaluate(() => { window.e2ePreviousMessage = document.querySelector('#message-list').firstElementChild; });
  await ui.click(`${sessionSelector}[data-session-id=${JSON.stringify(id)}]`);
  await waitFor('切换会话并完成历史渲染', () => ui.evaluate(expected => {
    const firstMessage = document.querySelector('#message-list').firstElementChild;
    return document.querySelector('.session-item.active')?.dataset.sessionId === expected && firstMessage && firstMessage !== window.e2ePreviousMessage;
  }, id));
}

async function turn(ui, session, prompt, onSend) {
  const offset = await ui.evaluate(() => window.e2eEvents.length);
  await ui.click('#composer-input');
  await ui.insertText(prompt);
  const typed = await ui.evaluate(() => document.querySelector('#composer-input').value);
  assert.equal(typed, prompt, '未通过输入框录入完整提示词');
  await ui.click('#btn-send');
  const recent = () => ui.evaluate((start, id) => window.e2eEvents.slice(start).filter(event => event.sessionId === id), offset, session);
  let terminal;
  try {
    await onSend?.(recent);
    terminal = await waitFor('模型回复结束', async () => (await recent()).find(event => ['done', 'error'].includes(event.type)), terminalTimeout);
    await waitFor('界面退出忙碌状态', () => ui.evaluate(() => document.querySelector('#active-busy-pill').hidden));
  } catch (error) {
    if (!error.message.startsWith('等候超时：模型回复结束')) throw error;
    terminal = { type: 'timeout', message: error.message };
    if (await ui.evaluate(() => !document.querySelector('#btn-stop').hidden)) {
      await ui.click('#btn-stop');
      await waitFor('停止超时回复', () => ui.evaluate(() => document.querySelector('#active-busy-pill').hidden));
    }
  }
  const events = await recent();
  return {
    terminal: terminal.type, message: terminal.message ?? '',
    calls: events.filter(e => e.type === 'tool-call'),
    tools: events.filter(e => e.type === 'tool-result'),
    permissions: events.filter(e => e.type === 'permission-decided'),
    writes: events.filter(e => e.type === 'workspace-changed'),
  };
}

async function snapshot(ui) {
  return ui.evaluate(() => {
    const all = (selector, root = document) => [...root.querySelectorAll(selector)];
    const text = node => node?.textContent.trim() ?? '';
    const card = all('.cmp-card').at(-1);
    const lastUser = all('.msg-row.user').at(-1);
    const currentTurn = [];
    for (let row = lastUser?.nextElementSibling; row; row = row.nextElementSibling) currentTurn.push(row);
    const turnNodes = selector => currentTurn.flatMap(row => all(selector, row));
    return {
      model: document.querySelector('#model-menu [aria-selected="true"]')?.dataset.modelId,
      prompts: all('.msg-row.user .user-bubble').map(text),
      replies: all('.msg-row.assistant .assistant-text').map(text),
      summary: turnNodes('.assistant-text').map(text).join('\n'),
      errors: turnNodes('.turn-error').map(text),
      currentCompareCount: turnNodes('.cmp-card').length,
      statusRows: turnNodes('.dxm-states-card tbody [data-order-id]').map(row => ({ id: row.dataset.orderId, label: text(row.querySelector('.dxm-st-badge')) })),
      compare: card && {
        visible: card.getClientRects().length > 0,
        orderId: card.dataset.compareOrder,
        head: text(card.querySelector('.cmp-head')),
        stats: all('.cmp-stats .stat-chip', card).map(text),
        packageStatus: text(card.querySelector('.cmp-dxm-meta span:first-child strong')),
        packageWarning: text(card.querySelector('.cmp-warn')),
        rows: all('tbody tr', card).map(row => ({ state: row.dataset.state, cells: [...row.cells].map(text) })),
      },
    };
  });
}

const state = row => row.match === true ? 'match' : row.match === false ? 'mismatch' : 'unchecked';
function display(value, missing = false) {
  return String(value ?? '').trim() || (missing ? '（页面无此字段）' : '（空）');
}
function verifyCompare(actual, api) {
  if (!actual?.visible || !api.dxm?.found || !api.compare?.rows?.length || actual.orderId !== String(api.orderId)) return ['可见对比表、订单号或店小秘查询结果不符'];
  const rows = api.compare.rows;
  const differences = [];
  if (rows.length !== actual.rows.length) differences.push('行数不同');
  const badges = { match: '✅ 一致', mismatch: '❌ 不一致', unchecked: '— 无法核对' };
  for (const [index, row] of rows.entries()) {
    const cellValues = [String(row.field).trim(), display(row.etsy, row.match == null), display(row.dxm), badges[state(row)], String(row.note ?? '').trim() || '—'];
    const rendered = actual.rows[index];
    if (!rendered || rendered.state !== state(row) || cellValues.some((value, column) => rendered.cells[column] !== value)) differences.push(`第 ${index + 1} 行字段、内容、三态或说明不同`);
  }
  const counts = [rows.filter(row => row.match === true).length, api.compare.mismatchCount, api.compare.uncheckedCount];
  if (Object.values(badges).some((label, index) => actual.stats[index] !== `${label} ${counts[index]}`)) differences.push('三态计数不同');
  const pkg = api.dxm.packages?.[0];
  const expectedStatus = String(pkg?.dxmStatus?.label || pkg?.orderStateCn || pkg?.orderState || '').trim();
  if (actual.packageStatus !== expectedStatus) differences.push(`包裹状态不同（窗口：${actual.packageStatus}；API：${expectedStatus}）`);
  if (actual.packageWarning !== (pkg?.errorMsg ? `店小秘异常提示：${pkg.errorMsg}`.trim() : '')) differences.push('包裹异常不同');
  return differences;
}

const compareCard = '.tool-card[data-tool-name="compare_order"]';
const statusCard = '.tool-card[data-tool-name="dxm_order_states"]';
const wsEntry = `.ws-tree-row[data-ws-path=${JSON.stringify(filename)}][data-ws-dir="false"]`;
const orderIds = text => [...new Set(text.match(/(?<!\d)\d{8,30}(?!\d)/g) ?? [])].sort();
const safeError = value => String(value ?? '').replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[账号已遮挡]').replace(/\b[A-Z]:\\Users\\[^\\\s"'<>]+/gi, '[本机用户目录]');
const callsOf = turn => turn.calls.map(event => event.name);
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function recordTurn(turn, view) {
  return {
    terminal: turn.terminal, message: safeError(turn.message || view.errors.join(' / ')), calls: callsOf(turn),
    toolResults: turn.tools.map(({ name, ok, error, orderId, found, orders, lookupErrors }) => ({
      name, ok, error: error && safeError(error), orderId, found, orderCount: orders?.length,
      firstOrderId: name === 'etsy_list_orders' ? orders?.[0]?.id : undefined, lookupErrors,
    })),
    model: view.model, hasReply: Boolean(view.summary), compareOrderId: view.compare?.orderId,
  };
}

async function attempt(name, action) {
  try { await action(); } catch (error) { check(name, false, safeError(error.message)); }
}

async function fileContent() {
  try { return await readFile(artifactPath, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function checkPermission(ui, session, action) {
  let request;
  let before;
  let previewMatches;
  const settled = await turn(ui, session, writePrompt, async recent => {
    request = await waitFor('文件权限请求', async () => {
      const events = await recent();
      const terminal = events.find(event => ['done', 'error'].includes(event.type));
      const pending = events.find(event => event.type === 'permission-request');
      if (!pending && terminal) throw new Error(`模型 ${terminal.type}，未请求文件权限${terminal.message ? `：${terminal.message}` : ''}`);
      return pending;
    }, terminalTimeout);
    assert.equal(request.category, 'file', '权限卡片必须是文件类别');
    assert.equal(request.tool, 'write_file', '权限卡片必须对应 write_file');
    const card = `.perm-card[data-request-id=${JSON.stringify(request.requestId)}]`;
    const button = `${card} [data-action="${action}"]`;
    const preview = await waitFor('文件权限确认卡片', () => ui.evaluate((cardSelector, buttonSelector) => {
      const card = document.querySelector(cardSelector);
      const button = document.querySelector(buttonSelector);
      if (!card?.getClientRects().length || !button || button.disabled) return null;
      return { path: card.querySelector('.perm-v')?.textContent.trim(), preview: card.querySelector('.perm-detail')?.textContent ?? '' };
    }, card, button));
    const settings = await preloadRead(ui, 'getSettings');
    assert.equal(path.resolve(settings.workspaceDir), workspace, '必须使用临时工作区');
    previewMatches = [filename.toLowerCase(), artifactPath.toLowerCase()].includes(preview.path?.toLowerCase()) && preview.preview.includes('HELLO');
    assert.ok(previewMatches, '权限预览必须仅指向临时工作区测试文件且显示 HELLO');
    before = await fileContent();
    assert.equal(before, null, '等待确认期间测试文件应不存在');
    if (action === 'deny') await ui.screenshot('08-permission-pending.png', card, true);
    await ui.click(button);
  });
  const view = await snapshot(ui);
  const expectedStatus = action === 'allow' ? 'allowed' : 'denied';
  const requestCard = `.perm-card[data-request-id=${JSON.stringify(request.requestId)}][data-perm-status="${expectedStatus}"][data-perm-by="user"]`;
  const cardSettled = await ui.evaluate(selector => Boolean(document.querySelector(selector)?.getClientRects().length), requestCard);
  const permission = settled.permissions.find(event => event.requestId === request.requestId);
  const turnResult = recordTurn(settled, view);
  const outcome = {
    ...turnResult, previewMatches, beforeAbsent: before === null, decision: permission?.decision, decidedBy: permission?.by,
    cardSettled, matchingWorkspaceEvents: settled.writes.filter(event => event.path && path.resolve(event.path) === artifactPath).length,
  };
  result.turns[`workspace-${action}`] = outcome;
  const file = await fileContent();
  const reached = settled.terminal === 'done' && permission?.decision === action && permission.by === 'user' && cardSettled
    && same(callsOf(settled), ['write_file']) && settled.tools.length === 1;
  if (action === 'deny') {
    outcome.fileAbsent = file === null;
    outcome.panelEntry = await ui.evaluate(selector => Boolean(document.querySelector(selector)), wsEntry);
    check('5a 拒绝后文件和工作区条目均未创建', reached && settled.tools[0].ok === false && outcome.fileAbsent && !outcome.panelEntry && outcome.matchingWorkspaceEvents === 0, outcome);
    return;
  }
  outcome.contentMatches = file === 'HELLO';
  if (file !== null) {
    outcome.panelEntry = await waitFor('免手动刷新出现新文件', () => ui.evaluate(selector => Boolean(document.querySelector(selector)?.getClientRects().length), wsEntry)).catch(() => false);
  }
  await ui.screenshot('09-workspace-allowed.png', requestCard, true);
  check('5b 允许一次后生成 HELLO 且工作区面板自动出现条目', reached && settled.tools[0].ok === true && outcome.contentMatches && outcome.panelEntry && outcome.matchingWorkspaceEvents === 1, outcome);
}

let ui;
let stopObserver;
try {
  await mkdir(workspace);
  await writeFile(path.join(profile, 'settings.json'), JSON.stringify({ workspaceDir: workspace, permissions: { mode: 'ask', allow: [], deny: [] } }));
  result.electron = JSON.parse(await readFile(path.join(appDir, 'node_modules/electron/package.json'), 'utf8')).version;
  await attempt('Windows 桌面监测可用', async () => {
    stopObserver = await observeWindows();
    check('Windows 桌面监测可用', true);
  });
  ui = await launch();
  check('0 实际 Electron 窗口及 preload', true, result.electron);
  const models = await preloadRead(ui, 'listModels');
  await attempt('1 模型分组、置灰和原因与 listModels 一致', async () => {
    const picker = await readModelPicker(ui);
    result.modelPicker = picker;
    const byId = new Map(models.map(model => [model.id, model]));
    const modelGroups = new Map(models.map(model => [model.cli, model.cliName]));
    const agrees = picker.options.length === byId.size && new Set(picker.options.map(option => option.id)).size === byId.size
      && picker.options.every(option => {
        const model = byId.get(option.id);
        return model && option.cli === model.cli && option.available === model.available && option.label === model.label
          && option.reason === (model.available ? '' : model.reason) && (model.available || Boolean(option.reason));
      });
    check('1 模型分组、置灰和原因与 listModels 一致', picker.open && agrees
      && picker.groups.length === modelGroups.size && new Set(picker.groups.map(group => group.cli)).size === modelGroups.size && picker.groups.every(group => modelGroups.get(group.cli) === group.label)
      && cliIds.every(cli => modelGroups.has(cli)),
    { options: picker.options.length, available: picker.options.filter(option => option.available).length, groups: picker.groups.map(group => group.cli), selected: picker.selected });
  });
  await attempt('2 六种 CLI 状态与重新检测', async () => {
    const panel = await readCliPanel(ui);
    const { clis } = await preloadRead(ui, 'getStatus');
    const expected = clis.map(cli => ({ id: cli.id, available: cli.available, name: cli.name, reason: cli.reason ?? '', modelCount: cli.models.length }));
    result.cliPanel = panel;
    check('2 六种 CLI 状态与重新检测', same(panel.rows, expected) && cliIds.every(id => panel.rows.some(row => row.id === id && row.available))
      && panel.sawScanning && panel.notices.some(notice => notice.startsWith('已重新检测：')),
    { rows: panel.rows, rescanned: panel.sawScanning, notices: panel.notices });
  });

  let ids = [];
  let api;
  const expectedStates = new Map();
  const pending = new Set(['风控中', '待审核', '待处理', '运单号申请', '待打单']);
  await attempt('订单接口可用于独立核对', async () => {
    const listing = await json(`${workbench}/api/etsy/orders?fresh=1`);
    ids = listing.orders.map(order => String(order.orderId));
    const first = ids[0];
    assert.ok(first, 'ADS 实际订单列表为空');
    result.ads = { firstOrderId: first, count: ids.length };
    for (const id of ids) {
      const compared = await json(`${workbench}/api/compare?orderId=${encodeURIComponent(id)}`, 120_000);
      if (id === first) api = compared;
      const statuses = compared.dxm.packages.map(pkg => pkg.dxmStatus);
      assert.ok(statuses.every(status => status?.main && status.label), `工作台订单 ${id} 缺少结构化状态`);
      expectedStates.set(id, {
        id, labels: statuses.length ? [...new Set(statuses.map(status => status.label))].sort() : ['未找到'],
        unprocessed: statuses.some(status => pending.has(status.main)),
      });
    }
    const pkg = api.dxm?.packages?.[0];
    result.api = {
      orderId: api.orderId, found: api.dxm?.found, rows: api.compare?.rows.length,
      mismatchCount: api.compare?.mismatchCount, uncheckedCount: api.compare?.uncheckedCount,
      packageStatus: pkg?.dxmStatus?.label, hasStructuredStatus: Boolean(pkg?.dxmStatus),
      packageWarning: Boolean(pkg?.errorMsg), orderStates: [...expectedStates.values()],
    };
    check('订单接口可用于独立核对', expectedStates.size === ids.length, { ...result.ads, ...result.api });
  });

  const sessions = [];
  for (const cli of cliIds) {
    const modelsForCli = models.filter(model => model.cli === cli && model.available);
    const model = cli === 'antigravity'
      ? modelsForCli.find(candidate => /gemini/i.test(`${candidate.id} ${candidate.label}`))
      : modelsForCli[0];
    if (!model) {
      const reason = result.cliPanel?.rows.find(row => row.id === cli)?.reason || (cli === 'antigravity' ? '未检测到可用 Gemini 模型' : '未检测到可用模型');
      result.turns[cli] = { reason };
      check(`3 ${cli} 本机模型`, false, reason);
      continue;
    }
    let session;
    await attempt(`选中 ${model.id}`, async () => {
      session = await newSession(ui);
      await selectModel(ui, model);
      sessions.push({ session, model });
    });
    if (sessions.at(-1)?.session !== session || !session) continue;
    result.turns[cli] = { model: model.id };
    await attempt(`3a ${cli} 闲聊无需工具`, async () => {
      const reply = await turn(ui, session, chatPrompt);
      const view = await snapshot(ui);
      const outcome = recordTurn(reply, view);
      result.turns[cli].chat = outcome;
      check(`3a ${cli} 闲聊无需工具`, outcome.terminal === 'done' && outcome.calls.length === 0 && outcome.hasReply && outcome.model === model.id, outcome);
    });
    if (cli === 'codex') await attempt(`3b ${cli} 查首单且对比表与 API 一致`, async () => {
      const reply = await turn(ui, session, comparePrompt);
      const view = await snapshot(ui);
      const first = ids[0];
      const outcome = {
        ...recordTurn(reply, view), rows: view.compare?.rows.length ?? 0, stats: view.compare?.stats,
        packageStatus: view.compare?.packageStatus, packageWarning: Boolean(view.compare?.packageWarning),
        apiDifferences: api ? verifyCompare(view.compare, api) : ['工作台核对接口不可用'],
      };
      result.turns[cli].compare = outcome;
      await ui.screenshot(`06-${cli}-compare.png`, compareCard, true);
      check(`3b ${cli} 查首单且对比表与 API 一致`, Boolean(first) && outcome.terminal === 'done' && outcome.hasReply
        && same(outcome.calls, ['etsy_list_orders', 'compare_order'])
        && reply.tools.some(tool => tool.name === 'etsy_list_orders' && tool.ok && tool.orders?.[0]?.id === first)
        && reply.tools.some(tool => tool.name === 'compare_order' && tool.ok && tool.found && String(tool.orderId) === first)
        && outcome.apiDifferences.length === 0, outcome);
    });
    await attempt(`4 ${cli} 单次查询且回复只列未交运订单`, async () => {
      const reply = await turn(ui, session, statusPrompt);
      const view = await snapshot(ui);
      const status = reply.tools.find(tool => tool.name === 'dxm_order_states' && tool.ok);
      const expectedOrders = [...expectedStates.values()].filter(order => order.unprocessed);
      const expected = expectedOrders.map(order => order.id).sort();
      const actual = orderIds(view.summary);
      const statusRows = new Map(view.statusRows.map(row => [row.id, row.label]));
      const statusAgrees = (label, expected) => same(label?.split(' / ').sort(), expected?.labels);
      const outcome = {
        ...recordTurn(reply, view), expected, actual, statusRows: view.statusRows, currentCompareCount: view.currentCompareCount,
        onlyUnprocessed: reply.calls[0]?.onlyUnprocessed === true,
        apiStateMatches: Boolean(ids.length && expectedStates.size === ids.length && status?.orders?.every(order => {
          const expected = expectedStates.get(order.id);
          return expected && order.unprocessed === expected.unprocessed && statusAgrees(order.label, expected);
        }) && expectedOrders.every(order => statusAgrees(statusRows.get(order.id), order))),
        answerStatusLabels: expectedOrders.every(order => order.labels.every(label => view.summary.includes(label))),
        answerStatusParts: [...new Set(expectedOrders.flatMap(order => order.labels.flatMap(label => label.split('-'))))]
          .map(part => ({ part, present: view.summary.includes(part) })),
        limitError: /工具.{0,10}(上限|用尽|次数耗尽)|(?:tool|step)[ _-]*limit/i.test(`${view.summary}\n${reply.message}\n${reply.tools.map(tool => tool.error).join('\n')}`),
      };
      result.turns[cli].status = outcome;
      if (view.statusRows.length) await ui.screenshot(`07-${cli}-order-states.png`, statusCard);
      check(`4 ${cli} 单次查询且回复只列未交运订单`, outcome.terminal === 'done' && outcome.hasReply
        && same(outcome.calls, ['dxm_order_states']) && outcome.onlyUnprocessed && !outcome.limitError
        && outcome.currentCompareCount === 0 && status?.lookupErrors === 0 && same(status.orders.map(order => order.id).sort(), [...ids].sort())
        && same(actual, expected) && outcome.apiStateMatches && outcome.answerStatusLabels
        && (expected.length > 0 || /没有|暂无|无未交运|全部.{0,8}已交运|未发现|0\s*(?:笔|单)/u.test(view.summary)), outcome);
    });
  }

  if (sessions.length) {
    const model = sessions[0].model;
    for (const [action, name] of [
      ['deny', '5a 拒绝后文件和工作区条目均未创建'],
      ['allow', '5b 允许一次后生成 HELLO 且工作区面板自动出现条目'],
    ]) {
      // Each fresh session receives the same request without carrying over a prior denial.
      await attempt(name, async () => {
        const session = await newSession(ui);
        await selectModel(ui, model);
        sessions.push({ session, model });
        await checkPermission(ui, session, action);
      });
    }
    await attempt('6 退出重开后会话、模型和工具卡片恢复', async () => {
      for (const entry of sessions) {
        await switchSession(ui, entry.session);
        entry.before = await snapshot(ui);
      }
      await ui.close();
      ui = undefined;
      ui = await launch();
      const restored = [];
      for (const { session, model, before } of sessions) {
        await switchSession(ui, session);
        const after = await waitFor('重启后历史渲染', async () => {
          const view = await snapshot(ui);
          return view.prompts.length === before.prompts.length && view;
        });
        restored.push({ model: model.id, actualModel: after.model, prompts: after.prompts.length, agrees: after.model === model.id && same(after, before) });
      }
      result.history = restored;
      await ui.screenshot('10-cli-history-restarted.png', '#workspace-panel');
      check('6 退出重开后会话、模型和工具卡片恢复', restored.length === cliIds.length + 2
        && cliIds.every(cli => restored.some(entry => entry.model.startsWith(`${cli}:`) && entry.prompts === (cli === 'codex' ? 3 : 2)))
        && restored.filter(entry => entry.prompts === 1 && entry.model === model.id).length === 2
        && restored.every(entry => entry.agrees), restored);
    });
  } else {
    check('5 临时工作区文件权限与刷新', false, '没有可用的模型会话');
    check('6 退出重开后会话、模型和工具卡片恢复', false, '没有可用的模型会话');
  }
  check('两次运行均无 renderer 未捕获异常或 console.error', result.rendererErrors.length === 0, result.rendererErrors);
} catch (error) {
  result.error = safeError(error.message);
  console.error(result.error);
} finally {
  await attempt('关闭 Electron 测试实例', async () => { await ui?.close(); });
  await attempt('7 真实窗口启动及重启期间无新可见控制台', async () => {
    assert.ok(stopObserver, '窗口监测未启动');
    const windows = await stopObserver();
    result.windowObservation = windows;
    check('7 真实窗口启动及重启期间无新可见控制台', windows.samples > 0 && windows.appWindows.length === 2 && windows.unexpected.length === 0, windows);
  });
  await attempt('清理临时测试目录', async () => {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  result.finishedAt = new Date().toISOString();
  await writeFile(path.join(output, 'e2e-result.json'), `${JSON.stringify(result, null, 2)}\n`);
  if (result.error || Object.values(result.checks).some(item => !item.passed)) process.exitCode = 1;
}
