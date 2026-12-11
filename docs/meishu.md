# 店铺美术子智能体

美术子智能体负责为每个 Etsy 店铺提供**竞品爆款多日趋势分析**、**新品设计方案生成/落盘**以及**基于本机 Codex CLI 的 AI 商品套图生成**，并严格遵循三条硬性边界：

1. **访问 Etsy 严格只读且通过本店 ADS 环境同源采集**：仅允许抓取 HTTPS `etsy.com` 公开页面（`/search`、`/shop/...`、`/listing/...`），不通过 Node 直连，而是通过该店铺已打开的 AdsPower 环境内 `etsy.com` 标签页发起同源只读 GET，并用 `DOMParser` 解析；不开新标签或窗口、不导航用户当前标签、不前置浏览器、不自动启动环境，绝不写入 Etsy；通过单次限频控制请求间隔；检测到验证码 / DataDome / 429 限流时**立即停止并提示「请在该店铺的 AdsPower 浏览器里完成验证后再试」，绝不重试或绕过**。
2. **只推荐、只设计自家产品 / 仓库已有货物**：趋势推荐与新品设计均以「产品万能理解表」（要求具备非空仓库 SKU）和本地店铺缓存为准；未匹配到自家仓库货物的竞品即便热度极高也只列在「未匹配自家货物（不推荐）」折叠区，且禁止为非自家货物保存新品设计方案。
3. **AI 效果图严格基于商品现有实物参考图生成、不操作 Canva**：通过本机已登录的 `codex` CLI（`codex exec -i <refImage> -s workspace-write`，`image_generation`）在隔离临时输出目录生图，不读取/复制/打印任何 CLI 凭据与配置、不使用跳过审批参数；除模板图与定制步骤图外其余 5 张严禁出现任何文字并做生图后自动无字核验；另附 1-2 张直接取自店铺现有 Etsy Listing 的真实实拍图（专用 Edge 后台新标签只读读取并立即关闭标签）；本地效果图按版本目录（`v1`、`v2`…）完整保留。

## 模块划分

| 模块 | 职责 |
| --- | --- |
| `lib/etsy-trends.mjs` | Etsy 公开页白名单校验、通过店铺 AdsPower 已打开 `etsy.com` 标签页同源只读采集（Chromium CDP / FlowerBrowser BiDi）、请求限频器、验证码/429 检测、HTML（JSON-LD + 卡片 DOM）解析、按店铺落盘的多日快照读写与损坏备份、多日趋势评分分类（潜力 / 稳定 / 乏力）。 |
| `lib/meishu-ai-image.mjs` | AI 商品套图生成引擎：检测本机 `codex` CLI `image_generation` 通道；按精确 SKU 优先原则提取商品现有实物参考图（店小秘只读 / 本地订单缓存 / 店铺商品页）；后台只读读取店铺现有 Etsy Listing 挑出 1-2 张真实实拍图（过滤字体/图案/步骤/尺寸图）；通过 `codex exec -i <refImage> -s workspace-write` 并发生成 7 类套图（主图、细节特写图、模板图、定制步骤图、规格图、场景图、送礼图），逐件核对产品结构与样式，按具体偏差自动重试。通过的图按版本原子落盘，失败图位显示具体原因。 |
| `lib/meishu-mockup.mjs` | 共用商品证据提取（SKU 解析、本地订单缓存、店小秘后台只读、可信图床拉取、图片编码工具）及历史 Canva 模板辅助逻辑。 |
| `app/main/meishu-themes.json` | 按用户思维导图与「厨具店词表」配置的主题、细分场景、英文关键词（文字模板）、图案元素（背景提示词）、词表 TAG 与节日日期规则。 |
| `app/main/meishu.mjs` | 自家产品表与成本解析、主题配置加载与临近节日建议、按「店铺设计表」字段保存新品方案（支持单行或同主题多行、公式算标价、兼容旧草稿）、写出简洁设计表 Markdown、AI 效果图确认门禁与缩略图读取、注册 `meishu_*` 模型工具与 `shopRoles.panel` IPC。 |
| `app/renderer-orca/src/MeishuPanel.tsx` | 店铺美术右侧面板：竞品趋势与新品设计双页签、公开页快照采集与验证码告警、趋势筛选与未匹配折叠区、按思维导图与店铺设计表新建方案（支持同主题多行与公式实时预览）、AI 效果图两步确认与放大预览弹窗、与左侧美术会话联动。 |
| `app/renderer-orca/src/MeishuCard.tsx` | 趋势卡片与新品设计卡片（紧凑展示店铺设计表各列与价格表，无长段废话，兼容旧草稿与历史 Canva 记录；展示 AI 套图按图类型标注的网格缩略图、店铺实拍图标签、单张失败提示、点击放大与历史版本切换）。 |

