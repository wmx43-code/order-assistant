import { listSkills } from './skills/index.mjs';

const panelTriggers = new Map([
  ['manager-schedule', '管家主页 → 自动化 → 新建定时任务。可预约一次或重复执行，也可在对话中安排。'],
  ['art-scheduled', '管家主页 → 自动化 → 新建定时任务，选择「美术 · 趋势分析」或「美术 · 新设计」。'],
  ['manager-status', '在管家顶部展开「店铺任务」，按店铺、角色、订单号或状态搜索。'],
  ['manager-dispatch', '点击派单回执中的任务，或在管家右侧「待处理事项」点击审批，在中间对话栏处理。'],
  ['manager-stop', '在管家「店铺任务」中点击停止或停止整组，也可直接告诉管家要停止哪些店铺任务。'],
  ['shipper-audit', '在待审核分组点击「处理所选」或「处理整店待审核」，也可在单个订单点击「审核」。'],
  ['shipper-craft-check', '在待处理分组点击「处理所选」，或在单个订单点击「出图与申请运单号」，都会先核对工艺。'],
  ['shipper-artwork', '在待处理分组点击「处理所选」，或在单个订单点击「出图与申请运单号」，核对为雕刻工艺后进入。'],
  ['shipper-preflight', '随发货流程保存样品后执行。'],
  ['shipper-logistics', '随发货流程保存样品后执行。'],
  ['shipper-tracking', '从订单面板启动发货流程，核对订单和物流后确认申请。'],
  ['shipper-warehouse', '勾选仓库订单后点击「移入待打单」。'],
  ['art-mockup-set', '在新品方案点击「生成效果图」。'],
  ['art-mockup-revise', '在方案中选图后点击「按意见重新生成所选图」。'],
  ['kefu-draft', '在回复卡上点击「重新拟稿」。在管家负责的店铺或客服设置中切换审批和自动回复。'],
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
