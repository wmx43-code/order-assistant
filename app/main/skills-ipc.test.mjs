import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { skillBrowserMethods } from './skills-ipc.mjs';

test('技能目录列出四种角色下现有的 16 个技能，详情提供完整正文和工具', () => {
  const summaries = skillBrowserMethods.listSkills();
  assert.equal(new Set(summaries.map(skill => skill.name)).size, 16);
  const counts = {};
  for (const summary of summaries) {
    const { name, role, title, description } = summary;
    counts[role] = (counts[role] ?? 0) + 1;
    assert.deepEqual(Object.keys(summary).sort(), ['description', 'name', 'role', 'title']);
    assert.ok(description);
    const { tools, instructions, panelTrigger, ...metadata } = skillBrowserMethods.readSkill(name);
    const source = readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
    assert.deepEqual(metadata, summary);
    assert.ok(instructions.startsWith(`# ${title}\n`));
    assert.equal(instructions.replaceAll('\r\n', '\n'), source.split('\n---\n')[1].trim());
    assert.deepEqual(tools, /^tools: (.+)$/m.exec(source)[1].split(',').map(tool => tool.trim()));
    if (name === 'shipper-audit') assert.match(panelTrigger, /处理整店待审核/);
  }
  assert.deepEqual(counts, { shipper: 7, meishu: 4, kefu: 1, manager: 4 });
  const schedule = skillBrowserMethods.readSkill('manager-schedule');
  assert.deepEqual(schedule.tools,['manage_automation']);
  assert.match(schedule.panelTrigger,/新建定时任务/);
  assert.match(schedule.instructions,/art-analysis.*art-design/);
  assert.match(skillBrowserMethods.readSkill('art-scheduled').instructions,/meishu_save_design_plan/);
  assert.match(skillBrowserMethods.readSkill('kefu-draft').instructions,/退款.*纠纷/);
  assert.match(schedule.instructions,/delayMinutes.*YYYY-MM-DDTHH:mm/);
});

test('发货员分别看到核对商品工艺和雕刻流程，两项都列出订单按钮入口', () => {
  const craft = skillBrowserMethods.readSkill('shipper-craft-check');
  const artwork = skillBrowserMethods.readSkill('shipper-artwork');
  assert.deepEqual([craft.role, craft.title, artwork.role, artwork.title], ['shipper', '核对商品工艺', 'shipper', '雕刻流程']);
  for (const skill of [craft, artwork]) assert.match(skill.panelTrigger, /处理所选.*出图与申请运单号/u);
  assert.match(craft.instructions, /设置 → 产品表[\s\S]*以订单工艺为准[\s\S]*#订单号 第 N 件 用雕刻/u);
  assert.match(artwork.instructions, /shipper-craft-check.*雕刻、激光雕刻或刻字/u);
  assert.doesNotMatch(artwork.instructions, /设置 → 产品表|#订单号 第 N 件 用雕刻/u);
});

test('技能详情只接受已注册的名称，空值与文件路径均被拒绝', () => {
  for (const input of [undefined, null, {}, '', 'constructor', 'SHIPPER-AUDIT', '../shipper-audit/SKILL.md', 'shipper-audit/SKILL.md']) {
    assert.throws(() => skillBrowserMethods.readSkill(input), /找不到该技能/);
  }
});

test('preload 仅提供列出和查看技能的调用', async () => {
  const calls = [];
  let api;
  runInNewContext(readFileSync(new URL('../preload.cjs', import.meta.url), 'utf8'), {
    require: () => ({
      contextBridge: { exposeInMainWorld: (name, value) => {
        assert.equal(name, 'agentApi');
        api = value;
      } },
      ipcRenderer: { invoke: async (...args) => { calls.push(args); } },
    }),
  });
  assert.deepEqual(Object.keys(api.skills), ['list', 'read']);
  await api.skills.list();
  await api.skills.read('shipper-artwork');
  assert.deepEqual(calls, [['agent:listSkills'], ['agent:readSkill', 'shipper-artwork']]);
});
