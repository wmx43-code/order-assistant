# 旧版与 Orca 界面对照

旧版行号指 `app/renderer/app.js`。`R` 指同目录的 `renderers.js`。表内接口均属于桌面 `window.agentApi`。店铺面板的读取和动作同时携带 `sessionId` 和 `envId`，各步批准属于当前店铺子会话。

|功能|旧版入口（行）|桌面接口|新版入口|
|---|---|---|---|
|✓ 本地启动、主题、侧栏和搜索|144、460、5143、7284|桌面 preload；主题使用本地偏好|`main.tsx`、`App.tsx`，缺少桥接时显示桌面入口提示|
|✓ 新建、改名、删除、首句命名、旧会话|4981、6301、6327、6374、6413|listSessions、createSession、renameSession、deleteSession|会话操作、左栏其他对话|
|✓ 管家、归属、店铺子会话、回执|349、4748、5207、5264、5819|managers.list/create/setShops、createSession、onEvent|左栏、管家主页、可点击回执|
|✓ 店铺检测、导入、去重、刷新与错误|274、285、303、324、5035、5383|shops.list/detect/detectAndImport/refresh|店铺分组的加号和各行刷新|
|✓ 模型分组、选择、不可用原因和 CLI 重测|5579、5599、6152、6394、6548|listModels、setSessionModel、rescanClis、getStatus|输入框模型菜单、连接器和设置|
|✓ 消息、Markdown、复制、快捷提示、换行、停止与流式输出|11、4273、5795、5931、5974、6413、6471、7250|send、stop、getHistory、onEvent|对话区，长命令保留末尾 512 KiB|
|✓ 命令、文件差异、目录、搜索、网页快照、截图放大、工具错误|490、609、626、5815；R 1385–2161|onEvent、getHistory、openWorkspacePath、revealWorkspacePath|复用旧 `ToolRenderers`，面板在对话中展开|
|✓ 权限请求、一次允许、保存规则、拒绝、超时与停止|4185、4424、4458、4611；R 1097|onEvent、decidePermission、getSettings|当前会话的权限卡，仅后端给出 suggestedRule 时提供总是允许|
|✓ 工作区目录树、文件夹搜索、刷新、打开、显示位置、更换目录|958、988、1233、1361、1394|listWorkspace、openWorkspacePath、revealWorkspacePath、chooseWorkspaceDir、onEvent|右栏文件，店铺目录按缓存 folder 定位|
|✓ 设置、权限模式、允许和拒绝规则、工作区目录和最大步数|504、6644、6743、6964、7003|getSettings、saveSettings、chooseWorkspaceDir|设置、输入框盾牌菜单|
|✓ 环境状态、定时检测、启动店小秘、重新检测 CLI|6016、6053、6122、6152、6193|getStatus、openDxmEdge、rescanClis|环境状态、右栏连接器|
|✓ 店铺订单、中文状态、多分组、组计数差额、分页、搜索、勾选及刷新|1445、1560、1650、1768、1804、1946、2053、3512|getOrderStates|选店进入右栏订单，保留待审核、待处理、仓库和其他实际状态|
|✓ 订单详情、包裹、收货地址、商品、额外字段、原始 JSON、复制、重试|2110、2266、2293、2375、2550、3051、3319|getOrderDetail、openDxmEdge|点订单号进入详情，返回列表保留搜索和选中项|
|✓ 单笔审核、出图与申请|3094、3134|runOrderAction、send、onEvent|详情启动流程，对话中确认各步|
|✓ 批量勾选、组内全选、混合批次|1764、1783、1832、3210、3266、4585|runOrderActions、send、onEvent|待审核先审核，等待结单后再启动待处理的出图；停止或出错清除后续批次|
|✓ 商品图、样例、实物效果图和刻字稿、放大、自然语言改图、确认保存|490、4503、5815、6413；R 1676|onEvent、getHistory、send|工作过程内预览，确认卡支持逐步通过、意见与取消|
|✓ 申请前核对、差异、Etsy 快照时间、最后确认|4503、5815、6413；R 400|onEvent、getHistory、send|对话内显示后端逐字段核对、快照时间和用户确认；单笔和批量均保留原始说明|
|✓ 实际错误与店小秘登录提示|2110、2335、4176、6193|openDxmEdge、onEvent|订单页重试、打开店小秘、对话工具错误和提示|

管家事项、自动化和头像分别使用 `manager.items`、`automations.*` 和 `managers.*Avatar`。

## 验收截图

|上表中的功能|本工作区的截图|
|---|---|
|启动、主题、左栏搜索、管家与子会话|[管家主页](screenshots/01-manager-home.png) · [搜索 024](screenshots/06-search-024.png) · [右栏收起](screenshots/03-right-collapsed.png)|
|会话操作、店铺检测与去重|[会话操作](screenshots/phase2/13-session-actions.png) · [重复导入提示](screenshots/phase2/12-duplicate-import.png)|
|模型、CLI、设置、权限模式、环境状态|[模型菜单](screenshots/05-models.png) · [设置](screenshots/phase2/11-settings.png) · [权限模式](screenshots/04-permissions.png) · [环境折叠](screenshots/07-environment-collapsed.png)|
|消息、工具卡片、权限请求、截图放大|[对话中的工具结果](screenshots/phase2/06-mock-proof.png) · [权限请求](screenshots/phase2/09-mock-permission.png) · [放大](screenshots/phase2/07-mock-zoom.png)|
|工作区、店铺订单、详情、核对结果|[工作区](screenshots/phase2/03-real-workspace.png) · [实店订单](screenshots/phase2/01-real-orders.png) · [实店详情](screenshots/phase2/02-real-detail.png) · [实店字段核对](screenshots/phase2/04-real-comparison.png)|
|单笔启动、批量审核、生成样品、反馈、保存、申请|[单笔启动确认](screenshots/phase2/10-mock-single-review.png) · [批量审核确认](screenshots/phase2/05-mock-audit.png) · [样品确认](screenshots/phase2/06-mock-proof.png) · [申请前核对与确认](screenshots/phase2/08-mock-application.png)|
|查询错误、打开店小秘|[登录错误与重试](screenshots/phase2/14-orders-error.png)|

`npm run typecheck` 和 `npm run build` 在 `app/renderer-orca` 通过。阶段二验收使用隐藏 Electron 窗口、实际 `app/preload.cjs` 和构建产物。实店用例复制了先前实际导入 SHOP01-Demo 的 `manager-automation-real-ZK5H1E` 验收数据目录中的会话、设置及店铺缓存，通过临时主进程调用真实的店铺只读查询、详情、工作区和核对工具。`04-real-comparison` 使用只读 `scopedOrderTools(...)('compare_order', ...)` 的实际返回值，经工具结果事件展示。当前 preload 通过对话流程提供核对结果。

写操作由单独的临时 IPC 处理器记录。验收检查了勾选和首次启动、准备完成后等待点击、混合批次先审核再准备出图、放大两页预览、发送修改意见、保存后再次确认申请，以及权限拒绝。本次实店验收没有执行审核、保存样品或申请运单号。截图按仓库现有 `screenshots/` 忽略规则保存在本工作区。
