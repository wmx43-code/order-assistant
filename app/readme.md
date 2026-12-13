# 订单助手桌面版

可以直接聊天、写作或提问，也可以请助手查订单、读本地文件和操作 AdsPower 或专用浏览器中的网页。生成的文档默认保存在工作区。应用工具执行文件修改、命令和网页动作时默认逐次确认，用户可以在设置中调整权限。CLI 自带工具沿用其原生权限设置。

## 启动

在 Windows 上安装 Node.js 22.12 或更新版本，准备一个可以正常聊天的本机 CLI，例如 Codex、Claude Code、Antigravity（agy）、Grok、OpenCode 或 DSH，然后在 `app` 目录执行以下命令。

```powershell
npm.cmd ci
npm.cmd start
```

`npm.cmd start` 会构建 `renderer-orca`，首次使用时安装该目录的依赖。构建成功后，Electron 打开 `renderer-orca/dist/index.html`。也可双击 `启动订单助手.cmd`。`powershell -File .\scripts\make-shortcut.ps1` 会创建或更新「订单助手」桌面快捷方式。单独构建界面可在 `app` 目录执行 `npm.cmd run build:ui`（首次先执行 `npm.cmd --prefix renderer-orca ci`）。直接启动 Electron 时，如果界面产物缺失，应用会尝试构建一次。构建或加载失败时，窗口显示重试方法和诊断日志 `ui-startup.log` 的位置。

查订单时，在 AdsPower 店铺环境打开 Etsy Orders 页，在桌面助手左栏「环境状态」点击「打开」，然后在专用浏览器登录店小秘。Mac 版会分别显示运行中的 AdsPower 环境数和已导入的店铺数。

Mac 支持 Microsoft Edge 和 Google Chrome。将浏览器安装在系统或个人的「应用程序」文件夹即可。两者都已安装时，工作台优先启动 Edge。只安装了 Chrome 时，工作台直接启动 Chrome，无需更改默认浏览器。工作台为两种浏览器分别使用独立的专用配置，与平时的浏览器配置分开。首次使用或切换浏览器时，可能需要重新登录店小秘和 Canva。

点击「打开」会在同一个窗口打开店小秘、Canva 项目和 Canva 首页。已有窗口时点击「补齐」仅补缺少的标签。出现登录页时，请先在浏览器中完成登录。Mac 会复用已有的专用浏览器。若 9222 端口返回 HTTP 404，点击「打开」即可让浏览器自动选择空闲端口，工作台核实新端口后再读网页。无需关闭原有浏览器。

「环境状态」显示已连接的实际端口。Canva 登录状态通过项目页或编辑器中的控件只读核实，信号不足会显示「待检测」。回到工作台时会重新检查，也可点击「重查」。浏览器状态变化记录在应用数据目录的 `browser-status.log` 中，仅含状态、时间、端口和诊断代号，不记录网址、页面内容、账号或订单。Mac 上可在访达前往 `~/Library/Application Support/Order Workbench/` 查看。

若显示「Canva 待验证」，点击「去验证」切回原标签，由本人按网站提示完成验证。回到工作台后，在订单上点击「验证后重试」。若下载时暂停，请点「重试保存 JPG」。工作台不会自动操作验证控件。

Mac 版「设置 → 版本与更新 → 配置本机签名」可在用户确认后离线生成并验证临时签名的应用副本。无需安装 Node.js 或 npm。个人临时签名未经 Apple 公证。

导入店铺需选择已打开的 AdsPower 环境。如果尚未打开 Etsy 订单页，可点击「打开订单页并导入」。该操作只在选中的环境新开缺少的订单页。遇到登录或验证，请在该窗口完成后点击「重新检测」。不同标签中的卖家信息冲突时，工作台会暂停导入，保留原有店铺数据。

## 本机模型和设置

