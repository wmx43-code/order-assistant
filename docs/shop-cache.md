# ADS 店铺数据：检测、导入、本地缓存、刷新再检测

第一步交付：**独立模块** `app/shops/`。它不依赖 Electron，也不修改 `lib/` 或 `app/main/`，可以单独用 Node 运行和测试。

第二步交付：**IPC 接入文件** `app/main/ipc-shops.mjs`（以及测试 `app/main/ipc-shops.test.mjs`），提供检测/导入刷新/只读列表三个能力：既可展开进现有 methods 表（`agent:shopDetect` / `agent:shopImportOrRefresh` / `agent:shopCacheList`），也可用 `registerShopIpc` 独立注册（`shops:list` / `shops:detectAndImport` / `shops:refresh`）。接线方法见文末「接入（第二步：IPC）」。另在 `app/shops/cache.mjs` 提供 `findCachedShop()`，供订单工具按 `envId` 或店铺名读取本地缓存。

## 目标与数据流

```
detect()            只读检测 AdsPower 环境、Etsy 订单页和店铺名
      ↓
importOrRefresh()   读取 Etsy 订单 → 写入本地缓存（失败时绝不覆盖旧缓存）
      ↓
shops-cache.json    本机缓存快照（Etsy 店名、显示名（带编号）、工作区文件夹名、环境、订单、读取时间、警告）
      ↓
show / listCachedShops()   不连浏览器也能看到上次成功导入的数据
```

数据来源是 AdsPower（ADS）中**已经打开的 Etsy 店铺页面**，读取逻辑复用 `lib/etsy-extract.mjs` 的 `readEtsyShop` / `readEtsyOrders`。全程只读：不点击、不输入、不导航、不打开新标签页、不改 DOM；也不读取或保存密码、2FA、cookie、登录 token。

## 文件

| 文件 | 作用 |
|---|---|
| `app/shops/cache.mjs` | 本地缓存读写：原子写入、损坏/旧版本备份、摘要与列表；`folder` / `displayName` 解析 |
| `app/shops/dxm-names.mjs` | 只读店小秘店铺目录：Etsy 店名 → 店小秘显示名（带编号，如 SHOP01-Demo） |
| `app/shops/index.mjs` | `detect()`、`importOrRefresh()` 和依赖注入；导出缓存 API |
| `app/shops/cli.mjs` | 独立运行入口（不需要 Electron） |
| `app/shops/test/shops.test.mjs` | 10 个测试（含验收要求的 4 种情况 + displayName/folder），全部用假依赖，不连浏览器 |
| `app/main/ipc-shops.mjs` | 三个店铺缓存 IPC handler（第二步接入，独立新文件，不改主进程现有逻辑）；提供 methods 表与独立注册两种接法 |
| `app/main/ipc-shops.test.mjs` | 9 个测试：通道注册与参数、list 不连 ADS、导入成功、刷新失败保留旧缓存、导入去重两种情况、刷新不受去重影响、displayName/folder |
| `docs/shop-cache.md` | 本文档 |

## 本地缓存

### 位置

- 默认：`%LOCALAPPDATA%\order-workbench\shops\shops-cache.json`（非 Windows 为 `~/.order-workbench/shops/`）。
- 可用环境变量 `ORDER_ASSISTANT_SHOPS_DIR` 或 API 的 `dir` / `file` 参数覆盖。
- **Electron 接入时必须传入自己的目录**，例如 `path.join(app.getPath('userData'), 'shop-cache')`，不要混用默认目录。

### 写入安全

- 写入先写临时文件，再 `rename` 原子替换；中途失败不会留下半份 JSON。
- 创建时请求 `0600` 权限（POSIX 下仅当前用户可读写）；Windows 上文件位于当前用户的 `%LOCALAPPDATA%` 下，并由系统用户目录权限保护。
- 读到损坏 JSON、结构无效或版本不兼容时：**先把原文件改名备份**为 `shops-cache.json.<原因>-<时间>.json`，再按空缓存继续；不会直接覆盖丢失。
- 缓存内容包含买家姓名、邮箱、收件地址和定制文字（PII）。它只存本机、不上传；不需要时删除整个缓存目录即可。