## 竞品多日趋势分析

### 采集与安全约束

- `buildPublicEtsyUrl(input)` 将关键词转为 `https://www.etsy.com/search?q=...`，将 `shop:<name>` 转为公开店铺页，仅放行白名单路径，拒绝 `/your/...`、`/cart`、`/checkout`、`/conversations`、非 HTTPS 或非 `etsy.com` 域名。
- `fetchPublicEtsySnapshot` 默认通过本店 AdsPower 环境中已打开的 `etsy.com` 标签页发同源 GET（Chromium 走 `cdpPages`/`cdpEval`，FlowerBrowser 走 `withBidi`），已去除 Node 直连路径（仅测试可显式注入 `fetcher`）。当本店 ADS 环境未打开或没有 `etsy.com` 标签时，直接返回「请先在 AdsPower 打开本店环境」，不会自动启动环境、不开新标签、不导航当前页、不前置窗口。
- `createRateLimiter` 默认强制最小间隔（2500ms）并响应 `AbortSignal`。
- `detectCaptchaPage` 识别 HTTP 429 / DataDome / 人机验证特征并抛出 `ETSY_CAPTCHA`（提示「请在该店铺的 AdsPower 浏览器里完成验证后再试」）；工具与面板捕获后推送 `shop-role-update`（`kind: 'captcha'`）并在界面展示暂停告警。
- 快照按店铺存放在应用数据目录 `meishu/<shopKey>/snapshots.json`，采用临时文件原子替换；若 JSON 损坏会先备份为 `.corrupt-<timestamp>` 再恢复为空状态并给出提示。

### 趋势分类（潜力 / 稳定 / 乏力）

`analyzeTrends(snapshots)` 按商品 `listingId` 聚合跨日快照，计算日期跨度、排名变化（`rankDelta`）、评论增量与日均增速（`reviewDelta` / `reviewsPerDay`）、后半段对比前半段加速度（`velocityRatio`）、加购与近 24 小时销量变化以及 `Bestseller` / `Popular now` 标签得失：

- **潜力（`potential`）**：多日呈上升/加速势头（排名上升、日均新增评论与加购走强、新获热门标签或后段提速）。
- **稳定（`stable`）**：排名与新增评论维持平稳，适合在既有卖点上做细分风格或场景延伸。
- **乏力（`fading`）**：排名明显下滑、后段增速明显失速、加购回落或失去热门标签，建议谨慎跟进，仅作避坑参考。
- 若仅有单日快照，结果标记为 `confidence: 'single-day'` 并提示继续跨日采集复核。

## 自家已有货物严格过滤

`loadOwnCatalog({ shop })` 从产品表读取所有包含有效仓库 SKU 的条目，并结合本地店铺缓存（`findCachedShop`）标记本店在售记录与历史订单量：

