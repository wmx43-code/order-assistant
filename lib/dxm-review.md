# 店小秘待审核接口

2026-12-09，在专用 Edge 的 `/web/order/paid` 复用已登录标签，只读核对了订单列表、详情和库存搜索。提交表单定义来自店小秘 2026-12 版本的 `utils-L-1a2uyD.js`，调研未提交平台写请求。

| 用途 | 路径 | 约束 |
| --- | --- | --- |
| 店铺目录 | `GET /api/userIn.json` | `data.shopMap` 包含各平台店铺，通过 ID、完整名称或账号唯一匹配 |
| 待审核列表 | `POST /api/package/list.json` | `state=paid`、`shopId`、`platform`，逐页核对总数和归属 |
| 详情 | `POST /api/package/detail.json` | `packageId` 使用字符串 ID。`parentOrder` 和合并子订单的 `productList` 提供商品行，`address.country` 为收件国家 |
| 库存搜索 | `POST /api/dxmCommodityProduct/getProductsOrderPageList.json` | 传入当前订单和行标识；SKU=1、名称=2、编码=3、识别码=4。SKU 精确匹配为 1，模糊匹配为 0 |
| 新配或更换 | `POST /api/dxmCommodityProduct/addProductRealition.json` | `changeRelation=0`，提交当前行对应的内部订单 ID 和一个库存 `productId`。对同一行重复提交会覆盖配对 |
| 发货清单 | `POST /api/package/showAddProduct.json` | `packageId`。详情「发货仓库 → 编辑/追加」从 `productList` 读取当前商品、行 ID 和数量 |
| 保存发货组数 | `POST /api/package/addProduct.json` | `packageId`、`addFromOrderDetail=1`、完整清单 `param`。仅用于已配正确 SKU 但库存组数 ≠ 店小秘订单行数量 `D` 时的修正（使组数等于 `D`），禁止主动修改 `D` 本身 |
| 单件报关 | `POST /api/customsForm/updateCustomForm.json` | `isAddProduct=0`。用所属内部订单 ID 及 `sku/subSku/displaySku` 定位。仅更改 `declaredValue`（USD）和 `weight`（g），沿用原表单其他值 |
| 审核 | `POST /api/package/audit.json` | `packageId`。由用户在卡片上勾选并确认后提交 |

英国店示例 `XM6RHT411745` 的国家是 GB，平台 SKU 是 `TKHNpatula_4wbox`，当时尚未配对。商品描述是四件厨具，现有报关名为「牛皮纸袋 / Kraft bag」。此差异需人工核实，工作流保留原报关名。配对时每个商品行只提交一个已有库存商品。优先选择件数、品类和变体都吻合的普通 SKU。缺少对应件数的普通 SKU 时，查找同样满足这三个条件的已有「(组合)」商品。仍没有合适商品或有多个无法区分的候选时，挂起包裹，由用户选择。`choices[lineId]` 为 `[{sku, quantity}]`，每行恰好一项。首次配对或更换 SKU 后回读，组数与目标不同时通过发货清单修正。SKU 已正确的行直接核对组数。

## 2026-12-09 英国店只读预演

在已登录的店小秘后台标签按店铺 ID `6406496` 读取当时全部待审核订单，加载本地产品表，按每行商品搜索库存并运行 `checkPairing`。三个包裹各有一行、数量均为 1、收件国家均为 GB，均未配对。下表记录当时的候选与挂起原因。

| 包裹 | 平台 SKU | 库存查询结果 | 配对计划 |
| --- | --- | --- | --- |
| `XM6RHT411745` | `TKHNpatula_4wbox` | 返回多种单色厨具，另有灰色 10pcs；未确认同款四件组合 | 待人工选 SKU |
| `XM6RHT411746` | `TKHNpatula_4wbox` | 同样返回多种单色厨具；未确认同款四件组合 | 待人工选 SKU |
| `XM6RHT411747` | `TKNAPS_1` | 标题 `20-500 Pcs` 给出范围。卡片列出 P、B 两个系列各 20、50、100 张的包装，默认各 1 组 | 核实买家所选颜色、张数后选 SKU |

使用 `reviewShop` 对这三个包裹运行 `dryRun:true`。两单厨具仍缺少符合四件要求的候选，餐巾单有六个可选 SKU。三单均为 `pending`，每单各有一条提醒，要求审核前核实原英文报关名 `Kraft bag`。三单计划请求均为空，预演前后两次读取的包裹详情一致。

