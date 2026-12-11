# 调研：Orca 的「dot 管家」能否抽出来做多店铺管理

2026-12-09 的设计调研。下文保留当时的方案和估算，当前桌面功能及接口见[界面功能表](../app/renderer-orca/PARITY.md)。

## 结论（先看这个）

**可以借鉴思路，不建议整段搬代码。** Orca 源码里没有叫「dot 管家」的模块。和这个叫法对得上的是它的**编排层**：一个协调器（coordinator，管家）管一批任务，每个任务派给一个独立 worker（子对话），worker 之间用独立工作区隔开，靠邮箱回传结果。

这套代码绑在 Orca 自己的运行时上（Electron 主进程、SQLite、终端、worktree、ACP 会话），大约几十个目录，抽出来单独跑不起来。订单助手要的「管家 + 每店一个子对话」用现有会话模型就能做，工作量大约 3–5 人日，许可证（MIT）允许这么用。

## 1. 「dot 管家」是什么

源码和文档里搜不到 `dot manager`、`DotManager`、`管家` 这些名字（仓库 [stablyai/orca](https://github.com/stablyai/orca)，本机安装包 `C:\Users\<user>\AppData\Local\Programs\orca` 1.4.297 的资源目录同样没有）。名字能对上的有两处，职责完全不同：

| 候选 | 位置 | 实际职责 | 和多店铺的关系 |
|---|---|---|---|
| 编排协调器 | `src/main/runtime/orchestration/` | 一个 Run 里一个协调器，拆任务、派 worker、收结果、处理提问和升级 | **这就是「管家」**。worker = 子对话，worktree = 隔离边界 |
| 状态圆点 | `src/renderer/src/components/AgentStateDot.tsx`（移动端 `mobile/src/agents/presentation/AgentStateDot.tsx`） | 侧边栏上一个小圆点，显示 working / blocked / waiting 等状态 | 只是图标，没有管理逻辑 |

编排层的对象（据 [CLI 文档](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/cli/orchestration.mdx) 与 [技能说明](https://github.com/stablyai/orca/blob/15830ffd7e7af5cf1a592e1b55b3483f136bffc4/skill-guides/orchestration.md)）：

- **Run**：一次编排的命名空间，带协调器的收件箱。本身不调度。
- **Task**：一件事，有说明、依赖和状态（pending / ready / dispatched / completed / failed / blocked）。
- **Dispatch**：一次任务尝试，挂在一个终端上，是 `worker_done` 的归属。
- **Worker**：一次尝试上的受监督 agent。必须回报恰好一次，提问走协调器，可以再派帮手（默认深度 4）。停掉父 worker 会连带停掉帮手。
- **决策门（decision gate）**：协调器名下的一个问题，不回答任务就卡住。

worker 的隔离靠启动时选工作区：`--worktree current`（共用）、`new-child`（嵌在当前工作区下）、`new-top-level`（独立，可换机器）。Orca 用 git worktree 保证各 agent 不互相覆盖文件。

这套功能在 Orca 里是实验性的：文档写明要先在 Settings → Experimental 打开，且「实验性编排面板及其开关暂时不可用」，CLI 仍可用。本机 `orca status --json` 显示 app 与 runtime 均为 `not_running`，本次没有在本机跑过编排命令。

## 2. 源码在哪

仓库根：[github.com/stablyai/orca](https://github.com/stablyai/orca)。编排实现集中在 `src/main/runtime/orchestration/`（2026-12-09 读取的 main 分支目录清单）：

| 子目录 | 作用 |
|---|---|
| `coordinator/` | 协调器本体：`coordinator.ts`、`coordinator-dag-convergence.ts`（任务图是否收口）、`coordinator-runtime-contract.ts`，外加 `decision-gates/`、`dispatch/`、`escalation/` |
| `workers/` | worker 生命周期：`approvals/`、`archives/`、`identity/`、`launch/`、`lifecycle/`、`reports/`、`restart-resume/`、`transcripts/`、`turn-stops/` |
| `mailbox/` | 邮箱：投递、格式化、通知、提问、路由、发件人、结构化邮件 |
| `db/` | SQLite 持久化。子目录含 `runs/`、`tasks/`、`messages/`、`decision-gates/`、`worker-dispatch/`、`worker-presence/`、`schema/` 等 20 多个；根上还有 `orchestration-db.ts`、`lifecycle-transition.ts`、`dispatch-depth.ts` |
| `crew/`、`dock/`、`federation/`、`turn-delivery/`、`terminal-authority/`、`addressing/` | 编组、停靠、跨机、回合投递、终端归属、寻址 |

入口不在这个目录里。`orca orchestration worker-start` 的 RPC 处理在 `src/main/runtime/rpc/methods/orchestration/worker/workers.ts`。

说明文档：

- `skill-guides/orchestration.md`（给 agent 的操作规程）
- `docs/site/content/docs/cli/orchestration.mdx`（命令参考）

## 3. 许可证：允许复用

[LICENSE](https://github.com/stablyai/orca/blob/main/LICENSE) 是 **MIT**，版权人 **Lovecast Inc. (2026)**。允许使用、复制、修改、合并、发布、分发、再许可和销售，唯一条件是保留版权声明和许可声明。无附加条款。

订单助手已经在 `app/third_party_notices.md` 里登记过这份 MIT 全文（当时引用的是 CLI 启动参数：`tui-agent-config`、`acp-launch-registry`、`acp-structured-handshake`、`acp-permission-requests` 等）。如果这次要复制编排层的代码或照它的结构设计，同一份声明继续有效，不需要新的授权。

注意边界：MIT 覆盖的是源代码。Orca 的商标、图标、安装包里捆绑的第三方（Claude Agent SDK、ripgrep 等）不在这份许可里，不要连带搬走。

## 4. 为什么不能整段搬

1. **依赖面太宽。** 协调器通过 RPC 调 Orca 主进程去建 worktree、开终端、拉起 CLI agent。这些在 `src/main/runtime/rpc/`、worktree 管理和 ACP 启动链路里，不在 `orchestration/` 目录内。
2. **持久化是它自己的库。** `db/` 有一套 schema、迁移、触发器和权限模型，按 Orca 的 runtimeId 隔离。订单助手的会话是 `userData/sessions/<uuid>.json` 一个文件一份（`app/main/store.mjs`），两套对不上。
3. **隔离单位不同。** Orca 的隔离是 git worktree，因为多个 coding agent 会改同一个仓库。订单助手的隔离单位是**店铺**：店小秘查询按 `shopId` 过滤（`lib/dxm-shop.mjs` 的 `readShopPage` 会拒绝返回其他店铺的订单），浏览器、Canva 稿、权限都是全应用共享的。给每家店建一个 git worktree 没有意义。
4. **语言和构建链不同。** Orca 是 TypeScript，走它自己的构建。订单助手是无构建的 `.mjs`，直接搬 `.ts` 编译不过来。

所以「提取」应该理解为**提取设计**，不是提取文件。

## 5. 接入方案：管家 + 每店一个子对话

### 对应关系

| Orca | 订单助手 |
|---|---|
| Run | 一次「多店任务」（例如：把这三家店的待审核都过一遍） |
| Coordinator | 一个管家会话，`role: 'manager'` |
| Task | 管家拆出的一店一步（审核 / 出图 / 对账） |
| Worker | 该店的子会话，`parentId` 指向管家，`shop` 固定为这家店 |
| worktree 隔离 | 会话上的 `shop` 字段 + 工具调用时强制带这个店铺，而不是隔离文件系统 |
| mailbox / `worker_done` | 子会话跑完后写一条回执到管家会话的 history |
| decision gate | 现有的权限卡片和样品确认（`permissionBroker`、`orderAction`），原样复用 |

### 要改的文件

| 文件 | 改动 | 规模 |
|---|---|---|
| `app/main/store.mjs` | 会话增加可选字段 `role`（`'chat'` 默认 / `'manager'`）、`shop`（`{ id, name }` 或 null）、`parentId`。旧会话没有这些字段，读取时按默认值补，不迁移文件 | 小 |
| `app/main/index.mjs` | `createSession` 接受 `role`/`shop`/`parentId`；新增 `runShopTask({ managerId, shop, text })`：找到或建该店子会话、发送、等待结束、把回执写进管家 history。`listSessions` 额外返回这三个字段 | 中 |
| `app/main/agent/index.mjs` | 管家轮次用单独的系统提示：只负责拆任务和汇总，不直接调订单工具；子会话提示里写明「你只处理店铺 X，工具调用不得换店铺」 | 中 |
| `lib/dxm-shop.mjs` | 不改查询逻辑。调用方把子会话的 `shop.name` 传进来即可，现有的跨店拒绝（`返回了所选店铺以外的订单`）正好是隔离保障 | 无 |
| `app/preload.cjs` | 暴露 `runShopTask` 和新的 `createSession` 参数 | 小 |
| 桌面会话列表与管家对话组件 | 会话列表按 `parentId` 缩进显示子会话；管家会话里渲染每店回执。做不做 UI 可以分期 | 中 |

`app/tools/order-batch.mjs` 先不动。批量处理现在是「一个会话里的一个批次」，和「每店一个子会话」是两条路，等管家跑通再决定要不要让批量走子会话。

### 复用什么、新写什么

复用（都不改行为）：

- `runTurn`（`app/main/agent/index.mjs`）和 `send`（`app/main/index.mjs`）作为子会话的执行器。每个子会话一个 `AbortController`，`running` Map 已经按会话 id 分开，天然并行。
- `permissionBroker`：子会话的写操作确认照旧弹卡，卡片带 `sessionId`，用户能看出是哪家店。
- `openStore` 的原子写（临时文件 + rename）和 `chooseModel`。
- 店小秘侧的店铺校验（`lib/dxm-shop.mjs` 第 49 行附近对 `shopId` 的比对）。

新写（约 200–300 行，无第三方依赖）：

1. **管家提示词**：输入是用户的一句话加店铺清单，输出是「每店要做的步骤」列表。步骤只允许现有动作（审核、申请运单号、对账、查询状态）。
2. **派发与回执**：`runShopTask` 顺序或限流并行（建议同时最多 2 家店，因为店小秘走同一个 Edge 标签页，`lib/dxm.mjs` 的页面读取是串行的，并行太多会互相等）。子会话结束时把 `{ shop, ok, summary, error }` 追加到管家 history。
3. **店铺绑定**：子会话创建时写入 `shop`，此后 `runTurn` 拒绝该会话里不带这个店铺的订单工具调用。这是唯一需要新增的校验。

明确不搬的：`orchestration/db` 全部、`mailbox` 全部、worktree 创建、跨机 federation、终端归属。这些解决的是 coding agent 的问题，不是订单问题。

### 工作量

| 阶段 | 内容 | 估计 |
|---|---|---|
| 1 | store 字段 + `createSession`/`listSessions` 透出 + 子会话店铺校验 | 1 日 |
| 2 | `runShopTask` + 管家提示词 + 回执写回，先用脚本验证两家店各跑一个查询 | 1–2 日 |
| 3 | 前端树形会话列表与回执展示 | 1–2 日 |

合计约 **3–5 人日**。阶段 1、2 可以和前端任务并行。

### 风险

1. **店小秘是单标签页串行的。** 子会话并行不会更快，只是上下文分开。限流要做在派发层，不在工具层。
2. **共享资源没有按店隔离。** Canva 稿缓存（`userData/canva-matches`）、工作区目录、权限规则都是全局的。一家店的「允许写入」会作用于其他店。如果要按店分开，是额外的工作，不在这次范围内。
3. **确认卡会交错。** 两家店同时出图时，样品确认卡按 `sessionId` 区分，但界面上会挤在一起。阶段 3 之前建议一次只派一家店的写操作。
4. **管家自己调工具。** 提示词禁止不等于做不到。店铺校验必须在 `runTurn` 里强制，不能只靠提示词。
5. **Orca 编排仍是实验功能。** 如果以后想改为「订单助手把每店任务交给 Orca worker」，接口可能变。本次方案不依赖 Orca 运行时，本机 Orca 是否启动都不影响。
6. **旧会话兼容。** `role`/`shop`/`parentId` 必须可选。`store.mjs` 现在会把含未知字段的 `settings.json` 回写，但会话文件是原样保存的，新增字段不会被丢弃；读取路径不要假设这三个字段一定存在。

## 6. 建议

按第 5 节阶段 1、2 做，不复制 Orca 代码。Orca 这边只保留两点设计：管家不干活只派活、子对话的结果回到管家而不是直接堆给用户。等阶段 2 用两家店验证通过，再决定做不做前端。

## 7. 工作树设计

每家店在左栏占一行，相当于 Orca 的一条 worktree；点这一行，右侧主区切到这家店的子对话，并打开店铺订单面板。磁盘上不要建 git worktree。工作区只是 `settings.workspaceDir` 下的一个子文件夹。

### 7.1 Orca 侧栏在哪，绑了什么

2026-12-09 读的是 [stablyai/orca](https://github.com/stablyai/orca)。`main` 上的侧栏壳是 [`src/renderer/src/components/sidebar/index.tsx`](https://github.com/stablyai/orca/blob/main/src/renderer/src/components/sidebar/index.tsx)（418 行）：

| 行 | 符号 | 作用 |
|---|---|---|
| 18 | `import WorktreeList from './worktree-list/listing/WorktreeList'` | 当前 main 的列表不在旧路径 `sidebar/WorktreeList.tsx` |
| 65–66 | `MIN_WIDTH = 220`，`MAX_WIDTH = 500` | 只是侧栏拖拽宽度 |
| 92 | `function Sidebar` | 壳。不管分组、不管 git |
| 109 | `sidebarBody` 默认 `'workspaces'` | 和 `'agents'` 是两套主体，不是同一份列表 |
| 284–288 | `<WorktreeList onWorktreeCardClick={closeWorkspaceBoard}>` | 点卡片在这个文件里只关掉看板，不创建、不删除 worktree |

分组、可见性、状态点不在这个壳里。下面几个文件用读到的提交钉住，行号对得上那一版：

| 文件（提交） | 行 | 是什么 |
|---|---|---|
| [`worktree-list-groups.ts`](https://github.com/stablyai/orca/blob/fd813e7639e444dfecde8b9f25a112d8905dc04b/src/renderer/src/components/sidebar/worktree-list-groups.ts) `fd813e76` | 15 `WorktreeGroupBy = 'none' \| 'repo' \| 'pr-status'`；17 标题行；27 条目行；69 `PINNED_GROUP_KEY`；142 `buildRows`；281 `getGroupKeyForWorktree` | 纯计算。`buildRows` 把缓存摊成虚拟列表的行，不改 git |
| [`visible-worktrees.ts`](https://github.com/stablyai/orca/blob/7489b9ddff5b08dbd02aab222f46765c7f76153a/src/renderer/src/components/sidebar/visible-worktrees.ts) `7489b9dd` | 15 `isDefaultBranchWorkspace`；75 `computeVisibleWorktreeIds`；150 / 163 读写可见 id | 纯过滤：归档、默认分支、仓库、「仅活跃」。藏一行不等于删检出 |
| [`worktree-card-status.ts`](https://github.com/stablyai/orca/blob/edf5cf9a8542a5884f8e071eb913e6e325606e57/src/renderer/src/components/sidebar/worktree-card-status.ts) `edf5cf9a` | 17 `deriveWorktreeCardStatus`。返回：31 `inactive`，108 `permission`，111 `working`，118 `done`，120 `active` | 优先级是 permission > working > done > active。输入是终端页（`ptyId`）、浏览器页、agent 状态、窗格标题 |
| [`AgentStateDot.tsx`](https://github.com/stablyai/orca/blob/a9ddcae84b8ec4a903f4aca5514130a4ed44e1ab/src/renderer/src/components/AgentStateDot.tsx) `a9ddcae8` | 21 `AgentDotState`；24 `agentStateLabel`；26–46 的状态名；93 组件。颜色：139 `text-agent-working`（monitoring），149 `bg-unread`，159 `text-emerald-500`（done），169 `text-amber-500`（unverifiable / unconfirmed），178 问号（permission / waiting），192 `bg-red-500`（blocked / failed），195 `bg-muted-foreground`（interrupted），196 `bg-neutral-500/40`（idle） | **当前 main 的这个路径是 404**，组件已挪走。只作状态词汇表，不要按这个文件抄 |

一条 worktree 在界面上绑四类东西（[`worktree-activity-state.ts`](https://github.com/stablyai/orca/blob/25e874fe9a30951d00bca5c8783fde18691226fc/src/renderer/src/lib/workspace/activity/worktree-activity-state.ts) 的 `hasActiveWorkspaceActivity`，外加卡片状态的入参）：有 PTY 的终端、该 worktree 的浏览器页、还活着的 agent 状态、结构化聊天。文档 [worktrees.mdx](https://github.com/stablyai/orca/blob/main/docs/site/content/docs/model/worktrees.mdx) 写的 Work 阶段把 agent 终端、编辑器、浏览器、终端窗格都限定在这条 worktree 上。切换时主区跟着换这四块，侧栏列表本身不动。父子嵌套同一篇文档写明「只在侧栏，不改 Git 历史或分支」。显示名可以和分支名不同。

右键菜单在 `src/renderer/src/components/sidebar/workspace-actions/context-menu/WorktreeContextMenuView.tsx`（归档 / 睡眠 / 删除）。菜单是界面；删除会走到 git：后台 `git worktree add` 创建，删除同时去掉目录和分支。那一层的编译产物在本机 `C:\Users\<user>\AppData\Local\Programs\orca\resources\app.asar.unpacked\out\cli\workspaces\worktree.js` 和同目录的 `worktree-create-*.js`、`worktree-removal-*.js`，不是 React 源码。

### 7.2 纯界面，还是 git worktree

| | 纯界面（照这个做） | git worktree（不要做） |
|---|---|---|
| 一行代表什么 | 侧栏里的一个工作区：名字、状态点、未读、挂着的对话 | 一次 `git worktree add`，自带分支和磁盘检出 |
| 状态 | `deriveWorktreeCardStatus` / `AgentStateDot` 只读终端、浏览器、agent，画出圆点 | 无 |
| 切换 | 主区改显示哪一套终端 / 浏览器 / 对话。`onWorktreeCardClick` 本身不碰仓库 | 无 |
| 新建 | 对话框、进度行 | 对话框关掉之后的 `git fetch` + `git worktree add` |
| 归档、睡眠、过滤 | 行还在或被藏起，数据还在 | 无 |
| 删除 | 确认框是界面 | 删目录、删分支、删不掉就进 Preserved branches |
| 父子 | 侧栏缩进 | 不改 Git 历史 |

folder workspace（一个父文件夹套多个 git 仓库）订单助手没有对应物，不做。

### 7.3 订单助手：一店一行

调研时的布局是左侧会话列表、中间对话、右侧工作区和店铺订单面板。

左栏改成下面这样，不再按会话分组：

1. **最上面一行是管家总对话。** 就是第 5 节的 `role: 'manager'` 会话。没有这个字段时，仍用现在的「新建对话」顶出来的那条，不要假造管家。
2. **下面一店一行**，数据来自 `app/shops/` 的本地缓存（`docs/shop-cache.md`：`shopName`、`folder`、`envId`），不是来自 git，也不是每次重画都去拉店小秘。
3. 每行四样：店铺名（`shopName`）、ADS 环境（`envId`，放次行）、状态圆点、待处理数。
4. **点某一行**：中间对话切到这家店的子会话（第 5 节：`parentId` 指向管家，`shop.name` 为这家店）；同时去掉 `#orders-panel` 的 `hidden`，标题写成这家店。工作区路径改成这家店的文件夹，面板开不开仍由现在的「工作区」按钮决定。子对话在中间，订单在右侧已有面板里，不要把对话搬进订单面板。
5. **没有子会话时**才 `createSession({ role: 'chat', parentId, shop })`。`shop` 记 `{ name: shopName, envId }`。店小秘的数字 `shopId` 不要在导入时编造，等真正查单时再由 `lib/dxm-shop.mjs` 用店名解析。
6. 旧的、没有 `shop` 的会话收进管家下面的「其他对话」，默认折叠。不插进店铺行。

状态圆点只看这一行，优先级和 Orca 的 permission > working 一样，用现成的类，不新增色：

| 状态 | 条件（高的先算） | 现成类 | 颜色 |
|---|---|---|---|
| 出错 | 最近一次导入/刷新失败，且没有可显示的缓存 | `.status-dot.bad` | `--bad`（亮 `#b91c1c` / 暗 `#f87171`） |
| 等你确认 | 该店子会话 `pendingPermissions > 0` | `.pending-perm-dot` | `--warn`（亮 `#b45309` / 暗 `#fbbf24`），已有 1.5s 脉冲 |
| 运行中 | 子会话 `busy`，或这一行正在刷新 | 现有 `.spinner.sm` | 不另设颜色 |
| 空闲 | 其余 | `.status-dot` | `--mute`（亮 `#667085` / 暗 `#8e97a8`） |

待处理数 = 该店子会话里还没确认的写操作张数，用现有 `.count-pill`，为 0 不画。缓存里的订单总数不要叫待处理：`docs/shop-cache.md` 写明缓存没有店小秘状态。订单数若要给人看，放次行小字「缓存 N 单」。

**新建店铺**不是「新建对话」。左栏店铺列表底部加一条：环境下拉（来自 `detect()`，只读）和按钮「检测并导入」。选中一个 `envId` 后调用 `importOrRefresh({ envId })`。没有打开 Etsy 订单页的环境保持不可选，把 `detect()` 返回的 `error` 写在行下。同一店铺多个环境时缓存键仍是 `etsy:店名`，不要出两行（`docs/shop-cache.md` 已去重）。

**刷新**在店铺行悬停时出现，用现有 `.icon-btn.sm`，调用 `importOrRefresh({ envId })`。失败不写盘、沿用旧缓存，这句话用返回的 `warning` 原文，圆点走「出错」只在完全没有缓存时；有旧缓存则保留空闲或运行中，旁边用 `.status-hint` 显示提醒。刷新不得把 AdsPower 窗口带到前台（`app/shops/` 已是这个约定）。和店小秘、其他浏览器工具共用环境时，走 `app/tools/orders-tools.mjs` 的 `serial()`，这是 `docs/shop-cache.md` 接入清单第 3 条。

**工作区文件夹**：显示用 `shopName`，路径用 `path.join(settings.workspaceDir, folder)`。`folder` 来自 `shopFolderName()`（`app/shops/cache.mjs` 第 24 行）。合法店名两者相同，所以用户看到的就是 `订单助手工作区\<店铺名>\`（根目录以设置为准，不要写死用户目录）。含 `\ / : * ?` 的店名必须用 `folder`，不能用原始店名拼路径。目录由主进程在导入成功后创建，渲染进程不碰磁盘。

`app/shops/` 现在还没进 Electron。接入形状以 `docs/shop-cache.md` 第 211–223 行为准，不要在渲染进程里直接 import：

- `app/main/index.mjs`：`shopDetect`、`shopImportOrRefresh({ envId })`、`shopCacheList`，缓存目录用 `path.join(app.getPath('userData'), 'shop-cache')`，不要用模块默认的 `%LOCALAPPDATA%\order-workbench\shops`。
- `app/preload.cjs`：挂到 `window.agentApi`。
- 渲染进程只调这三个方法。

和右栏的关系：`#orders-panel` 已有「刷新店铺全部订单」（`#btn-orders-refresh`），那是店小秘订单，不是 ADS 缓存刷新。两个按钮都留着，文案不要都叫「刷新」：店铺行上写「刷新店铺」，订单面板保持现在的「刷新店铺全部订单」。

### 7.4 线框

左栏仍是 276px。中间和右侧沿用现在的对话区、`#orders-panel`。

```text
┌ 左栏 276px ─────────┐  ┌ 中间：对话 ──────────────┐  ┌ 右侧：店铺订单 ──┐
│ 订单助手            │  │ 北窗手作 · 子对话         │  │ 北窗手作    12  │
│                     │  │ （parentId = 管家）       │  │ 店小秘订单列表  │
│ 管家 · 总对话    ●  │  │                           │  │                 │
│                     │  │  ……消息……                 │  │ [刷新店铺全部   │
│ 北窗手作 Etsy  2 ● │  │                           │  │  订单]          │
│  env k1a2f3c       │  │                           │  └─────────────────┘
│ 南窗手作 Etsy      │  │                           │
│  env k9b0         │  │  工作区路径（面板可关）：   │
│                     │  │  订单助手工作区\北窗手作\   │
│ [环境 ▾]            │  └───────────────────────────┘
│ [检测并导入]        │
│ 环境状态 …          │
└─────────────────────┘
```

点「管家 · 总对话」：中间回到管家会话，订单面板收回 `hidden`。点一家店：中间切子对话，订单面板打开并改标题。悬停店铺行才出现「刷新店铺」。

### 7.5 界面细节（照现有类做，不移植 React）

Orca 是 React（虚拟列表、`DndContext`、右键菜单组件）。订单助手没有构建步骤，侧栏用 `app.js` 里现成的 `el()` 画，和今天的 `.session-item` 一样。不复制 `.tsx`，所以上面这些文件一行都不要搬。

- 左栏宽度不动：`.sidebar` 用 `var(--sidebar-w)`，不做 220–500 的拖拽条。
- 管家行和店铺行都用 `.session-item` 的尺寸：内边距 `8px 10px`，圆角 `--radius-sm`（6px），间距 8px。悬停 `background: var(--surface-hover)`（`.session-item:hover`，`styles.css` 291 行）。选中用 `.session-item.active`（295 行）：`--surface` 底、`--line-strong` 边、`--shadow-sm`。
- 店名 13px / 字重 500，跟 `.session-item-title` 一样，超长省略。次行 11px `--mute`：`envId` 用 `--font-mono`，后面可跟「缓存 N 单」。
- 管家行右侧一枚 10px 标签「管家」，尺寸对齐 `.session-perm-tag`（369 行），但颜色用 `--accent` / `--accent-soft`，不要用警告黄。待确认优先：有 `.pending-perm-dot` 时不再叠第二枚标签。
- 待处理药丸复用 `.count-pill`（259 行）。未读继续用 `.unread-dot`（7px，`--accent`，341 行），不要改成 Orca 的加粗。
- 「检测并导入」用 `.btn-new-session` 的尺寸改文案会和「新建对话」抢位置。放在店铺列表和 `.sidebar-footer` 之间，按钮用 `.btn-mini`（523 行），下拉用现有输入框的边框色 `--line-strong`。`aria-label` 写「检测 AdsPower 环境并导入所选店铺」。
- 「刷新店铺」用 `.icon-btn.sm`，默认 `opacity: 0`，悬停或选中时为 1，规则抄 `.session-actions`（380–393 行）。
- 出错提醒用 `.status-hint`（505 行），不要做 toast 代替那句「已保留某日缓存」。
- 空缓存且 `detect()` 失败：列表区一句「在 AdsPower 打开店铺环境并进入 Etsy → Orders」，文案与 `docs/shop-cache.md` 首次使用说明一致。不要画出空店铺行。
- 界面上不写 worktree、检出、Orca。不做右键菜单、拖拽排序、虚拟滚动、睡眠/归档、级联删除。

当前实现位于 `app/renderer-orca/src`。`App.tsx` 显示管家和店铺列表，`useWorkbench.ts` 管理会话和店铺数据，`Orders.tsx` 显示选中店铺的订单。

### 7.6 署名

设计参考 Orca，许可证 **MIT**，版权人 **Lovecast Inc. (2026)**。`app/third_party_notices.md` 已有全文，不要再贴一遍，也不要复制 `.tsx`、Tailwind 类名（`bg-red-500`、`bg-worktree-sidebar`）或图标。实现时若注释里点出来源，写仓库路径和「MIT, Lovecast Inc. 2026」，并指向这份 notice。本机 `app.asar` 只作对照。

### 7.7 工作量（分期）

这是第 5 节阶段 3 的界面，外加 `docs/shop-cache.md` 里还没做的 Electron 接入。不是在原来的 3–5 人日之外再平行做一套树形会话列表；左栏以一店一行为准，不再做「一家店下面挂很多会话行」。

| 期 | 内容 | 依赖 | 估计 |
|---|---|---|---|
| 1 | 主进程三个 IPC + preload。渲染进程先能列出缓存店铺 | `app/shops/` 已有，不改它的写盘规则 | 0.5–1 日 |
| 2 | 左栏管家行 + 店铺行、四个状态、待处理药丸、点行切子会话并打开 `#orders-panel` | 第 5 节阶段 1 的 `role` / `shop` / `parentId`。字段还没有时，行仍按缓存画，点行只开订单面板，不建子会话 | 1–1.5 日 |
| 3 | 「检测并导入」、行上「刷新店铺」、失败提醒、导入成功后创建 `workspaceDir/folder` | 期 1。与店小秘共用 ADS 时走 `serial()` | 0.5–1 日 |

合计 **2.5–3.5 人日**。回执写在管家对话里仍算第 5 节阶段 3 的另一半，本节不包含。不做拖拽、虚拟列表和 git。