- **趋势匹配**：仅当竞品标题/标签命中自家 SKU 编码、完整别名短语或至少 2 个非泛化商品词（自动剔除 `gift`、`custom`、`personalized`、`wood` 等高频通用词）时才进入 `recommendations`；其余归入 `excludedUnowned` 并注明 `仓库/产品表暂无对应已有货物，不予推荐`。
- **方案落盘校验**：`saveDesignPlan` 调用 `resolveOwnProductForDesign` 校验 `warehouseSku` / `productName`，若无法匹配自家已有货物则直接拒绝保存。
- **空目录兜底**：尚未导入产品表且无店铺缓存时，推荐列表保持为空并展示明确提醒，绝不放行外部品类。

## 新品设计方案与「店铺设计表」格式

新品设计方案与用户提供的「店铺设计表」保持一致，支持单行或同一主题下多行（`rows`），字段对应如下：

- **主题**：来自 `app/main/meishu-themes.json` 思维导图（`Housewarming` / `Wedding` / `Birthday` / `General Gift` / `Holiday Gifts` / `Graduation & Career` / `Style`）；节日可按当前日期优先参考临近节日（不强制）。
- **细分场景**：导图细分场景 + 产品组合（如 `「派对聚餐3件套」披萨刀 + 开瓶器 + 冰淇淋勺`）。
- **成本价格（不定制 / 定制）**：取自自家产品表，组合成本按各件相加；无定制成本时留空并标「待补」，绝不编造。
- **70%off 标价（不定制 / 定制）**：按公式 `ceil1(成本 ÷ 0.3)`（保留 1 位小数向上取整，如 `8.69 → 29`、`11.74 → 39.2`、`7.35 → 24.5`、`11.2 → 37.4`）。
- **75%off 标价（不定制 / 定制）**：按公式 `ceil1(成本 ÷ 0.25)`（保留 1 位小数向上取整）。
- **双面雕刻**：可填文本（如 `13.5/45`）或传成本自动按 `成本/70%off标价` 计算。
- **变体设计 / 文字模板 / 背景提示词 / TAG**：文字模板从导图关键词选，背景提示词从导图元素选，TAG 参考关键词与词表并用 ` / ` 分隔。

每个店铺的设计方案同时落盘两处：

1. **结构化索引**：应用数据目录 `meishu/<shopKey>/designs.json`（原子写入，支持按 `draft` 草稿 / `approved` 已采纳 / `archived` 归档筛选与更新，记录 `rows` 与历史版本 `mockups`；兼容旧版草稿，缺失字段留空）。
2. **工作区 Markdown**：写入 `<workspace>/<shopFolder>/新品设计/<YYYY-MM-DD>-<slug>.md`，通过 `workspacePath` 校验路径边界，只输出简洁的店铺设计表 Markdown 表格与（若有）效果图记录，不输出长段解释、依据或打样重点；美术对话回复方案时也只输出该设计表内容加一句结论。

## AI 效果图生成（本机 Codex CLI）

### 7 张 AI 套图 + 1-2 张店铺现有 Listing 实拍图

新品设计方案的「生成效果图」已全面改为按**商品现有实物参考图**驱动本机 `codex` CLI 生图（不再打开或操作 Canva）：

| 序号 | 图类型 | 标识 | 文字规则 | 说明 |
| --- | --- | --- | --- | --- |
| 01 | 主图 | `main` | **严格无文字** | 突出产品本体与卖点，干净浅色或温暖柔和商业棚拍背景 |
| 02 | 细节特写图 | `detail` | **严格无文字** | 微距近景展示材质纹理、工艺细节与边缘质感 |
| 03 | 模板图 | `template` | 允许文字 | 可定制款式/样式展示，带简洁编号与英文可选字体/文字样式 |
| 04 | 定制步骤图 | `steps` | 允许文字 | 清晰的 3 步定制下单流程图（1→2→3 简洁英文步骤指引） |
| 05 | 规格图 | `specs` | **严格无文字** | 纯视觉呈现尺寸比例、重量感或套装件数与参照物对比 |
| 06 | 场景图 | `scene` | **严格无文字** | 真实欧美居家/厨房/日常使用场景自然光生活化构图 |
| 07 | 送礼图 | `gift` | **严格无文字** | 节日/纪念日礼盒包装、丝带卡片氛围呈现（卡片无可读文字） |
| 08–09 | 店铺实拍图 | `real_1` / `real_2` | 原图直出 | 从店铺现有同款/同类 Etsy Listing 直接抽取的 1-2 张真实实拍图（非 AI 生成，自动过滤字体/图案/定制步骤/尺寸说明图） |

