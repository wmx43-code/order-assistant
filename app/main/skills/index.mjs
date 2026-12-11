import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { actionDefinition } from '../../tools/order-actions.mjs';

function resolveSkillsDir() {
  if (process.resourcesPath) {
    const packaged = path.join(process.resourcesPath, 'skills');
    if (existsSync(packaged)) return pathToFileURL(packaged + path.sep);
  }
  const candidates = [
    new URL('../../skills/', import.meta.url),
    new URL('../../app/skills/', import.meta.url),
    new URL('../../../app/skills/', import.meta.url),
  ];
  return candidates.find(dir => existsSync(dir)) || candidates[0];
}
const directory = resolveSkillsDir();
const roles = new Set(['shipper', 'meishu', 'kefu', 'manager']);
const skills = new Map();
for (const entry of readdirSync(directory, {withFileTypes:true})) {
  if (!entry.isDirectory() || !/^[a-z0-9-]+$/.test(entry.name)) continue;
  const document = readFileSync(new URL(`${entry.name}/SKILL.md`, directory), 'utf8');
  const header = /^---\r?\nname: ([\w-]+)\r?\nrole: (\w+)\r?\ndescription: ([^\r\n]+)\r?\ntools: ([\w, ]+)\r?\n---\r?\n([\s\S]+)$/.exec(document);
  if (!header || header[1] !== entry.name || !roles.has(header[2])) throw Error(`业务 skill 元数据无效：${entry.name}`);
  const [,name,role,description,tools,instructions] = header;
  skills.set(name, Object.freeze({name,role,description,tools:Object.freeze(tools.split(',').map(tool=>tool.trim())),instructions:instructions.trim()}));
}

export function getSkill(role, name) {
  const skill = skills.get(name);
  if (!skill || skill.role !== role) throw Error('当前会话无法使用该业务 skill');
  return skill;
}

export function listSkills() {
  return [...skills.values()];
}

export function skillsFor(role, tools) {
  return [...skills.values()].filter(skill => skill.role === role && skill.tools.some(tool=>tools.includes(tool)));
}

export function skillRole(session) {
  return session.role === 'manager' ? 'manager' : session.shop ? session.shopRole || 'shipper' : undefined;
}

export function orderSkill(flow) {
  if (flow.action === 'audit') return 'shipper-audit';
  if (['prepare','artwork-process'].includes(flow.stage)) return 'shipper-craft-check';
  return ['final','submitting'].includes(flow.stage) ? 'shipper-tracking' :
    flow.stage === 'shipment-check' ? 'shipper-logistics' : 'shipper-artwork';
}

// Panel actions keep their own progress and confirmation UI.
export function runPanelSkill(session, name, emit, operation) {
  const skill = getSkill(skillRole(session), name);
  emit(session.id,{type:'skill-start',name:skill.name,source:'panel'});
  return operation();
}

export function recordSkill(event, skill) {
  const callId = crypto.randomUUID();
  const name = loadSkillTool.name;
  event({type:'tool-call',callId,name,args:{name:skill.name}});
  event({type:'tool-result',callId,name,ok:true,data:{name:skill.name,description:skill.description}});
}

export const loadSkillTool = {
  name:'load_skill', description:'按当前明确的业务请求读取当前角色对应 skill 的固定步骤、可用工具和确认点。普通对话无需调用。',
  inputSchema:{type:'object',required:['name'],additionalProperties:false,properties:{name:{type:'string',description:'当前角色业务 skill 的名称'}}},
};

const orderId = {type:'string',pattern:'^[0-9]{5,30}$',description:'本店真实 Etsy 订单号'};
const orderIds = {type:'array',minItems:1,maxItems:100,items:orderId};
export const startOrderSkillTool = {
  name:'start_order_skill', description:'启动已加载的核对商品工艺、雕刻流程或申请运单号 skill。只处理用户确定的订单范围。已有未完成流程时使用 order_action_step。',
  inputSchema:{type:'object',required:['orderIds'],additionalProperties:false,properties:{
    orderIds,
    adjustments:{type:'array',maxItems:100,description:'仅出图。把用户明确要求的初始修改关联到具体订单；可指定具体商品序号。',items:{
      type:'object',required:['orderId','adjustment'],additionalProperties:false,properties:{
        orderId,itemIndex:{type:'integer',minimum:0,description:'从 0 开始的商品序号。省略会应用于该订单每件商品。'},
        adjustment:actionDefinition.inputSchema.properties.adjustment,
      },
    }},
  }},
};
export const preShipCheckTool = {
  name:'pre_ship_check', description:'只读核对本店一单的 Etsy 和实时店小秘信息，返回已核对、差异及未核对字段。',
  inputSchema:{type:'object',required:['orderId'],additionalProperties:false,properties:{orderId}},
};
export const refreshLogisticsTool = {
  name:'refresh_order_logistics', description:'继续当前发货流程中已完成样品保存的订单，按店铺设置准备物流并回读。指定订单时只操作这些单。',
  inputSchema:{type:'object',additionalProperties:false,properties:{orderIds}},
};
export const warehouseMoveTool = {
  name:'warehouse_move', description:'按用户指定的本店单号计划移入待打单。仅在应用确认卡批准后提交并回读。',
  inputSchema:{type:'object',required:['orderIds'],additionalProperties:false,properties:{orderIds,dryRun:{type:'boolean'}}},
};