### 店铺显示名、工作区文件夹与编号

每个店铺记录同时保存四个定位字段：

| 字段 | 用途 |
|---|---|
| `shopName` | Etsy 原始店铺名（如 `DemoKitchen`），用于缓存键 `etsy:店名`、店铺绑定和 DXM/Etsy 对照 |
| `displayName` | 界面显示名：店小秘店铺名（带编号，如 `SHOP01-Demo`）优先；拿不到时退回 Etsy 店铺名（如 `DemoKitchen`） |
| `folder` | 工作区文件夹名，由 `displayName` 生成，用于拼工作区子目录 |
| `envId` | 该店铺对应的 AdsPower 环境 ID，刷新时按它找浏览器标签页 |

`displayName` 来自店小秘店铺目录（`/api/userIn.json` 的 `shopMap`，`name` 字段），由 `app/shops/dxm-names.mjs` 只读读取：它使用专用 Edge 已登录的店小秘标签页，只按 Etsy 店铺名（`merchantUserName`）匹配，不读订单、不点按、不导航、不改数据。店小秘不可用（Edge 没开、没登录、接口失败）**不是导入失败**，直接退回 Etsy 店铺名，不影响检测和写缓存。刷新时若本次拿不到店小秘名但旧缓存已有 `displayName`，会沿用旧值，不会退回 Etsy 名。

`folder` 由 `shopFolderName(displayName)` 生成（`app/shops/cache.mjs` 导出）：

- 合法名称**原样保留**：`SHOP01-Demo` → `SHOP01-Demo`、`DemoKitchen` → `DemoKitchen`，用户在工作区里能直接按店铺名找文件夹。
- Windows 非法字符 `< > : " / \ | ? *` 和控制字符替换为 `_`：`Alpha: Shop/One?` → `Alpha_ Shop_One_`。
- 去掉尾随的点和空格（Windows 不允许）；`CON`、`PRN`、`AUX`、`NUL`、`COM1-9`、`LPT1-9` 等保留名前加 `_`。
- 名字为空时用 `shop-<短哈希>`；超过 80 字符时截断并追加短哈希，避免不同店铺重名。
- 生成结果满足 `app/main/workspace.mjs` 的 `validatePath` 对文件名的限制，可以直接作为工作区子目录创建。

约定：工作区按店铺分文件夹，例如 `%USERPROFILE%\订单助手工作区\SHOP01-Demo\<订单号>\…`；工作区根目录以应用设置为准（`settings.workspaceDir`），接入层用 `path.join(workspaceRoot, entry.folder)` 定位，**不要再用原始 `shopName` 拼路径**。

