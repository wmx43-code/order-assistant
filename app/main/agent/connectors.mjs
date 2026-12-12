// 连接器配置中心：管理各类 AI CLI 的安装/登录引导、自定义可执行文件路径覆盖，
// 以及自定义 OpenAI / Anthropic 兼容 API 接入配置。
// 所有密钥仅保存在本机 userData/connectors.json（0600），绝不写入公开仓库或明文回传前端。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { defaultCacheDir } from '../../shops/cache.mjs';

export const CLI_CATALOG = Object.freeze([
  Object.freeze({
    id: 'codex',
    name: 'Codex',
    vendor: 'OpenAI',
    description: 'OpenAI 官方终端代理，原生支持 GPT 系列模型、图像理解与 MCP 工具调用。',
    installCmd: 'npm install -g @openai/codex',
    loginCmd: 'codex login',
    docsUrl: 'https://github.com/openai/codex',
  }),
  Object.freeze({
    id: 'claude',
    name: 'Claude Code',
    vendor: 'Anthropic',
    description: 'Anthropic 官方 CLI，原生支持 Claude 系列模型、多模态识图与工具调用。',
    installCmd: 'npm install -g @anthropic-ai/claude-code',
    loginCmd: 'claude',
    docsUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview',
  }),
  Object.freeze({
    id: 'antigravity',
    name: 'Antigravity CLI',
    vendor: 'Google',
    description: 'Google Antigravity 代理 CLI（agy），通过 ACP 协议支持 Gemini / Claude 等模型。',
    installCmd: '',
    loginCmd: 'agy login',
    docsUrl: 'https://antigravity.google',
  }),
  Object.freeze({
    id: 'opencode',
    name: 'OpenCode',
    vendor: 'OpenCode',
    description: '开源多模型终端代理，支持 ACP 协议接入 OpenAI / Anthropic / 本地模型。',
    installCmd: 'npm install -g opencode-ai',
    loginCmd: 'opencode',
    docsUrl: 'https://opencode.ai',
  }),
  Object.freeze({
    id: 'qwen',
    name: 'Qwen Code',
    vendor: 'Alibaba',
    description: '通义千问官方代码与任务代理 CLI，支持 ACP 模式调用。',
    installCmd: 'npm install -g @qwen-code/qwen-code',
    loginCmd: 'qwen',
    docsUrl: 'https://github.com/QwenLM/qwen-code',
  }),
  Object.freeze({
    id: 'copilot',
    name: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    description: 'GitHub Copilot 命令行代理，支持 ACP 协议。',
    installCmd: 'npm install -g @github/copilot',
    loginCmd: 'copilot',
    docsUrl: 'https://docs.github.com/en/copilot',
  }),
  Object.freeze({
    id: 'kimi',
    name: 'Kimi CLI',
    vendor: 'Moonshot',
    description: 'Moonshot Kimi 代理 CLI，支持 ACP 模式与长上下文处理。',
    installCmd: 'uv tool install kimi-cli',
    loginCmd: 'kimi',
    docsUrl: 'https://github.com/MoonshotAI/kimi-cli',
  }),
  Object.freeze({
    id: 'cline',
    name: 'Cline',
    vendor: 'Cline',
    description: 'Cline CLI，支持多模型与 ACP 模式。',
    installCmd: 'npm install -g cline',
    loginCmd: 'cline',
    docsUrl: 'https://cline.bot',
  }),
  Object.freeze({
    id: 'kiro-cli',
    name: 'Kiro',
    vendor: 'AWS',
    description: 'AWS Kiro 代理 CLI，支持 ACP 协议。',
    installCmd: '',
    loginCmd: 'kiro-cli login',
    docsUrl: 'https://kiro.dev',
  }),
  Object.freeze({
    id: 'cursor-agent',
    name: 'Cursor Agent',
    vendor: 'Cursor',
    description: 'Cursor 官方命令行代理，支持 ACP 模式。',
    installCmd: '',
    loginCmd: 'cursor-agent login',
    docsUrl: 'https://cursor.com/cli',
  }),
  Object.freeze({
    id: 'goose',
    name: 'Goose',
    vendor: 'Block',
    description: 'Block 开源 AI 代理 CLI，支持 ACP 协议与多模型配置。',
    installCmd: '',
    loginCmd: 'goose configure',
    docsUrl: 'https://block.github.io/goose/',
  }),
  Object.freeze({
    id: 'aider',
    name: 'Aider',
    vendor: 'Aider',
    description: '开源终端 AI 编程助手。',
    installCmd: 'pip install aider-chat',
    loginCmd: '',
    docsUrl: 'https://aider.chat',
  }),
]);

