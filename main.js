/**
 * DS Harness Desktop — 桌面壳主进程
 *
 * 原理：Electron 内嵌 Chromium 渲染 DSH Web UI（默认 http://127.0.0.1:3080）。
 * 若目标是本机地址且服务未启动，可选自动执行 `npx @deepseek-ai/dsh web`
 * 拉起服务，等待就绪后再进入主界面；远程部署时直接填服务器地址即可。
 */
const { app, BrowserWindow, Tray, Menu, shell, dialog, nativeImage, clipboard, ipcMain, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { autoUpdater } = require('electron-updater');

// ---------------- 配置 ----------------
const DEFAULT_CONFIG = {
  targetUrl: 'http://127.0.0.1:3080',            // DSH Web UI 地址（本地默认 3080；远程部署填服务器地址）
  autoStartServer: true,                          // 目标为本机地址且未就绪时，自动执行 serverCommand
  serverCommand: 'npx -y @deepseek-ai/dsh web',   // 拉起 DSH 服务的命令
  serverCwd: '',                                  // 服务工作目录（默认用户主目录）
  serverTimeout: 600,                             // 等待服务就绪的上限（秒）；首次 npx 拉包可能较久
  windowTitle: 'DS Harness',
  width: 1400,
  height: 900,
  minWidth: 960,
  minHeight: 600,
  zoomLevel: 0,                                   // 启动页面缩放（0 为 100%，1 为 120%，-1 为 83%）
  userAgent: 'auto',                              // 'auto'=隐藏 Electron 标识；''=完全默认；或填自定义 UA
  closeToTray: false,                             // 关闭窗口时最小化到托盘（而非退出）
  allowDevtools: true                             // 允许 F12 打开 DevTools（对外分发建议设为 false）
};

function resolveConfigPath() {
  const candidates = [
    // 便携版：exe 同目录
    app.isPackaged ? path.join(path.dirname(process.execPath), 'config.json') : '',
    // 安装版：resources 目录（extraResources）
    process.resourcesPath ? path.join(process.resourcesPath, 'config.json') : '',
    // 开发模式：项目根目录
    path.join(__dirname, 'config.json')
  ].filter(Boolean);
  for (const p of candidates) if (fs.existsSync(p)) return p;
  return candidates[candidates.length - 1];
}

const CONFIG_PATH = resolveConfigPath();
let config = { ...DEFAULT_CONFIG };
try {
  config = { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')) };
} catch (e) {
  console.warn('读取 config.json 失败，使用默认配置：', e.message);
}

// ---------------- 应用更新（electron-updater + GitHub Releases） ----------------
autoUpdater.autoDownload = false; // 由用户在设置页确认后再下载
autoUpdater.autoInstallOnAppQuit = true;

// ---------------- 代理检测与应用 ----------------
const PROXY_CANDIDATES = [
  'http://127.0.0.1:7890',   // Clash 系
  'http://127.0.0.1:7897',   // Clash Verge rev 默认
  'http://127.0.0.1:10809',  // v2rayN http
  'http://127.0.0.1:1080',   // 通用 socks 常见端口
  'http://127.0.0.1:8888',   // Fiddler 等
  'http://127.0.0.1:8118'    // Privoxy
];

async function testProxy(proxyUrl, timeoutMs = 2500) {
  const { session, net } = require('electron');
  // 应用尚未就绪时无法测试
  if (!app.isReady()) return false;
  let ses = null;
  try {
    // 固定分区复用同一会话，避免随机分区在内存中累积
    ses = session.fromPartition('proxy-test');
    await ses.setProxy({ proxyRules: proxyUrl });
    return await new Promise((resolve) => {
      const t = setTimeout(() => { try { req.abort(); } catch {} resolve(false); }, timeoutMs);
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; clearTimeout(t); resolve(v); } };
      const req = net.request({ url: 'https://api.github.com', session: ses });
      req.setHeader('User-Agent', 'dsh-desktop');
      req.on('response', (res) => done(res.statusCode < 500));
      req.on('error', () => done(false));
      req.end();
    });
  } catch {
    return false;
  } finally {
    try { if (ses) ses.clearStorageData(); } catch { /* ignore */ }
  }
}

