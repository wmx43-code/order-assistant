# 仓库组：勾选「申请成功」的订单移入待打单

## 入口

右侧「店铺订单」面板的「仓库」组（运单号申请-自营仓库 / 运单号申请-海外仓库）
现在和「待审核」「待处理」一样带勾选框。勾选后点组内的「移入待打单（n）」，
只处理符合店小秘行按钮条件的包裹，完成后逐单回读确认。

## 店小秘接口

- 单笔移入待打单：`POST /api/package/moveAllocated.json`，表单 `packageId=<包裹 ID>`。
- 成功判定：响应 `code == 0`；否则把 `msg` 作为失败原因。
- 页面行按钮的显示条件：`orderState === 'processed'`、`isOverseaWarehose === 0`、
  `applyTrackNumStatus !== 'applying'`。批量接口 `/api/package/batchMoveAllocated.json`
  依赖当前页面勾选和库存分配方式（`fieldType`），本功能不用，逐包裹提交语义更明确。

## 勾选前就显示申请状态

订单列表读取时，`app/tools/order-states.mjs` 会把仓库行包裹的申请结果汇总到行上：

- `applyTrackNumStatus` / `applyTrackNumStatusLabel`：原始值与中文标签（申请成功 / 申请中 / 申请失败 / 未知）；
- `warehouseMovable`：该单是否有可移入待打单的包裹（同单任一包裹符合条件即可移）；
- `warehouseBlocker`：整行都不可移时的原因（运单号申请中、运单号申请失败：…、非自营仓库、包裹已作废等）。

仓库组里不可移的行勾选框禁用，副标题直接写明原因；「全选本组」只选中可移的行。
旧缓存的行没有这些字段时不拦截勾选，提交时后端仍会逐单实时复核。

## 只移申请成功的包裹

提交前仍会逐单读取实时包裹详情复核，只有同时满足以下条件的包裹才会提交：

1. 包裹未作废、未移除；
2. `orderState === 'processed'`（仍在运单号申请）；
3. `isOverseaWarehose === '0'`（自营仓库，店小秘只给自营仓库行显示该按钮）；
4. `applyTrackNumStatus === 'success'`（申请成功；失败、申请中、未知都跳过）。

同一订单的其它包裹会逐条记录跳过原因，不影响符合条件包裹的提交。

## 回读确认

提交后重新读取每个订单的实时详情，按 `packageStatus` 判断被移动的包裹是否已进入
「待打单」（`allocated` / `allocated_has` / `allocated_out` / `allocated_exception`）。
没有确认进入待打单的包裹会在结果里标为「回读未确认」，不会误报成功。

## 演练（dryRun）

设置 `ORDER_ACTION_REHEARSAL=1` 时：

- `moveWarehouseOrders` 先读详情并给出可移包裹计划，这就是最终确认结果；
- 不调用 `moveAllocated`。结果 `intercepted = true`，文案是「演练：已拦截，未提交」，不会显示成处理失败；
- 提交函数本身也再次检查该环境变量并直接拒绝，形成双保险；
- 显式 `dryRun: true` 且未开演练时，仍只返回计划，文案是「演练（未向店小秘提交）」，不算已拦截；
- 验收脚本 `C:\Users\<user>\AppData\Local\Temp\cangku-warehouse-research\dryrun-real.mjs`
  对真实店铺只做只读列表/详情查询，输出 `moved: 0`。

## 代码与测试

- 后端：`app/tools/warehouse-tools.mjs`
  - `warehouseMoveBlocker(pkg)`：资格与跳过原因；
  - `planWarehouseMove(detail)`：拆分可移 / 跳过；
  - `moveWarehouseOrders({envId, orderIds, dryRun})`：读取、筛选、提交、回读。
- 列表行：`app/tools/order-states.mjs`
  - `applyTrackNumStatusLabel(value)`：申请状态中文；
  - `warehouseApplyInfo(packages)`：汇总出行上的申请状态、可移判定与原因。
- 界面：`app/renderer-orca/src/warehousepackages.tsx`（组内按钮、行状态、结果），
  `Orders.tsx`（仓库组勾选、行禁用与原因、全选只选可移、移完刷新缓存）。
- 测试：
  - `node --test app/tools/order-states.test.mjs`：申请成功 / 申请中 / 申请失败 / 海外仓 / 同单多包裹映射；
  - `node --test app/tools/warehouse-tools.test.mjs`
    - dryRun 零提交；
    - 只移申请成功 + 自营仓库；
    - 回读确认 / 未确认；
    - 单包裹失败隔离；
    - `ORDER_ACTION_REHEARSAL=1` 强制拦截；
    - 订单号、数量与依赖接口校验。