export const API_PRESETS = Object.freeze([
  Object.freeze({
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModels: ['gpt-4.1', 'gpt-4o', 'o4-mini'],
    supportsVision: true,
  }),
  Object.freeze({
    id: 'deepseek',
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModels: ['deepseek-chat', 'deepseek-reasoner'],
    supportsVision: false,
  }),
  Object.freeze({
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModels: ['anthropic/claude-sonnet-4', 'openai/gpt-4o', 'google/gemini-2.5-pro'],
    supportsVision: true,
  }),
  Object.freeze({
    id: 'gemini',
    name: 'Google Gemini (OpenAI 兼容)',
    protocol: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    supportsVision: true,
  }),
  Object.freeze({
    id: 'anthropic',
    name: 'Anthropic (Claude API)',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest'],
    supportsVision: true,
  }),
  Object.freeze({
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModels: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    supportsVision: false,
  }),
  Object.freeze({
    id: 'local',
    name: '本地模型 (Ollama / LM Studio)',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModels: ['qwen2.5:14b'],
    supportsVision: false,
  }),
  Object.freeze({
    id: 'custom',
    name: '自定义 OpenAI 兼容 API',
    protocol: 'openai',
    baseUrl: '',
    defaultModels: [],
    supportsVision: true,
  }),
]);

let configuredPath = null;
export function configureConnectorsPath(dirOrFile) {
  if (!dirOrFile) { configuredPath = null; return; }
  const resolved = path.resolve(String(dirOrFile));
  configuredPath = resolved.endsWith('.json') ? resolved : path.join(resolved, 'connectors.json');
}

export function connectorsFilePath() {
  const envFile = process.env.ORDER_ASSISTANT_CONNECTORS_FILE?.trim();
  if (envFile) return path.resolve(envFile);
  if (configuredPath) return configuredPath;
  return path.join(defaultCacheDir(), 'connectors.json');
}

