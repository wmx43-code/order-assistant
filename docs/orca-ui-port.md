# Orca 界面移植清单

日期：2026-12-09。给负责移植的成员用。本文不改运行代码。

桌面应用从 `app/renderer-orca/dist/index.html` 启动。界面使用 Vite、React、TypeScript 和 Tailwind，通过 `app/preload.cjs` 暴露的 `window.agentApi` 读取数据。下文记录移植时的设计和验收依据。

参考源是浅克隆，不要在里面 `pnpm install`，也不要跑它的脚本：

- 路径：`<vendor-orca>`
- 提交：`c5f421aef6fcb909e84f80da743354408e8ea6a6`（`main`，2026-12-09）
- 仓库：[github.com/stablyai/orca](https://github.com/stablyai/orca)

下面路径都相对这个克隆。Orca 挪文件很勤，以这次提交为准。

## 结论

**可以搬的是界面壳和 `components/ui` 里不碰 store 的零件。不能整目录拷 `bots/`、`native-chat/`、`sidebar/`。** 那些文件第一行就 `import { useAppStore } from '@/store'`，后面是 bot RPC、worktree、SQLite、终端。拷进去编译不过，也接不上订单助手。

做法：新工程复用 Orca 的 Tailwind 类名和少数展示组件，壳子按它的布局重写，数据从 `agentApi` 来。对应关系：

| Orca 上看到的 | 订单助手的数据 |
|---|---|
| 左栏 Bots（头像、名字、最后一句、时间） | 管家会话。`listSessions` 里 `role === 'manager'` |
| 左栏 Projects | 店铺。`agentApi.shops.list()` |
| 右栏「文件」 | 工作区。`listWorkspace` |
| 右栏新增「店铺订单」 | `getOrderStates` / `getOrderDetail`（第二阶段） |
| 右栏「主页」的事项 | 当前会话还没决定的确认，加上正在跑的回合 |
| 右栏「自动化」 | 订单助手没有这块。先空状态，不要接 Orca 的 bot automation |
| 右栏「连接器」 | 环境状态：模型 CLI、AdsPower、店小秘。`getStatus` |
| 右栏「聊天」 | 当前管家或当前店铺下的会话 |

## 1. 技术栈与版本

从 Orca 根 `package.json`（克隆里版本字段 **1.4.214**）和本机安装包对过。本机 `Orca.exe` 是 **1.4.297**，界面源以克隆的 `c5f421ae` 为准，不要从 `app.asar` 抠编译结果。

| | Orca `c5f421ae` | 新前端 `app/renderer-orca` |
|---|---|---|
| React | `react` / `react-dom` **~19.2.9**，`@types/react` ~19.2.18 | 同一版本 |
| 构建 | Vite **^8.4.1**，`@vitejs/plugin-react` **^6.3.1**，`electron-vite` 是 Orca 自己的壳，不要照搬 | 只用 Vite。产物由现有 Electron 45.6.1 加载 |
| 样式 | Tailwind CSS **^4.3.5**，`@tailwindcss/vite` **^4.3.5**，入口 `src/renderer/src/assets/main.css` 第一行 `@import 'tailwindcss'` | 同一套。只抄 CSS 变量和 `cn`，不抄终端那几行 `@import` |
| 语言 | TypeScript **^7.0.2** | 用同一主版本。Orca 还另装了 `typescript-api`，新前端不必 |
| 状态 | Zustand **^5.1.0** | 只用一个小 store 存「当前会话、右栏页签、侧栏折叠」。不要拷 `@/store` |
| 图标 | `lucide-react` **^0.577.0**（ISC，见第 5 节） | 用这份。不要用 Orca 吉祥物位图 |
| 零件 | `radix-ui` **^1.6.7**，`class-variance-authority` ^0.7.1，`clsx` ^2.1.1，`tailwind-merge` ^3.7.3 | 拷 `components/ui` 时需要 |
| 提示 | `sonner` **2.0.8** | 用来替换现有 `#toast-stack` |
| 拖拽 / 虚拟列表 | `@dnd-kit/core` ^6.3.1，`@tanstack/react-virtual` ^3.14.31 | 第一阶段不装。店铺和会话量用不到 |

订单助手主包 `app/package.json` 继续只留 `electron` **45.6.1**。新依赖写在 `app/renderer-orca/package.json`，不要塞进主包。

`src/renderer` 的路径别名是 `@/` → `src/renderer/src`（见 Orca 的 tsconfig）。新工程照这个设，否则拷过来的 `import { cn } from '@/lib/class-names'` 会断。

## 2. 每块界面对应的源文件

「运行时」是这块离开 Orca 主进程就缺什么。移植时删掉这些 import，改成第 3 节的 `agentApi`。

### 2.1 最左边竖排图标栏

| | |
|---|---|
| 源文件 | `src/renderer/src/components/app-rail/AppRail.tsx`（组件）、`AppRailButton.tsx`、`AppRailFrame.tsx`、`app-rail-destinations.ts`、`app-rail-layout.ts` |
| 运行时 | `useAppStore`、帮助菜单、账号菜单、setup guide、遥测 `trackAppRailAutoHideToggled`、工作区看板是否可用 |
| 怎么处理 | **改写，不原样拷。** 留下 `AppRailFrame` + `AppRailButton` 的 class。目的地收成四个：会话、店铺、工作区、设置。不要账号、插件、手机、看板 |

### 2.2 左栏：搜索、Bots、Projects

布局壳是 `src/renderer/src/components/sidebar/index.tsx`：`MIN_WIDTH = 220`，`MAX_WIDTH = 500`，`SidebarBotsSplit` 把上半 Bots 和下半 Projects 分开，`DndContext` 管分组拖拽。拖拽第一阶段不做，宽度可以先固定 276（和现在 `--sidebar-w` 一样），拖拽条以后再加。

| 看到的 | 源文件 | 运行时 | 处理 |
|---|---|---|---|
| 栏顶搜索 | `sidebar/chrome/SidebarHeader.tsx`、`sidebar/chrome/SidebarToolbar.tsx` | 全局搜索、命令面板 | 改成只过滤当前列表的本地输入框。逻辑可参考 `bots/use-bot-sidebar-search.ts`，不要接它的 host |
| Bots 分组 | `bots/SidebarBotsSection.tsx` | `useBots()`、`callBotRpc`、`useAppStore`、虚拟行 `BotSidebarVirtualRows` | **不拷这个文件。** 它是 bot 主机列表 |
| 分组标题、右侧 + 和搜索 | `sidebar/SidebarSectionHeader.tsx`（标题行）、`bots/BotSidebarHeaderTools.tsx`、`bots/BotSidebarSearch.tsx`、`bots/BotSidebarNewMenu.tsx` | 标题行还绑了 dnd-kit | `SidebarSectionHeader` 的折叠加号可以拷，删掉 `useDraggable`。+ 改为 `createSession({ role: 'manager' })` 或新建普通对话。搜索只开本地过滤 |
| 一行 Bot：头像、名字、最后一句、时间 | `bots/BotSidebarEntry.tsx`、`bots/BotAvatar.tsx`、`bots/BotCollapsedPreview.tsx` | bot 目录、配对服务器、头像生成 | 改写一行组件。头像用首字，不要 `BotMascotBitmapTile.tsx` 和任何吉祥物图 |
| Projects 分组 | `sidebar/worktree-list/listing/WorktreeList.tsx` 以及 `sidebar/project-admission/**` | git worktree、克隆仓库 | **不拷。** 分组标题仍用 `SidebarSectionHeader`，行的数据是店铺缓存 |
| 上下分栏 | `sidebar/SidebarBotsSplit.tsx` | 只读高度，依赖 `@/store` 的折叠 | class 和 `data-sidebar-bots-split` 可留，状态改本地 |

Bots 段第一阶段画管家。没有 `role === 'manager'` 的会话时，显示一行「管家 · 总对话」，点击走 `createSession({ role: 'manager', title: '管家 · 总对话' })`（现有 `app.js` `ensureManagerSession`，5213 行）。Projects 段一行一家店：主名、`envId`、状态点。点一行走 `createSession({ role: 'chat', parentId, shop: { name, envId }, title })`（现有 `selectShop`，5264 行）。没有 `shops` 时整段隐藏，不要画假店。

### 2.3 中间对话

| 看到的 | 源文件 | 运行时 | 处理 |
|---|---|---|---|
| 消息列表 | `native-chat/NativeChatMessageList.tsx`、`NativeChatTranscriptViewport.tsx`、`NativeChatView.tsx` | 房间、ACP、虚拟列表。`NativeChatView.tsx` 只有约 3 KB，真正的会话在 `NativeChatStructuredSession.tsx`（很大） | **不拷会话文件。** 新写 `MessageList`，行结构照现有 `buildAssistantTurnEl`（`app.js` 5815） |
| 消息下的操作 | `native-chat/messages/` 里的重试、复制。不要为了三个按钮把整个 `messages/` 拖进来 | 会话重试会打到 Orca 的 turn API | 第一阶段只做复制文本。重试用再次 `send` 同一句用户话，没有单独的重试接口 |
| 「工作了 17s」可折叠 | `native-chat/conversation/turns/NativeChatWorkingStatus.tsx`、`use-native-chat-elapsed-seconds.ts`，文案键在 `shared/native-chat/transcript/turns/native-chat-turn-status` | `useTranslate`、bot 头像 | **这一个可以改完再拷。** 删掉 `BotAvatarTile` 和 i18n，中文直接写「工作了 {n}s」「已工作 {n}s」。折叠的是这一回合的工具卡片，数据来自 `tool-call` 事件，不是 Orca 的 turn 树 |
| 警告卡片 | `native-chat/messages/notices/NativeChatNoticeRow.tsx`（同目录 fixture） | 结构化会话通知 | 不拷。错误用现有 `turn-error` 的文案：`handleAgentEvent` 里 `type === 'error'`（`app.js` 4538） |

流式事件不要自己发明，用第 3 节的 `onEvent` 类型。

### 2.4 输入框

壳在 `native-chat/composer/NativeChatComposer.tsx`（只包一层）和 `NativeChatComposerPane.tsx`。工具条在 `native-chat/composer/controls/NativeChatComposerActions.tsx`：

- `+`：`NativeChatAttachButton`。订单助手没有附件接口。第一阶段按钮可以画出来，点击说明「暂不支持附件」，不要接 Orca 的草稿存储。
- 盾牌菜单：`native-chat/session/options/controls/NativeChatPermissionModePicker.tsx`，文案在 `native-chat-permission-mode-labels.ts`。四档：`ask`「Ask for approval」、`accept-edits`「Accept edits」、`auto`「Approve for me」、`full-access`「Full access」。中文按界面用「请求批准 / 接受编辑 / 替我批准 / 完全访问」。
- 模型：`NativeChatSessionOptionPickers`。不要拷，它读的是 agent 启动目录。改用 `listModels`，菜单分组照 `app.js` `renderModelPicker`（5599）。
- 发送 / 停止：`NativeChatComposerPrimaryButton`，图标 `ArrowUp` / `CircleStop`。点击改成 `send` / `stop`。

权限怎么存：订单助手设置里现在只有 `ask` 和 `acceptEdits`（`app.js` `normalizePermissions`，504 行）。`ask` 和 `accept-edits` 用 `saveSettings` 写 `permissions.mode`。`auto` 和 `full-access` 先出现在菜单里，选中时提示「主进程尚未支持」，不要偷偷写成 `acceptEdits`。

输入框正文是 TipTap（`@tiptap/react` 3.31.3，`composer/editor/`）。**第一阶段用 `<textarea>`，不装 TipTap。** 圆角、边框、工具条 class 从 `NativeChatComposerPane.tsx` 抄。

### 2.5 右侧栏

开关和页签壳：`right-sidebar/RightSidebar.tsx`、`right-sidebar-panel-content.tsx`、`right-sidebar/activity-bar/`。页签 id 在 `shared/ui-chrome/ui-chrome-types` 的 `ActiveRightSidebarTab`。和截图对得上的是：

| 截图 | Orca 页签 | 源文件 | 运行时 | 处理 |
|---|---|---|---|---|
| 主页（事项、自动化） | `bot-activity` | `bots/BotActivityPanel.tsx`、`bots/items/BotItemsSection.tsx`、`bots/bot-automation-card.ts` | `useBotItems`、`callBotRpc`、自动化调度 | **不拷面板。** 事项列表用当前会话的 `pendingPermissions` 和 `busy`。自动化用空状态 |
| 连接器 | `bot-connectors` | `bots/BotConnectorsPanel.tsx` | 连接器主机、登录 | 改成三行：模型 CLI、AdsPower、店小秘，数据 `getStatus`。不要登录 Orca 云 |
| 聊天 | `bot-chats` | `bots/BotChatsPanel.tsx` | bot 房间 | 改成当前店铺或管家下面的会话列表，数据 `listSessions` |
| 文件 | `explorer` | `right-sidebar/file-explorer/panel/FileExplorer.tsx`、`file-explorer/tree/FileExplorerFilesTreePane.tsx` | `@parcel/watcher`、主进程文件 RPC、右键 git | **不拷树。** 新写一层，调用 `listWorkspace` / `openWorkspacePath` / `revealWorkspacePath` / `chooseWorkspaceDir`。搜索按文件夹名，逻辑在 `app.js` `computeWorkspaceSearchMatch`（958） |
| 店铺订单（新增） | 无 | 无 | 无 | 第二阶段。页签 id 用 `orders`，不要塞进 `explorer` |

`source-control`、`checks`、`ports`、`vault`、`pr-checks`、`workspaces` 这些页签不要做。

### 2.6 标题栏和底部状态栏

| | 源文件 | 运行时 | 处理 |
|---|---|---|---|
| 标题栏 | `src/renderer/src/app-shell/chrome/TitlebarMainStrip.tsx`、`TitlebarLeftControls.tsx`、`titlebar-sidebar-toggle-ref.ts` | 窗口拖拽区、工作区历史、Orca 账号 | 改写一条：侧栏开关、当前会话名、忙闲。双击改名走 `renameSession`。不要做无边框窗口的系统按钮，除非现有 `BrowserWindow` 已经是无边框 |
| 状态栏 | `components/status-bar/StatusBar.tsx`、`StatusBarSurface.tsx` | git blame、宠物、SSH、端口、caffeinate、插件槽 | **不拷 `StatusBarSurface.tsx`。** 只留一条：CLI / AdsPower / 店小秘三个点，文案照 `app.js` `renderStatus`（6053），10 秒 `getStatus` 一次 |

### 2.7 可以近乎原样拷贝的文件

这些文件不读 store、不调 RPC。拷进 `app/renderer-orca/src/components/ui/` 和 `src/lib/`，只改 `@/` 别名（若新工程也用 `@/` 就不用改）：

| 文件 | 还依赖 |
|---|---|
| `src/renderer/src/lib/class-names.ts` | `clsx`、`tailwind-merge`。里面的 `2xs` / `3xs` 字号要在 Tailwind 主题里登记，否则合并类名会丢 |
| `src/renderer/src/components/ui/button.tsx` | `radix-ui/slot`、`class-variance-authority` |
| `ui/tooltip.tsx`、`ui/dialog.tsx`、`ui/dropdown-menu.tsx`、`ui/scroll-area.tsx`、`ui/separator.tsx`、`ui/badge.tsx`、`ui/input.tsx`、`ui/textarea.tsx`、`ui/tabs.tsx`、`ui/sonner.tsx` | `radix-ui`、`sonner` |

拷的时候删掉同目录的 `*.test.tsx`、`*.fixture.tsx`。不要拷 `ui/command.tsx`（命令面板）、`ui/emoji-picker.tsx`、`ui/repo-multi-combobox.tsx`。

`src/renderer/src/assets/main.css` **不能原样拷**。只取 `:root` 颜色变量和 `.dark`。删掉 `@xterm`、`terminal.css`、Geist、`Orca Nerd Font` 的 `@font-face`。字体用系统字体。

预计第一阶段新仓库里大约 **45 个文件**：上表约 12 个近乎原样，其余是改写的壳。不要把 `components/bots/`（八百多个文件）或 `native-chat/` 整棵搬进来。

## 3. 接到 agentApi

渲染进程只调用 `window.agentApi`。在 `src/api.ts` 里包一层，组件不要直接散落调用。`app/preload.cjs` 已挂好的方法：

| 方法 | 新界面用在 |
|---|---|
| `onEvent(cb)` | 对话流。类型见下表 |
| `listModels` / `setSessionModel` / `rescanClis` | 模型菜单、连接器页的 CLI 行 |
| `listSessions` / `createSession` / `deleteSession` / `renameSession` / `getHistory` | 左栏、右栏聊天页、标题 |
| `runShopTask` | 第一阶段只用来判断有没有管家能力（现有 `detectManagerSupport`，`app.js` 163）。不在界面上画单独按钮 |
| `send` / `stop` | 输入框 |
| `decidePermission` | 确认卡（第二阶段接上，第一阶段事项列表可以先只显示） |
| `getStatus` | 状态栏和连接器页 |
| `getSettings` / `saveSettings` | 盾牌菜单的 `ask` / `acceptEdits`，以及设置页 |
| `listWorkspace` / `openWorkspacePath` / `revealWorkspacePath` / `chooseWorkspaceDir` | 文件页 |
| `getOrderStates` / `getOrderDetail` / `runOrderAction` / `runOrderActions` | 第二阶段订单页 |
| `openDxmEdge` | 连接器页「打开店小秘」 |
| `shops.list` / `shops.detect` / `shops.detectAndImport` / `shops.refresh` | 左栏店铺。同时认旧名字 `shopCacheList`、`shopDetect`、`shopImportOrRefresh({ envId })`，现有适配在 `app.js` 285–342 |

`createSession` 的参数保持 `{ role: 'manager' \| 'chat', parentId, shop: { name, envId }, title, modelId }`。旧会话没有这些字段时不要崩。

`onEvent` 的 `type`（`app.js` `handleAgentEvent`，4273 行起）：

| type | 新界面 |
|---|---|
| `workspace-changed` | 刷新文件树 |
| `shop-receipt` | 管家对话里一条回执，可点进店铺。现有画法在 `buildAssistantTurnEl` 5819 |
| `start` / `text-delta` | 忙闲和流式正文 |
| `tool-call` / `tool-progress` / `tool-result` | 折叠进「工作了 Ns」 |
| `permission-request` / `permission-decided` | 事项和确认卡 |
| `done` / `error` | 结束回合。`error` 且文案含「已停止」或 `abort` 算用户停止 |

主进程入口先不要改。新页面自己开一个 Vite 开发端口做视觉时，CSP 过不了现有 `connect-src 'none'`。验收用 `vite build` 的静态文件，由 Electron `loadFile` 打开，脚本仍是 `'self'`。换 `BrowserWindow` 的加载路径放到第二阶段结束，避免店铺那条线还在改 `app/main` 时被换掉入口。

## 4. `app/renderer-orca/package.json` 依赖

版本与 Orca 根 `package.json` 对齐。这是新包，不是 `app/package.json`。

运行时：

```json
{
  "dependencies": {
    "react": "~19.2.9",
    "react-dom": "~19.2.9",
    "lucide-react": "^0.577.0",
    "radix-ui": "^1.6.7",
    "class-variance-authority": "^0.7.1",
    "clsx": "^2.1.1",
    "tailwind-merge": "^3.7.3",
    "sonner": "2.0.8",
    "zustand": "^5.1.0"
  },
  "devDependencies": {
    "vite": "^8.4.1",
    "@vitejs/plugin-react": "^6.3.1",
    "tailwindcss": "^4.3.5",
    "@tailwindcss/vite": "^4.3.5",
    "typescript": "^7.0.2",
    "@types/react": "~19.2.18",
    "@types/react-dom": "~19.2.7"
  }
}
```

不要加：`@tiptap/*`、`monaco-editor`、`@xterm/xterm`、`node-pty`、`@dnd-kit/*`、`@tanstack/react-virtual`、`@anthropic-ai/claude-agent-sdk`、`electron-vite`、任何 `@orca/*`。

## 5. MIT，以及不能搬的

[LICENSE](https://github.com/stablyai/orca/blob/main/LICENSE) 是 **MIT**，版权人 **Lovecast Inc. (2026)**。全文已在 `app/third_party_notices.md`。新前端若拷了 Orca 的源文件，在 `app/renderer-orca/NOTICE.md` 写一行指向那份全文和提交 `c5f421ae`，不要再贴一遍许可证正文。注释里写来源时带路径和「MIT, Lovecast Inc. 2026」。

`lucide-react` 是 **ISC**，版权归 Lucide 贡献者，不在 Orca 的 MIT 里。使用就在 `NOTICE.md` 加一句 ISC，不要把它的 SVG 再当成 Orca 的图标抠出来 redistrib。

不能搬：

1. Orca 的商标、应用图标、`bots/BotMascotBitmapTile.tsx` 以及任何吉祥物、头像生成图。
2. `src/renderer/src/assets/fonts/` 里的 Geist 和 `Orca Nerd Font`。克隆里没有随字体附上的许可证文件，第一阶段用系统字体。
3. `app.asar` 里的编译包、`node-pty`、ripgrep、Claude Agent SDK。
4. `src/main/runtime/orchestration/` 的数据库、邮箱、worktree。多店铺设计见 `docs/dot-manager-research.md`，不要为了界面把那套运行时带进来。
5. 测试和 fixture（`*.test.tsx`、`*.fixture.tsx`）。
6. 遥测（`posthog-node`、`app-rail-telemetry.ts`）。

## 6. 订单助手必须保住的功能

下表的函数和行号是移植时核对功能的历史记录。当前桌面入口和对应 IPC 见[界面功能表](../app/renderer-orca/PARITY.md)。

| 功能 | 现在在哪 | 阶段 |
|---|---|---|
| 只依赖 `agentApi`，没有它就停 | `api` 144，`bootstrap` 7284 | 1 |
| 主题 | `initTheme` 460 | 1。沿用 Orca 的 `.dark`，不要两套色 |
| 新建对话、删除、重命名、首句当标题 | `handleNewSession` 6301，`performDeleteSession` 6327，`confirmRename` 6374，`sendText` 6443 | 1 |
| 管家会话 | `ensureManagerSession` 5207，`selectManager` 5241，`renderManagerRow` 4748 | 1 |
| 店铺列表、检测、导入、刷新、去重提示 | `callShopList` 285，`callShopDetect` 303，`callShopImportOrRefresh` 324，`renderShopImportBar` 5035，`deduplicateShops` 274 | 1 |
| 点店铺开子对话 | `selectShop` 5264，`findShopSession` 349 | 1 |
| 没有店铺字段的旧会话 | `renderOtherSessions` 4981 | 1，收在 Bots 下面的「其他对话」 |
| 模型菜单和不可用原因 | `renderModelPicker` 5599，`groupModelsByCli` 5579 | 1 |
| 发送、停止、Shift+Enter 换行 | `sendText` 6413，`handleStop` 6471 | 1 |
| 流式正文、工具过程、命令滚动输出 | `handleAgentEvent` 4273，`updateStreamingMessageDOM` 5974。输出超过 512 KiB 只留尾巴 | 1，折进「工作了 Ns」 |
| 管家回执 | `shop-receipt` 4300，横幅 5819 | 1 |
| 环境状态，10 秒刷新 | `renderStatus` 6053，`refreshStatus` 6122，`bootstrap` 7332 | 1，放状态栏和连接器页 |
| 打开店小秘 Edge、重测 CLI | `handleOpenDxmEdge` 6193，`handleRescanClis` 6152 | 1 |
| 设置：步数、工作区、允许/拒绝规则 | `renderSettingsForm` 6743，`renderPermRuleList` 6644，`handleSaveSettings` 7003 | 1，从状态栏或图标栏进 |
| 工作区树、搜索、打开、更换目录 | `renderWorkspacePanel` 1233，`computeWorkspaceSearchMatch` 958，`handleChooseWorkspaceDir` 1394 | 1，右栏文件页 |
| 权限模式 `ask` / `acceptEdits` | `normalizePermissions` 504，`syncPermissionBadge` 517 | 1，盾牌菜单 |
| 确认卡（命令 / 文件 / 网页） | `renderers.js` `renderPermissionCard`，`handleDecidePermission` 4611 | 2 |
| 快捷提示 | `QUICK_PROMPTS` 11，`renderQuickPrompts` 5795 | 1，空对话时 |
| Markdown | `markdown.js` `renderMarkdown` | 1。不要换 shiki。把现有渲染接进 React，或继续用同一套纯函数 |
| 工具卡片文案 | `renderers.js` `TOOL_LABELS` 7–36 | 1，显示在折叠的工作过程里 |
| 截图放大 | `openLightbox` 490 | 2，跟浏览器截图卡片一起 |
| 店铺订单列表、搜索、分组、详情 | `renderShopOrdersPanel` 3512，`loadShopOrders` 2053，`renderOrderDetailBody` 3319 | 2 |
| 单笔审核 / 申请运单号 | `handleRunOrderAction` 3134 | 2 |
| 批量处理 | `handleRunBatchOrders` 3266，`dispatchBatchOrderStep` 3210。`done` 之后自动下一步，`error` 清掉队列 | 2 |
| 订单状态中文和分组 | `getShopOrderStatusLabel` 1462，`groupShopOrders` 1560 | 2 |
| 桌面桥接提示 | `window.agentApi` | 1，单独打开页面时提示通过桌面应用启动 |

## 7. 分阶段和验收

### 第一阶段：外壳

做：图标栏、左栏（搜索、管家、店铺、分组标题上的 + 和搜索）、对话列表和「工作了 Ns」、输入框（圆角、+ 占位、盾牌、模型、发送）、右栏开关和四个页签（主页事项、连接器、聊天、文件）、标题栏、状态栏、设置。

不做：订单面板、确认卡的允许/拒绝按钮（事项里能看见「有 N 项待确认」即可）、TipTap、拖拽、虚拟列表、git、终端、编辑器。

验收：

- `app/renderer-orca` 能 `vite build`。Electron 用 `loadFile` 打开产物后，不改主进程其它行为。
- 控制台没有未捕获异常。能新建对话、发送、看到流式文字和工具折叠、停止、换模型、改权限模式里的「请求批准 / 接受编辑」。
- 有店铺缓存时，左栏上半是管家，下半是店铺。点店铺会 `createSession` 出子对话。检测、导入、刷新、重复导入的提示都在。
- 文件页能列出工作区、搜索文件夹、打开文件、更换目录。
- 连接器页和状态栏能看到 CLI、AdsPower、店小秘，10 秒会刷新。
- `NOTICE.md` 有 MIT 指向和 Lucide 的 ISC 一句。仓库里没有吉祥物图、没有 Geist、没有 `app.asar` 里的文件。
- `app/package.json` 仍然只有 `electron`。

估计 **5 人日**。其中 Vite 接进现有 Electron、CSP 用静态产物，大约 1 日；壳和 `agentApi` 大约 4 日。

### 第二阶段：订单和确认

做：右栏「店铺订单」页签（列表、订单号搜索、状态分组、详情、单笔动作、批量处理）、确认卡（允许 / 拒绝 / 总是允许）、截图放大、回执上的「查看店铺」如果第一阶段只做了文字就补成可点。

验收：

- 点店铺后订单页能 `getOrderStates`，失败文案沿用现在的店小秘未就绪提示（`isDxmSetupError`，2110）。
- 批量处理排队行为与 `handleAgentEvent` 的 `done` / `error` 一致：成功才下一步，失败清队列。
- 确认卡走 `decidePermission`，刷新后状态还在（以 `getHistory` 为准）。
- 第一阶段的外壳没有回退。`auto` / `full-access` 若主进程仍不支持，菜单项保持禁用。
- `BrowserWindow` 从 `renderer-orca/dist/index.html` 加载，生产 CSP 和 IPC 来源校验使用同一入口。

估计 **3 人日**。

两阶段都不要在 `<vendor-orca>` 里装依赖或改文件。那个目录只读。