### 两步确认与生图流程

1. **只读准备阶段（`prepareDesignMockup`）**：
   - **通道可用性检查**：检测本机 `codex` CLI 是否在 `PATH` 且 `image_generation` 特性已启用；不可用时直接返回 `AI_CHANNEL_UNAVAILABLE` 并明确提示，不静默降级也不操作 Canva。
   - **从该店铺 ADS 环境匹配对应 Etsy Listing（不再用店小秘 SKU 图当参考）**：优先复用该店铺 ADS 浏览器中已打开的 Etsy 标签页（后台只读，不切前台不动鼠标；遇人机验证立即停止），按方案的仓库 SKU / 产品标题 / 产品细分形态（如斧头款 vs 滚轮款）匹配对应 Listing，并从**同一个** Listing 图册中挑选 AI 参考实物图和 1–2 张实拍图，卡片明确标明来源 Listing 号与来源渠道。
   - **未匹配或匹配不唯一时不乱配**：若店铺中没有唯一匹配的 Listing（找不到或存在多个候选），返回 `candidateListings` 候选列表供用户手动选择或直接上传本地参考图，不自动猜配错误商品。
   - **ADS 未打开时的提示与兜底**：若该店铺 ADS 环境未打开，返回明确的 `adsNotice` 提示，并使用专用 Edge 后台读取 Etsy 公开页兜底（标注来源为「专用 Edge 公开页兜底」）。
   - **用户可自定义参考图与实拍图**：确认卡支持对参考实物图和实拍图进行「上传本地图片替换」「从当前 Listing 图册改选」「删除」以及「切换 Listing / 重新匹配」，修改会持久化保存到设计方案的 `mockupRefs` 中（本地上传图片保存到 `<workspace>/<shopFolder>/新品设计/参考图/`），后续整套生图与选中图重绘均使用用户最终确认的参考图。
   - 返回 `stage: 'awaiting_confirmation'`、`mode: 'ai-image'`、`sourceListing`、`listingGalleryPhotos`、`candidateListings`、`adsNotice`、参考图预览、7 张 AI 套图规划（标注允许文字/严格无文字）、0–2 张实拍图预览、示例定制文案、保存目录与 `confirmationToken`。
2. **显式确认后并发生成（`generateDesignMockup`）**：
   - 服务端强制校验 `confirm === true`，否则抛出 `CONFIRMATION_REQUIRED`，绝不触发子进程生图。
   - **安全子进程调用**：通过 `codex exec -i <refImage> -s workspace-write` 在隔离临时输出目录非交互调用本机已有登录态生图，绝不读取/复制/打印任何 CLI 凭据与配置文件，绝不使用 `--dangerously-bypass` / `--yolo` 等跳过审批参数。
   - **按实物图锁定结构与样式**：视觉模型先读选定参考图，记录零件及数量、连接顺序、相对位置和比例、形状、材质颜色与刻字位置，并写入生图约束。同一 Listing 的已选实拍可补足局部视角，以主参考图为准。保留实物结构与样式，按方案改变布景、光线、构图或参考图支持的角度。
   - **逐图核对与重试**：生成后将候选图与实物参考图逐项比对，规格图中的两个视图和画面内每件产品分别核对。偏差或无法确认时，带具体原因自动重试，最多两次。仍未通过的候选图不保存为成品，方案卡显示失败图位和偏差。无字图同时沿用无字检查，重试次数最多一次并计入该图的重试预算，残留文字沿用 `textWarning`。
   - **单张失败明确上报**：7 张 AI 图并发受限执行，单张超时或失败不阻断其余成功项与店铺实拍图保存；失败项保留在 `failedItems`（并在 `items` 中标记 `status: 'failed'` 及原因），返回 `partialFailure: true` 并在方案卡明显展示。
   - **版本化落盘**：原子保存到 `<workspace>/<shopFolder>/新品设计/<方案文档前缀>-效果图-v<N>/` 目录（按 `01-主图.jpg` ~ `07-送礼图.jpg`、`08-实拍图1.jpg`、`09-实拍图2.jpg` 命名）；重新生成递增版本号（`v2`、`v3`…），完整保留所有历史版本并同步更新方案 Markdown 中的 `## 效果图记录`。