应用从 PATH、用户的 CLI 安装目录、Windows 的 `%LOCALAPPDATA%\Programs` 及 `C:\tools` 查找启动器。模型目录缓存五分钟，安装或登录 CLI 后可立即重新检测。Codex 通过 `app-server` 的 `model/list` 分页读取完整目录，Claude Code 通过流式协议的 `list_models` 读取别名和对应的具体模型，旧版本可从 `initialize` 读取模型目录。登录状态仅检查 CLI 的退出码。模型能否完成请求也受当前账户的模型权限、连接和额度影响。

模型标识形如 `codex:gpt-6.2-sol`。新会话默认选择首个可用 CLI 的推荐项。旧会话优先迁移到对应 CLI 的同名模型，无法匹配时使用默认项。Grok、OpenCode、DSH 和 Antigravity 从实际的 ACP 会话读取模型。模型和档位由各 CLI 的账户决定。

支持思考程度的模型在 `listModels()` 中附带 `efforts:[{id,label}]` 和 `defaultEffort`。Claude Code 从 `list_models` 的 `supportsEffort` / `supportedEffortLevels` 读取档位，并用 `--effort` 启动；Codex 从 `model/list` 的 `supportedReasoningEfforts` 读取，并在 `turn/start` 传 `effort`；ACP 会话（Antigravity、Grok 等）从 `session/new` 的 `thought_level` 配置读取，并用 `session/set_config_option` 设置。模型目录没有这些字段的 CLI 不返回档位。会话选择保存在会话文件的 `effort`，切换模型后不再受支持的档位会被清除；每轮只使用当前模型声明过的档位，不支持的模型调用 `setSessionEffort` 会报错。

| CLI | 聊天入口 | 审批和模型 |
|---|---|---|
| Codex | `codex app-server --stdio` | 从 `model/list` 取目录。线程使用 Orca 的 Ask 策略，命令、文件和权限申请发给确认卡片 |
| Claude Code | `claude -p` 的双向 `stream-json` | 通过 `can_use_tool` 回答原生确认，应用 MCP 的读写走主进程 |
| Antigravity | `agy acp` | 采用 Magpie Antigravity Bridge 的运行入口。支持 `AGY_PATH`、常规安装和插件管理的 `%LOCALAPPDATA%\magpie-agy-cli\agy.exe`。本机 1.5.26 返回 6 个 Gemini 基础模型和 2 个 Claude 基础模型，推理档位独立于模型 |
| Grok、OpenCode、DSH | `grok agent stdio`、`opencode acp`、`dsh --profile acp` | `session/new` 提供模型和工具。`session/request_permission` 展示到确认卡片，单次决定回给 CLI |

Windows 使用隐藏的标准输入输出进程启动聊天，Codex 的 npm 安装和 Claude 的桌面启动器优先定位到原生可执行文件。Magpie 的桥接插件也启动 `agy acp`，安装 Antigravity 桌面应用后还需要它可用的 CLI。Orca 对只有交互式终端界面的程序使用 ConPTY，当前应用的模型列表展示提供结构化聊天的入口。

每轮通过应用的 stdio MCP 服务提交订单和工作区操作。主进程按设置处理这些操作的权限，CLI 自带工具是否请求许可由该 CLI 的原生策略决定。例如本机 OpenCode 2.2.7 的默认 Build 模式直接允许其内置编辑器在工作区创建文件，这种操作不会触发应用确认卡片。会话历史用于续聊，停止会结束本轮进程树。`maxSteps` 控制每轮应用工具调用次数，默认 50。达到上限后 MCP 返回提示，让模型按已有结果总结。

## 工作区与权限

默认工作区是 `%USERPROFILE%\订单助手工作区`，首次使用时自动创建。相对路径从当前工作区解析；新建文档时会一并创建缺少的父目录。`run_powershell` 默认在工作区运行。工作区面板可列目录、打开文件、在资源管理器中定位文件或通过系统选择器更换工作区。

