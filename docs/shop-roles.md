# 店铺子智能体

每个店铺可有一位发货员、一位客服和一位美术。展开左栏店铺即可切换角色，在店铺的更多菜单中添加角色，在角色的更多菜单中确认移除。移除会删除该角色的本地对话。重新添加会建立空白会话。

## 会话与发货员

店铺绑定仍用 `shop.envId` 和 `shop.name`。`role` 继续表示 `chat` 或 `manager`，`shopRole` 标记 `shipper`、`kefu` 或 `meishu`。每个子智能体独立保存会话 ID、历史、模型和摘要。旧店铺会话读取时按 `shipper` 解释，保留原 ID、附件和进行中的订单步骤。管家派单继续使用发货员。如果用户移除了发货员，管家派单时会提示添加。移除店铺会清理所有角色。

`app/main/shop-roles.mjs` 注册角色名称、Lucide 图标、提示词、工具和默认面板，并向渲染端提供角色目录。发货员沿用原有订单流程和确认卡。客服和美术具备独立聊天与空面板，本次交付的是后续业务功能的接入点。

## 接入客服和美术

| 角色 | 主进程模块 | React 面板 |
| --- | --- | --- |
| 客服 | `app/main/kefu.mjs` | `app/renderer-orca/src/KefuPanel.tsx` |
| 美术 | `app/main/meishu.mjs` | `app/renderer-orca/src/MeishuPanel.tsx` |

主进程模块导出 `tools` 和 `registerIpc`。添加模型工具时，在 `tools` 数组中增加 `{name, description, inputSchema, run}`，工具名用各自的 `kefu_` 或 `meishu_` 前缀。MCP 进程会导入相同模块读取 schema，在 `registerIpc` 内启动主进程专用的监听器。`run({sessionId, shop, args, signal, permit, event})` 使用主进程解析的店铺身份，返回 `{data, summary}`。需要用户同意的写入由业务模块核实当次确认。取消任务时遵守 `signal`。

`registerIpc({handle, notify, sessions})` 在主进程启动时调用一次。`sessions()` 随时列出当前安装了该角色的会话。`handle('recent', async ({session, shop, payload}) => ...)` 注册面板操作。在面板中调用 `w.api.shopRoles.panel(w.selected, 'recent', payload)`。主进程按照会话 ID 确定店铺和角色，只调用本角色的处理函数。

当某店有新消息或设计更新时，调用 `notify(sessionId, data, unread)`。`unread` 为该角色当前的业务未读总数，主进程持久化这个数，并通过 `shop-role-update` 更新对应侧栏行。读完某段买家聊天后，业务模块重新计算未读总数并再次通知。面板在挂载时先读取快照，然后通过 `w.api.onEvent` 订阅更新，按 `event.type === 'shop-role-update' && event.sessionId === w.selected` 筛选；组件卸载时调用订阅返回的清理函数。聊天运行状态和后台回复提示由现有工作台按会话 ID 单独维护。
