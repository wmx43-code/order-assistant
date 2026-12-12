// 直连 OpenAI 兼容 / Anthropic 兼容 API 的流式执行引擎，支持多模态图片附件与多轮工具调用。
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { conversationInput } from '../session-context.mjs';
import { getApiProviderSecret } from './connectors.mjs';

function openAiTools(toolDefs) {
  return toolDefs.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description || t.name,
      parameters: t.inputSchema || { type: 'object', properties: {} },
    },
  }));
}

function anthropicTools(toolDefs) {
  return toolDefs.map(t => ({
    name: t.name,
    description: t.description || t.name,
    input_schema: t.inputSchema || { type: 'object', properties: {} },
  }));
}

async function buildUserParts(messages, attachmentInput, cli, model, protocol) {
  const input = conversationInput(messages).filter(b => b.text);
  const parts = input.map(b => ({ type: 'text', text: b.text }));
  if (!attachmentInput) return parts;
  const caps = cli.models?.find(m => m.id === model)?.promptCapabilities || cli.promptCapabilities || {};
  const blocks = await attachmentInput.blocks(caps, model);
  for (const block of blocks) {
    if (block.type === 'image') {
      if (protocol === 'anthropic') {
        parts.push({ type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } });
      } else {
        parts.push({ type: 'image_url', image_url: { url: `data:${block.mimeType};base64,${block.data}` } });
      }
    } else if (block.type === 'resource') {
      const name = path.basename(fileURLToPath(block.resource.uri));
      parts.push({ type: 'text', text: `[附件: ${name}]\n${block.resource.text}` });
    } else if (block.type === 'text' && block.text) {
      parts.push({ type: 'text', text: block.text });
    }
  }
  return parts;
}

function formatToolResultText(res) {
  if (!res) return '{"ok":false,"error":"empty tool result"}';
  if (typeof res === 'string') return res;
  try {
    return JSON.stringify(res.ok === false ? { ok: false, error: res.error } : (res.data ?? res));
  } catch {
    return String(res);
  }
}

async function readOpenAiResponse(response, event) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const json = await response.json();
    const choice = json?.choices?.[0];
    const msg = choice?.message || {};
    const text = typeof msg.content === 'string' ? msg.content : '';
    if (text) event({ type: 'text-delta', text });
    const toolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls.map(tc => ({
      id: tc.id || `call_${Math.random().toString(36).slice(2, 10)}`,
      name: tc.function?.name || '',
      argumentsText: tc.function?.arguments || '{}',
    })) : [];
    return { text, toolCalls };
  }

  let text = '';
  const toolMap = new Map();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let chunk;
      try { chunk = JSON.parse(payload); } catch { continue; }
      const delta = chunk?.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === 'string' && delta.content) {
        text += delta.content;
        event({ type: 'text-delta', text: delta.content });
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const index = tc.index ?? 0;
          const entry = toolMap.get(index) || { id: '', name: '', argumentsText: '' };
          if (tc.id) entry.id = tc.id;
          if (tc.function?.name) entry.name += tc.function.name;
          if (tc.function?.arguments) entry.argumentsText += tc.function.arguments;
          toolMap.set(index, entry);
        }
      }
    }
  }
  const toolCalls = [...toolMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, entry]) => ({
      id: entry.id || `call_${Math.random().toString(36).slice(2, 10)}`,
      name: entry.name,
      argumentsText: entry.argumentsText || '{}',
    }))
    .filter(tc => tc.name);
  return { text, toolCalls };
}

async function readAnthropicResponse(response, event) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream')) {
    const json = await response.json();
    const content = Array.isArray(json?.content) ? json.content : [];
    let text = '';
    const toolCalls = [];
    for (const block of content) {
      if (block.type === 'text' && block.text) {
        text += block.text;
        event({ type: 'text-delta', text: block.text });
      } else if (block.type === 'tool_use') {
        toolCalls.push({ id: block.id, name: block.name, input: block.input || {} });
      }
    }
    return { text, toolCalls };
  }

  let text = '';
  const blocks = new Map();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let chunk;
      try { chunk = JSON.parse(payload); } catch { continue; }
      if (chunk.type === 'content_block_start' && chunk.content_block) {
        blocks.set(chunk.index, {
          type: chunk.content_block.type,
          id: chunk.content_block.id || '',
          name: chunk.content_block.name || '',
          argumentsText: '',
        });
      } else if (chunk.type === 'content_block_delta' && chunk.delta) {
        if (chunk.delta.type === 'text_delta' && chunk.delta.text) {
          text += chunk.delta.text;
          event({ type: 'text-delta', text: chunk.delta.text });
        } else if (chunk.delta.type === 'input_json_delta' && chunk.delta.partial_json) {
          const b = blocks.get(chunk.index);
          if (b) b.argumentsText += chunk.delta.partial_json;
        }
      }
    }
  }
  const toolCalls = [...blocks.values()]
    .filter(b => b.type === 'tool_use' && b.name)
    .map(b => {
      let input = {};
      try { input = b.argumentsText ? JSON.parse(b.argumentsText) : {}; } catch { input = {}; }
      return { id: b.id || `tool_${Math.random().toString(36).slice(2, 10)}`, name: b.name, input };
    });
  return { text, toolCalls };
}