// 依次：用户手填 → 环境变量 → 系统代理(注册表) → 常见本地端口探测
async function detectProxy() {
  // 1) 环境变量
  const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (envProxy && (await testProxy(envProxy))) return { proxy: envProxy, source: '环境变量' };
  // 2) Windows 注册表里的系统代理
  if (process.platform === 'win32') {
    const sysProxy = await new Promise((resolve) => {
      const p = spawn('reg', ['query', 'HKCU\\Internet Settings', '/v', 'ProxyServer'], { windowsHide: true });
      let out = '';
      p.stdout.on('data', (d) => { out += String(d); });
      p.on('error', () => resolve(''));
      p.on('close', () => {
        const m = out.match(/ProxyServer\s+REG_SZ\s+(\S+)/);
        resolve(m ? m[1] : '');
      });
    });
    if (sysProxy) {
      // 注册表值可能是 host:port 形式，补全协议
      const normalized = /^https?:\/\//.test(sysProxy) ? sysProxy : 'http://' + sysProxy;
      if (await testProxy(normalized)) return { proxy: normalized, source: '系统代理' };
    }
  }
  // 3) 常见本地代理端口逐个试
  for (const candidate of PROXY_CANDIDATES) {
    if (await testProxy(candidate)) return { proxy: candidate, source: '本地端口探测' };
  }
  return { proxy: '', source: '' };
}

let activeProxy = ''; // 当前生效的代理
function applyProxy(proxyUrl) {
  activeProxy = proxyUrl || '';
  try {
    if (proxyUrl) {
      // electron-updater 的网络会话走该代理；主窗口会话不受影响（DSH 页面直连本地服务）
      autoUpdater.netSession.setProxy({ proxyRules: proxyUrl });
    } else {
      autoUpdater.netSession.setProxy({}); // 清除，回退系统默认
    }
    log('更新代理已应用:', proxyUrl || '(无)');
  } catch (e) {
    log('应用代理失败:', e.message);
  }
}

let updateWin = null; // 接收更新进度事件的窗口

let updating = false; // 防止检查/下载重入
async function ensureProxy() {
  // 手填优先；与当前生效的不同则重新应用；无手填且未应用过则自动检测
  const manual = (userSettings.proxy || '').trim();
  if (manual) {
    if (manual !== activeProxy) applyProxy(manual);
    return;
  }
  if (!activeProxy) {
    const detected = await detectProxy();
    if (detected.proxy) applyProxy(detected.proxy);
  }
}
async function checkForUpdatesWithProxy() {
  await ensureProxy();
  return autoUpdater.checkForUpdates();
}
function sendUpdateEvent(channel, payload) {
  const targets = [updateWin, mainWindow];
  for (const w of targets) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send(channel, payload); } catch { /* ignore */ }
    }
  }
}

autoUpdater.on('checking-for-update', () => sendUpdateEvent('update-status', { state: 'checking' }));
autoUpdater.on('update-available', (info) =>
  sendUpdateEvent('update-status', { state: 'available', version: info.version, releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : '' })
);
autoUpdater.on('update-not-available', (info) =>
  sendUpdateEvent('update-status', { state: 'not-available', version: info.currentVersion })
);
autoUpdater.on('download-progress', (p) =>
  sendUpdateEvent('update-status', { state: 'downloading', percent: p.percent, transferred: p.transferred, total: p.total })
);
autoUpdater.on('update-downloaded', (info) =>
  sendUpdateEvent('update-status', { state: 'downloaded', version: info.version })
);
autoUpdater.on('error', (err) =>
  sendUpdateEvent('update-status', { state: 'error', message: err ? err.message || String(err) : '未知错误' })
);