**店铺子会话保存位置**：`session.shop` 只保存 `{name: Etsy 店名, envId}`（店铺绑定校验必须用 Etsy 名）。子会话的 `toolWorkspace()`（`app/main/agent/index.mjs`）调用 `shopWorkspaceFolder(session.shop)`：按 `envId` 从店铺缓存取 `folder`，得到 `SHOP01-Demo`；缓存没有该店铺时才退回 Etsy 店名。`orderArtworkPath()` 也改用同一个 `shopFolderName()`，作品 JPG 与子会话文件都落在 `订单助手工作区\SHOP01-Demo\`。主进程注册店铺 IPC 时通过 `configureShopCacheDir()` 把 `<userData>/shop-cache` 设为默认缓存目录，子会话无需额外参数即可解析。

本地缓存文件本身仍放在应用的用户数据目录（见上），**不写入工作区**。加 `displayName` / `folder` 字段前写入的旧缓存没有这些字段：`entryDisplayName(entry)` 退回 `shopName`，`entryFolder(entry)` 再按显示名动态补算 `folder`，下次成功刷新时固化。

### 结构

```jsonc
{
  "version": 1,
  "updatedAt": "2026-12-09T03:40:00.000Z",   // 最近一次成功写入
  "shops": {
    "etsy:店铺名": {
      "key": "etsy:店铺名",
      "shopName": "店铺名",                    // Etsy 原始店铺名，用于缓存键和绑定
      "displayName": "SHOP01-Demo",          // 界面显示名：店小秘店铺名优先，无则等于 shopName
      "folder": "SHOP01-Demo",               // 工作区文件夹名，由 displayName 生成（非法字符已替换）
      "envId": "ADS 环境 ID",                  // 该店铺对应的 AdsPower 环境，刷新时按它找浏览器
      "kernel": "flower",                     // flower = FlowerBrowser/Firefox，chromium = SunBrowser 等
      "detectedAt": "…",
      "fetchedAt": "…",                       // 该店铺最近一次成功导入时间
      "incomplete": false,                    // 上次读取是否不完整（已与旧缓存合并）
      "orders": [ /* Etsy 订单卡原始字段 */ ],
      "snapshot": {
        "fetchedAt": "…",
        "page": { }, "pages": [ ],            // 每个订单标签的读取摘要（requestSource: page / built / null）
        "reportedCount": 232,                 // Etsy 分页接口报告总数
        "actualCount": 232,                   // 缓存中的订单数
        "readCount": 232,                     // 本次实际读到的条数
        "complete": true,                     // 是否完整读取分页
        "warnings": [ ]
      }
    }
  }
}
```

## API（`app/shops/index.mjs`）

所有 API 都支持注入 `deps`（`discoverEnvs` / `envTabs` / `readShop` / `readOrders` / `readShopNames`）和 `cfg`，测试用假依赖即可脱离浏览器。`readShopNames` 读取店小秘店铺目录来补带编号的 `displayName`；生产默认实现见 `app/shops/dxm-names.mjs`，失败时调用方自动退回 Etsy 店名。

### `detect({ cfg?, deps?, refresh? })`

只读检测，不读写缓存。返回：

```js
{
  ok: true,                       // 是否存在可读取的店铺
  checkedAt: "ISO",
  envCount: 4,
  shops: [{
    key: "etsy:alpha" | null,
    envId, kernel, pid,
    shopName: "alpha" | null,         // Etsy 原始店铺名
    dxmName: "SHOP01-Demo" | null,  // 本次从店小秘目录拿到的显示名；没拿到为 null
    displayName: "SHOP01-Demo" | "alpha",  // 界面显示名：dxmName 优先，否则退回 shopName
    folder: "SHOP01-Demo" | "alpha" | null, // 工作区文件夹名，不可读时为 null
    etsyOrdersTab: "https://…/your/orders/sold" | null,
    orderTabCount: 1,
    readable: true,
    error: null | "该环境没有打开 Etsy 订单页（/your/orders/sold）" | "无法唯一识别当前店铺",
    duplicateEnvIds: ["另一个同时打开该店铺的环境 ID"]   // 可选
  }],
  warnings: []
}
```

规则：没有订单页的环境会保留在 `shops` 里并带 `error`，方便界面解释原因；同一店铺开在多个环境时合并成一条，优先可读环境，其余记入 `duplicateEnvIds`。

### `importOrRefresh({ cfg?, deps?, dir?, file?, envId?, detection? })`

检测后读取订单并写缓存。`envId` 省略时刷新本次检测到的**全部可读店铺**；传入 `detection` 可复用上一步 `detect()` 的结果，避免重复检测。

返回：

```js
{
  ok: true,                        // 至少一个店铺刷新成功
  checkedAt, attemptedAt,
  cachePath, cacheUpdatedAt,
  detection: { ok, checkedAt, envCount, shops, warnings },
  shops: [{
    key, envId, shopName, displayName, folder, kernel,
    ok: true,
    action: "imported" | "refreshed" | "kept" | "none",
    orderCount, readCount,
    added, updated, removed,       // 与上次缓存相比的计数
    addedOrderIds, updatedOrderIds, removedOrderIds,
    incomplete: false,
    fetchedAt,
    warnings: [],
    orders: [ /* 最新订单，可直接展示 */ ],
    snapshot: { }
  }],
  warnings: [],
  cached: [ /* 操作后缓存中所有店铺的摘要 */ ],
  error: { code, message }         // 仅整体失败时（NO_READABLE_SHOP / DETECT_FAILED / CACHE_READ_FAILED）
}
```

失败店铺的 `shops[]` 项：`ok:false, action:"kept", error, warning, orders/snapshot` 来自旧缓存。**失败时不写盘**，缓存文件一字节不变；提醒文案会写明沿用了哪份缓存、共多少单。

### 缓存 API（`app/shops/cache.mjs`，`index.mjs` 也再次导出）

| 函数 | 说明 |
|---|---|
| `readCache({ dir?, file? })` | 返回 `{ cache, path, exists, corrupt, backup, warning }`；损坏/旧版本先备份 |
| `writeCache(cache, { dir?, file? })` | 原子写入，返回 `{ path, updatedAt }` |
| `listCachedShops({ dir?, file? })` | 只读摘要 `{ path, updatedAt, shops:[{key, shopName, displayName, folder, envId, orderCount, fetchedAt, incomplete, …}], warnings }` |
| `findCachedShop({ dir?, file?, envId \| shopName })` | **给订单工具用**：按 ADS envId 或店铺名（不分大小写）取单个店铺缓存，不连 ADS。返回 `{ found, path, updatedAt, shop, warnings }`，`shop` 含完整 `orders` / `snapshot`；未命中时 `found:false, shop:null`；两个参数都不传会抛错；同时传时以 `envId` 为准 |
| `summarizeCache(cache)` | 已把缓存读进内存时直接生成摘要；旧条目会补出 `displayName` / `folder` |
| `shopFolderName(name)` | 店铺显示名 → 工作区文件夹名（替换非法字符、去尾点空格、避开保留名） |
| `entryDisplayName(entry)` | 取缓存条目的显示名：`displayName` 优先，旧缓存退回 `shopName` |
| `entryFolder(entry)` | 取缓存条目的文件夹名：`folder` 优先，旧缓存按显示名动态补算 |
| `shopWorkspaceFolder(shop, { dir? })` | **给店铺子会话用**：`shop = {name, envId, folder?, displayName?}`，按 `envId` 从缓存取 `folder`；缓存没有时退回 `shopFolderName(displayName / name)` |
| `configureShopCacheDir(dir)` | 主进程注册店铺 IPC 时设置默认缓存目录（`app/main/ipc-shops.mjs` 自动调用），供子会话解析 folder |
| `readDxmShopNames(cfg?)` | 只读店小秘店铺目录，返回 `{ shops:[{dxmName, etsyName}], byEtsyName: Map<小写 Etsy 名, 显示名> }`；失败抛错，由调用方退回 Etsy 名（`app/shops/dxm-names.mjs`） |
| `cacheFilePath(options)` / `defaultCacheDir()` | 路径工具；`defaultCacheDir()` 依次看环境变量、`configureShopCacheDir()`、`%LOCALAPPDATA%` |
| `emptyCache()` / `CACHE_VERSION` | 空缓存与版本号 |

## 行为规则（写盘策略）

1. **完整读取**（`snapshot.complete === true`）视为当前筛选的权威快照：整体替换该店铺订单，允许删除已离开列表的旧单（`removed`）。
2. **不完整读取**（分页未读全 / 没有可用的分页请求）：与旧缓存按 `orderId` 合并，新数据优先，旧缓存中没出现的订单**保留不删**，并在 `snapshot.warnings` 里写明「已与旧缓存合并」。
   - **分页请求来源**：仅当 Etsy 页面保留的订单列表请求（`performance` 里的 `mission-control/orders/data`）同时满足「页大小 20–50、无搜索/额外筛选参数、视图对应 New（待处理）」时直接沿用（`pages[].requestSource = "page"`）。否则（久未翻页丢弃记录、标签页停在 All / Completed / 自定义视图、或带了 `search_query` / `search_terms` / 筛选参数），一律用页面里的店铺 ID 和订单状态表重建无筛选的 New 同源只读 GET，`limit=50` 遍历全部分页（`pages[].requestSource = "built"`）；页面没有 New 状态时才按当前视图。只有连店铺 ID 都拿不到时才退回可见订单卡并标记 `complete=false`。
   - **完整性校验与提示**：任何一页 `displayedCount`（或停在 All/Completed 时的 New 徽标数 `newDisplayedCount`）大于该页实读单数时，或总实读单数小于 `reportedCount` 时，绝不标 `complete=true`；`reportedCount` 为 `null` 时用各页 `displayedCount` 最大值兜底。不完整时在 `warnings`、订单面板及出图/查单报错里明确提示「Etsy 订单只读到 X/Y 单，请刷新」，与旧缓存合并且不删除旧单。
   - **订单状态字段**：`order.status` 只取短状态（如 `Ship by Dec 23, 2026`、`Payment Processing`），剔除 popover / tooltip 内的长段说明文字。
   - **缺单自动补抓**：订单工具（`app/tools/orders-tools.mjs`）在本地快照里找不到某笔订单时，会先按「刷新店铺」同一路径（`importOrRefresh({ envId })`）自动补抓一次，并用刷新后的快照重查；ADS 没开或补抓失败时，`etsy_get_order` / `compare_order` 与审核流程仍按原语义报错（快照不完整提示「Etsy 订单只读到 X/Y 单，请刷新（本地没有该订单的 Etsy 快照）」，否则提示「本地没有该订单的 Etsy 快照」）。同一环境 15 秒内最多自动补抓一次。
   - **出图缺单回退店小秘**：单单与批量出图（`resolveArtworkOrder` / `order-actions.mjs` / `order-batch.mjs`）按「本地 Etsy 快照 → 自动补抓（ADS 开着时）→ 店小秘只读订单数据」顺序取数。Etsy 缺单或快照过旧时，自动用店小秘包裹里的商品 SKU、数量、变体属性、`Personalization` 与买家备注构造同结构订单数据继续出图，并在消息里简短注明「订单数据来自店小秘」；只有两边都查不到（或店小秘也无法读取）时才报具体错误。若两边都有数据但商品定制字段按 `compare_order` 语义不一致，则以 Etsy 为准并在消息里提醒差异。
3. **读取抛错**（BiDi/CDP 连不上、标签页被关、页面异常等）：该店铺不写盘，旧缓存原样保留，返回 `ok:false` + 提醒。
4. **检测不到可读店铺 / 全部刷新失败**：不写缓存文件，返回 `ok:false` + 提醒，并在 `cached` 中给出仍可用的缓存摘要。
5. 多店铺刷新时逐店铺处理：成功店铺写入，失败店铺保留旧数据；整体 `ok` 为是否至少成功一个，部分失败会汇总提醒。
6. 缓存读取失败（权限等）：为避免覆盖，本次导入直接放弃写盘。

## 测试

在仓库根目录运行：

```powershell
node --test "app/shops/test/*.test.mjs"
node --test app/main/ipc-shops.test.mjs
```

覆盖验收要求的 4 种情况：

1. **本地缓存读写**：空目录、写入、读回、摘要；损坏文件先备份再按空缓存处理。
2. **检测**：可读店铺；环境没有 Etsy 订单页；店铺名无法唯一识别；同一店铺多环境去重；没有任何 ADS 环境。
3. **首次导入 + 刷新**：写入缓存；新增/更新/删除统计；完整读取允许删除旧单。
4. **读取失败**：旧缓存**字节不变**、返回沿用提醒、`orders` 仍是旧数据；检测不到环境时同样不写盘。

额外覆盖：不完整读取与旧缓存合并不丢单；店铺记录包含 `shopName` / `displayName` / `folder` / `envId`（非法字符替换、旧缓存无新字段时动态补算）；店小秘店铺名优先作为 `displayName`、`folder` 也用它，店小秘不可用或目录里没有该店时退回 Etsy 店名，刷新时保留旧 `displayName`；`shopWorkspaceFolder` 按 envId 解析子会话目录；`findCachedShop` 按 envId/店铺名取缓存且不创建目录；CLI 的 `show` / `path` / `help` 可独立运行。

IPC 测试（`app/main/ipc-shops.test.mjs`，9 项，全部假依赖）：

1. methods 表三个方法与独立注册 `shops:list` / `shops:detectAndImport` / `shops:refresh` 的注册与参数转发；缓存目录由主进程固定（`userDataDir` → `<userData>/shop-cache`），渲染端传非法 `envId` 会被拒绝；`isTrustedSender` 可校验来源。
2. `shopCacheList` 只读本地 JSON：注入的 detect/import 计数器为 0，不连 ADS。
3. `shopDetect` + `shopImportOrRefresh` 成功路径：检测到店铺并写入缓存。
4. 刷新失败与不存在的 `envId`：`ok:false`、返回沿用提醒，缓存文件**字节不变**。
5. 去重①：`envId` 已在缓存中 → 返回 `duplicate` 和指定文案，不调用导入、不连 ADS，缓存字节不变。
6. 去重②：不同 `envId` 检测出同名店铺（大小写不同）→ 返回 `duplicate`，不写缓存、不覆盖原店铺。
7. `shops:refresh` 不受去重影响：已有店铺照常刷新并更新缓存。
8. `shops:detectAndImport` 无重复时正常导入。
9. 显示名带编号：缓存写 `displayName` / `folder` = `SHOP01-Demo`，去重消息用 `displayName`。

## 独立运行（CLI）

```powershell
node app/shops/cli.mjs detect                 # 只读检测 ADS/Etsy 店铺
node app/shops/cli.mjs import                 # 检测并导入全部可读店铺
node app/shops/cli.mjs import --env 某环境ID   # 只刷新指定环境
node app/shops/cli.mjs show                   # 只看本地缓存（不连浏览器）
node app/shops/cli.mjs path                   # 缓存文件路径
```

公共选项：`--dir <目录>` 指定缓存目录；`--json` 输出 JSON。退出码：`0` 成功/可读，`1` 失败/不可读。真实运行时要求 ADS 里已打开店铺环境并进入 Etsy → Shop Manager → Orders；全程后台只读，不会把浏览器窗口带到前台。

## 接入（第二步：IPC）

已提供 `app/main/ipc-shops.mjs`（独立新文件，不改动主进程现有逻辑），两种接法对应同一组能力：

| 用途 | 现有 methods 表（推荐） | 独立注册 `registerShopIpc` | 说明 |
|---|---|---|---|
| 只读本地列表 | `agent:shopCacheList` | `shops:list` | 只读缓存文件，**不连 ADS** |
| 检测并导入 | `agent:shopDetect` + `agent:shopImportOrRefresh` | `shops:detectAndImport(envId)` | 省略 `envId` 时导入全部可读店铺；**独立通道带导入去重**（见下） |
| 刷新 | `agent:shopImportOrRefresh` | `shops:refresh(envId)` | 失败不写盘，返回沿用提醒；**不做去重** |

### 导入去重（`shops:detectAndImport`）

缓存里的店铺即视为「已经有智能体负责」。导入前检查两种情况，命中任一就**不写缓存、不覆盖原数据**，直接返回：

1. **envId 已导入过**：缓存中存在 `envId === 参数` 的店铺。只读本地缓存，命中时连 ADS 都不检测。
2. **店铺名相同**：检测出的店铺名与缓存中任一店铺相同（大小写不敏感；不同 ADS 环境可能是同一家 Etsy 店）。

返回格式（没有 `detection` / `cached` / `shops` 字段，调用方直接展示 `message`）：

```json
{
  "ok": false,
  "duplicate": true,
  "shopName": "DemoKitchen",
  "displayName": "SHOP01-Demo",
  "message": "「SHOP01-Demo」已经有智能体在负责了，请不要重复导入，换一个店铺。"
}
```

`shopName` 始终是 Etsy 店铺名（身份与匹配用）；`displayName` 是界面显示名，文案和 `displayName` 都优先用带编号的店小秘名，没有时退回 Etsy 店名。

**不受影响**：`shops:refresh` 不做去重，已在缓存里的店铺照常刷新；methods 表的 `agent:shopImportOrRefresh` 保持原行为（导入+刷新通用入口，不拦截重复）。界面上的「导入」按钮应调用 `shops:detectAndImport`，「刷新」按钮调用 `shops:refresh`。

### 主进程接线（现有 methods 表，推荐）

现有主进程用 `methods` 表统一注册 `agent:${name}` 并校验 IPC 来源，直接展开即可自动继承：

```js
import { shopCacheDir, shopIpcMethods } from './ipc-shops.mjs';