3. **面板卡片展示**：
   - 确认清单展示参考图缩略图（可点击放大）、7 张 AI 套图规划标签（`含字` / `无字`）、1-2 张店铺实拍图预览（或缺失提醒），以及仅用于模板图/步骤图的示例定制文案输入框。
   - 生成完成后按网格展示每张图的缩略图与图类型标签（主图 / 细节特写图 / 模板图 / 定制步骤图 / 规格图 / 场景图 / 送礼图 / 店铺实拍）、`含文字` / `无文字` / `店铺实拍` 脚注、失败槽位告警卡片、点击 `ImageDialog` 放大查看，以及历史版本切换；历史 Canva 效果图记录保持只读兼容展示。
4. **按意见局部重绘选中 AI 图（`regenerateDesignAiMockupSlots` / `regenerateMockupSlots`）**：
   - 效果图网格中每张 AI 图支持点击多选（选中有高亮边框与「已选」标记，仍可点击右下角「放大」查看原图）；店铺实拍图非 AI 生成，不提供选择重绘选项。
   - 选中至少 1 张 AI 图后出现共用修改意见输入框与「按意见重新生成所选图」按钮；原「重新生成效果图」整套重生成入口保持不变。
   - 后端只重绘选中的图位，使用实物参考图规定产品外观，以旧稿作为构图参考。每张候选图遵循整套图的结构与样式核对、纠偏重试和无字规则。
   - 卡片显示所选图位的生成、核对和重试进度。通过核对的图保存到递增的新版本，未选中的图和实拍继续使用旧版文件。未通过结构核对的图位会显示原因，可再次选中并填写重绘意见。历史版本可回看，所有选中图均失败时不生成空版本。
   - **后台运行与切换对话不打断**：整套生成与选中图局部重绘均由主进程任务表（`mockupJobs`，按 `店铺 + 方案 ID` 互斥）独立在后台运行，与当前展示的对话和右侧面板组件生命周期解耦；切换到发货员（出货智能体）等其他对话时不会取消生成且互不阻塞。切回美术对话时通过 `overview.mockupJobs` / `mockupJobs` 立即恢复正在生成的槽位与最新进度（并在完成后直接展示新版本）；同一方案卡在生成进行中禁止重复发起或删除（返回 `MOCKUP_JOB_IN_PROGRESS`）。
5. **附件和工作区图生图**：美术会话使用用户指定的附件或店铺工作区图片作为参考，沿用预先提取可见结构、逐件核对和最多两次纠偏的规则。通过核对的图片保存到店铺工作区，失败原因显示在聊天。纯文字生图直接按文字要求生成。

## 模型工具与面板 IPC

### 模型工具（`app/main/meishu.mjs`）