// ---------------- 用户设置（userData，可写；覆盖 config.json 默认值） ----------------
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
const DEFAULT_SETTINGS = {
  loginItem: false,        // 开机自启动
  closeAction: 'exit',     // 'exit'=退出进程 | 'tray'=最小化到托盘
  serverMode: 'npx',       // 'npx'=npx -y @deepseek-ai/dsh web | 'global'=dsh web（需全局安装）
  proxy: ''                // 更新用的代理地址（如 http://127.0.0.1:7890）；空=自动检测
};
let userSettings = { ...DEFAULT_SETTINGS };
try {
  userSettings = { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')) };
} catch { /* 首次运行无此文件 */ }

function saveSettings() {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(userSettings, null, 2));
  } catch (e) {
    log('保存设置失败:', e.message);
  }
}

// 根据服务模式返回实际启动命令
function effectiveServerCommand() {
  return userSettings.serverMode === 'global'
    ? 'dsh web'
    : (config.serverCommand || DEFAULT_CONFIG.serverCommand);
}

// 应用开机自启动设置
function applyLoginItem() {
  try {
    app.setLoginItemSettings({ openAtLogin: !!userSettings.loginItem });
  } catch (e) {
    log('设置开机自启动失败:', e.message);
  }
}
function getLoginItemStatus() {
  try { return app.getLoginItemSettings().openAtLogin; } catch { return false; }
}

// ---------------- 日志 ----------------
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, `dsh-desktop-${new Date().toISOString().slice(0, 10)}.log`);
function log(...args) {
  const line = `[${new Date().toLocaleString()}] ${args.join(' ')}`;
  fs.appendFile(LOG_FILE, line + '\n', () => {});
  console.log(line);
}
// 启动时清理超过 30 天的旧日志
function cleanOldLogs(maxAgeDays = 30) {
  try {
    const cutoff = Date.now() - maxAgeDays * 86400_000;
    for (const f of fs.readdirSync(LOG_DIR)) {
      const p = path.join(LOG_DIR, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

// ---------------- 窗口状态记忆 ----------------
const STATE_FILE = path.join(app.getPath('userData'), 'window-state.json');
function loadWindowState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')); } catch { return {}; }
}
function saveWindowState(win) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(win.getNormalBounds()));
  } catch { /* ignore */ }
}

// 防抖保存窗口状态（拖拽/缩放时 resize/move 高频触发，避免同步 IO 卡顿）
let saveStateTimer = null;
function scheduleSaveWindowState(win) {
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveStateTimer = null;
    if (win && !win.isDestroyed()) saveWindowState(win);
  }, 500);
}

// 校验保存的窗口位置是否落在任一显示器内，避免拔掉显示器后窗口“消失”
function isBoundsVisible(bounds) {
  if (!bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) return false;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return (
      bounds.x + bounds.width > a.x + 80 &&
      bounds.y + bounds.height > a.y + 80 &&
      bounds.x < a.x + a.width - 80 &&
      bounds.y < a.y + a.height - 80
    );
  });
}
function loadValidWindowState() {
  const saved = loadWindowState();
  return isBoundsVisible(saved)
    ? saved
    : { width: config.width, height: config.height }; // 无效时回退默认尺寸（居中）
}

// ---------------- 工具 ----------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isLocalUrl(u) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(u);
}

async function checkServer(urlStr, timeoutMs = 3000) {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    const res = await fetch(urlStr, { signal: ac.signal, redirect: 'follow' });
    clearTimeout(t);
    return res.status < 500;
  } catch {
    return false;
  }
}

function getIconPath() {
  const p = path.join(__dirname, 'assets', 'icon.png');
  return fs.existsSync(p) ? p : undefined;
}

// ---------------- DSH 服务管理 ----------------
let serverProc = null;

function startServer() {
  if (serverProc) return;
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'cmd' : 'sh';
  const command = effectiveServerCommand(); // 按用户选择的服务模式决定启动命令
  const args = isWin ? ['/c', command] : ['-lc', command];
  const label = userSettings.serverMode === 'global' ? '[dsh:global]' : '[dsh:npx]';
  try {
    // Unix 下 detached 形成独立进程组，便于退出时整组清理
    serverProc = spawn(cmd, args, {
      cwd: config.serverCwd || app.getPath('home'),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: !isWin,
      env: { ...process.env }
    });
    serverProc.stdout.on('data', (d) => log(label, String(d).trim()));
    serverProc.stderr.on('data', (d) => log(label + ':err', String(d).trim()));
    serverProc.on('error', (e) => { log(label, '启动失败:', e.message); serverProc = null; });
    serverProc.on('exit', (code) => { log(label, '进程退出:', code); serverProc = null; });
    log('已执行启动命令:', command);
  } catch (e) {
    log('启动命令 spawn 异常:', e.message);
  }
}

