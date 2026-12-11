# 待审核处理规则：SKU 配对与报关计算

本文是「待审核订单处理」纯逻辑模块（`app/sku/**`）的规则说明。店小秘侧的浏览器操作在 `lib/dxm-review.mjs`，它只调用这里的函数，不直接改 `app/sku/**`。

用户确认的完整流程：店小秘里选店铺 → 打开订单详情 → 配对商品 SKU → 改报关信息并保存 → 审核（审核前必须问用户）。本模块只负责其中的判断和计算。

## 0. 对接签名

统一从 `app/sku/index.mjs` 导入：

```js
import {
  loadProductSheet,
  matchSku,
  checkPairing,
  declareFor,
} from './app/sku/index.mjs';
```

### 0.1 `loadProductSheet(path?)`

```js
loadProductSheet(path?: string): Promise<sheet>
```

- 不传 `path` 时按来源顺序取表：设置里导入的文件（`userData/product-sheet.xlsx`）> 环境变量 `ORDER_PRODUCT_SHEET_PATH`（缺省为 `<product-sheet.xlsx>`）。
- 两个来源都没有文件时返回 `{ missing: true, path: null, rows: [] }` 占位表，不抛错；审核流程据此把需要查表的行按 `uncertain` 处理，原因写「未导入产品表」。
- 显式传 `path` 时该文件必须存在且可解析，否则抛出带路径的错误。
- `sheet` 也可以直接作为 `matchSku` / `checkPairing` 的 `options.sheet` 传入；传路径字符串时函数内部会加载。

### 0.2 `matchSku(line, options)`

```js
matchSku(
  line: {
    lineId?: string,
    platformSku?: string,
    title?: string,
    productName?: string,
    attributes?: object | Array | string,
    quantity?: number,        // Etsy 原始购买数量 E
    dxmQuantity?: number,     // 店小秘当前订单行数量 D（缺省等同 quantity）
    personalization?: string, // 可选：Etsy 个性化文字（供规则 B 识别杯子颜色）
    buyerNote?: string,       // 可选：买家备注/留言（供规则 B 识别杯子颜色）
    purchaseCount?: number,   // 可选：实际购买总件数，优先级最高
  },
  options: {
    search: (keyword: string, type: '商品SKU' | '商品编码' | '商品名称' | '识别码')
      => Promise<Array<{
        sku: string,
        name?: string,
        isCombo?: boolean,
        note?: string,
        stock?: number,       // 可用组数；缺省视为充足
        pieces?: number,      // 可选：一组几件，覆盖从文本解析
      }>>,
    sheet?: sheet | string,
  },
): Promise<{
  status: 'certain' | 'uncertain' | 'notfound',
  picks: Array<{ sku: string, quantity: number }>,  // 单色单行时 0 或 1 项；多颜色拆出各颜色单件时可为多项（店小秘单行层据此挂起）
  reason: string,
  candidates: Array<{
    sku: string,
    name: string,
    isCombo: boolean,
    note: string,
    pieces: number,            // 一组几件
    pieceCounts: number[],     // 文本里找到的件数证据
    piecesAmbiguous?: boolean, // 候选名称本身有多个件数时
    stock: number | null,
    source: 'inventory' | 'sheet',
    variantOk: true | false | 'unknown',
    variantReason?: string,
    stemMatch: boolean,
  }>,
  requestedPieces: number,
  packPieces: number | null,   // 一组几件（平台 Npcs / 变体套装件数 / 标题件数证据）
  orderQuantity: number,       // Etsy 购买数量 E
  dxmQuantity: number | null,  // 店小秘当前订单行数量 D
  pairingMode: 'single' | 'bundle' | 'pack' | 'mismatch',
  targetPieces: number | null, // 规则 A 要求的目标单组件数
  targetQuantity: number | null, // 规则 A 要求的目标组数
  requestedSource: 'explicit' | 'platform' | 'variation' | 'title' | 'quantity',
  multiColor: boolean,         // 规则 B：是否识别为多颜色订单
  colorBreakdown?: Array<{ color: string, quantity: number }>,
  sheetMatches?: Array<{ rowNumber: number, matched: string, codes: string[] }>,
  conflict?: string,           // 件数证据冲突时给出
}>
```

`matchSku` 自己生成候选搜索关键字，适配层不需要拼关键字，只需要实现 `search(keyword, type)`。搜索顺序（最多 14 次）：

| 顺序 | 关键字 | `type` | 何时执行 |
| --- | --- | --- | --- |
| 1 | 完整 `line.platformSku` | `商品SKU` | 总是 |
| 2 | `platformStem(line.platformSku)` | `商品SKU` | 有主干时 |
| 3 | 主干 | `商品编码`、`识别码` | 前两步都没有相关候选时 |
| 4 | `line.title` 前 120 字 | `商品名称` | 仍没有相关候选时 |
| 5 | 产品表 B 列命中的仓库 SKU 片段 | `商品SKU`，没有再 `识别码` | 库存里找不到同一商品时（`source: 'sheet'`） |

`type` 对应店小秘库存接口：`商品SKU`=1、`商品名称`=2、`商品编码`=3、`识别码`=4。`search` 抛错不会让匹配失败：记录错误继续尝试；全部搜索失败且没有候选时返回 `uncertain`。

