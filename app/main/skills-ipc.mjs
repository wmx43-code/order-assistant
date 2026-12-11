import { listSkills } from './skills/index.mjs';

const panelTriggers = new Map([
  ['shipper-audit', '在待审核分组点击「处理所选」或「处理整店待审核」，也可在单个订单点击「审核」。'],
  ['shipper-craft-check', '在待处理分组点击「处理所选」，或在单个订单点击「出图与申请运单号」，都会先核对工艺。'],
  ['shipper-artwork', '在待处理分组点击「处理所选」，或在单个订单点击「出图与申请运单号」，核对为雕刻工艺后进入。'],
  ['shipper-preflight', '随发货流程保存样品后执行。'],
  ['shipper-logistics', '随发货流程保存样品后执行。'],
  ['shipper-tracking', '从订单面板启动发货流程，核对订单和物流后确认申请。'],
  ['shipper-warehouse', '勾选仓库订单后点击「移入待打单」。'],
  ['art-mockup-set', '在新品方案点击「生成效果图」。'],
  ['art-mockup-revise', '在方案中选图后点击「按意见重新生成所选图」。'],
  ['kefu-draft', '在现有回复卡上点击「重新拟稿」。'],
]);

const catalog = new Map(listSkills().map(({ name, role, description, tools, instructions }) => [name, {
  summary: { name, role, description, title: /^# (.+)/.exec(instructions)?.[1].trim() || name },
  tools,
  instructions,
}]));

export const skillBrowserMethods = {
  listSkills() {
    return Array.from(catalog.values(), ({ summary }) => summary);
  },
  readSkill(name) {
    const skill = catalog.get(name);
    if (!skill) throw Error('找不到该技能');
    return { ...skill.summary, tools: skill.tools, instructions: skill.instructions, panelTrigger: panelTriggers.get(name) };
  },
};
