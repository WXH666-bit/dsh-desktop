# DS Harness 桌面版（dsh-desktop）

[English](./README.md) | **简体中文**

[下载最新版本](https://github.com/WXH666-bit/dsh-desktop/releases/latest)（Windows、macOS、Linux）

给 [DS Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) Web UI 套一层**原生桌面壳**：

- 双击图标即可使用，独立窗口、独立任务栏图标、无地址栏浏览器痕迹
- 本质仍是浏览器内核（Electron 内嵌 Chromium）渲染 Web 界面，**后端零改动**
- 可自动拉起本地 `dsh web` 服务，等就绪后进入主界面；远程部署只改一个 URL

```
┌─────────────┐     ┌──────────────────────────┐     ┌───────────────────┐
│ 双击桌面图标 │ ──▶ │ Electron 桌面壳（本项目） │ ──▶ │ DSH Web UI        │
│ (DS Harness) │     │ · 自动启动 dsh web(可选)  │     │ http://127.0.0.1:3080 │
└─────────────┘     │ · 等待服务就绪            │     │ 或远程部署地址     │
                    │ · 独立窗口渲染 Web 界面    │     └───────────────────┘
                    └──────────────────────────┘
```

## 目录结构

```
dsh-desktop/
├── main.js        # Electron 主进程（窗口、服务管理、托盘、菜单）
├── preload.js     # 预加载桥接（等待页 ↔ 主进程）
├── loading.html   # 启动等待页（服务未就绪时的过渡界面）
├── loading.css    # 启动页明暗主题与鲸鱼娘动画
├── loading.js     # 连接状态、认证和启动方式选择
├── runtime-helpers.js # 主进程与测试共用的纯状态/格式校验规则
├── config.json    # 核心配置（改这里即可适配你的部署）
├── assets/
│   ├── icon.png   # 应用内图标
│   └── loading-mascot.png # 等待页鲸鱼娘母版（RGBA）
└── package.json   # 依赖与打包配置（electron-builder）
```

## 快速开始（本地运行）

桌面端开发需要 Node.js ≥ 22.12.0（[下载](https://nodejs.org/)）。本地 DSH 另有版本要求，以目标包的 `engines.node` 为准。首次启动时，等待页会让你选择全局安装或下载到 npx 缓存。

```bash
npm install     # 安装 Electron 与打包工具
npm start       # 启动桌面壳
```

启动页按实际连接步骤显示进度。点击鲸鱼娘可以和她打招呼。动画遵循系统的减少动态效果偏好，服务就绪后直接进入工作台。等待超过 4 秒时可展开“启动详情”查看当前步骤和用时。

启动时先探测目标、代理和可复用运行时。自动模式优先沿用已记录的偏好。没有偏好时，优先使用已验证的固定 npx 版本，其次使用全局 dsh。

在设置的“DSH 启动方式”下点击“检查更新”，只查询可用版本。发现兼容的新版后，点击“更新 DSH”才会按所示方式安装该版本。更新完成后可选择立即重启 DS Harness 或稍后再重启。

首次安装和检查更新时，桌面端通过 `npm view @deepseek-ai/dsh@latest version engines --json --prefer-online` 查询目标版本，必要时用 `npm version --json` 获取 npm 实际使用的 Node.js 版本。版本不兼容时会显示当前版本和所需范围，保留已有 DSH。npx 模式还会用 `--offline` 验证版本，再写入 userData 清单。正常启动仍使用固定版本离线运行。

> 全局安装会执行 `npm install -g @deepseek-ai/dsh@<version>`，可能需要权限并影响系统其他调用。缓存选项不安装全局命令。若 DSH 在就绪前退出，等待页会显示退出码、stderr 尾部和文件路径（包括 `~/.dsh` 配置错误）。

**桌面应用更新**

支持自动更新的安装版会在启动后检查新版，也可以在“应用更新”中手动检查。点击“下载更新”后才会下载，下载完成后可选择“重启并安装”或“稍后”。选择“稍后”后，正常退出应用不会自动安装。

**网络设置**

在设置页点击“更新代理”或“npm 镜像”即可编辑地址，留空并保存可恢复默认值。npm 镜像默认为 `https://registry.npmmirror.com`，只影响无代理直连时的 DSH 下载。检测到或继承代理时保留代理，不由应用覆盖 registry。代理探测失败且无法确认直连时沿用环境/默认网络，不会擅自注入镜像。

## 配置说明（config.json）

| 字段 | 默认值 | 说明 |
|------|--------|------|
| `targetUrl` | `http://127.0.0.1:3080` | DSH Web UI 地址。远程部署填服务器地址（如 `https://dsh.example.com`） |
| `autoStartServer` | `true` | 本机目标尚未就绪时自动启动 DSH。远程部署可设为 `false` |
| `serverCommand` | `npx -y @deepseek-ai/dsh web --no-open` | 默认命令和不带 `--no-open` 的旧写法都遵循设置中的启动方式。只有自定义命令会覆盖这一选择 |
| `serverCwd` | `""` | 服务工作目录，默认用户主目录 |
| `serverTimeout` | `600` | 等待服务就绪的上限（秒） |
| `windowTitle` | `DS Harness` | 窗口标题 |
| `width` / `height` | `1400` / `900` | 首次启动窗口尺寸（之后记忆用户调整） |
| `minWidth` / `minHeight` | `960` / `600` | 窗口最小尺寸 |
| `zoomLevel` | `0` | 页面缩放，`1` = 120%，`-1` ≈ 83% |
| `userAgent` | `"auto"` | `"auto"` 隐藏 Electron 标识；空字符串用默认；或填自定义 UA |
| `closeToTray` | `false` | 旧字段。现在请在「设置 → 关闭窗口时」选择「退出应用」或「最小化到托盘」，选择保存在 `userData/settings.json` 的 `closeAction` 中 |
| `allowDevtools` | `true` | 是否允许 F12 开发者工具，对外分发建议 `false` |

用户设置（保存在 userData/settings.json）还包括启动方式、更新代理，以及 `npmRegistry`（无代理直连时使用的 npm 镜像；仅影响 DSH 的 npm/npx 下载）。

配置文件位置：

- 开发运行：项目根目录 `config.json`
- 安装版：安装目录的 `resources/config.json`（菜单「帮助 → 打开配置文件所在目录」可直达）
- 便携版：exe 同目录 `config.json`

改完配置重启应用生效。

## 打包分发

### GitHub Actions

更新 `package.json` 和 `package-lock.json` 的版本并推送到 `main` 后，在 [Build & Release](https://github.com/WXH666-bit/dsh-desktop/actions/workflows/build.yml) 选择 **Run workflow**。默认只构建，安装包可在该次运行的 Artifacts 中下载，保留 7 天。勾选发布选项会用本次提交创建新版本标签和 [GitHub Release](https://github.com/WXH666-bit/dsh-desktop/releases)。

也可以直接推送与版本号一致的标签（如 `v1.2.6`）触发发布。两种方式任选一种。Windows、macOS 和 Linux 均通过测试和打包后，工作流才会统一发布安装包和自动更新文件。

### 本地打包

```bash
npm run dist:win     # Windows：安装包(NSIS) + 便携版(portable)，输出到 release/
npm run dist:mac     # macOS：dmg + zip（x64 + arm64；当前未签名构建不启用自动更新）
npm run dist:linux   # Linux：AppImage + deb
npm run dist         # 当前平台默认目标
```

产物在 `release/` 目录，直接分发给用户：

- **Windows**：`dsh-desktop-x.x.x-nsis-x64.exe`（安装版）和 `dsh-desktop-x.x.x-portable-x64.exe`（免安装便携版）
- **macOS DMG**：`dsh-desktop-x.x.x-mac-dmg-x64.dmg`（或对应 arm64 产物）
- **macOS ZIP**：`dsh-desktop-x.x.x-mac-x64.zip`（或对应 arm64 产物）
- **Linux**：electron-builder 生成的 `dsh-desktop-x.x.x-linux-*.AppImage/.deb`

> 打包 Windows 安装包需在 Windows 上执行；macOS 包需在 Mac 上执行（平台限制，非本项目特有）。
> 若使用本机自动启动 DSH，用户机器需要满足对应 DSH 版本要求的 Node.js。可运行 `npm view @deepseek-ai/dsh@latest engines.node` 查询最新版要求。
> 若目标用户无 Node 环境，可在服务器部署 DSH 并分发 `targetUrl` 指向远程地址的版本，则桌面壳本身无需 Node.js。

## 常见问题

**Q: 提示无法连接 / 一直等待？**
菜单「帮助 → 打开日志目录」查看当天日志，确认 DSH 服务实际输出。DSH 默认端口 3080，但以终端输出为准；端口不一致时改 `config.json` 的 `targetUrl`。

**Q: DSH 已经在别的方式启动了（如服务器部署）？**
把 `targetUrl` 改为实际地址，`autoStartServer` 设为 `false` 即可，壳只负责渲染。

**Q: 关闭窗口后服务会停吗？**
选择「退出应用」时，应用会停止它启动的本地 DSH 服务。选择「最小化到托盘」时，服务会继续运行，直到退出应用。独立启动的 DSH 服务不受影响。

**Q: 想改图标/名称？**
替换应用内图标 `assets/icon.png`（建议 ≥ 512×512 正方形），并更新目标平台的 `assets/icon.ico`、`assets/icon.icns` 或 `assets/linux-icons/`。修改 `package.json` 的 `productName` 和 `config.json` 的 `windowTitle` 后重新打包。

**Q: 安全性？**
壳本身不收集任何数据、不含遥测；页面流量直连 DSH 服务。新版 DSH 使用启动 token 和签名 Cookie 进行浏览器认证，桌面壳保留这套机制。旧版可能没有认证，请勿将服务直接暴露到公网。

## 浏览器认证与已有服务

本应用启动新版 DSH 时，会识别启动输出中与目标地址同源的认证 URL，在窗口的 Electron 会话中换取 Cookie，然后进入页面。认证地址不会用于就绪探测，也不会保存到用户设置，日志会隐藏 token。旧版无需认证的 DSH 仍可直接进入。

目标地址已有 DSH 服务时，应用会复用它。已有有效 Cookie 时直接连接；需要认证时，等待页允许输入当前 `dsh web` 输出的完整认证地址。应用不会关闭或替换外部启动的服务。普通 401、其他服务页面和异常响应不会被误判为 DSH 已就绪。

设置中的启动方式仅用于本应用需要启动本地 DSH 时。自动模式优先沿用已记录的方式，不可用时尝试另一种；明确选择全局或 npx 时只检查指定方式，缺失时由用户选择安装方式。设置页分别展示当前连接来源和本地运行时检测结果。

## 回归验证

`npm test` 检查运行时选择、固定版本、认证地址校验与服务探测等规则。`npm run test:connection` 在隐藏的 Electron 窗口和独立内存会话中验证认证 Cookie、页面导航、会话复用和旧版兼容，不使用本机 DSH 的认证数据。