### 0.3 `checkPairing(line, currentPairing, options)`

```js
checkPairing(
  line: 同 matchSku 的 line,
  currentPairing: null | Array<{ sku: string, quantity?: number }> | string[] |
    { picks?: [...] } | { rows?: [...] } | { skus?: [...] },
  options: { search, sheet? },
): Promise<{
  verdict: 'none' | 'ok' | 'wrong' | 'uncertain',
  expected: matchSku 的完整返回,
  reason: string,
  currentPieces: number | null,
  requestedPieces: number,
}>
```

`currentPairing` 为裸字符串、裸对象 `{ sku, quantity }` 也接受。每行只允许 1 个库存商品；配了多个 → `wrong`。

### 0.4 `declareFor({ country, lines, settings? })`

```js
declareFor({
  country: string | { code?: string, countryCode?: string, iso?: string, iso2?: string, name?: string, countryName?: string },
  lines: Array<{
    lineId?: string,
    quantity: number,             // 订单行数量
    picks?: Array<{ sku: string, quantity: number, pieces?: number }>,
    pairedSkus?: 同上,            // 兼容写法
    sku?: string,                 // 兼容写法，按 1 组算
  }>,
  settings?: {                    // 可选，缺省用当前生效设置（见 4.7）
    us?: { valueUsd?: number, weightG?: number },
    eu?: { valueUsd?: number, weightG?: number },
    other?: { valueUsd?: number, weightG?: number },
    valueStepUsd?: number,
    weightStepG?: number,
  },
}): {
  country: string,
  region: 'us' | 'eu' | 'international',
  totalValueUsd: number,
  totalWeightG: number,
  totalQuantity: number,
  unitValueUsd: number,
  unitWeightG: number,
  settings: {                     // 本次实际使用的设置
    us: { valueUsd: number, weightG: number },
    eu: { valueUsd: number, weightG: number },
    other: { valueUsd: number, weightG: number },
    valueStepUsd: number,
    weightStepG: number,
  },
  rows: Array<{
    lineId: string | null,
    sku: string | null,
    quantity: number,             // 该 SKU 分到的申报件数
    packs: number,                // 库存组数
    piecesPerPack: number,        // 每组件数
    unitValueUsd: number,
    unitWeightG: number,
    valueUsd: number,
    weightG: number,
  }>,
  unallocated: Array<{ lineId, sku, quantity, reason }>,
  warnings: string[],
}
```

### 0.5 落库映射与店小秘写操作边界

- `matchSku.status === 'certain'` 且 `picks.length === 1`：`choices[lineId] = picks`。
- `matchSku.status === 'certain'` 且 `picks.length > 1`（规则 B 多颜色拆出多个单件 SKU）：店小秘单个商品行不能配多个库存 SKU，**整包挂起**，把建议的各颜色单件数量展示在 `reason` 和 `warnings` 里由用户人工处理。
- `matchSku.status === 'uncertain' | 'notfound'`：`choices[lineId] = []`，挂起包裹，由用户从 `candidates` 里选。
  - 订单本身没有确定「一组几件」（`requestedSource === 'quantity'`：标题/变体没写件数、件数是区间或存在多个件数）且不是规则 A 冲突/多颜色时：卡片 `candidates` 不强行按套装件数滤空，把件数、变体不冲突的真实包装列出，由用户选。
- `checkPairing.verdict === 'ok'`：保留现有配对。
- `checkPairing.verdict === 'wrong'`：只有 `expected.status === 'certain'` 且 `expected.picks.length === 1` 且目标组数等于店小秘订单行数量 `D` 时才自动更换/修正；其余挂起。
- `checkPairing.verdict === 'uncertain'`：挂起，交给用户。
- **严禁通过「编辑/追加」（`saveShippingQuantities`）把店小秘订单行数量 `D` 改为 1**。「编辑/追加」只保留一种窄用途：该行已配对到正确的目标库存 SKU，仅发货清单里的库存组数与店小秘订单行数量 `D` 不一致时，用于把库存组数修正回等于 `D`。

## 1. SKU 匹配：`matchSku(line, { search, sheet })`

### 1.1 输入 `line`

```js
{
  lineId: '订单行标识（可选）',
  platformSku: 'TKBGiftB-MBL-12pcs',
  title: 'Personalized Gift Box ...',
  attributes: { color: 'White', size: 'One Size' },
  quantity: 4,             // Etsy 原始购买数量 E
  dxmQuantity: 1,          // 店小秘当前订单行数量 D（缺省等同 quantity）
  personalization: '...',  // 可选：Etsy 个性化文字
  buyerNote: '...',        // 可选：买家备注/留言
  purchaseCount: 12,       // 可选
  productName: '菜板',      // 可选，产品表里的销售产品名
}
```

- `attributes` 支持对象、数组（`[{ name, value }]` 或 `['color: White']`）、字符串（`'color: White; size: One Size'`）。
- `quantity` 是 Etsy 原始购买数量 `E`；`dxmQuantity` 是店小秘当前订单行数量 `D`（缺省时按 `D = E` 处理）。
- `purchaseCount` / `购买件数` / `pieces` / `totalPieces` / `pieceCount` 是实际购买总件数，优先级最高。