`settings.permissions` 包含 `mode`、`allow` 和 `deny`。默认模式 `ask` 在没有匹配规则时逐次确认。`acceptEdits` 另行自动批准工作区内的文档新建和修改。拒绝规则优先于允许规则与模式。写入工作区外的绝对路径始终需要单次批准。相对路径越界会被拒绝。

- `Shell(echo)` 匹配一个完整命令前缀，后接空白或命令结尾。可执行命令见工具表。
- `Write(reports/**)` 匹配工作区 `reports` 下各层文件，`Write(reports/summary.md)` 匹配一个文件。
- `Browser(dianxiaomi.com)` 匹配该域名及其子域名。导航检查目的地，跨域链接点击分别检查来源和目标。敏感字段及验证码仍由浏览器工具拦截。

「总是允许」保存卡片所示规则。单个文件默认只建议该文件的精确规则。无法产生适用规则的操作支持单次允许和拒绝。

## 本地和网页操作

| 工具 | 行为 |
|---|---|
| `read_file`、`list_dir`、`glob`、`grep` | 读取本地 UTF-8 文本、列目录、按通配符找文件、按原文找行 |
| `write_file`、`edit_file` | 在确认卡片预览路径和完整变更，新建、覆盖或唯一替换 TXT、Markdown、CSV、TSV、LOG 文档 |
| `run_powershell` | 显示命令与工作目录，支持 `Get-Date`、`Get-Location` 和 `echo` / `Write-Output` 输出原文 |
| `browser_tabs`、`browser_snapshot`、`browser_screenshot` | 获得标签页 ID、页面文本及可用元素引用或本机截图 |
| `browser_navigate`、`browser_switch_tab`、`browser_scroll` | 确认后打开网址、在后台选定标签或滚动。打开 Canva 设计或项目、Etsy 商品、店小秘业务页时，助手优先复用同一网页，缺少时新开后台标签。后续工具可省略 `tabId` |
| `browser_click`、`browser_type`、`browser_select`、`browser_press_key` | 选择快照中的元素，确认目标及参数后执行点击、填写、选择或按键 |

`browser` 传 `ads` 或 `edge`。`edge` 是专用浏览器的内部别名，在 Mac 上使用 Chrome 时也传 `edge`。当多个 ADS 环境同时打开时，先用 `ads_list_envs` 取得 `envId`。网页操作与订单读取共用串行队列。确认不会占用该队列。页面、元素或文件在等待期间发生变化时，助手会重新请求操作。密码、一次性验证码、信用卡字段及人机验证控件由用户在浏览器内自行处理。脚本执行、页面任意 JavaScript、浏览器调试命令和批量授权没有模型工具入口。

## 店小秘订单状态

订单查询读取所选 ADS 环境中所有已打开的 Etsy 订单页，包括后台页。相同订单号只保留非空字段最多的一张订单卡。列表按下单时间从新到旧排列，同一时间的订单按订单号倒序。缺少日期的订单排在末尾，按订单号倒序。「第一单」和「最后两笔」均以这份合并列表为准。每张标签沿用 Etsy 页面实际发出的列表 GET 请求和筛选条件，从 offset 0 读取所有分页。相同查询只读一次。`pageCount` 是浏览器标签数，各标签的 `visibleCount` 是当前显示的卡片数，`displayedCount` 是状态标签上的数字，`reportedCount` 是分页接口报告的总数，`fetchedPages` 是已读取的分页数，`orderCount` 是实际取得的不同订单数。顶层 `actualCount` 是合并去重数。多个不同筛选可能重叠，顶层 `reportedCount` 此时为 null，各标签独立报告。接口缺失、分页中断及计数差异见 `warnings`，`complete` 表示是否完整读取了分页接口。对话查单和店铺面板都会在读取前恢复专用浏览器标签页的脚本执行，标签页可保持在后台。

问「ADS 里一共有多少单？第 21 笔的单号是什么？」时，`etsy_list_orders` 会把合并总数和真实订单号提供给模型。模型每次最多读取 50 笔摘要，可用 `offset` 和 `limit` 定位某一笔，或按 `nextOffset` 继续读取本轮的同一份订单列表。

