# DS Harness Desktop (dsh-desktop)

**English** | [简体中文](./README.zh-CN.md)

Run the [DS Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) web UI in a desktop window on Windows, macOS, or Linux. [Download the latest release](https://github.com/WXH666-bit/dsh-desktop/releases/latest).

- Launch DS Harness from its own app icon and work in a dedicated window without a browser address bar.
- Electron renders the web UI using Chromium. The DSH backend stays unchanged.
- Let the app start a local `dsh web` service, or set `targetUrl` to connect to a remote deployment.

```text
Open DS Harness
       │
       ▼
Check the target URL ──── DSH is already running ────┐
       │                                             │
       ▼                                             │
Start local DSH if needed and enabled                │
       │                                             │
       ▼                                             ▼
Wait for the service ──────────────────▶ Authenticate if needed
                                                     │
                                                     ▼
                                           Open the DSH web UI
```

## Project structure

```text
dsh-desktop/
├── main.js                # Electron main process, windows, services, tray and menus
├── preload.js             # Bridge between the startup screen and the main process
├── loading.html           # Startup screen shown while connecting
├── loading.css            # Light and dark themes, plus mascot animations
├── loading.js             # Connection state, authentication and launch options
├── runtime-helpers.js     # Runtime selection and validation shared with tests
├── config.json            # Deployment and window defaults
├── assets/
│   ├── icon.png           # In-app icon
│   └── loading-mascot.png # Original whale mascot artwork (RGBA)
└── package.json           # Dependencies and electron-builder configuration
```

## Run locally

To develop the desktop app, install [Node.js](https://nodejs.org/) 22.12.0 or later. Each DSH release has its own Node.js requirements, listed in the package’s `engines.node` field.

From the project root, run the following commands.

```bash
npm install     # Install Electron and the build tools
npm start       # Start the desktop app
```

The startup screen shows the steps needed for your connection. Click the whale mascot to say hello. Animations respect your system’s reduced motion setting. The app opens the workspace as soon as DSH is ready. If startup takes more than four seconds, expand **Startup details** (启动详情) to see the current step and elapsed time.

**Choosing a local installation**

The app checks the target URL, proxy settings, and available DSH installations. If it needs to start DSH and cannot find a suitable installation, it offers two options.

- **Install globally** (安装到全局) runs `npm install -g @deepseek-ai/dsh@<version>`. This may require administrator privileges and affects other programs that use the global `dsh` command.
- **Download to the npx cache** (下载到 npx 缓存) keeps a pinned version in the user’s cache without installing a global command.

Automatic mode tries your saved preference first. If you have no preference, it looks for a verified, pinned npx version before trying the global installation.

**Installing and updating DSH**

In **Settings** (设置), select **Check for updates** (检查更新) under **DSH launch method**. This checks the latest version without changing your installation. If a compatible newer version is available, select **Update DSH** (更新 DSH) to install that exact version. You can restart DS Harness now or later.

For first installs and updates, the app reads the release metadata with `npm view @deepseek-ai/dsh@latest version engines --json --prefer-online`. It checks the Node.js version used by npm with `npm version --json` when required. If the versions are incompatible, the app shows the current Node.js version and the required range.

In npx mode, the app verifies the downloaded version with `--offline` before recording it in the manifest under `userData`. Subsequent launches use that pinned version offline.

If DSH exits before it is ready, the startup screen shows the exit code, the end of the standard error output, and any file paths reported by DSH, including configuration errors under `~/.dsh`.

**Desktop app updates**

Supported builds check for updates after launch. You can also check under **App updates** (应用更新). Select **Download update** (下载更新) to start downloading, then **Restart and install** (重启并安装) to apply it. If you choose **Later** (稍后), closing the app will not install the update.

**Network settings**

In **Settings** (设置), select **Update proxy** (更新代理) or **npm registry** (npm 镜像) to edit the address. Clear the field and save to restore the default.

The default registry mirror is `https://registry.npmmirror.com`. It applies only to direct DSH downloads through npm or npx. If the app detects or inherits a proxy, it keeps that proxy and leaves the registry unchanged. If it cannot confirm a direct connection, it keeps the existing network settings.

## Configuration (`config.json`)

| Field | Default | Description |
| --- | --- | --- |
| `targetUrl` | `http://127.0.0.1:3080` | URL of the DSH web UI. For a remote deployment, enter the server URL, such as `https://dsh.example.com`. |
| `autoStartServer` | `true` | Start DSH when the target is local and the service is unavailable. Set this to `false` for a remote deployment. |
| `serverCommand` | `npx -y @deepseek-ai/dsh web --no-open` | Both the default command and the older form without `--no-open` respect your launch preference. A custom command overrides it. |
| `serverCwd` | `""` | Working directory for the service. An empty value uses your home directory. |
| `serverTimeout` | `600` | Maximum time in seconds to wait for the service to become ready. |
| `windowTitle` | `DS Harness` | Window title. |
| `width` / `height` | `1400` / `900` | Initial window size. The app remembers subsequent changes. |
| `minWidth` / `minHeight` | `960` / `600` | Minimum window size. |
| `zoomLevel` | `0` | Page zoom. `0` gives 100%, `1` gives 120%, and `-1` gives about 83%. |
| `userAgent` | `"auto"` | `"auto"` removes the Electron identifier. Use `""` for the default user agent or supply a custom string. |
| `closeToTray` | `false` | Legacy field. Choose **Quit app** (退出应用) or **Minimize to tray** (最小化到托盘) in Settings. The app saves the choice as `closeAction` in `userData/settings.json`. |
| `allowDevtools` | `true` | Allow F12 to open Developer Tools. Consider setting this to `false` for distribution. |

The app also stores the launch method, update proxy, and `npmRegistry` in `userData/settings.json`. The registry setting only affects direct npm and npx downloads of DSH.

**Where to find `config.json`**

- **Development** — `config.json` in the project root
- **Installed app** — `resources/config.json` under the installation directory
- **Portable app** — `config.json` next to the executable

Use **Help → Open configuration folder** (帮助 → 打开配置文件所在目录) to locate the active file. Restart the app after editing it.

## Build and distribute

### GitHub Actions

Update the version in `package.json` and `package-lock.json` and push the changes to `main`. In [Build & Release](https://github.com/WXH666-bit/dsh-desktop/actions/workflows/build.yml), select **Run workflow**.

By default, the workflow builds the packages and keeps them in the run’s **Artifacts** section for seven days. To publish, run the workflow on `main` with the **publish** option enabled. It creates a version tag and a [GitHub Release](https://github.com/WXH666-bit/dsh-desktop/releases) for that commit.

You can also trigger publication by pushing a tag that matches the package version, such as `v1.2.6`. Use one publishing method per version. The workflow publishes the installers and update metadata together after tests and packaging succeed on Windows, macOS, and Linux.

### Local builds

```bash
npm run dist:win     # Windows NSIS installer and portable executable
npm run dist:mac     # macOS DMG and ZIP for x64 and arm64
npm run dist:linux   # Linux AppImage and DEB
npm run dist         # Default targets for the current platform
```

Build Windows packages on Windows and macOS packages on a Mac. The output goes to `release/`.

| Platform | Files |
| --- | --- |
| Windows x64 | `dsh-desktop-x.x.x-nsis-x64.exe` (installer) and `dsh-desktop-x.x.x-portable-x64.exe` (portable) |
| macOS DMG | `dsh-desktop-x.x.x-mac-dmg-x64.dmg` and the corresponding `arm64` build |
| macOS ZIP | `dsh-desktop-x.x.x-mac-x64.zip` and the corresponding `arm64` build |
| Linux x64 | `dsh-desktop-x.x.x-linux-appimage-x86_64.AppImage` and `dsh-desktop-x.x.x-linux-deb-amd64.deb` |

The current macOS builds are unsigned and require manual updates.

To start DSH locally, users need a compatible Node.js installation. Run `npm view @deepseek-ai/dsh@latest engines.node` to check the requirement for the latest DSH release. Users connecting to a remote DSH server can run the packaged desktop app without installing Node.js.

## FAQ

**Why does the app keep waiting or report a connection error?**

Open **Help → Open log folder** (帮助 → 打开日志目录) and check today’s log for the address reported by DSH. The default port is `3080`. If DSH reports a different port, update `targetUrl` in `config.json`.

**What if DSH is already running elsewhere?**

Set `targetUrl` to the service URL and `autoStartServer` to `false`. The app will connect to that service.

**Does closing the window stop DSH?**

If you choose **Quit app**, the app stops the local DSH service it started. If you choose **Minimize to tray**, that service keeps running until you quit the app. Services started independently keep running in either case.

**How do I change the icon or app name?**

Replace `assets/icon.png` with a square image of at least 512 × 512 pixels. Update the platform icons in `assets/icon.ico`, `assets/icon.icns`, or `assets/linux-icons/` as appropriate. Edit `productName` in `package.json` and `windowTitle` in `config.json`, then rebuild.

**How does the app handle privacy and authentication?**

The desktop app collects no telemetry. Web traffic goes directly to the DSH service. Recent DSH versions use a startup token and a signed cookie for browser authentication. Older versions may lack authentication. Avoid exposing the service directly to the public internet.

## Browser authentication and existing services

When the app starts DSH, it looks for an authentication URL in the startup output. It only accepts URLs from the same origin as `targetUrl`. It exchanges the token for a cookie in the window’s Electron session before opening the workspace. The app keeps the authentication URL out of readiness checks and saved settings, and redacts tokens in logs. Older versions that require no authentication can open directly.

If DSH is already running at the target URL, the app reuses it. A valid session cookie lets you connect immediately. If authentication is required, paste the full URL printed by the running `dsh web` process into **DSH authentication URL** (DSH 认证地址) on the startup screen.

The app leaves externally started services running. An ordinary HTTP 401 response, a page from another service, or an unexpected response does not count as a ready DSH instance.

The launch preference only applies when the app needs to start a local service. Automatic mode tries the other method if the preferred one is unavailable. Selecting global or npx explicitly limits detection to that method. If it is missing, the app asks how to install DSH. The Settings page lists the active connection and the detected local installation separately.

## Regression tests

- `npm test` checks runtime selection, version pinning, authentication URL validation, and service detection.
- `npm run test:connection` uses a hidden Electron window and an isolated in-memory session to test authentication cookies, navigation, session reuse, and compatibility with older DSH versions. It leaves your local DSH credentials untouched.