此前的整店预演中，两单厨具各返回 15 个库存结果，三单的单件报关预览均为 1.50 USD、20 g。隐藏 Electron 窗口验证覆盖了进度及卡片事件、三个包裹的显示和预演审核复选框的禁用状态。

## 2026-12-09 SHOP02 对话只读预演

隐藏 Electron 的独立用户目录加载 SHOP02 的店铺快照和产品表，设置 `ORDER_ACTION_REHEARSAL=1`，通过对话发送「开始审核，订单 4272936629。」。卡片只包含 `XM6RHT411726`，状态为 `planned`。第一步计划配对 `TKSSCUP350-W-4pcs` × 1 组，第二步计划保存每件 0.40 USD、5 g。店小秘标签的网络记录只有店铺、列表、详情和库存查询，写请求为 0，预演前后包裹详情相同。

## SHOP02 配对后的数量核对及手工修正（2026-12-09）

订单 `4272936629`、包裹 `XM6RHT411726` 仍待审核。买家购买 4 个白杯，目标为 `TKSSCUP350-W-4pcs` × 1 组。真实详情中 `productCount=4`、`relationCount=4`、`dxmCpr.orderNum=4`，此时实际配了 **4 组，共 16 个杯子**。店小秘「库存详情」的只读接口 `POST /api/order/lockStockDetail.json` 独立列出了组件 `TKSSCUP350-W`，需求量 `orderNum=16`。组件库存 18、已占用总量 3、可用 15，该包裹配对记录的 `lockNum=0`。16 是拣货需求，尚无本单已扣掉 16 个的证据。报关仍为 1.50 USD、5 g。

店小秘待审核页使用的 `utils-BsuVdxCy.js` 在打开配对弹窗时读取 `relationCount || productCount`，选好 SKU 后将这个值原样作为 `orderCount` 提交。弹窗只选择 SKU 和配对关系范围。此前向该订单提交 `orderCount=1` 后，平台仍生成了 4 组。`orderCount` 是当前订单行数量上下文，`relationCount` 是该库存配对记录的总组数。单行独用时就是整行组数。同店一笔已发货旧单中，两行 `TKSSCUP350-P` 的 `productCount` 各为 1，共用同一 `dxmCpr.id`，两行均返回 `relationCount=2`、`orderNum=2`。不能将这个重复的总数再逐行相加。库存展开公式为 **库存 SKU 组数 × 每组组件数**。当前行送给配对接口的上下文应为 4，没有已验证的 `orderCount` 取值可以在配对时把该行调为 1 组。回读应直接核对库存组数，不能把读到的 4 除以包装数 4。

人工修正此单：

1. 在 SHOP02 的「待审核」打开 `XM6RHT411726`，在订单详情「发货仓库」栏点击「编辑/追加」。本包裹未拆分、未合并，商品行可编辑。
2. 在右侧找到已有的 `TKSSCUP350-W-4pcs`，把发货数量从 **4 改成 1**，点「保存」。保留现有配对，无需追加商品。
3. 重新打开「库存详情」，确认组件 `TKSSCUP350-W` 的「总数量」为 **4**。再核对 Etsy 买家数量 4 和报关规则（每件 0.40 USD、5 g），确认一致后继续审核。

修复后在 `ORDER_ACTION_REHEARSAL=1` 和只读传输白名单下对该包裹运行 `dryRun:true`。卡片显示当前 4 组、目标 1 组，状态为待人工核实；计划写请求 0，真实写请求 0，前后详情一致。预演仅查询店铺 1 次、待审列表 1 次、详情 3 次及库存商品 9 次。卡片另提醒核实英文报关名 `Kraft bag`。上述手工修正尚待操作。

## SHOP02 自动调整组数的只读预演（2026-12-09）

单包编辑器 `utils-BsuVdxCy.js` 用 `showAddProduct.json` 的 `productList` 初始化清单。保存时 `saveProductDetail` 调用 `addProduct.json`，`param` 每行是 `追加标志±productCount±dxmCpr.productId±行 idStr±赠品标志`，以分号连接。普通商品的追加标志为 0，赠品标志为 2。当前清单的每一行都要随表单提交。工作流在写前重新读取清单，按对应行和库存 ID 填入目标组数，保存后重新读取整张清单和包裹详情，核对通过再保存报关。买家购买数量仍取原始订单行。

