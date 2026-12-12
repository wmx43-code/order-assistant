---
name: manager-stop
role: manager
description: 按用户明确要求停止所辖店铺成员的运行、排队或待确认任务，也可单独结束指定子任务。
tools: getShopMembers, stopShopMember
---

# 停止店铺任务

1. 按用户本轮明确要求，用 `getShopMembers` 核对所辖店铺、角色、orders 和 tasks。只查询进度时不得停止。若只指定一单却与其他订单共用一个子任务，先说明影响范围并确认。
2. 停止指定子任务时，将对应的 sessionId、店铺和 shopRole 传给 `stopShopMember`。停止整个成员时省略 sessionId，可结束该成员及其子任务，包括排队和等待确认的订单。用户明确要求停止全店时，逐个处理该店成员。按 stoppedTasks 报告结果。
3. 停止后保留已完成的操作和文件，未处理的订单确认卡失效。不得代替用户确认、发送消息、撤销已执行操作或关闭定时计划。
4. 用户明确要求停止旧任务后重做时，核实旧任务已结束后继续使用 manager-dispatch 派发本轮指定的新任务。仅要求停止时不再派单。