### 1.2 规则 A：一组几件与 `E` vs `D` 判定

先判断订单本身是不是多件装（`packPieces`），再结合 Etsy 购买数量 `E`（`quantity`）和店小秘当前订单行数量 `D`（`dxmQuantity`）决定目标单组件数 `targetPieces` 与目标组数 `targetQuantity`：

1. **显式 `purchaseCount` 等**：`requestedPieces = 该值`；能按 `D` 整除时 `targetPieces = 值 / D`、`targetQuantity = D`，除不尽给 `conflict`。
2. **多件装 listing**（平台 SKU 含 `Npcs`，或变体属性写明 `Pack of N` / `N-pack` / `N pcs` / `N件装`，或标题含明确件数证据）：
   - `pairingMode = 'pack'`，`packPieces = N`，`targetPieces = N`，`targetQuantity = D`，`requestedPieces = N × D`。
   - 平台 SKU、变体、标题之间件数证据不一致，或出现区间/多件数（如 `20-500 Pcs`、`20/50/100 张`）时给 `conflict` 并挂起。
3. **单件 listing**（平台 SKU、变体、标题都没有多件装证据，如白色小杯子 `ANCUP-9`）：
   - **`D === E`**（例如 Etsy 买 4、店小秘数量也是 4）：`pairingMode = 'single'`，`targetPieces = 1`，`targetQuantity = E` → 直接配单件 SKU × `E`（如 `TKSSCUP350-W × 4`），**绝不**为了配 `4pcs` 去把店小秘数量从 4 改 1。
   - **`D === 1 && E > 1`**（店小秘人为合并成 1、Etsy 买 `E`，例如 SHOP02）：`pairingMode = 'bundle'`，`targetPieces = E`，`targetQuantity = 1` → 配 `E` 件装 SKU × 1（如 `TKSSCUP350-W-4pcs × 1`）。
   - **其它 `D` 和 `E` 组合**（例如 `E = 4, D = 2`）：`pairingMode = 'mismatch'` → **挂起**，原因里明确写清 Etsy 购买数量 `E` 和店小秘当前数量 `D`，由用户确认。

件数证据支持：

- `Npcs` / `N pc`（如 `TKBGiftB-MBL-12pcs` → 12）；
- 英文 `N piece(s)` / `N-piece` / `set of N` / `pack of N` / `lot of N` / `N-pack`（如 `Four-Piece Kitchen Utensil Set`、`Pack of 4` → 4）；
- 中文 `N件套` / `N件装` / `N件` / `N张` / `N片` / `N只` / `N枚`（如 `四件厨具` → 4、`B系列 20张` → 20）；
- 区间/列表写法会得到多个件数并标记 `ambiguous`：`20-500 Pcs`（连字符、en dash、波浪线或 `to`）得到 20 和 500，斜杠/逗号列表 `20/50/100 张` 得到 20/50/100。
  **区间不是「一组上限件数」**：标题 `20-500 Pcs` 表示卖家提供多种包装规格，不能读成「500 件/组」，也不能按 500 件去过滤候选。

冲突和歧义一律挂起：

- 平台 SKU 写 12pcs，标题却写 `Four-Piece` → `conflict`，`uncertain`。
- 标题/变体里有多个不同的件数证据（`20/50/100 张`）或件数区间（`20-500 Pcs`）→ `conflict`，`uncertain`。
- 平台 SKU 里出现多个件数（区间/列表）→ `conflict`，`uncertain`。
- 显式购买件数除不尽 `D` → `conflict`，`uncertain`。

例子：

- `ANCUP-9` + `Color=White` + `E=4, D=4` → `single`，配 `TKSSCUP350-W × 4`；
- `ANCUP-9` + `Color=White` + `E=4, D=1`（SHOP02）→ `bundle`，配 `TKSSCUP350-W-4pcs × 1`；
- `ANCUP-9` + `Color=White` + `E=4, D=2` → `mismatch`，挂起说明 Etsy=4、店小秘=2；
- `TKBGiftB-MBL-12pcs` + `E=2, D=2` → `pack`，一组 12 件 × 2 组，共 24 件；
- `TKHNpatula_4wbox` + 标题 `Four-Piece Kitchen Utensil Set` + `E=1, D=1` → `pack`，一组 4 件 × 1 组；
- `TKNAPS_1` + 标题 `20-500 Pcs ... Napkins` + `E=1, D=1` → 区间冲突，挂起，列出 20/50/100 张包装供用户选。

### 1.3 商品主干

优先从平台 SKU 推主干，用来判断候选是不是同一个商品：

1. 取 `_` 前面的部分（`TKHNpatula_4wbox` → `TKHNpatula`）；
2. 去掉末尾的 `-12pcs` / `_12pcs` / `-12-pcs`；
3. 去掉末尾括号说明；
4. 归一化后作为 `stemKey`（`TKBGiftB-MBL` → `tkbgiftbmbl`）。

`stemKey` 太短（< 3 个字符）时不作为强判断，改用标题词和产品表。

### 1.4 搜索顺序