export async function runApiProvider({
  cli,
  model,
  prompt,
  messages,
  signal,
  event,
  call,
  maxSteps = 50,
  toolDefs = [],
  attachmentInput,
  fetchImpl = fetch,
}) {
  const secret = getApiProviderSecret(cli.id);
  const protocol = secret?.protocol || cli.protocol || 'openai';
  const baseUrl = String(secret?.baseUrl || cli.baseUrl || '').replace(/\/+$/, '');
  const apiKey = String(secret?.apiKey || '');
  if (!baseUrl) throw Error(`API 配置「${cli.name}」缺少 Base URL`);

  const userParts = await buildUserParts(messages, attachmentInput, cli, model, protocol);
  const steps = Math.max(1, Number(maxSteps) || 1);

  if (protocol === 'anthropic') {
    const apiMessages = [{
      role: 'user',
      content: userParts.length === 1 && userParts[0].type === 'text' ? userParts[0].text : userParts,
    }];
    const tools = toolDefs.length ? anthropicTools(toolDefs) : undefined;
    for (let step = 0; step < steps; step += 1) {
      signal?.throwIfAborted?.();
      const headers = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
      };
      if (apiKey) headers['x-api-key'] = apiKey;
      const response = await fetchImpl(`${baseUrl}/messages`, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          system: prompt,
          messages: apiMessages,
          stream: true,
          ...(tools ? { tools } : {}),
        }),
      });
      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        throw Error(`${cli.name} 请求失败（HTTP ${response.status}）：${errText.slice(0, 240)}`);
      }
      const turn = await readAnthropicResponse(response, event);
      if (!turn.toolCalls.length) return;
      const assistantContent = [];
      if (turn.text) assistantContent.push({ type: 'text', text: turn.text });
      for (const tc of turn.toolCalls) {
        assistantContent.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.input });
      }
      apiMessages.push({ role: 'assistant', content: assistantContent });
      const results = [];
      for (const tc of turn.toolCalls) {
        signal?.throwIfAborted?.();
        const res = await call(tc.id, tc.name, tc.input);
        results.push({ type: 'tool_result', tool_use_id: tc.id, content: formatToolResultText(res) });
      }
      apiMessages.push({ role: 'user', content: results });
    }
    return;
  }

  // OpenAI 兼容协议
  const apiMessages = [
    { role: 'system', content: prompt },
    {
      role: 'user',
      content: userParts.length === 1 && userParts[0].type === 'text' ? userParts[0].text : userParts,
    },
  ];
  const tools = toolDefs.length ? openAiTools(toolDefs) : undefined;
  for (let step = 0; step < steps; step += 1) {
    signal?.throwIfAborted?.();
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const response = await fetchImpl(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model,
        messages: apiMessages,
        stream: true,
        ...(tools ? { tools } : {}),
      }),
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw Error(`${cli.name} 请求失败（HTTP ${response.status}）：${errText.slice(0, 240)}`);
    }
    const turn = await readOpenAiResponse(response, event);
    if (!turn.toolCalls.length) return;
    apiMessages.push({
      role: 'assistant',
      content: turn.text || null,
      tool_calls: turn.toolCalls.map(tc => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.name, arguments: tc.argumentsText },
      })),
    });
    for (const tc of turn.toolCalls) {
      signal?.throwIfAborted?.();
      let args = {};
      try { args = tc.argumentsText ? JSON.parse(tc.argumentsText) : {}; } catch { args = {}; }
      const res = await call(tc.id, tc.name, args);
      apiMessages.push({ role: 'tool', tool_call_id: tc.id, content: formatToolResultText(res) });
    }
  }
}