在已登录的店小秘后台页启用 `ORDER_ACTION_REHEARSAL=1`，传输层只放行查询。对 `XM6RHT411726` 执行 `dryRun:true` 返回 `planned`，保留 `TKSSCUP350-W-4pcs`，第一项计划把已有行从 4 组改成 1 组，第二项计划保存单件 0.40 USD、5 g。预演核对了发货行 ID、库存 ID 和数量。实际查询了店铺目录 2 次、待审列表 2 次、详情 3 次、库存 9 次和编辑清单 1 次，真实写请求为 0。前后包裹详情一致，实单仍为 4 组。新配、改量保存及回读的执行分支已通过模拟店小秘接口验证。

## SHOP02 改为一组后的复查（2026-12-09）

包裹 `XM6RHT411726` 改为一组后，详情 `parentOrder.productList` 与顶层 `productList` 的 `productCount` 和 `quantity` 都从 4 变为 1，`oldQuantity=0`。包裹级 `skuCount=4` 无法分摊到多行。旧流程在「发货组数核对」读回 1，和改量前快照里的 4 比较后报「包裹内容已变化」，因此停在报关保存之前。重试时，旧流程又把 1 当成购买数量。

现在每次读取详情都按店小秘店铺 ID 对应的 Etsy 商户，读取应用本地快照，以平台订单号和 SKU 定位购买行；有交易号时同时核对交易号。快照中的订单 `4272936629` 只有一行 `ANCUP-9`，原始购买量为 4。缺少快照、无法唯一匹配或拆单后无法确定本包裹应发多少时，整包挂起并注明原因。

店小秘 `utils-BsuVdxCy.js` 的「报关信息」表头遍历各订单的 `productList`，按行累计 `customsForm.declaredValue × productCount` 和 `customsForm.weight × productCount`。在默认 AU 规则下，这单当前表头为 **1.50 USD、5 g**（原单价 1.50 USD、单重 5 g，乘数 1）。整包目标是 **1.50 USD、20 g**，所以计划保存单价 **1.50 USD**、单重 **20 g**。多行先按原始购买件数分摊整包目标，再用各行的报关乘数换算单价值，沿用设置中的向上取整步长。

在 `ORDER_ACTION_REHEARSAL=1` 下，只读预演判定 `TKSSCUP350-W-4pcs × 1` 为 `ok`，保留现有配对和组数。唯一计划请求是保存单价 1.50 USD、单重 20 g。传输层仅放行查询，实际读取店铺目录 2 次、待审核列表 2 次、包裹详情 3 次、库存 9 次。真实写请求为 0，预演前后详情一致。

## 应用入口

普通对话可按店小秘完整店铺名或 ID 启动 `dxm_review_pending`。管家和店铺对话使用各自绑定的店铺。所有店小秘操作共用主进程串行队列。

- 单笔「开始审核，订单 X。」保留原 Etsy 核对和补填步骤，随后为该单生成配对、报关及审核卡。旧会话的最终确认也会先打开这张卡。
- `agentApi.review.run({sessionId?,shop,orderId?,packageIds?,dryRun?})` 返回 `review-card`。传 `orderId` 可限定 Etsy 订单，省略订单号和包裹 ID 时读取该店全部待审包裹。
- `agentApi.review.choose(packageId, choices, cardId)` 在整包所有待选行均有选择后继续。每行选择一个已有库存商品，格式为 `choices[lineId] = [{sku,quantity}]`。
- `agentApi.review.confirm(cardId, packageIds)` 由用户勾选包裹并点击确认时调用。只有同一卡片中处于 `ready` 的包裹可以审核。主进程先回读订单并核对快照，遇到变更或提交失败即停。预演卡不能提交审核。`ORDER_ACTION_REHEARSAL=1` 时配对、改组数和报关只在本地模拟，卡片标明「演练：未写入」，确认卡仍可勾选；点击审核不调用写接口，状态为 `intercepted`，文案为「演练：已拦截，未提交」，不会显示成处理失败。
- `onEvent` 的 `review-progress` 带有 `cardId`、`packageId` 和 `stage`。`review-card` 事件带有当前 `card`，每个包裹包含 `lines`、国家、单件申报值、提醒和处理状态。平台返回写入成功后还须通过独立回读才会进入 `ready`。