见 0.2 的表。`search` 抛错不会让整个匹配失败：记录错误继续尝试。如果所有搜索都失败且没有任何候选，返回 `uncertain`（而不是 `notfound`），原因里带错误信息。

### 1.5 候选的件数和变体

候选件数使用和 1.2 相同的证据解析（SKU、名称、备注拼在一起）：

- `Npcs` 优先；
- 没有 pcs 时看 `N件套` / `N张` / `N piece(s)` 等；
- 都没有按 1 件。
- 一个候选名称里同时出现多个不同件数或件数区间（例如 `B/P 系列 20、50、100 张`、`20-500 Pcs`）→ `piecesAmbiguous`，不参与确定匹配，列出候选后挂起。

变体从 `attributes` 提取，只把颜色、尺寸当硬条件；`custom/定制/链接` 等属性忽略，`Font Color`（字体颜色）是定制排版属性，也不当商品颜色。

- 颜色：内置中英文别名（White/白、Black/黑、Red/红、Pink/粉、Green/绿、Blue/蓝、Yellow/黄、Purple/紫、Orange/橙、Gray/Grey/灰、Brown/棕、Gold/金、Silver/银、Beige/米色、Navy/藏青、Clear/透明、Multicolor/彩色）。
  - 候选文本里直接出现颜色（White/白/米白/Blue/蓝…）时按别名匹配。
  - SKU 尾部的颜色代码从**同一系列的单件 SKU 名称**学习：库存里 `TKSSCUP350-W` 的名称是「白色」，则 `TKSSCUP350-W-4pcs`、`TKSSCUP350_W_5pcs` 都判为白色。代码含义按 SKU 前缀（系列）隔离，不同系列互不影响。
  - 产品表 H 列的代码/颜色（如 `TKSSCUP500-W 白色`、`TKSHOTCUP-W (白色)`）作为补充；库存名称学到的含义优先。
  - 库存名称和产品表都没有给出代码含义时，才用通用缩写兜底：`W` 白色、`B` 黑色、`P` 粉色、`Y` 黄色、`G` 绿色、`S` 银色，以及 `PU` 紫色、`PB`/`BL` 蓝色等。
  - 候选里出现了别的颜色、且不是订单要的颜色 → 判为不匹配。
  - 候选里完全没有颜色信息 → 无法确认，返回 `uncertain`。
- 盖子/吸管：候选是 `lid` / `盖子` / `Straw` / `吸管` 等配件，而订单标题、平台 SKU 和属性都没提到时，不视为同一商品，不参与选品（如杯子订单不会配 `TKSSCUP350-lid-4pcs`）。
- 尺寸：`One Size` / `均码` / `Free Size` 等不限制；字母码（S/M/L/XL/2XL…）和数字尺寸（12 inch、30x4 里的 12/30）按词边界匹配。
- 一个属性值里写了多个颜色/尺寸，或变体/个性化/备注表达混色（如 `Color: White, Black`、`Color: Mix colors`、`2 white, 2 black`）：进入**规则 B（多颜色处理）**。
- 组合商品 `(组合)`：只在件数、品类、变体都吻合时作为普通 SKU 的替补。

真实场景：订单 `ANCUP-9`、`E=4`、`D=1`（SHOP02）、`Color=White`、`Font Color=Black`，产品表 B 列命中 `Stainless Steel Pint Cup`（第 168/169 行），库存单件 `TKSSCUP350-W 白色` 学出 `W=白色`，最终 `certain` 配 `TKSSCUP350-W-4pcs × 1`；`lid`、`Straw` 候选被排除。若 `E=4, D=4`，则直接配单件 `TKSSCUP350-W × 4`（若 350 和 500 两个系列都有白色单件，则 `uncertain` 并列出候选，不猜）。

### 1.6 规则 B（多颜色）与选品规则

**规则 B（多颜色订单，绝不配同色套装）**：

- 颜色来源：颜色变体、Etsy 个性化文字（`personalization`）、买家备注（`buyerNote`）；自动剔除字体/刻字/文字颜色（`Font Color`、`black font`、`黑字` 等），避免把字体颜色误判为多色杯子。
- 只要识别出 ≥2 种杯子颜色，或变体/备注写了 `mix` / `assorted` / `multi` / `混色` 等多色提示：
  - **绝不配同色 `Npcs` 套装**（例如 `2 白 + 2 黑` 绝不能配 `TKSSCUP350-W-4pcs`）。
  - 尝试从文本读出每种颜色各几个（支持 `2 white, 2 black`、`White: 2, Black: 2`、`2个白色，2个黑色`、以及逐行列出且行数等于总件数的定制清单）且与所有已知颜色无冲突；
  - 若读得出且每种颜色都有唯一有库存的单件 SKU，`matchSku` 返回多条单件 `picks`（`[{ sku: '...-W', quantity: 2 }, { sku: '...-B', quantity: 2 }]`）；在店小秘单行审核层（`app/tools/review-tools.mjs`），因为单行不能配多个 SKU，会整包挂起并把各颜色单件建议展示给用户人工处理；
  - 若读不出各颜色数量、总数对不上、变体与备注颜色冲突，或任一颜色缺少唯一有货单件 SKU → `uncertain` 挂起。

