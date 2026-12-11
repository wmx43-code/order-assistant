// This entry point runs in the turn's private stdio process. Publish only the
// tools that its main-process broker accepts, using the standard MCP transport.
import { definitions } from '../../tools/orders-tools.mjs';
import { generalDefinitions } from '../../tools/general-tools.mjs';
import { shopControlTools, setShopsTool, shopAliasInstruction } from '../manager.mjs';

import { manageAutomationTool } from '../automations.mjs';
import { reviewTool } from '../../tools/review-tools.mjs';
import { loadSkillTool, preShipCheckTool, refreshLogisticsTool, startOrderSkillTool, warehouseMoveTool } from '../skills/index.mjs';

const allowed = new Set(JSON.parse(process.env.ORDER_ASSISTANT_TOOLS));
const { attachmentImageTool, shopRoles } = await import('../shop-roles.mjs');
const roleTools = Object.values(shopRoles).flatMap(role => Array.isArray(role.tools) ? role.tools.map(({name, description, inputSchema}) => ({name, description, inputSchema})) : []);
const catalog = [...definitions, ...generalDefinitions, attachmentImageTool, ...roleTools, ...shopControlTools, setShopsTool, manageAutomationTool, reviewTool,
  loadSkillTool, preShipCheckTool, refreshLogisticsTool, startOrderSkillTool, warehouseMoveTool].filter(tool => allowed.has(tool.name)).map(tool => {
  if (tool.name !== 'dxm_order_states' || process.env.ORDER_BOUND_TOOLS === '0') return tool;
  return {...tool, description:`读取绑定店铺在店小秘面板里的订单状态和各组数量。${shopAliasInstruction} 查询本店全部订单时省略 envId 和 orderIds，指定订单时传真实订单号。`};
});
definitions.splice(0,definitions.length,...catalog);
generalDefinitions.length = 0;
await import('../../tools/mcp-server.mjs');