function killServer() {
  if (!serverProc) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(serverProc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-serverProc.pid, 'SIGTERM'); // 杀整个进程组
    }
  } catch (e) {
    log('停止服务进程时出错:', e.message);
  }
  serverProc = null;
}

// ---------------- 主窗口 ----------------
let mainWindow = null;
let tray = null;

function createWindow() {
  const saved = loadValidWindowState();
  mainWindow = new BrowserWindow({
    width: saved.width || config.width,
    height: saved.height || config.height,
    x: Number.isFinite(saved.x) ? saved.x : undefined,
    y: Number.isFinite(saved.y) ? saved.y : undefined,
    minWidth: config.minWidth,
    minHeight: config.minHeight,
    title: config.windowTitle,
    backgroundColor: '#0b1220', // 深色底，避免启动白屏闪烁
    icon: getIconPath(),
    show: false,
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      zoomFactor: Math.pow(1.2, config.zoomLevel || 0)
    }
  });

  // UA 处理：默认隐藏 Electron 标识，避免部分 Web 应用做 UA 检测
  if (config.userAgent === 'auto') {
    const ua = mainWindow.webContents
      .getUserAgent()
      .replace(/\s?Electron\/[\d.]+/i, '')
      .replace(/\s?dsh-desktop\/[\d.]+/i, '');
    mainWindow.webContents.setUserAgent(ua);
  } else if (config.userAgent) {
    mainWindow.webContents.setUserAgent(config.userAgent);
  }

  // 新窗口/外部链接 → 系统默认浏览器打开
  mainWindow.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:/i.test(u)) shell.openExternal(u);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('resize', () => scheduleSaveWindowState(mainWindow));
  mainWindow.on('move', () => scheduleSaveWindowState(mainWindow));
  mainWindow.on('close', (e) => {
    if (userSettings.closeAction === 'tray' && !app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    } else {
      saveWindowState(mainWindow);
    }
  });

  // 渲染进程崩溃 → 指数退避自动恢复，连续崩溃过多则停止并提示
  let crashCount = 0;
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    crashCount++;
    const delay = Math.min(1000 * Math.pow(2, crashCount - 1), 30000); // 1s,2s,4s...上限30s
    if (crashCount > 5) {
      log(`渲染进程连续崩溃 ${crashCount} 次，已停止自动恢复。原因: ${details.reason}`);
      sendStatus('error', '页面多次异常崩溃，已停止自动恢复。\n请点击「重试连接」重新加载。');
      return;
    }
    log('渲染进程异常:', details.reason, `，${delay / 1000} 秒后自动重载（第 ${crashCount} 次）`);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.reload();
    }, delay);
  });
  // 正常加载成功后清零崩溃计数
  mainWindow.webContents.on('did-finish-load', () => { crashCount = 0; });

  buildMenu();
  createTray();
  loadWithConnectFlow();
}