**单色订单选品顺序**（每行最多 1 项，不允许动态拼单；所谓「凑数」只指选库存里已有的 `(组合)` 商品）：

1. **品类相关**：候选必须和订单是同一商品（平台 SKU 主干命中、标题词命中，或产品表兜底命中，见 1.7）。
2. **剔除确定不合适的**：颜色/尺寸明确冲突（`variantOk === false`）、`stock === 0` 的候选不参与选品。
3. **严格按规则 A 匹配目标规格与组数**：
   - `pairingMode === 'mismatch'`（`D` 与 `E` 既不相等也不是 `D=1, E>1`）→ 直接 `uncertain` 挂起并说明两边数量。
   - 否则候选必须满足 `candidate.pieces === targetPieces`，输出 `picks: [{ sku, quantity: targetQuantity }]`：
     - `single`（`D === E`）：`targetPieces = 1`、`targetQuantity = E`（优先无 `pcs` 后缀的单件普通 SKU）；
     - `bundle`（`D === 1 && E > 1`）：`targetPieces = E`、`targetQuantity = 1`；
     - `pack`（多件装 listing）：`targetPieces = packPieces`、`targetQuantity = D`。
   - 其他规格（如 `10pcs`、`1pcs` 凑 `D=1, E=12`）→ 不匹配，挂起。
4. **普通 SKU 优先**：先只在非组合 SKU 中选；没有普通 SKU 时才接受已有的 `(组合)` 商品。
5. **变体必须确认**：`variantOk === true` 才能确定；`unknown` → 挂起。
6. **唯一才确定**：同一层级、同一类别（普通/组合）里只剩一个候选 → `certain`；有多个无法区分的候选 → `uncertain`，列出候选。
7. **库存要够**：`stock` 表示可用组数，必须 ≥ `targetQuantity`；不够就换组合商品，仍没有就挂起。
8. **件数证据冲突**：只要 `conflict` 存在，不管候选剩几个，一律 `uncertain`。
9. **一个候选都没有**：库存和产品表都搜不到同一商品 → `notfound`；有候选但件数/变体/库存都不满足 → `uncertain`，附候选给用户选。

真实场景对照：

- `TKHNpatula_4wbox` 标题写四件厨具：库存只有多种单色单件 SKU 时 → `uncertain`（不会因为过滤后只剩一个单件候选就变成 `certain`）。
- 同上，库存里有同款「(组合)」四件商品 → `certain`，选该组合商品；普通四件 SKU 和组合商品同时存在 → 优先普通 SKU。
- `D=1, E=12`、库存只有 `10pcs` 和 `1pcs` → `uncertain`，不再返回 `10pcs×1 + 1pcs×2`。
- `TKNAPS_1` 候选名写 `20 张` / `50 张` / `100 张`、订单没写张数 → `uncertain`；只有一个 `20 张` 候选时也不会被当成 1 件。
- 标题写明 `50 Sheets` 时，`50 张` 候选可以 `certain`。

### 1.7 产品表兜底

库存里搜不到同一商品时：

1. 用 `line.productName` 和 `line.title` 在 Sheet1 的 B 列（销售产品名）里找行：
   - 整行/别名完全相等最优先；
   - 别名互相包含次之；
   - 标题里有 ≥2 个有意义的词命中，或 1 个长词（≥6 字符）命中。
   - 单个泛词命中不算，避免找错。
2. 从 D 列（仓库 SKU）取可搜索片段：
   - `CT-J-12(cuttingboard-榉木-12inch)` → `CT-J-12`、`CT-J`
   - `铭象  MX-STC550(厂家-Spare Tire Cover-克重)` → `MX-STC550`
   - `TKMK1001-1B,C,D,E,G,H` → `TKMK1001-1B`、`TKMK1001`
3. 用这些仓库 SKU 再搜库存：先 `商品SKU`，没有再 `识别码`。
4. 这样找到的候选标记 `source: 'sheet'`，视为可靠的同一商品。

没有任何产品表时，这一步不会报错：库存也搜不到同一商品的行返回 `uncertain`，原因里写明「未导入产品表」，由用户手动选择或先在设置里导入产品表。

### 1.8 返回值

```js
{
  status: 'certain' | 'uncertain' | 'notfound',
  picks: [{ sku, quantity }],     // 只有 certain 才非空，且恰好一项
  reason: '中文说明',
  candidates: [{
    sku, name, isCombo, note,
    pieces, pieceCounts, piecesAmbiguous,
    stock, source,
    variantOk: true | false | 'unknown',
    variantReason,
    stemMatch,
  }],
  requestedPieces: 12,
  packPieces: 12 | null,
  orderQuantity: 1,
  requestedSource: 'explicit' | 'platform' | 'title' | 'quantity',
  sheetMatches: [{ rowNumber, matched, codes }],  // 走产品表兜底时
  conflict: '件数证据冲突说明',                     // 有冲突时
  colorCodes: { 'tksscup350|w': 'white' },          // 本次从库存名称/产品表学到的颜色代码，供 checkPairing 使用
}
```

- `certain`：有且只有一个和规则完全一致的解，`picks` 只有一项，可以直接配对。
- `uncertain`：有候选但拿不准（变体不明、多个候选、件数不吻合、证据冲突、搜索失败），`picks` 为空，`candidates` 给用户选。
- `notfound`：库存和产品表都没有同一商品。

