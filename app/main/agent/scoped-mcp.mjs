// This entry point runs in the turn's private stdio process. Publish only the
// tools that its main-process broker accepts, using the standard MCP transport.
// When ORDER_ASSISTANT_TOOLS_FILE is provided by the main process, this entry
// uses ONLY Node built-ins (zero external/native dependencies like sharp), so
// packaged Electron builds never fail under ELECTRON_RUN_AS_NODE=1.
import fs from 'node:fs';
import net from 'node:net';
import readline from 'node:readline';

async function loadTools() {
  const toolsFile = process.env.ORDER_ASSISTANT_TOOLS_FILE;
  if (toolsFile) {
    const parsed = JSON.parse(fs.readFileSync(toolsFile, 'utf8'));
    if (Array.isArray(parsed)) return parsed;
  }
  const allowed = new Set(JSON.parse(process.env.ORDER_ASSISTANT_TOOLS || '[]'));
  const [
    { definitions },
    { generalDefinitions },
    { shopControlTools, setShopsTool, shopAliasInstruction },
    { manageAutomationTool },
    { reviewTool },
    { loadSkillTool, preShipCheckTool, refreshLogisticsTool, startOrderSkillTool, warehouseMoveTool },
    { attachmentImageTool, shopRoles },
  ] = await Promise.all([
    import('../../tools/orders-tools.mjs'),
    import('../../tools/general-tools.mjs'),
    import('../manager.mjs'),
    import('../automations.mjs'),
    import('../../tools/review-tools.mjs'),
    import('../skills/index.mjs'),
    import('../shop-roles.mjs'),
  ]);
  const roleTools = Object.values(shopRoles).flatMap(role =>
    Array.isArray(role.tools)
      ? role.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      : [],
  );
  return [
    ...definitions,
    ...generalDefinitions,
    attachmentImageTool,
    ...roleTools,
    ...shopControlTools,
    setShopsTool,
    manageAutomationTool,
    reviewTool,
    loadSkillTool,
    preShipCheckTool,
    refreshLogisticsTool,
    startOrderSkillTool,
    warehouseMoveTool,
  ]
    .filter(tool => tool && allowed.has(tool.name))
    .map(tool => {
      if (tool.name !== 'dxm_order_states' || process.env.ORDER_BOUND_TOOLS === '0') {
        return { name: tool.name, description: tool.description, inputSchema: tool.inputSchema };
      }
      return {
        name: tool.name,
        description: `读取绑定店铺在店小秘面板里的订单状态和各组数量。${shopAliasInstruction} 查询本店全部订单时省略 envId 和 orderIds，指定订单时传真实订单号。`,
        inputSchema: tool.inputSchema,
      };
    });
}

const tools = await loadTools();

async function call(name, args) {
  const socket = net.createConnection(process.env.ORDER_ASSISTANT_PIPE);
  try {
    socket.setTimeout(660000, () => socket.destroy(Error('工具调用超时')));
    socket.write(JSON.stringify({ token: process.env.ORDER_ASSISTANT_NONCE, name, args }) + '\n');
    socket.setEncoding('utf8');
    let raw = '';
    for await (const chunk of socket) raw += chunk;
    return JSON.parse(raw);
  } finally {
    socket.destroy();
  }
}

async function dispatch(req) {
  if (req.method === 'initialize') {
    return {
      protocolVersion: req.params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'order-assistant', version: '1.0.0' },
    };
  }
  if (req.method === 'ping') return {};
  if (req.method === 'tools/list') return { tools };
  if (req.method === 'tools/call') {
    const result = await call(req.params.name, req.params.arguments || {});
    const { images = [], ...response } = result;
    const content = [
      { type: 'text', text: JSON.stringify(response) },
      ...images.map(image => ({ type: 'image', ...image })),
    ];
    return { content, isError: result.ok === false };
  }
  throw Object.assign(Error('Unknown method'), { code: -32601 });
}

for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let req;
  try {
    req = JSON.parse(line);
    if (req.id === undefined) continue;
    const result = await dispatch(req);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\n');
  } catch (e) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req?.id ?? null, error: { code: e.code || -32603, message: e.message } }) + '\n');
  }
}