例如「ADS 中还有哪些订单没完成」会调用一次 `dxm_order_states`。默认读取所选 ADS 环境的 Etsy 合并订单列表，也可用 `orderIds` 指定订单。订单分为待审核、待处理和仓库三组。问「没完成」「未处理」或「没交运」时，`onlyUnprocessed:true` 仅向模型列出待审核和待处理的订单。包裹进入运单号申请即归入仓库组，自营仓库和海外仓库都算完成。

`groupCounts` 统计三组的订单数，每单的 `groups` 记录所属组。同一单的多个包裹在每组最多计一次，有任一包裹待审核或待处理，整单就计入没完成一次。`dxmStatus` 保留 `main`、`sub`、`label`，`statusCounts` 按侧栏顺序统计详细状态。待打单、已交运等其他状态沿用店小秘的原标签，例如 `待打单-缺货` 和 `已交运-发货成功`。未找到和查询失败分别计数。

询问某个状态时，模型只列相应订单。要求逐字段核对时，先读取 Etsy 列表，再用 `compare_order` 核对，每轮最多三单。核对以合并列表中所选订单卡展示的金额、收件信息和商品字段为准。店小秘缺值或内容有差异时才标为不一致。比较时识别等价的大小写、空格、排版标点、地址分行、国家名与代码、日期和货币格式。金额和币种、邮箱中的符号、商品数量和定制内容仍需对应。店小秘独有的商品、属性和其他字段跳过。其他订单工具有 `ads_list_envs`、`etsy_list_orders`、`etsy_get_order`、`dxm_status` 和 `dxm_search_order`。

## 审核和申请运单号

点击店铺订单上的操作按钮后，AI 在当前会话处理选中的店铺和订单。待审核订单以 Etsy 为准核对，补填可编辑的收件信息，再核对一次并询问是否审核。若有无法核实或补填的字段，会在提交前列出。

待处理订单从店小秘读取 SKU、Font、Design 和客户文字，缺少的 Font 或 Design 按第 1 个处理并在对话里提醒。助手先在对话中展示 ADS 里该店铺的 Etsy 商品图册。已核对商品按 Etsy 商品、SKU、件数和选项定位 Canva 设计及样例页。制作时从编辑画布读取实物、字体和图案元素。其他商品在收到同意后，助手按商品名、SKU 检索 Canva「所有项目」，读取带页码的实际画布，与 Etsy 实物、字体表和图案表逐项比对。两个平台的编号可能不同，助手会核实 Canva 选项对应的实际字体和图案名称。对话随后展示相同件数的实物样例画布截图、设计名和页码，等待第二次同意。用户认可样例后，默认新建以订单号命名的 20 × 20 cm 画布。本次样品的返工继续在原画布进行。阶段验收可用 `ORDER_CANVA_REUSE=1` 启用跨批次的订单号搜索和复用，用 `ORDER_CANVA_REFINE=1` 启用最多两步的自动位置微调。助手按模板替换木柄上的文字、字体和图案，再用画布下方的「添加页面」在同一设计中制作刻字稿。第 1 页是实物效果图，第 2 页是白底刻字稿。图文组在画布正中，图案位于文字右侧。订单注明两行刻字与图案位置时按明细排版。两页均为 20 × 20 cm。对话会展示两张画布截图。用户可以要求调整原设计，或回复「同意样品」。样品通过后，助手把对话中已确认的两张原图写入工作区的 `面板店铺名/订单号/` 目录，分别命名为 `订单号-效果图.jpg` 和 `订单号-刻字稿.jpg`。同一订单的多条商品明细在同一 Canva 设计中按顺序各占两页，分别保存为 `订单号-1-效果图.jpg`、`订单号-1-刻字稿.jpg` 等文件。每张 JPG 均为正方形，并记录 20 × 20 cm 的打印尺寸。流程会在专用浏览器和所选 ADS 环境查找已打开的页面。专用浏览器复用两个 Canva 后台标签。资料标签用于搜索和阅读样例，制作标签用于编辑和导出订单设计，离开前等待 Canva 确认已保存。FlowerBrowser 的商品图册共用一个 Etsy 商品标签，店小秘查询沿用订单页。缺少相应工作标签时才在后台打开一个。最后会单独询问是否申请运单号。审核和申请使用店小秘已有的物流配置。