export function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}••••`;
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}

function normalizeBaseUrl(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch { throw Error('API Base URL 格式不正确，请以 https:// 或 http:// 开头'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw Error('API Base URL 仅支持 http:// 或 https://');
  return u.toString().replace(/\/+$/, '');
}

function normalizeModels(list) {
  const items = Array.isArray(list)
    ? list
    : String(list || '').split(/[\n,，]+/);
  return [...new Set(items.map(x => String(x || '').trim()).filter(Boolean))].slice(0, 40);
}

function emptyConfig() {
  return { version: 1, cliOverrides: {}, apiProviders: [] };
}

export function readConnectorsConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(connectorsFilePath(), 'utf8'));
    if (!raw || typeof raw !== 'object') return emptyConfig();
    const cliOverrides = {};
    if (raw.cliOverrides && typeof raw.cliOverrides === 'object') {
      for (const [id, entry] of Object.entries(raw.cliOverrides)) {
        if (!id || !entry || typeof entry !== 'object') continue;
        const customPath = typeof entry.customPath === 'string' ? entry.customPath.trim().slice(0, 400) : '';
        if (customPath) cliOverrides[id] = { customPath };
      }
    }
    const apiProviders = Array.isArray(raw.apiProviders)
      ? raw.apiProviders
          .filter(p => p && typeof p === 'object' && typeof p.id === 'string' && p.id.startsWith('api-'))
          .map(p => ({
            id: p.id,
            name: String(p.name || '自定义 API').trim().slice(0, 60),
            protocol: p.protocol === 'anthropic' ? 'anthropic' : 'openai',
            baseUrl: String(p.baseUrl || '').trim().replace(/\/+$/, ''),
            apiKey: String(p.apiKey || '').trim(),
            models: normalizeModels(p.models),
            enabled: p.enabled !== false,
            supportsVision: p.supportsVision !== false,
            updatedAt: p.updatedAt || null,
          }))
      : [];
    return { version: 1, cliOverrides, apiProviders };
  } catch {
    return emptyConfig();
  }
}

function writeConnectorsConfig(config) {
  const file = connectorsFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({
      version: 1,
      cliOverrides: config.cliOverrides || {},
      apiProviders: config.apiProviders || [],
    }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function listPublicApiProviders() {
  return readConnectorsConfig().apiProviders.map(({ apiKey, ...rest }) => ({
    ...rest,
    hasApiKey: Boolean(apiKey),
    apiKeyMasked: maskApiKey(apiKey),
  }));
}

export function getApiProviderSecret(id) {
  return readConnectorsConfig().apiProviders.find(p => p.id === id) || null;
}

export function saveCliOverride(id, { customPath = '' } = {}) {
  const cliId = String(id || '').trim();
  if (!cliId || !/^[a-z0-9._-]+$/i.test(cliId)) throw Error('无效的 CLI 标识');
  const trimmed = String(customPath || '').trim().replace(/^"|"$/g, '');
  if (trimmed) {
    if (!path.isAbsolute(trimmed)) throw Error('自定义 CLI 路径必须是绝对路径');
    if (!fs.existsSync(trimmed) || !fs.statSync(trimmed).isFile()) throw Error(`找不到可执行文件：${trimmed}`);
  }
  const config = readConnectorsConfig();
  if (trimmed) config.cliOverrides[cliId] = { customPath: trimmed };
  else delete config.cliOverrides[cliId];
  writeConnectorsConfig(config);
  return config.cliOverrides;
}

export function saveApiProvider(input = {}) {
  const config = readConnectorsConfig();
  const name = String(input.name || '').trim().slice(0, 60);
  if (!name) throw Error('请填写 API 名称');
  const protocol = input.protocol === 'anthropic' ? 'anthropic' : 'openai';
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  if (!baseUrl) throw Error('请填写 API Base URL');
  const models = normalizeModels(input.models);
  if (!models.length) throw Error('请至少填写 1 个模型 ID（多个模型用逗号或换行分隔）');

  const incomingId = typeof input.id === 'string' && input.id.startsWith('api-') ? input.id.trim() : '';
  const existingIdx = incomingId ? config.apiProviders.findIndex(p => p.id === incomingId) : -1;
  const existing = existingIdx >= 0 ? config.apiProviders[existingIdx] : null;
  const incomingKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const apiKey = input.clearApiKey === true ? '' : (incomingKey || existing?.apiKey || '');
  const isLocal = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(baseUrl);
  if (!apiKey && !isLocal) throw Error('请填写 API Key（本地 Ollama/LM Studio 可留空）');

  const entry = {
    id: existing?.id || `api-${randomUUID().slice(0, 8)}`,
    name,
    protocol,
    baseUrl,
    apiKey,
    models,
    enabled: input.enabled !== false,
    supportsVision: input.supportsVision !== false,
    updatedAt: new Date().toISOString(),
  };
  if (existingIdx >= 0) config.apiProviders[existingIdx] = entry;
  else config.apiProviders.push(entry);
  writeConnectorsConfig(config);
  const { apiKey: _hidden, ...pub } = entry;
  return { ...pub, hasApiKey: Boolean(apiKey), apiKeyMasked: maskApiKey(apiKey) };
}

export function deleteApiProvider(id) {
  const config = readConnectorsConfig();
  const before = config.apiProviders.length;
  config.apiProviders = config.apiProviders.filter(p => p.id !== id);
  if (config.apiProviders.length === before) throw Error('找不到该 API 配置');
  writeConnectorsConfig(config);
  return { ok: true, id };
}

export function apiProvidersAsClis() {
  const { apiProviders } = readConnectorsConfig();
  return apiProviders
    .filter(p => p.enabled && p.baseUrl && p.models.length)
    .map(p => ({
      id: p.id,
      name: `${p.name} (API)`,
      kind: 'api',
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      path: p.baseUrl,
      version: p.protocol === 'anthropic' ? 'Anthropic API' : 'OpenAI API',
      available: true,
      reason: '',
      promptCapabilities: { image: p.supportsVision !== false, embeddedContext: true },
      models: p.models.map(m => ({
        id: m,
        label: m,
        promptCapabilities: { image: p.supportsVision !== false, embeddedContext: true },
      })),
    }));
}

export async function testApiProviderConnection(input = {}, { fetchImpl = fetch } = {}) {
  const existing = typeof input.id === 'string' && input.id.startsWith('api-') ? getApiProviderSecret(input.id) : null;
  const protocol = input.protocol === 'anthropic' ? 'anthropic' : (existing?.protocol || 'openai');
  const baseUrl = normalizeBaseUrl(input.baseUrl || existing?.baseUrl || '');
  if (!baseUrl) throw Error('请先填写 API Base URL');
  const apiKey = String(input.apiKey || '').trim() || existing?.apiKey || '';

  const url = `${baseUrl}/models`;
  const headers = { Accept: 'application/json' };
  if (protocol === 'anthropic') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(15000) });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (!res.ok) {
      const msg = parsed?.error?.message || parsed?.message || text.slice(0, 180) || `HTTP ${res.status}`;
      return { ok: false, models: [], message: `连接失败（HTTP ${res.status}）：${msg}` };
    }
    const rows = Array.isArray(parsed?.data) ? parsed.data : (Array.isArray(parsed?.models) ? parsed.models : []);
    const models = [...new Set(rows.map(r => String(r?.id || r?.name || '').trim()).filter(Boolean))].slice(0, 60);
    return {
      ok: true,
      models,
      message: models.length ? `连接成功，读取到 ${models.length} 个可用模型` : '连接成功（接口未返回模型列表，可手动填写模型 ID）',
    };
  } catch (error) {
    return { ok: false, models: [], message: `连接失败：${error?.message || '网络异常'}` };
  }
}

export function catalogItem(id) {
  return CLI_CATALOG.find(c => c.id === id) || null;
}

export function launchCliTerminal(cliId, action = 'install') {
  const item = catalogItem(cliId);
  if (!item) throw Error('不支持通过一键终端操作该 CLI');
  const command = action === 'login' ? item.loginCmd : item.installCmd;
  if (!command) throw Error(action === 'login' ? `${item.name} 暂无预设登录命令，请查看官方文档` : `${item.name} 请前往官网下载安装`);

  if (process.platform === 'win32') {
    const title = `${item.name} ${action === 'login' ? '登录' : '安装'}`;
    const psScript = `Write-Host '=== ${title} ===' -ForegroundColor Cyan; Write-Host '> ${command}' -ForegroundColor Yellow; ${command}; Write-Host ''; Write-Host '完成后可关闭本窗口，并回到订单助手点击「重新检测」。' -ForegroundColor Green`;
    const child = spawn('cmd.exe', ['/c', 'start', title, 'powershell.exe', '-NoExit', '-Command', psScript], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return { ok: true, command, message: `已在终端启动：${command}` };
  }
  if (process.platform === 'darwin') {
    const shellCmd = `export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"; ${command}`;
    const escaped = shellCmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const child = spawn('osascript', ['-e', `tell application "Terminal" to do script "${escaped}"`, '-e', 'tell application "Terminal" to activate'], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return { ok: true, command, message: `已在 Terminal 启动：${command}` };
  }
  throw Error(`请在终端手动运行：${command}`);
}
