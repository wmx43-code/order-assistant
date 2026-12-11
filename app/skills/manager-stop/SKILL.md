---
name: manager-stop
role: manager
description: 按用户明确要求打断所辖店铺中指定成员的当前或排队任务。
tools: stopShopMember
---

# 打断成员任务

1. 从用户当前指示确定一个所辖店铺和指定角色。目标含糊时先问。
2. 使用 `stopShopMember` 取消该成员进行中或排队的任务及仍在等待的工具调用。按工具实际结果说明是否停止。已经完成的操作按现有结果报告。
