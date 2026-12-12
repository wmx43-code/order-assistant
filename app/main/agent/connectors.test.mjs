import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  apiProvidersAsClis, deleteApiProvider, getApiProviderSecret, listPublicApiProviders,
  maskApiKey, readConnectorsConfig, saveApiProvider, saveCliOverride, testApiProviderConnection,
} from './connectors.mjs';
import { runApiProvider } from './api-provider.mjs';

function withTempConnectors(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'connectors-test-'));
  const prev = process.env.ORDER_ASSISTANT_CONNECTORS_FILE;
  process.env.ORDER_ASSISTANT_CONNECTORS_FILE = path.join(dir, 'connectors.json');
  t.after(() => {
    if (prev === undefined) delete process.env.ORDER_ASSISTANT_CONNECTORS_FILE;
    else process.env.ORDER_ASSISTANT_CONNECTORS_FILE = prev;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('连接器配置：保存自定义 CLI 路径与 API 接入，密钥脱敏且支持局部编辑保留原密钥', t => {
  const dir = withTempConnectors(t);
  const fakeBin = path.join(dir, 'fake-cli.cmd');
  writeFileSync(fakeBin, '@echo off\n');

  saveCliOverride('opencode', { customPath: fakeBin });
  assert.equal(readConnectorsConfig().cliOverrides.opencode.customPath, fakeBin);
  saveCliOverride('opencode', { customPath: '' });
  assert.equal(readConnectorsConfig().cliOverrides.opencode, undefined);

  const created = saveApiProvider({
    name: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1/',
    apiKey: 'sk-test-secret-9988',
    models: 'deepseek-chat, deepseek-reasoner',
    supportsVision: false,
  });
  assert.match(created.id, /^api-/);
  assert.equal(created.baseUrl, 'https://api.deepseek.com/v1');
  assert.equal(created.hasApiKey, true);
  assert.equal(created.apiKeyMasked, maskApiKey('sk-test-secret-9988'));
  assert.equal('apiKey' in created, false);

  // 编辑模型时不填新 Key -> 保留原 Key
  const updated = saveApiProvider({
    id: created.id,
    name: 'DeepSeek Pro',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat'],
  });
  assert.equal(updated.name, 'DeepSeek Pro');
  assert.equal(getApiProviderSecret(created.id).apiKey, 'sk-test-secret-9988');

  const clis = apiProvidersAsClis();
  assert.equal(clis.length, 1);
  assert.equal(clis[0].kind, 'api');
  assert.equal(clis[0].models[0].id, 'deepseek-chat');
  assert.equal(listPublicApiProviders()[0].apiKey, undefined);

  deleteApiProvider(created.id);
  assert.equal(apiProvidersAsClis().length, 0);
});

test('连接器测试：testApiProviderConnection 解析模型列表并按协议携带鉴权头', async t => {
  withTempConnectors(t);
  const seen = [];
  const res = await testApiProviderConnection(
    { protocol: 'openai', baseUrl: 'https://example.test/v1', apiKey: 'sk-abc1234567' },
    {
      fetchImpl: async (url, init) => {
        seen.push({ url, headers: init.headers });
        return new Response(JSON.stringify({ data: [{ id: 'gpt-4o' }, { id: 'o4-mini' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      },
    },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.models, ['gpt-4o', 'o4-mini']);
  assert.equal(seen[0].url, 'https://example.test/v1/models');
  assert.equal(seen[0].headers.Authorization, 'Bearer sk-abc1234567');
});

test('自定义 API 执行引擎：支持 OpenAI 流式文本与多轮工具调用', async t => {
  withTempConnectors(t);
  const saved = saveApiProvider({
    name: 'TestOpenAI',
    protocol: 'openai',
    baseUrl: 'https://mock.openai.local/v1',
    apiKey: 'sk-mock-123456',
    models: ['gpt-4o'],
  });
  const cli = apiProvidersAsClis()[0];
  let round = 0;
  const deltas = [];
  const calls = [];
  await runApiProvider({
    cli,
    model: 'gpt-4o',
    prompt: 'You are a helper.',
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: '查单 123' }],
    signal: new AbortController().signal,
    event: e => { if (e.type === 'text-delta') deltas.push(e.text); },
    call: async (_id, name, args) => {
      calls.push({ name, args });
      return { ok: true, data: { status: '已发货' } };
    },
    toolDefs: [{ name: 'lookup_order', description: '查单', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } }],
    fetchImpl: async () => {
      round += 1;
      if (round === 1) {
        const sse = [
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"lookup_order","arguments":"{\\"id\\":\\"123\\"}"}}]}}]}',
          'data: [DONE]',
        ].join('\n\n') + '\n\n';
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      const sse = [
        'data: {"choices":[{"delta":{"content":"订单 123 "}}]}',
        'data: {"choices":[{"delta":{"content":"已发货。"}}]}',
        'data: [DONE]',
      ].join('\n\n') + '\n\n';
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    },
  });
  assert.equal(saved.id, cli.id);
  assert.deepEqual(calls, [{ name: 'lookup_order', args: { id: '123' } }]);
  assert.equal(deltas.join(''), '订单 123 已发货。');
});