const methods = {
  ...existingMethods,
  ...shopIpcMethods({ cacheDir: shopCacheDir(app.getPath('userData')) }),
};
```

`shopCacheDir(...)` 固定为 `<userData>/shop-cache`，与 `app/main/index.mjs` 的 `managedShops()` 使用同一目录；渲染端只能传 `envId`，不能指定缓存路径。

**串行与冲突**：`importOrRefresh` 内部按店铺顺序读取，`lib/bidi.mjs` 已有按端口的进程内互斥。若要与店小秘查询、订单动作、其他浏览器工具共用队列，注入现有 `serial()` 包一层的检测：

```js
...shopIpcMethods({
  cacheDir: shopCacheDir(app.getPath('userData')),
  detect: () => serial(() => detectShops()),
})
```

（`detectShops` 从 `../shops/index.mjs` 导入；`serial` 从 `app/tools/orders-tools.mjs` 导入。）

### 独立注册（`shops:*` 通道）

不走 methods 表时，直接注册：

```js
import { registerShopIpc } from './ipc-shops.mjs';

registerShopIpc(ipcMain, {
  userDataDir: app.getPath('userData'),        // 固定缓存目录为 <userData>/shop-cache
  // cacheDir: '…',                           // 或直接指定缓存目录
  // isTrustedSender: event => …,             // 可选来源校验
});
```

注册 `shops:list` / `shops:detectAndImport` / `shops:refresh`。后两者都接受裸 `envId` 或 `{ envId }`，底层都调用 `importOrRefresh`（内部先检测：首次写入 `imported`，之后 `refreshed`）。

### preload

**methods 表接法**：在 `app/preload.cjs` 的方法名白名单数组中加入：

```js
'shopDetect', 'shopImportOrRefresh', 'shopCacheList'
```

它们会自动挂成 `window.agentApi.shopDetect` 等（`ipcRenderer.invoke('agent:<name>')`）。

**独立接法**：在 preload 里单独暴露：

```js
api.shops = {
  list: () => ipcRenderer.invoke('shops:list'),
  detectAndImport: envId => ipcRenderer.invoke('shops:detectAndImport', envId),
  refresh: envId => ipcRenderer.invoke('shops:refresh', envId),
};
```

### 渲染端

```js
// methods 表接法
await window.agentApi.shopCacheList();                  // 启动/离线：先显示本地缓存，不连 ADS
await window.agentApi.shopDetect();                     // 点「检测」：只读检查 ADS
await window.agentApi.shopImportOrRefresh({ envId });   // 点「导入/刷新」单店；省略 envId 刷新全部

