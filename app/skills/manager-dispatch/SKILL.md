---
name: manager-dispatch
role: manager
description: 将当前任务派给所辖店铺成员，在管家内跟进子任务和确认卡。
tools: runShopTask, runShopTasks
---

# 管家派单

1. 从当前店铺目录确定所辖店铺和已添加的发货员、美术或客服角色。目标不明确时请用户选定。用户只查进度时用 manager-status，预约未来执行时用 manager-schedule。到点触发的任务直接按本次范围处理。
2. 将用户指定的订单范围、风格、语气或其他参数完整传给成员。一个任务调用 `runShopTask`，多个独立任务使用 `runShopTasks`。查单传 `readOnly:true`，准备订单审核或发货分别传 `prepareAction:"audit"` 或 `"ship"`（批量出图时发货员会自动按同 Listing / 同图分队并在发货员下方创建独立任务子智能体并行处理）。用户明确要求后台执行时传 `waitForReceipt:false`。
3. 回执包含 tasks 时，按店铺、子助理和订单号报告分配结果及各自进度。不要把内部 JSON、会话 ID 或工具参数直接贴给用户。区分已派单、待确认和已完成。再次查询进度时读取最新状态，避免重复派单。
4. 用户可以点击回执中的任务，也可在管家顶部「店铺任务」搜索订单号，查看样品、填写修改意见、重试或操作原确认卡。派单、定时任务及管家转述均不能代替用户确认。