按钮调用 `runOrderAction({sessionId,envId,orderId,action})`，`action` 为 `audit` 或 `ship`。监听当前会话的 `onEvent` 展示进度。`order_action_step` 返回 `kind: 'screenshot'` 时使用 `dataUrl` 显示预览，后续通过 `send(sessionId, text)` 接收用户答复。

同店铺批量按钮调用 `window.agentApi.runOrderActions({sessionId,envId,orderIds,action})`，`orderIds` 为订单号字符串数组，`action` 为 `audit` 或 `ship`。进度和回复沿用 `onEvent` 与 `send`。批量出图依次展示每单的选项对照、效果图和刻字稿，全部出图后统一询问。可回复「全部通过」，也可回复「订单号 不通过，其余通过」或「订单号 文字放大」。通过的订单保存在 `工作区/面板店铺名/订单号/`。店铺名中不能用于 Windows 文件名的字符替换为下划线。最新确认的两张 JPG 覆盖该店铺订单目录下的同名文件，对话中列出实际路径。保存后，助手按订单汇总 ADS 与店小秘的收件人、地址、国家与邮编、电话、商品、定制内容和备注。差异项会列出双方的值。用户可以用一条消息指定申请和跳过的订单，申请前若核对结果已变，助手会展示更新内容并重新询问。批量审核先列出各单待补填的字段，通过后复查、补填并审核。单笔失败会列出订单号及原因，其余订单继续处理。

## IPC 和会话数据

`preload.cjs` 通过 `window.agentApi` 提供以下方法。