// 独立接法（shops:* 通道）
await window.agentApi.shops.list();                     // 只读本地缓存
await window.agentApi.shops.detectAndImport(envId);     // 检测并导入
await window.agentApi.shops.refresh(envId);             // 刷新；读不到时返回沿用提醒
```

### 界面

店铺数据区显示：

- 检测/缓存结果：显示名优先用 `displayName`（带编号，如 `SHOP01-Demo`），其次 `shopName`；工作区文件夹名（`folder`）、环境、是否有订单页；不可读时显示 `error`；按店铺保存文件时用 `path.join(settings.workspaceDir, folder)`；
- 「导入 / 刷新」按钮，展示 `shops[].displayName`、`action`、订单数、新增/更新/删除；
- 上次成功导入时间（`cached[].fetchedAt`）；
- **必须展示** `result.warnings` 与失败店铺的 `warning`（例如「读取失败，已保留 2026-12-01 导入的本地缓存（232 单）」），并提供「继续查看本地缓存」入口（`cached` / `listCachedShops`）。

### 模型工具（可选）

如要让对话触发，在 `app/tools/orders-tools.mjs` 增加 `shops_detect` / `shops_refresh`，只回传摘要（店铺、订单数、增删、警告），不要把全部订单塞进模型上下文。

### 首次使用

缓存为空且 ADS 不可读时，提示用户「在 AdsPower 打开店铺环境并进入 Etsy → Orders」。

### 真机验收步骤

1. ADS 打开店铺 Etsy 订单页 → `node app/shops/cli.mjs detect` 能读到店铺名；
2. `node app/shops/cli.mjs import` 写入缓存，`show` 显示单数；
3. 关闭 Etsy 订单标签页（或退出该 ADS 环境）后 `refresh`：退出码 1、有「沿用旧缓存」提醒、`show` 的单数和文件不变；
4. 重新打开订单页 → `refresh` 成功，单数更新。

建议用 `--dir %TEMP%\shop-cache-test` 做真机验收，避免覆盖正式缓存。

## 已知限制

- 只读 ADS 中**已经打开**的 Etsy 订单页；不会打开环境、开标签或导航。页面没打开时只能使用本地缓存。
- 店铺名来自 Etsy 店铺管理导航的 `/shop/店名`；同一环境导航无法唯一识别时该店铺视为不可读（保留缓存），需要用户确认店铺。
- 带编号的显示名（`SHOP01-Demo`）来自店小秘店铺目录，需要专用 Edge 已登录店小秘（与订单工具同一个 Edge 配置）。没开 Edge/没登录时自动退回 Etsy 店名，不影响导入；重新打开后下一次刷新会补上。
- 店小秘里按 Etsy 店铺名（`merchantUserName`）精确匹配（忽略大小写）；同一 Etsy 店在店小秘目录里有多条时取第一条，通常不允许这种配置。
- `complete=false` 的读取按合并处理，旧单可能暂时保留（宁可不删，不可误删）；读取完整后才允许删除。
- 缓存只保存 Etsy 订单快照，不含店小秘状态；店小秘状态仍由现有订单工具实时查询。
- 多个进程同时连同一个 AdsPower 环境仍可能冲突（BiDi 同一浏览器只允许一个会话）；本模块只在进程内按端口排队。
- 专用 Edge 中的店小秘与 Canva 工作标签按店铺（`envId`）独立分配：每个店铺各用自己的店小秘标签和 Canva 资料/制作标签，均在后台打开（复用同一已登录账号配置，不切前台、不碰 cookie），同店内部串行、多店并发互不抢标签，未保存草稿保护也按店隔离。标签绑定与未保存草稿保留状态仅存内存，重启 app 后会自动清空（包括旧版本的全局保留状态）。
- 缓存键取自 Etsy 店铺名（`etsy:店名`）。店铺改名后会生成新条目，旧条目会保留，可按需清理缓存文件。
- 暂未实现自动定时刷新、缓存裁剪/导出和跨设备同步。