// 连接流程：等待页 → 服务就绪 → 进入 DSH
let connecting = false;
async function loadWithConnectFlow() {
  // 互斥：连接进行中忽略重复触发（如轮询等待期间多次点击「重试连接」）
  if (connecting) {
    log('连接流程已在进行中，忽略本次请求');
    return;
  }
  connecting = true;
  try {
    await mainWindow.loadFile(path.join(__dirname, 'loading.html'));
    sendStatus('checking', '正在连接 DS Harness…');

    let ok = await checkServer(config.targetUrl);

    if (!ok && config.autoStartServer && isLocalUrl(config.targetUrl)) {
      sendStatus('starting', '正在启动 DS Harness 服务…\n首次运行需要下载依赖，可能需要几分钟，请耐心等待');
      startServer();
      const deadline = Date.now() + (Number(config.serverTimeout) || 600) * 1000;
      while (Date.now() < deadline && !app.isQuitting && mainWindow && !mainWindow.isDestroyed()) {
        await sleep(2000);
        ok = await checkServer(config.targetUrl);
        if (ok) break;
      }
    }

    // 等待期间窗口可能已被关闭（macOS 关窗不退出）
    if (!mainWindow || mainWindow.isDestroyed()) return;

    if (ok) {
      sendStatus('ready', '连接成功，正在进入…');
      await mainWindow.loadURL(config.targetUrl).catch((err) => {
        log('loadURL 失败:', err.message);
        if (!mainWindow.isDestroyed()) sendStatus('error', '页面加载失败：' + err.message);
      });
    } else {
      sendStatus(
        'error',
        `无法连接 ${config.targetUrl}\n\n` +
          `常见原因：\n` +
          `1) DSH 服务未启动或仍在下载依赖\n` +
          `2) 服务实际端口与配置不一致（DSH 默认 3080，以终端输出为准）\n` +
          `3) 远程部署地址不可达\n\n` +
          `可修改配置文件后点击「重试连接」。`
      );
    }
  } finally {
    connecting = false;
  }
}

function sendStatus(kind, text) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('conn-status', { kind, text });
  }
  log('[status]', kind, text.replace(/\n/g, ' | '));
}

// ---------------- 菜单 / 托盘 ----------------
function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { type: 'separator' },
            { role: 'quit' }
          ]
        }]
      : []),
    {
      label: '文件',
      submenu: [
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', click: () => { if (mainWindow) mainWindow.reload(); } },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(config.allowDevtools ? [{ role: 'toggleDevTools' }] : [])
      ]
    },
    {
      label: '帮助',
      submenu: [
        { label: '打开配置文件所在目录', click: () => shell.showItemInFolder(CONFIG_PATH) },
        { label: '打开日志目录', click: () => shell.openPath(LOG_DIR) },
        { label: '复制当前配置路径', click: () => clipboard.writeText(CONFIG_PATH) },
        { type: 'separator' },
        {
          label: '关于',
          click: () =>
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于',
              message: 'DS Harness 桌面版',
              detail:
                '桌面壳：内嵌浏览器内核渲染 DSH Web UI\n' +
                '目标地址：' + config.targetUrl + '\n' +
                '配置文件：' + CONFIG_PATH
            })
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  try {
    const iconPath = getIconPath();
    const img = iconPath
      ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
      : nativeImage.createEmpty();
    tray = new Tray(img);
    tray.setToolTip('DS Harness');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
        { label: '设置…', click: () => createSettingsWindow() },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ])
    );
    tray.on('click', () => {
      if (mainWindow) {
        if (mainWindow.isVisible()) mainWindow.focus();
        else mainWindow.show();
      }
    });
  } catch (e) {
    log('托盘创建失败:', e.message);
  }
}

// ---------------- 设置窗口 ----------------
let settingsWindow = null;

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 540,
    height: 720,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'DS Harness 设置',
    backgroundColor: '#0b1220',
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });
  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  settingsWindow.on('closed', () => { settingsWindow = null; });
}

// 探测全局安装的 dsh（跑 dsh --version）
async function detectGlobalDsh() {
  const isWin = process.platform === 'win32';
  return new Promise((resolve) => {
    const proc = spawn(isWin ? 'cmd' : 'sh', isWin ? ['/c', 'dsh --version'] : ['-lc', 'dsh --version'], {
      windowsHide: true,
      timeout: 10000
    });
    let out = '';
    proc.stdout?.on('data', (d) => { out += String(d); });
    proc.stderr?.on('data', (d) => { out += String(d); });
    proc.on('error', () => resolve({ found: false, version: '' }));
    proc.on('close', (code) => resolve({ found: code === 0, version: out.trim().split('\n')[0] || '' }));
  });
}