## 2. 配对检查：`checkPairing(line, currentPairing, { search, sheet })`

配对之前先看有没有已经配对：已经配对且正确的不用配，错误的修改，判断不了的问用户。

`currentPairing` 统一为 `[{ sku, quantity }]`，也接受 `null`、`[]`、字符串/字符串数组、裸对象 `{ sku, quantity }`、`{ picks/rows/skus: [...] }`。`quantity` 是库存组数，缺省 1。

返回：

```js
{ verdict: 'none' | 'ok' | 'wrong' | 'uncertain', expected, reason, currentPieces, requestedPieces }
```

- `expected` 是 `matchSku` 的完整返回，供上层展示/重新配对。
- `none`：还没配对。
- `ok`：已配对，且 SKU、一组件数（`targetPieces`）、组数（`targetQuantity`）、颜色/尺寸均与规则 A/B 一致。
  - 例如：`E=4, D=1`（SHOP02）配 `TKSSCUP350-W-4pcs × 1` → `ok`；`E=4, D=4` 配 `TKSSCUP350-W × 4` → `ok`。
  - 多颜色订单若已配对的多个单件 SKU 与解析出的各颜色单件数量完全一致 → `ok`。
- `wrong`：
  - 单色订单一个商品行配了多个库存商品；
  - 多颜色订单配了单色商品或同色套装（例如 `2 白 + 2 黑` 配了 `TKSSCUP350-W-4pcs × 1`），或与解析出的各颜色单件清单不符；
  - 当前配对的单组件数 ≠ `targetPieces` 或组数 ≠ `targetQuantity`（例如 `E=4, D=4` 却配了 `4pcs × 1`，或 `E=4, D=1` 却配了 `单件 × 4`，或单件 × 1 少了组数）；
  - 当前 SKU 的颜色/尺寸和订单属性明确冲突。
- `uncertain`：
  - 件数证据冲突；
  - 规则 A 中 `D` 与 `E` 处于其它不一致组合（`pairingMode === 'mismatch'`，如 `E=4, D=2`）；
  - 多颜色订单无法读出各颜色具体数量、且当前未配成单色套装；
  - 单件订单 `E=1, D=1` 且本身没写一组几件（`requestedSource === 'quantity'`），当前 SKU 又是 N 件装（N > 1），无法确认是否吻合；
  - 当前 SKU 的名称里有多个件数；
  - 当前 SKU 既不在匹配候选里、也不符合平台 SKU 主干、产品表里也查不到（没有导入产品表时同样按 `uncertain`，原因写「未导入产品表」）；
  - 变体信息不足；配对数量不是正整数。

判断「件数」时，当前 SKU 先看 `quantity/pcs` 字段，再看 SKU/名称里的 `Npcs`、`N件套`、`N张` 等；都没有按单件算。为了拿到名称，检查时会用注入的 `search(sku, '商品SKU')` 补查一次。

判断颜色时，当前 SKU 的代码（如 `-W`）使用 `expected.colorCodes`（matchSku 学到的同系列含义）和预期候选里的单件名称；只有都查不到时才用通用缩写兜底，避免把「B=蓝色」的系列误判成黑色。

## 3. 产品表：`loadProductSheet(path?)`

- 来源顺序：设置里导入的文件 > 环境变量 `ORDER_PRODUCT_SHEET_PATH` > 默认路径 `<product-sheet.xlsx>`（文件名里有一个空格）。都没有时返回 `missing` 占位表，审核流程不报错。
- 设置里的导入/重新上传（主进程 `app/main/product-sheet-settings.mjs`）：
  - `status()`：返回当前来源 `{ source: 'imported' | 'default' | 'none', path, sourceName, importedAt, size, rows, sheetName, defaultPath }`。
  - `import(srcPath)`：先解析校验（能读第一个工作表、有「销售产品名」和「仓库SKU」列、至少 1 行产品数据），校验通过后复制到 `userData/product-sheet.xlsx`（临时文件 + 原子替换），元信息写 `userData/product-sheet.json`（原文件名、导入时间、大小、产品行数）；校验失败时原文件保持不动并抛中文错误。替换成功后清空解析缓存。
  - 渲染进程通过 `api.productSheet.status()` / `api.productSheet.import()` 调用；`import()` 在主进程打开只允许 `.xlsx` 的文件选择框，用户取消返回 `{ canceled: true }`。
- 只读。只读 xlsx 里的 `xl/workbook.xml`、`xl/_rels/workbook.xml.rels`、`xl/sharedStrings.xml`、第一个工作表的 XML；图片等媒体不读。导入只复制用户选的文件，不修改源文件。
- 默认取第一个工作表（本机真实文件是 `Sheet1`）：
  - B 列：销售产品名（中英文，可能换行/斜杠写多个别名）；
  - D 列：仓库 SKU（常带中文说明、换行或多个变体）；
  - 其他列原样保留在 `row.values` 里。
