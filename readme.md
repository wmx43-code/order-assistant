# Order Workbench

面向多店铺 Etsy 与店小秘的本地桌面智能体工作台（支持 **Windows** 与 **macOS**）。

所有订单读取、本地文件与浏览器连接均在用户本机完成，不上传账号密码、Cookie 或 2FA 凭据。

## 下载与安装

前往 [GitHub Releases](https://github.com/wmx43-code/order-assistant/releases) 下载对应平台的安装包：

- **Windows (x64)**：`Order-Workbench-Setup-<version>-x64.exe`（NSIS 一键安装，自动创建桌面快捷方式与卸载入口）
- **macOS** 从 1.2.20 起，Apple 芯片选 `Order-Workbench-<version>-arm64.zip`，Intel 选 `Order-Workbench-<version>-x64.zip`。解压后将 `Order Workbench.app` 放进「应用程序」再打开。部分版本也提供同架构的 DMG。

Mac 自用版使用临时签名（ad hoc），可检查应用文件是否完整，未经 Apple Developer ID 签名或公证。如果首次启动只提示无法验证开发者或无法检查恶意软件，确认来自本仓库且文件完整后，可按 [Apple 的说明](https://support.apple.com/zh-cn/102445) 在「系统设置 → 隐私与安全性」中选择「仍要打开」。如果提示应用已损坏、将损坏电脑或签名无效，请停止使用该副本并核实下载来源和版本。

## 核心功能

- **多店铺与多角色智能体**：支持多店铺管家（派单 / 并发调度 / 定时任务）及单店子智能体（发货员、美术、客服），所有业务流程由 [app/skills](app/skills) 下的声明式 Skill 驱动。
- **发货员工作流**：工艺核对 → 刻字语义自审 → Canva 20 × 20 cm 样例排版与预览截图 → 审美自检 → 用户确认后下载原生 JPG → 发货前 ADS/店小秘逐字段核对 → 按国家配置物流并回读 → 独立确认申请运单号 → 仓库移入待打单。
- **美术与客服**：竞品公开页只读多日趋势分析、自家商品新品方案与参考图 AI 生图、Etsy 买家消息翻译与回复卡（仅用户点击确认后发送）。
- **只读 Web 工作台**：也可单独运行 `npm run start:server` 在 `http://127.0.0.1:8787` 查看只读订单对比页。

## 本地开发与构建

需要 Node.js >= 22。

```bash
npm install
npm run typecheck
npm test
npm run build
npm start
```

### 本地打包桌面安装包

```bash
# Windows NSIS 安装包（输出至 dist/）
npm run build:win

# macOS DMG + ZIP（需在 macOS 上运行，输出至 dist/）
npm run build:mac

# 仅打包未压缩目录用于快速验证
npm run build:unpack
```

## 自动发布新版本（GitHub Actions）

升级版本并推送 `v*` 标签后，[发布工作流](.github/workflows/release.yml) 会运行测试，自动发布 Windows 安装程序、Apple 芯片和 Intel Mac 的 ZIP 包及对应的 SHA-512 更新清单。

```bash
npm version patch
git push origin main --tags
```

工作台启动 5 秒后检查更新，之后每 30 分钟检查一次。发现新版本时，点击右上角的「更新至 v…」即可下载，校验通过后自动重启安装。也可在「设置 → 检查更新」中手动检查。

Mac 构建机为两种架构的应用及其内部组件签名。发布前会用更新器解压最终 ZIP，检查应用标识、版本、架构及签名，同时检查图像处理依赖、应用入口和内置技能。两种架构均通过后才上传更新清单。需要额外的 DMG 时，可运行 [Build optional Mac disk images](.github/workflows/mac-update.yml) 复用已签名的 ZIP。

## 相关文档

- 桌面端使用说明：[app/readme.md](app/readme.md)
- 店铺智能体业务 Skill 清单：[docs/skills.md](docs/skills.md)
- 角色与扩展说明：[docs/shop-roles.md](docs/shop-roles.md)