| 功能 | 方法 |
|---|---|
| 模型和设置 | `listModels()` 返回 `[{id,cli,cliName,label,available,reason,efforts?,defaultEffort?}]`，`efforts` 为 `[{id,label}]`。`getSettings()` 和 `saveSettings({maxSteps?,workspaceDir?,permissions?})` 返回当前三项设置 |
| 会话 | `listSessions()` 返回的会话可带 `effort`，`createSession({modelId,title?})`、`deleteSession(id)`、`renameSession(id,title)`、`setSessionModel(id,modelId)`（新模型不支持旧档位时清除 `effort`）、`setSessionEffort(id,effort)`（不支持的模型报错）、`getHistory(id)` |
| 删除管家 | `managers.remove(managerId)` 返回 `{ok:true}`。停止该管家及下属店铺的当前任务，拒绝待定审批，删除管家会话、事项、自动化和头像。名下店铺及其子会话转为未分配。 |
| 移除店铺 | `shops.remove(envId)` 返回 `{ok:true}`。停止该店当前任务，从本地缓存和管家名下移除该店，删除店铺子会话。以后可再次检测并导入。 |
| 消息 | `send(id,text)`、`stop(id)`、`onEvent(callback)`，订阅返回取消函数 |
| 确认 | `decidePermission(requestId, 'allow' / 'allow-always' / 'deny')` |
| 工作区 | `listWorkspace(subPath?)` 返回 `[{name,isDir,size,mtime}]`，`mtime` 为毫秒时间戳。`openWorkspacePath(relPath)` 打开，`revealWorkspacePath(relPath)` 定位，`chooseWorkspaceDir()` 返回选中目录的绝对路径，取消返回 `null` |
| 店铺订单 | `getOrderStates({envId})` 读取该环境对应店铺在店小秘的全部订单。仅有一个环境打开 Etsy 订单页时可省略 `envId`。从 Etsy 店铺管理导航的 `/shop/店名` 读取名称，与店小秘 `/api/userIn.json` 店铺目录中 Etsy 平台的 `merchantUserName` 精确匹配（忽略大小写）。零匹配或多匹配会提示确认。结果包含 `source: 'dxm-shop'`、`shop: {id, name, etsyName, platform}`、`envId`、`fetchedAt`、`orders`、`groupCounts`、`statusCounts` 和 `total` 等计数。每单包含 `orderId`、`dxmStatus`、`groups`、`packageNumber` 和三个展示字段。`buyer` 取店小秘买家名，`etsyTotal` 取订单金额及币种（如 `32.99 USD`），`errorMsg` 取包裹报错原文。三个字段均为字符串，源数据缺失时返回空串。拆包订单从各包裹取买家和订单金额，金额只显示一次，各包裹的不同报错以 ` / ` 连接。以上字段随现有分页读取。 |
| 单个订单详情 | `getOrderDetail({orderId, envId?})` 与列表共用店铺识别和串行队列。`orderId` 是列表返回的 Etsy 订单号字符串。接口按店铺、平台、订单号查询近期与历史包裹，精确匹配并按包裹 ID 去重。返回 `{orderId, envId, shop, fetchedAt, dxmStatus, packages}`。`packages` 的每一项保留店小秘列表原始字段，包括 `packageNumber`、`buyerName`、`orderAmount`、`orderUnit`、`dxmPackageAddr`、`productList`、`agentProviderName`、`trackingNumber` 和 `errorMsg`，并附带该包裹的 `dxmStatus`。缺失值按来源保留，金额、商品和地址按包裹读取。找不到订单时接口报错。 |
| 店铺计数核对 | 根据侧栏各状态的条件，向 `/api/package/list.json` 传 `shopId`、`platform=etsy`、`pageNo`、`pageSize=100`。同时分页读取「120 天内订单」和「历史订单」以覆盖其它状态。`sidebarCounts` 每项的 `reportedCount` 为该店状态列表的 `totalSize`，`packageCount` 为实读去重包裹数，`orderCount` 为该状态列表去重订单数，`actualCount` 为面板中该状态的订单数。`rangeCounts` 分列近期及历史范围。`groupCounts[].count` 为分组去重订单数，`reportedCount` 为相应状态列表总数之和。多包裹、历史记录或读数变化引起的差额见 `warnings`。店小秘左栏的 `getStateCount` 是全账户计数。连接中断或店铺不匹配时接口报错。 |
| 连接 | `getStatus()`、`rescanClis()`、`openDxmEdge()`。`getStatus().clis` 和 `rescanClis()` 返回 `[{id,name,path,version,available,reason,models:[{id,label}]}]`。未找到的 `agy` 使用空路径和空模型目录 |
| 专用浏览器状态 | `browser.status()` 只读返回 `{edge:{running,port}, dxm:{tab,loggedIn}, canva:{materialsTab,makeTab,loggedIn}, hint}`。`loggedIn` 为 `null` 表示没有对应标签。Canva 查资料标签对应 `/projects`，制作标签对应首页或订单设计，识别方式与出图流程一致。不新建标签、不导航、不读取 cookie |
| 专用浏览器打开 | `browser.open()` 返回同样的状态并附加 `launched`。专用浏览器未打开时会先启动。店小秘、Canva 查资料、Canva 制作三个标签缺哪个补哪个，已有的复用。仅在启动浏览器或店小秘 / Canva 需要登录时把窗口和对应标签切到前台。登录由用户自己完成，不代填账号、密码或验证码 |