- 真实文件约 46 MB，数据行 293 行（连表头 294 行）。
- 按「路径 + mtime + 大小」缓存；文件更新后自动重读。`clearProductSheetCache()` 可手动清缓存。
- 限制：不支持 ZIP64 和加密 xlsx；遇到会抛出明确错误。

`sheet` 结构（节选）：

```js
{
  path, sheetName, sheetPath, dimension,
  headers: [{ column: 'A', index: 0, title: '...' }],
  columns: { salesName: 'B', warehouseSku: 'D' },
  rows: [{
    rowNumber, cells, values,
    salesName: '菜板\n\ncutting board',
    warehouseSku: 'CT-J-12(cuttingboard-榉木-12inch)\n菜板（木质工艺）',
    warehouseCodes: ['CT-J-12', 'CT-J'],
  }],
  bySalesName: Map<归一化销售产品名, row[]>,
  dataRowCount: 293,
}
```

辅助函数：`salesNameAliases(text)`、`warehouseSkuCodes(text)`、`findSheetMatches(sheet, queries, { limit, minScore })`。

## 4. 报关：`declareFor({ country, lines, settings? })`

### 4.1 规则（用户已确认；默认值可在设置里修改，见 4.7）

- **美国**：整单合计默认 **1 USD、20g**。
- **欧盟**：整单合计默认 **1.5 USD、20g**。
- **其他国家**（如英国、加拿大、澳大利亚）：整单合计默认 **1.5 USD、20g**。
- 「物品总数量」按订单行数量累加：`12pcs × 1` 算 **1 件**，不按实物 12 件。
- 单个物品申报金额 = 合计 ÷ 总数量，**向上取到 0.1 USD**。
- 单个物品重量 = 整单重量 ÷ 总数量，**向上取到整克**。
- 申报行按配对后的仓库 SKU 分行。

> 不传 `settings` 时使用当前生效设置；默认设置下计算结果与旧版完全一致。

### 4.2 例子

| 国家/地区 | 总数量 | 单件金额 | 单件重量 |
| --- | --- | --- | --- |
| 美国 | 6 | 0.2 USD | 4g |
| 法国（欧盟） | 6 | 0.3 USD | 4g |
| 英国（其他国家） | 6 | 0.3 USD | 4g |
| 英国 | 1 | 1.5 USD | 20g |
| 美国 | 1 | 1 USD | 20g |
| 美国 | 7 | 0.2 USD | 3g |
| 英国 | 20 | 0.1 USD | 1g |

### 4.3 国家判断

`country` 可以是 ISO 代码或店小秘显示名：

- 美国：`US`、`usa`、`U.S.A.`、`United States`、`United States of America`、`America`、`美国`、`美國`。
- 欧盟：按 27 个成员国的双字母或三字母 ISO 代码识别，也接受常见中英文国家名，例如 `FR`、`FRA`、`France`、`法国`、`法国（FR）`。
- 其他国家：其余非空国家值归此组，例如英国 `GB`、瑞士 `CH`、挪威 `NO`、加拿大 `CA`。
- 空国家直接抛错。

### 4.4 输入 `lines`

```js
[
  {
    lineId: '行 1',                       // 可选
    quantity: 12,                          // 订单行数量，正整数
    picks: [{ sku: 'TKX-12pcs', quantity: 1 }],
  },
]
```

也接受 `pairedSkus`、单个 `sku`（按 1 组算）。`picks[].quantity` 是库存组数。正常流程每行只有 1 个 pick；多 pick 写法只作为旧数据兼容。

### 4.5 一行多个 SKU 的申报分摊（兼容旧数据）

正常流程 `matchSku` 每行只返回一个 pick，不会出现多 SKU。若上层仍传入多个 pick，`declareFor` 会按 SKU 分行，把该行的申报件数（`line.quantity`）分给各 SKU：

- 权重 = 该 SKU 贡献的实物件数 = `picks[].quantity × 该 SKU 每组件数`；
- 用最大余数法分配整数件数，保证各 SKU 分到的件数之和正好等于 `line.quantity`；
- 分到 0 件的 SKU 不写申报行，放进 `unallocated`；
- 每行的 `unitValueUsd` / `unitWeightG` 相同（都是整单的单件值），`quantity` 是该 SKU 分到的申报件数。

### 4.6 返回值

```js
{
  country: 'US',
  region: 'us' | 'eu' | 'international',
  totalValueUsd: 1,                // 本次选中组的整单申报金额
  totalWeightG: 20,                // 本次使用的整单重量
  totalQuantity: 12,
  unitValueUsd: 0.1,
  unitWeightG: 2,
  settings: {                     // 本次实际使用的设置
    us: { valueUsd: 1, weightG: 20 },
    eu: { valueUsd: 1.5, weightG: 20 },
    other: { valueUsd: 1.5, weightG: 20 },
    valueStepUsd: 0.1,
    weightStepG: 1,
  },
  rows: [{
    lineId, sku, quantity,        // quantity = 该 SKU 分到的申报件数
    packs, piecesPerPack,          // 库存组数、每组件数
    unitValueUsd, unitWeightG,
    valueUsd, weightG,
  }],
  unallocated: [{ lineId, sku, quantity, reason }],
  warnings: ['...'],
}
```

