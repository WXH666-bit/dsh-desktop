# DS Harness 桌面版（dsh-desktop）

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
├── runtime-helpers.js # 主进程与测试共用的纯状态/格式校验规则
├── config.json    # 核心配置（改这里即可适配你的部署）
├── assets/
│   └── icon.png   # 应用图标（打包时自动生成各平台格式）
└── package.json   # 依赖与打包配置（electron-builder）
```

## 快速开始（本地运行）

要求：Node.js ≥ 22.12.0（[下载](https://nodejs.org/)），首次运行会自动通过 npx 下载 DSH。

```bash
npm install     # 安装 Electron 与打包工具
npm start       # 启动桌面壳
```

启动流程：等待页出现 → 自动执行 `npx -y @deepseek-ai/dsh web` → 服务就绪 → 自动进入 DSH 界面。

> 首次启动 DSH 需要下载依赖，可能耗时几分钟；之后的启动会快很多。

## 配置说明（config.json）

| 字段 | 默认值 | 说明 |
|------|--------|------|
| `targetUrl` | `http://127.0.0.1:3080` | DSH Web UI 地址。远程部署填服务器地址（如 `https://dsh.example.com`） |
| `autoStartServer` | `true` | 目标为本机地址且未就绪时，自动执行 `serverCommand`。远程部署可设 `false` |
| `serverCommand` | `npx -y @deepseek-ai/dsh web` | 拉起 DSH 服务的命令（可换成 `dsh web` 或自定义启动脚本） |
| `serverCwd` | `""` | 服务工作目录，默认用户主目录 |
| `serverTimeout` | `600` | 等待服务就绪的上限（秒） |
| `windowTitle` | `DS Harness` | 窗口标题 |
| `width` / `height` | `1400` / `900` | 首次启动窗口尺寸（之后记忆用户调整） |
| `minWidth` / `minHeight` | `960` / `600` | 窗口最小尺寸 |
| `zoomLevel` | `0` | 页面缩放，`1` = 120%，`-1` ≈ 83% |
| `userAgent` | `"auto"` | `"auto"` 隐藏 Electron 标识；空字符串用默认；或填自定义 UA |
| `closeToTray` | `false` | （旧字段）默认关闭行为；现在可在托盘右键「设置」中切换，用户选择保存在 userData/settings.json |
| `allowDevtools` | `true` | 是否允许 F12 开发者工具，对外分发建议 `false` |

配置文件位置：

- 开发运行：项目根目录 `config.json`
- 安装版：安装目录的 `resources/config.json`（菜单「帮助 → 打开配置文件所在目录」可直达）
- 便携版：exe 同目录 `config.json`

改完配置重启应用生效。

## 打包分发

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
> 若使用本机自动启动 DSH，用户机器需要 Node.js ≥ 22.12.0（npx 会自动获取 DSH）；
> 若目标用户无 Node 环境，可在服务器部署 DSH 并分发 `targetUrl` 指向远程地址的版本，则桌面壳本身无需 Node.js。

## 常见问题

**Q: 提示无法连接 / 一直等待？**
菜单「帮助 → 打开日志目录」查看当天日志，确认 DSH 服务实际输出。DSH 默认端口 3080，但以终端输出为准；端口不一致时改 `config.json` 的 `targetUrl`。

**Q: DSH 已经在别的方式启动了（如服务器部署）？**
把 `targetUrl` 改为实际地址，`autoStartServer` 设为 `false` 即可，壳只负责渲染。

**Q: 关闭窗口后服务会停吗？**
会。由壳拉起的服务在退出时被整组停止，不留后台残留。若希望服务常驻，请自行以服务方式部署 DSH。

**Q: 想改图标/名称？**
替换 `assets/icon.png`（建议 ≥ 512×512 正方形），修改 `package.json` 的 `productName` 后重新打包。

**Q: 安全性？**
壳本身不收集任何数据、不含遥测；页面流量直连 DSH 服务。注意：DSH Web UI 本身无鉴权（官方已知设计），请勿将服务直接暴露到公网。
