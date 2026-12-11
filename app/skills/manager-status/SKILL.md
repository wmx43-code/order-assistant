---
name: manager-status
role: manager
description: 查询所辖店铺成员的任务状态、等待确认事项和最近结果。
tools: getShopMembers
---

# 查询成员状态

1. 用户询问指定店铺时按目录确定店铺，查询所有下属时省略 `shop`。
2. 用 `getShopMembers` 读取当前结果。按用户指定的店铺、角色和信息范围汇总空闲、排队、进行中、等待确认及最近结果。需要操作时指出相关成员会话。