- `meishu_list_themes`：读取 `meishu-themes.json` 思维导图主题、细分场景、关键词（文字模板）、元素（背景提示词）、词表 TAG 及按当前日期排序的临近节日建议。
- `meishu_list_own_catalog`：读取自家产品表（含解析出的成本）与本店在售货物目录。
- `meishu_capture_trend_snapshot`：采集 Etsy 公开页当日快照或录入已观察竞品条目，遇验证码立即停止并返回 `captcha: true`。
- `meishu_analyze_trends`：基于已累积快照输出多日趋势与自家货物匹配结果（支持按关键词与趋势类别筛选）。
- `meishu_save_design_plan`：基于自家已有货物按「店铺设计表」格式保存新品设计方案（支持单行或同主题多行，按公式算标价，返回 `tableMarkdown`），写出工作区 Markdown，并将角色未读数置为 1 通知面板刷新。
- `meishu_list_designs`：列出本店铺已保存的新品设计方案（含设计表行、Markdown 表格、已生成效果图数量与最新版本号）。
- `meishu_update_design_status`：更新方案状态（`draft` / `approved` / `archived`）与备注。
- `meishu_prepare_mockup`：【只读】检查本机 Codex CLI AI 生图通道、提取商品现有实物参考图与 1-2 张店铺现有 Listing 实拍图、列出 7 张 AI 套图计划（含 5 张无文字与 2 张可含文字说明）供用户确认，绝不调用生图也绝不操作 Canva。
- `meishu_generate_mockup`：【需确认】在 `confirm: true` 后调用本机 Codex CLI 按参考图生成 7 张 AI 套图（对 5 张无文字槽位自动核验）并附 1-2 张店铺实拍图，按版本保存到 `<workspace>/<shopFolder>/新品设计/`，同时推送聊天截图与面板刷新。
- `meishu_confirm_sku_match`：（历史兼容）持久化记住 `SKU → Canva 设计` 对应关系。

### 面板 IPC（`shopRoles.panel(sessionId, action, payload)`）

- `overview`：返回店铺信息、自家目录、多日趋势分析、已保存设计列表（自动挂载最新效果图缩略图）及后台生图任务快照 `mockupJobs`，并清零当前美术会话的 `roleUnread`。
- `mockupJobs`：只读查询本店铺各设计方案当前的后台效果图生成任务状态与槽位进度。
- `capture`：触发当日公开页采集并返回最新概览或验证码停止提醒。
- `analyze`：按筛选条件重新计算趋势。
- `saveDesign` / `updateDesignStatus` / `deleteDesign`：新增、流转状态与删除设计方案（正在后台生图的方案禁止删除）。
- `prepareMockup`：只读检查 AI 生图通道、从 ADS 店铺 Etsy Listing 匹配参考图与实拍图，返回 7+2 套图确认清单及候选 Listing / 图册信息（若该方案已有运行中生图任务则返回 `MOCKUP_JOB_IN_PROGRESS`）。
- `updateMockupRefs`：更新并随方案保存用户选定的参考实物图、实拍图与来源 Listing（支持 `selectListing` / `autoMatch` / `uploadReference` / `setReferenceFromGallery` / `deleteReference` / `uploadRealPhoto` / `setRealPhotoFromGallery` / `deleteRealPhoto`），并立即返回刷新后的确认清单。
- `generateMockup`：在 `confirm: true` 后启动整套 AI 生图任务（支持 `background: true` 立即返回 `job` 并在主进程后台运行，默认等待完成并返回最新 `overview`；同方案进行中拒绝重复发起）。
- `regenerateMockupSlots`：对最新 AI 效果图中选中的 1 张或多张 AI 图按共用修改意见局部重绘（`confirm: true`，支持 `background: true` 在主进程后台运行，推 `mockup-slot-progress` / `mockup-saved` / `mockup-job-failed` 事件，未选图原样沿用、失败图保留旧图、同方案进行中拒绝重复发起）。
- `readMockupImage`：按工作区相对路径安全读取已保存的历史效果图原图（校验 `workspacePath` 边界）。
- `confirmSkuMatch` / `forgetSkuMatch`：（历史兼容）管理 SKU→Canva 映射记忆。

## 验证

```bash
node --test lib/etsy-trends.test.mjs lib/meishu-ai-image.test.mjs lib/meishu-mockup.test.mjs app/main/meishu.test.mjs app/main/shop-roles.test.mjs
npm --prefix app run build:ui
```