事件 `start`、`text-delta`、`tool-call`、`tool-result`、`permission-request`、`permission-decided`、`done` 和 `error` 均含 `sessionId`。确认请求携带 `requestId`、`callId`、`tool`、`category`、`summary`、`detail`。应用工具使用 `shell`、`file` 或 `browser` 类别，CLI 原生确认使用 `cli` 类别，并展示工具名称和请求参数。`detail.suggestedRule` 为可保存的规则，空字符串表示该动作须单次确认。确认结果含 `requestId`、`callId`、`tool`、`decision`、`by`、`reason`，`by` 为 `user`、`rule`、`mode`、`stop` 或 `timeout`。自动决定只发送结果事件。写入成功后发送含 `sessionId` 和绝对 `path` 的 `workspace-changed`，更换工作区时同名事件的 `sessionId` 为空并携带新 `workspaceDir`。每次决定仅可使用一次，停止或等待 10 分钟超时即拒绝。主进程仅接受来自应用主窗口顶层页面的 IPC。

会话保存在 `app.getPath('userData')/sessions/`。模型接收对话及当前任务需要的工具结果。文件读取、文本查找、页面快照和命令输出会将返回的文本发送给所选模型。订单工具使用精简结果，批量状态查询包含订单号及状态，完整核对表、包裹明细和页面截图留在本机。

### 长对话的上下文压缩

普通对话、管家和店铺子会话在发送前估算系统提示、已有摘要及后续文字的 token 数。总数超过 **200,000 个估算 token** 时触发压缩，恰好达到预算时保留全部原文。启动应用前可用环境变量 `ORDER_CONTEXT_TOKENS` 覆盖预算，最小值为 4096。所有模型使用同一触发线。模型窗口较小或本轮附件、工具占用较大时，CLI 可能提前压缩，或因上下文过长拒绝请求。

压缩后，最近原文通常占扣除系统提示和旧摘要后剩余预算的 55%。为尽量保留最近四条消息，可使用更多空间。新摘要最多占总预算的 1/8，另为后续输入、回复、工具和附件留出 1/8，默认各为 25,000 个估算 token。本轮用户输入始终完整保留，单条输入过长时可能用掉这部分余量。自动化只发送本次任务。

超出预算时，同一模型在独立会话中合并旧摘要与早期记录，涵盖店铺、订单状态、用户决定和偏好、审批与待办。总结时关闭订单工具连接，过滤凭据。会话文件的 `summary` 保存摘要，`summarizedUpTo` 是已覆盖的历史数组前缀长度。历史附件沿用名称和本机路径。总结失败时将诊断写入用户数据目录的 `context-compaction.log`，用旧摘要和最近原文继续，本轮不推进游标。

完整对话仍可通过 `getHistory(id)` 读取。每次成功压缩只生成一条 `{id, role:'notice', kind:'compacted', text, at}`。`id` 为 UUID，`at` 是 Unix 毫秒时间戳。主进程将提示、摘要和游标一起写入会话文件后，发送 `onEvent({type:'compacted', sessionId, message})`，`message` 与该历史条目的字段完全一致。重放沿用同一 `id` 和 `at`，界面按会话和 `id` 去重。

## 验证

在 `app` 目录运行以下脚本。

- `node scripts/smoke-workspace.mjs` 验证工作区创建、列目录、相对路径和 junction 边界、默认命令目录、规则持久化、优先级与匹配。
- `node scripts/smoke-general.mjs` 在临时文件夹和专用浏览器的新 `about:blank` 标签页验证工具、拒绝、超时、停止、敏感字段拦截、状态分组和模型迁移。运行结束关闭测试标签页。
- `node scripts/smoke-electron.mjs` 使用临时用户目录、测试 CLI 和真实窗口，验证 IPC、模型与旧会话、确认卡片、允许与拒绝、规则保存、单步上限及最终总结。
- `node scripts/smoke-cli.mjs <cli> all` 验证相应 CLI 的连续聊天、写文件确认、停止待确认操作及首单核对。`<cli>` 可填 `codex`、`claude`、`antigravity`、`grok`、`opencode` 或 `dsh`，`all` 可换为 `chat`、`tools`、`stop` 或 `order`。
- `npm.cmd run smoke` 使用默认本机模型进行首单只读核对和真实窗口的批量状态查询，并验证 `done`。订单测试需要 AdsPower Etsy 页与已登录店小秘的专用浏览器。