- 没有配对 SKU 的订单行仍会生成一行（`sku: null`），并给 warning。
- `quantity` 不是正整数、`lines` 为空、国家为空都会抛明确错误。

### 4.7 设置：可修改的报关参数

默认设置（`DEFAULT_DECLARE_SETTINGS`，在 `app/sku/declare.mjs`）：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `us.valueUsd` | 1 | 美国订单整单申报金额（USD） |
| `us.weightG` | 20 | 美国订单整单申报重量（克） |
| `eu.valueUsd` | 1.5 | 欧盟订单整单申报金额（USD） |
| `eu.weightG` | 20 | 欧盟订单整单申报重量（克） |
| `other.valueUsd` | 1.5 | 其他国家订单整单申报金额（USD） |
| `other.weightG` | 20 | 其他国家订单整单申报重量（克） |
| `valueStepUsd` | 0.1 | 单件金额向上取整步长（USD） |
| `weightStepG` | 1 | 单件重量向上取整步长（克） |

按收件国家选取一组整单金额与重量，两者分别除以订单总数量，再向上取到对应步长的倍数。

纯逻辑接口（从 `app/sku/index.mjs` 导出）：

- `DEFAULT_DECLARE_SETTINGS` 包含上表的默认值。
- `normalizeDeclareSettings(input, base?)` 合并和校验设置。传入当前设置作为 `base` 时，缺失字段沿用当前值。读取缺少 `eu` 的旧配置时，欧盟组继承原 `other` 的金额和重量，其余缺失字段逐项补默认值。
  - 分组字段 `us`、`eu`、`other` 是对象，其中的金额、重量以及两个步长必须是正数。
  - 无效的值会触发中文错误。
- `getDeclareSettings()` / `setDeclareSettings(input)`：当前生效设置；`setDeclareSettings(null)` 恢复默认值。审核流程调用 `declareFor` 时不传 `settings`，因此使用的就是这里设置的当前值；显式传 `settings` 时优先（并以默认值为底合并缺失字段）。
- `declareFor` 返回的 `settings` 是本次实际使用的完整设置。

持久化和 IPC（`app/main/declare-settings.mjs`）：

- `openDeclareSettings(dir)` 管理 `dir/declare-settings.json`（应用里是 `app.getPath('userData')/declare-settings.json`），返回 `{ file, get(), set(input), reset() }`。
  - `get()` 返回完整设置。文件缺失或损坏时使用默认值，旧文件缺少欧盟组时沿用原其他国家组。
  - `set(input)` 与当前值合并、校验后原子写盘；校验失败抛错，且已保存的值和内存值都不变。
  - `reset()` 恢复默认值并删除文件；返回恢复后的设置。
- 主进程启动时读取该文件并调用 `setDeclareSettings`，因此审核流程立即使用持久化配置；`set` / `reset` 后当前生效设置同步更新。
- preload 暴露 `agentApi.declareSettings.get()`、`agentApi.declareSettings.set(cfg)`、`agentApi.declareSettings.reset()`，分别对应 IPC `agent:declareSettingsGet/Set/Reset`。
- 默认值下所有计算结果与旧版完全一致；未保存过设置时不会创建文件。

## 5. 测试

```powershell
node --test app/sku/sku-match.test.mjs app/sku/check-pairing.test.mjs app/sku/declare.test.mjs app/sku/product-sheet.test.mjs app/main/declare-settings.test.mjs
```

测试全部用假库存搜索，不连店小秘；`product-sheet.test.mjs` 会读一次真实 xlsx（不在本机时自动跳过该项）。

## 6. 已知边界和待确认

- `4wbox`、`3-in-1` 这类后缀本身不解析成件数，只认 `pcs`；但标题里的 `Four-Piece` / `四件` 会作为件数证据，`4wbox` 商品因此能按一组 4 件匹配。
- 标题件数证据是启发式：可能把营销词里的数字算进来。出现多个不同件数或与平台 SKU 冲突时一律 `uncertain`，不硬猜。
- 「凑数」只允许从库存已有 `(组合)` 商品里选一个，不再动态拼单；没有合适组合就挂起。
- 组合商品必须同时满足件数、品类、变体；普通 SKU 优先于组合商品。
- 颜色代码是靠启发式识别的：优先同系列单件 SKU 的中文名，其次产品表 H 列，最后才是通用缩写。同一代码在不同系列含义不同（如 `B` 可能是黑色或蓝色）时按前缀隔离；没有任何证据时按通用缩写兜底，可能把系列字母误认成颜色，出现多个候选时仍会挂起。
- 订单没提到盖子/吸管时，`lid`/`Straw` 等配件候选不参与选品；订单明确要带盖子/吸管时不做这个排除。
- `stock` 不提供时视为库存无限；提供时按组数上限判断是否够。
- 产品表按销售产品名匹配；标题营销词太多或产品表名完全对不上时，可能落到 `uncertain`/`notfound`，这是有意的保守行为。
- 一行多 SKU 的申报分摊只在兼容旧数据时使用；新流程每行一个 pick。
- 不支持 ZIP64/加密 xlsx；真实产品表是普通 xlsx。
- 适配层只负责把店小秘库存搜索接口包装成 `search(keyword, type)`；关键字由 `matchSku` 内部生成。
