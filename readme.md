# Order Workbench

面向多店铺 Etsy 与店小秘的本地桌面智能体工作台（支持 **Windows** 与 **macOS**）。

所有订单读取、本地文件与浏览器连接均在用户本机完成，不上传账号密码、Cookie 或 2FA 凭据。

## 下载与安装

前往 [GitHub Releases](https://github.com/wmx43-code/order-assistant/releases) 下载对应平台的安装包：

- **Windows (x64)**：`Order-Workbench-Setup-<version>-x64.exe`（NSIS 一键安装，自动创建桌面快捷方式与卸载入口）
- **macOS (Apple Silicon / Intel)**：`Order-Workbench-<version>-arm64.dmg` / `Order-Workbench-<version>-x64.dmg`

> 应用启动时会自动检查 GitHub Releases 的最新版本，发现新版本后会在底部状态栏与「设置 → 版本与更新」提示一键下载。未签名安装包首次运行请按系统安全提示放行（Windows 点击「更多信息 → 仍要运行」；macOS 在「系统设置 → 隐私与安全性」允许打开）。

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

Mac 自动更新使用 ZIP 包。发布时在 Linux 构建机上交叉打包，解压后检查处理器架构、图像处理依赖、应用入口及内置技能。需要额外的 DMG 磁盘映像时，可在 GitHub Actions 里运行 [Build optional Mac disk images](.github/workflows/mac-update.yml)，填入已发布的版本标签。该工作流使用 macOS 构建机，只追加两种架构的 DMG 文件。

## 相关文档

- 桌面端使用说明：[app/readme.md](app/readme.md)
- 店铺智能体业务 Skill 清单：[docs/skills.md](docs/skills.md)
- 角色与扩展说明：[docs/shop-roles.md](docs/shop-roles.md)