// 全局更新 DSH：npm install -g @deepseek-ai/dsh@latest，输出流式回传给设置窗口
function updateGlobalDsh(onData, onDone) {
  const isWin = process.platform === 'win32';
  const cmdText = 'npm install -g @deepseek-ai/dsh@latest';
  const proc = spawn(isWin ? 'cmd' : 'sh', isWin ? ['/c', cmdText] : ['-lc', cmdText], {
    cwd: app.getPath('home'),
    windowsHide: true
  });
  proc.stdout?.on('data', (d) => onData(String(d)));
  proc.stderr?.on('data', (d) => onData(String(d)));
  proc.on('error', (e) => onDone(false, e.message));
  proc.on('close', (code) => onDone(code === 0, `退出码 ${code}`));
}

// ---------------- IPC ----------------
ipcMain.handle('retry-connect', () => { loadWithConnectFlow(); });
ipcMain.handle('open-config-folder', () => { shell.showItemInFolder(CONFIG_PATH); });
ipcMain.handle('get-target-url', () => config.targetUrl);
ipcMain.handle('app:get-version', () => app.getVersion());

// 设置相关
ipcMain.handle('settings:get', () => ({
  settings: userSettings,
  loginItemActual: getLoginItemStatus(),
  closeToTrayLegacy: config.closeToTray // 兼容提示：config.json 的旧字段已由设置界面取代
}));
ipcMain.handle('settings:set', (_e, patch) => {
  const prevMode = userSettings.serverMode;
  userSettings = { ...userSettings, ...(patch || {}) };
  saveSettings();
  applyLoginItem();
  // 服务模式变化且正在轮询/已连接时提示用户重启应用生效
  return { ok: true, modeChanged: prevMode !== userSettings.serverMode };
});
ipcMain.handle('dsh:detect', () => detectGlobalDsh());
ipcMain.handle('dsh:update:start', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  updateGlobalDsh(
    (chunk) => { if (win && !win.isDestroyed()) win.webContents.send('dsh-update-log', chunk); },
    (ok, msg) => { if (win && !win.isDestroyed()) win.webContents.send('dsh-update-done', { ok, msg }); }
  );
  return { started: true };
});

// 应用更新相关
ipcMain.handle('app-update:set-window', (e) => { updateWin = BrowserWindow.fromWebContents(e.sender); });
ipcMain.handle('app-update:check', async () => {
  try {
    if (updating) return { ok: false, message: '更新检查进行中' };
    updating = true;
    try {
      await checkForUpdatesWithProxy();
      return { ok: true };
    } finally {
      updating = false;
    }
  } catch (err) {
    return { ok: false, message: err.message };
  }
});
ipcMain.handle('app-update:download', () => autoUpdater.downloadUpdate());
ipcMain.handle('app-update:install', () => {
  app.isQuitting = true;
  killServer();
  autoUpdater.quitAndInstall(false, true); // 不强制静默，运行安装向导
});

// 代理设置
ipcMain.handle('proxy:detect', async (_e, force) => {
  // force=true 忽略缓存重新探测；否则手填优先
  const manual = (userSettings.proxy || '').trim();
  if (manual && !force) {
    const ok = await testProxy(manual);
    return { proxy: manual, source: '手动指定', usable: ok };
  }
  const detected = await detectProxy();
  return {
    proxy: detected.proxy,
    source: detected.source || '未检测到可用代理',
    usable: !!detected.proxy
  };
});

// ---------------- 生命周期 ----------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    cleanOldLogs();
    applyLoginItem();
    createWindow();
    // 启动后 10 秒静默检查更新（走代理检测逻辑；仅检查，不自动下载）
    if (app.isPackaged) {
      setTimeout(async () => {
        try { await checkForUpdatesWithProxy(); } catch { /* 静默失败 */ }
      }, 10_000);
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else if (mainWindow) mainWindow.show();
    });
  });

  app.on('before-quit', () => { app.isQuitting = true; });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('quit', () => {
    // 退出桌面壳时停止由它拉起的 DSH 服务（整进程组）
    killServer();
  });
}
