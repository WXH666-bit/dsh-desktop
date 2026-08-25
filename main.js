/**
 * DS Harness Desktop — 桌面壳主进程
 *
 * 原理：Electron 内嵌 Chromium 渲染 DSH Web UI（默认 http://127.0.0.1:3080）。
 * 若目标是本机地址且服务未启动，可选自动执行 `npx @deepseek-ai/dsh web`
 * 拉起服务，等待就绪后再进入主界面；远程部署时直接填服务器地址即可。
 */
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  shell,
  dialog,
  nativeImage,
  clipboard,
  ipcMain,
  screen,
  Notification,
  autoUpdater: electronAutoUpdater
} = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { autoUpdater } = require('electron-updater');
const {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  normalizeServerMode,
  isExplicitServerCommand,
  parseCommandLine,
  buildNpxArgs,
  isValidPinnedRuntimeManifest,
  selectRuntimeStrategy,
  createConnectionStatus,
  connectionPhaseProgress,
  getPhaseElapsedMs,
  formatChildFailure,
  maskSensitiveText,
  buildProxyEnvironment,
  validateSettingsPatch,
  parseWindowsProxyRegistry,
  determineUpdateCapability,
  logFileName,
  isLiveHandle,
  shouldCreateTray,
  createOnceCompletion,
  createScopedNavigationAuthorizer,
  decideUpdateOperationLock,
  isChildProcessRunning,
  resolveStoppedChildReference,
  shouldDeferQuit,
  evaluateQuitCleanup,
  resetFailedUpdaterInstallFlag
} = require('./runtime-helpers');

const ELECTRON_UPDATER_VERSION = (() => {
  try {
    return require('electron-updater/package.json').version || '';
  } catch {
    return '';
  }
})();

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

const PAGE_URLS = Object.freeze({
  loading: pathToFileURL(path.join(__dirname, 'loading.html')).href,
  settings: pathToFileURL(path.join(__dirname, 'settings.html')).href
});

// electron-updater 6.8.9 会按运行时平台/资源目录选择具体 updater：
// Windows=NsisUpdater，Linux 默认 AppImageUpdater，resources/package-type=deb
// 时切换为 DebUpdater。能力判断必须复用这些运行时事实，不能只看平台名，
// 否则会把 Linux 的目录包、rpm 或 deb 错判成可更新。
function readLinuxPackageType() {
  if (process.platform !== 'linux' || !process.resourcesPath) return '';
  try {
    const identityPath = path.join(process.resourcesPath, 'package-type');
    if (!fs.existsSync(identityPath)) return '';
    return fs.readFileSync(identityPath, 'utf8').trim().toLowerCase();
  } catch (e) {
    log('读取 Linux 打包类型失败:', e.message);
    return '';
  }
}

function getElectronUpdaterType() {
  try {
    return autoUpdater && autoUpdater.constructor && autoUpdater.constructor.name
      ? autoUpdater.constructor.name
      : '';
  } catch {
    return '';
  }
}

function getUpdateCapability() {
  return determineUpdateCapability({
    packaged: app.isPackaged,
    platform: process.platform,
    portable: !!(process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE),
    updaterType: getElectronUpdaterType(),
    linuxPackageType: readLinuxPackageType(),
    appImagePath: String(process.env.APPIMAGE || '').trim(),
    // package.json currently has no signing/notarization identity.
    macSigned: false
  });
}

// ---------------- 应用更新（electron-updater + GitHub Releases） ----------------
autoUpdater.autoDownload = false; // 由用户在设置页确认后再下载
autoUpdater.autoInstallOnAppQuit = true;

// ---------------- 代理检测与应用 ----------------
const PROXY_CANDIDATES = [
  'http://127.0.0.1:7890',   // Clash 系
  'http://127.0.0.1:7897',   // Clash Verge rev 默认
  'http://127.0.0.1:10809',  // v2rayN http
  'socks5://127.0.0.1:1080', // 通用 socks 常见端口
  'http://127.0.0.1:8888',   // Fiddler 等
  'http://127.0.0.1:8118'    // Privoxy
];

async function testProxy(proxyUrl, timeoutMs = 2500) {
  const { session, net } = require('electron');
  // 应用尚未就绪时无法测试
  if (!app.isReady()) return false;
  let ses = null;
  try {
    // 固定分区复用同一会话，避免随机分区在内存中累积；切换代理前丢弃旧连接。
    ses = session.fromPartition('proxy-test');
    if (typeof ses.closeAllConnections === 'function') await ses.closeAllConnections();
    await ses.setProxy({ mode: 'fixed_servers', proxyRules: proxyUrl });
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
    try {
      if (ses && typeof ses.closeAllConnections === 'function') await ses.closeAllConnections();
      if (ses) await ses.clearStorageData();
    } catch { /* ignore */ }
  }
}

const WINDOWS_INTERNET_SETTINGS_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';

async function readWindowsSystemProxy() {
  if (process.platform !== 'win32') return '';
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn('reg', ['query', WINDOWS_INTERNET_SETTINGS_KEY], { windowsHide: true });
    } catch {
      resolve('');
      return;
    }
    let out = '';
    proc.stdout?.on('data', (d) => { out += String(d); });
    proc.stderr?.on('data', (d) => { out += String(d); });
    proc.on('error', () => resolve(''));
    proc.on('close', (code) => resolve(code === 0 ? parseWindowsProxyRegistry(out) : ''));
  });
}

// 依次：用户手填 → 环境变量 → 系统代理(注册表) → 常见本地端口探测
async function detectProxy() {
  // 1) 环境变量
  const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (envProxy && (await testProxy(envProxy))) return { proxy: envProxy, source: '环境变量' };
  // 2) Windows 注册表里的系统代理
  if (process.platform === 'win32') {
    const sysProxy = await readWindowsSystemProxy();
    if (sysProxy && (await testProxy(sysProxy))) return { proxy: sysProxy, source: '系统代理' };
  }
  // 3) 常见本地代理端口逐个试
  for (const candidate of PROXY_CANDIDATES) {
    if (await testProxy(candidate)) return { proxy: candidate, source: '本地端口探测' };
  }
  return { proxy: '', source: '' };
}

let activeProxy = ''; // 最近一次成功应用的固定代理；失效时保留，仅由 activeProxyMode 表示不可复用
let activeProxyMode = 'uninitialized'; // uninitialized | manual | auto | system
let proxyApplyQueue = Promise.resolve();
let proxyGeneration = 0;

function currentManualProxy() {
  return String(userSettings.proxy || '').trim();
}

function isCurrentProxyGeneration(generation, manualProxy) {
  return generation === proxyGeneration && currentManualProxy() === manualProxy;
}

async function applyProxy(proxyUrl, mode = 'system', token = null) {
  const normalized = String(proxyUrl || '').trim();
  const requestedMode = normalized ? (mode === 'manual' ? 'manual' : 'auto') : 'system';
  const proxyConfig = normalized
    ? { mode: 'fixed_servers', proxyRules: normalized }
    : { mode: 'system' };
  const run = async () => {
    // A detection can spend several seconds probing candidates.  If a save
    // changed the setting while it was waiting in the queue, do not apply the
    // stale result after the newer manual value.
    if (token && !isCurrentProxyGeneration(token.generation, token.manualProxy)) {
      return { ok: false, stale: true, proxy: activeProxy, mode: activeProxyMode };
    }
    try {
      const ses = autoUpdater.netSession;
      await ses.setProxy(proxyConfig);
      if (typeof ses.closeAllConnections === 'function') await ses.closeAllConnections();
      if (token && !isCurrentProxyGeneration(token.generation, token.manualProxy)) {
        return { ok: false, stale: true, proxy: activeProxy, mode: activeProxyMode };
      }
      // 只有 setProxy 与连接清理都成功后才改变可观测状态。
      activeProxy = normalized;
      activeProxyMode = requestedMode;
      log('更新代理已应用:', maskSensitiveText(normalized || '(系统代理)'), `mode=${requestedMode}`);
      return { ok: true, proxy: normalized, mode: requestedMode };
    } catch (e) {
      const message = e && e.message ? e.message : String(e);
      log('应用代理失败:', message);
      throw e;
    }
  };
  // 同一 updater session 上串行切换，避免清空与设置固定代理交错。
  const next = proxyApplyQueue.then(run, run);
  proxyApplyQueue = next.catch(() => {});
  return next;
}

let updateWin = null; // 接收更新进度事件的窗口

let updating = false; // 防止检查/下载重入
let appUpdateDownloaded = false; // 只有收到 update-downloaded 后才允许安装
let updateInstallRetryable = false;
let updateInstallState = 'idle'; // idle | starting | started | failed-restart
let dshUpdating = false; // 防止全局 DSH 更新并发启动多个 npm 进程
let dshUpdateProc = null; // 全局 DSH 安装子进程；退出/应用更新会检查并终止它
let dshUpdateCompletion = null;
async function ensureProxy() {
  // 手填优先。每轮都捕获设置代数；探测/应用期间若设置发生变化，
  // 丢弃该轮结果并从最新配置重新开始。
  for (;;) {
    const generation = proxyGeneration;
    const manual = currentManualProxy();
    const token = { generation, manualProxy: manual };
    if (manual) {
      if (activeProxyMode === 'manual' && manual === activeProxy) {
        return { ok: true, proxy: activeProxy, mode: 'manual' };
      }
      try {
        const applied = await applyProxy(manual, 'manual', token);
        if (!applied.stale) return applied;
      } catch (err) {
        if (isCurrentProxyGeneration(generation, manual)) throw err;
      }
      continue;
    }

    // 已稳定的自动代理/系统代理可直接复用；清空手填时
    // invalidateProxyState() 会先将状态置为 uninitialized，强制重探测。
    if (activeProxyMode === 'auto' || activeProxyMode === 'system') {
      return { ok: true, proxy: activeProxy, mode: activeProxyMode };
    }
    let detected;
    try {
      detected = await detectProxy();
    } catch (err) {
      if (isCurrentProxyGeneration(generation, manual)) throw err;
      continue;
    }
    if (!isCurrentProxyGeneration(generation, manual)) continue;
    try {
      const applied = detected.proxy
        ? await applyProxy(detected.proxy, 'auto', token)
        : await applyProxy('', 'system', token);
      if (!applied.stale) return { ...applied, source: detected.proxy ? detected.source : '系统代理' };
    } catch (err) {
      if (isCurrentProxyGeneration(generation, manual)) throw err;
    }
  }
}

async function detectProxyForSettings(force) {
  for (;;) {
    const generation = proxyGeneration;
    const manual = currentManualProxy();
    if (manual && !force) {
      const usable = await testProxy(manual);
      if (isCurrentProxyGeneration(generation, manual)) {
        return { proxy: manual, source: '手动指定', mode: 'manual', usable };
      }
      continue;
    }
    const detected = await detectProxy();
    if (isCurrentProxyGeneration(generation, manual)) {
      return {
        proxy: detected.proxy,
        source: detected.source || '未检测到可用代理',
        mode: detected.proxy ? 'auto' : 'system',
        usable: !!detected.proxy
      };
    }
    // A manual save wins over an in-flight forced probe. Report the current
    // value instead of allowing the old auto/system result to reach the UI.
    const latestManual = currentManualProxy();
    if (latestManual) {
      const usable = await testProxy(latestManual);
      if (isCurrentProxyGeneration(proxyGeneration, latestManual)) {
        return { proxy: latestManual, source: '手动指定', mode: 'manual', usable };
      }
    }
    // A cleared value starts a fresh probe under the new generation.
  }
}

async function checkForUpdatesWithProxy() {
  const capability = getUpdateCapability();
  if (!capability.updateSupported) {
    return { ok: false, ...capability, message: capability.updateReason };
  }
  await ensureProxy();
  await autoUpdater.checkForUpdates();
  return { ok: true, ...capability };
}

function invalidateProxyState() {
  // 不在设置变更时抢先改写 updater session；下一次 ensureProxy 会按新配置重配。
  activeProxyMode = 'uninitialized';
  proxyGeneration++;
}

async function applyConfiguredProxy(proxyUrl) {
  invalidateProxyState();
  // 非空手填立即应用；清空手填也在本次保存中重新探测，避免依赖
  // app-update:check（开发模式/便携版可能禁用更新）而留下旧代理状态。
  return await ensureProxy();
}

let lastUpdateStatus = null;
let lastNotifiedAvailableVersion = '';
let trayUpdateVersion = '';

function openSettingsForUpdateNotice() {
  trayUpdateVersion = '';
  const currentTray = tray;
  try { if (isLiveHandle(currentTray)) currentTray.setToolTip('DS Harness'); } catch { /* ignore */ }
  try {
    if (!app.isQuitting) openSettingsWindow();
  } catch (e) { log('打开更新设置失败:', e.message); }
}

function isSettingsWindowVisible() {
  try {
    return isLiveHandle(settingsWindow) && settingsWindow.isVisible()
      && !(typeof settingsWindow.isMinimized === 'function' && settingsWindow.isMinimized());
  } catch { return false; }
}

function showTrayUpdateNotice(status) {
  const currentTray = tray;
  if (!isLiveHandle(currentTray)) {
    if (tray === currentTray) tray = null;
    return false;
  }
  const versionKey = String(status.version || 'available');
  const body = status.version ? `发现新版本 v${status.version}，点击托盘图标打开设置下载` : '发现新版本，点击托盘图标打开设置下载';
  trayUpdateVersion = versionKey;
  try {
    currentTray.setToolTip(`DS Harness — ${body}`);
    if (typeof currentTray.displayBalloon === 'function') {
      currentTray.displayBalloon({ title: 'DS Harness 有可用更新', content: body });
    }
    return true;
  } catch (e) {
    trayUpdateVersion = '';
    log('显示托盘更新提示失败:', e.message);
    return false;
  }
}

function notifyUpdateAvailable(status) {
  const versionKey = String(status.version || 'available');
  if (isSettingsWindowVisible()) {
    // 设置页已直接收到 available 状态，不需要再提示；同一版本后续检查
    // 也不应在用户刚看过设置页后重复弹出通知。
    lastNotifiedAvailableVersion = versionKey;
    return;
  }
  if (versionKey === lastNotifiedAvailableVersion) return;
  let notified = false;
  try {
    if (Notification && typeof Notification.isSupported === 'function' && Notification.isSupported()) {
      const notification = new Notification({
        title: 'DS Harness 有可用更新',
        body: status.version ? `发现新版本 v${status.version}，点击打开设置下载` : '发现新版本，点击打开设置下载',
        icon: getIconPath()
      });
      notification.on('click', openSettingsForUpdateNotice);
      notification.show();
      notified = true;
    }
  } catch (e) {
    log('显示系统更新通知失败:', e.message);
  }
  if (!notified) notified = showTrayUpdateNotice(status);
  if (notified) lastNotifiedAvailableVersion = versionKey;
}

function sendUpdateErrorIfNeeded(result) {
  if (result && !result.ok && result.updateSupported !== false && result.message
    && !(lastUpdateStatus && lastUpdateStatus.state === 'error' && lastUpdateStatus.message === result.message)) {
    sendUpdateEvent('update-status', { state: 'error', message: result.message });
  }
}

function sendUpdateEvent(channel, payload) {
  if (channel === 'update-status') lastUpdateStatus = { ...payload };
  const w = updateWin;
  if (hasLiveWebContents(w)) {
    try { w.webContents.send(channel, payload); } catch { /* ignore */ }
  }
  if (channel === 'update-status' && payload && payload.state === 'available') notifyUpdateAvailable(payload);
}

function getUpdateOperationLock(operation) {
  return decideUpdateOperationLock({
    operation,
    updating,
    dshUpdating: isDshUpdateRunning(),
    installState: updateInstallState
  });
}

// `downloadUpdate()` remains locked until its Promise's finally block.  If
// electron-updater emitted update-downloaded just before that Promise settled,
// replay the downloaded state after releasing the lock so the settings UI can
// safely expose the install action.
function finishAppUpdateOperation() {
  updating = false;
  if (appUpdateDownloaded && lastUpdateStatus && lastUpdateStatus.state === 'downloaded') {
    sendUpdateEvent('update-status', { ...lastUpdateStatus });
  }
}

async function checkAppUpdateOperation() {
  const capability = getUpdateCapability();
  if (!capability.updateSupported) return { ok: false, ...capability, message: capability.updateReason };
  const lock = getUpdateOperationLock('app-check');
  if (!lock.ok) return { ok: false, ...capability, ...lock };

  updating = true;
  try {
    return await checkForUpdatesWithProxy();
  } catch (err) {
    const result = { ok: false, ...capability, message: err && err.message ? err.message : String(err) };
    sendUpdateErrorIfNeeded(result);
    return result;
  } finally {
    finishAppUpdateOperation();
  }
}

function updateInstallFailure(capability, message, installStarted = false, extra = {}) {
  return { ok: false, ...capability, installStarted, message, ...extra };
}

// electron-updater 6.8.9 的 BaseUpdater.quitAndInstall() 返回 void，无法
// 区分 install() 返回 false 与已启动安装器。其运行时实例仍公开提供同步
// install()：该调用返回 true 后才会进入各平台 doInstall() 的成功路径。
// 这里复现 quitAndInstall(false, *) 的 setImmediate(before-quit/app.quit)
// 生命周期，并把应用/服务退出延后到确认 true 之后。
async function startDownloadedUpdateInstall(capability) {
  if (updateInstallState !== 'idle') {
    return updateInstallFailure(
      capability,
      updateInstallState === 'started'
        ? '更新安装已启动'
        : (updateInstallState === 'failed-restart' ? '安装失败；请重启应用后重试' : '更新安装请求进行中'),
      updateInstallState === 'started',
      updateInstallState === 'failed-restart' ? { restartRequired: true } : {}
    );
  }

  const install = autoUpdater && autoUpdater.install;
  if (typeof install !== 'function') {
    return updateInstallFailure(capability, '当前更新器不提供可确认的安装接口');
  }

  updateInstallState = 'starting';
  updateInstallRetryable = false;
  let installed;
  try {
    // quitAndInstall(false, true) intentionally uses autoRunAppAfterInstall
    // for the non-silent path; pass the same value to the public runtime
    // install() method rather than reaching into updater private fields.
    installed = install.call(autoUpdater, false, autoUpdater.autoRunAppAfterInstall);
  } catch (err) {
    const reset = resetFailedUpdaterInstallFlag(autoUpdater, ELECTRON_UPDATER_VERSION);
    updateInstallState = reset ? 'idle' : 'failed-restart';
    updateInstallRetryable = reset;
    appUpdateDownloaded = reset;
    return updateInstallFailure(
      capability,
      reset
        ? '更新安装器启动失败，可在当前会话重试'
        : '更新安装器启动失败；请重启应用后重试',
      false,
      reset ? { retryableInstall: true } : { restartRequired: true }
    );
  }

  if (!installed) {
    // BaseUpdater.install() dispatches the updater error and returns false.
    // BaseUpdater.quitAndInstall() resets quitAndInstallCalled on this path,
    // while a direct install() call does not; reproduce that 6.8.9 reset only
    // after the guarded runtime/version check.  If the check cannot be made,
    // keep the current-session install button disabled and require a restart.
    const reset = resetFailedUpdaterInstallFlag(autoUpdater, ELECTRON_UPDATER_VERSION);
    updateInstallState = reset ? 'idle' : 'failed-restart';
    updateInstallRetryable = reset;
    appUpdateDownloaded = reset;
    return updateInstallFailure(
      capability,
      reset
        ? '更新安装器未能启动，可在当前会话重试'
        : '更新安装器未能启动；请重启应用后重试',
      false,
      reset ? { retryableInstall: true } : { restartRequired: true }
    );
  }

  updateInstallState = 'started';
  appUpdateDownloaded = false;
  const stopped = await killServer();
  if (stopped !== true) {
    const message = '更新安装已接受，但服务进程未能确认退出；请手动重启应用完成更新';
    log(maskSensitiveText(message));
    return updateInstallFailure(capability, message, true, {
      restartRequired: true,
      cleanupFailed: true
    });
  }
  app.isQuitting = true;
  setImmediate(() => {
    try {
      // BaseUpdater.quitAndInstall() emits this event before app.quit(); it is
      // needed by Electron consumers that distinguish an update quit.
      if (electronAutoUpdater && typeof electronAutoUpdater.emit === 'function') {
        electronAutoUpdater.emit('before-quit-for-update');
      }
      app.quit();
    } catch (err) {
      log('触发更新退出失败:', err && err.message ? err.message : String(err));
    }
  });
  return { ok: true, ...capability, installStarted: true };
}

autoUpdater.on('checking-for-update', () => {
  appUpdateDownloaded = false;
  updateInstallRetryable = false;
  sendUpdateEvent('update-status', { state: 'checking' });
});
autoUpdater.on('update-available', (info) => {
  appUpdateDownloaded = false;
  updateInstallRetryable = false;
  sendUpdateEvent('update-status', {
    state: 'available',
    version: info.version,
    releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : ''
  });
});
autoUpdater.on('update-not-available', (info) => {
  appUpdateDownloaded = false;
  updateInstallRetryable = false;
  sendUpdateEvent('update-status', {
    state: 'not-available',
    version: app.getVersion(),
    latestVersion: info && info.version
  });
});
autoUpdater.on('download-progress', (p) => {
  appUpdateDownloaded = false;
  updateInstallRetryable = false;
  sendUpdateEvent('update-status', {
    state: 'downloading',
    percent: p.percent,
    transferred: p.transferred,
    total: p.total
  });
});
autoUpdater.on('update-downloaded', (info) => {
  appUpdateDownloaded = true;
  updateInstallRetryable = false;
  updateInstallState = 'idle';
  const status = { state: 'downloaded', version: info.version };
  // Keep the downloaded snapshot cached while an explicit download operation
  // still owns the update lock.  finishAppUpdateOperation() releases that lock
  // and sends the cached state once, when installing is actually safe.
  if (updating) lastUpdateStatus = status;
  else sendUpdateEvent('update-status', status);
});
autoUpdater.on('error', (err) => {
  // A failed direct install may emit error after install() returned false.
  // Keep the downloaded update available only for the guarded 6.8.9 reset
  // path; an unknown updater remains restart-required for this session.
  const retryableFailure = updateInstallRetryable;
  if (!retryableFailure) appUpdateDownloaded = false;
  updateInstallRetryable = false;
  if (updateInstallState === 'starting') updateInstallState = 'idle';
  sendUpdateEvent('update-status', { state: 'error', message: err ? err.message || String(err) : '未知错误' });
});

// ---------------- 用户设置（userData，可写；覆盖 config.json 默认值） ----------------
const SETTINGS_FILE = path.join(app.getPath('userData'), 'settings.json');
// 设置校验/清洗规则位于 runtime-helpers.js，主进程与 node:test 共用同一实现。

let userSettings = { ...DEFAULT_SETTINGS };
let settingsNeedMigration = false;
let runtimePreference = '';
try {
  const rawSettings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8'));
  settingsNeedMigration = !!(rawSettings && rawSettings.serverMode === 'npx'
    && rawSettings.serverModeMigrated !== true
    && Number(rawSettings.settingsSchemaVersion || 0) < 2);
  runtimePreference = !settingsNeedMigration && rawSettings
    && (rawSettings.runtimePreference === 'global' || rawSettings.runtimePreference === 'npx')
    ? rawSettings.runtimePreference
    : '';
  userSettings = sanitizeSettings(rawSettings);
} catch { /* 首次运行无此文件 */ }

function saveSettings() {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({
      ...userSettings,
      runtimePreference,
      settingsSchemaVersion: 2,
      serverModeMigrated: true
    }, null, 2));
    return { ok: true };
  } catch (e) {
    log('保存设置失败:', e.message);
    return { ok: false, message: e && e.message ? e.message : String(e) };
  }
}

function persistRuntimePreference(value) {
  if (value !== 'global' && value !== 'npx') return false;
  runtimePreference = value;
  const result = saveSettings();
  if (!result.ok) log('保存 DSH 运行时偏好失败:', result.message || '无法写入设置文件');
  return result.ok;
}

// 根据服务模式返回实际启动命令
function effectiveServerCommand() {
  return config.serverCommand || DEFAULT_CONFIG.serverCommand;
}

// 应用开机自启动设置
function applyLoginItem() {
  try {
    app.setLoginItemSettings({ openAtLogin: !!userSettings.loginItem });
    return { ok: true };
  } catch (e) {
    log('设置开机自启动失败:', e.message);
    return { ok: false, message: e && e.message ? e.message : String(e) };
  }
}
function getLoginItemStatus() {
  try { return app.getLoginItemSettings().openAtLogin; } catch { return false; }
}

// ---------------- 日志 ----------------
const LOG_DIR = path.join(app.getPath('userData'), 'logs');
let logWriteFailureReported = false;
function reportLogFailure(prefix, error) {
  // Logging must never call log() again: a read-only/full userData directory
  // should degrade to console diagnostics instead of recursing or crashing.
  if (logWriteFailureReported) return;
  logWriteFailureReported = true;
  try { console.warn(prefix, error && error.message ? error.message : String(error)); } catch { /* ignore */ }
}

function log(...args) {
  const now = new Date();
  const line = `[${now.toLocaleString()}] ${args.join(' ')}`;
  try {
    // Resolve the filename for every write so a long-running process switches
    // files automatically after local midnight.
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFile(path.join(LOG_DIR, logFileName(now)), line + '\n', (error) => {
      if (error) reportLogFailure('写入日志失败:', error);
    });
  } catch (error) {
    reportLogFailure('创建日志目录失败:', error);
  }
  try { console.log(line); } catch { /* ignore */ }
}

// Persist the one-time npx -> auto migration after the logging primitives have
// been initialized. A failed write is non-fatal and will be retried next run.
if (settingsNeedMigration) {
  const migration = saveSettings();
  if (migration.ok) settingsNeedMigration = false;
  else log('迁移旧 serverMode=npx 设置失败:', migration.message || '无法写入设置文件');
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
    if (isLiveHandle(win)) saveWindowState(win);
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

function isHttpUrl(u) {
  try {
    const protocol = new URL(u).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// A target page must never be able to navigate itself back to loading.html.
// The only exception is the short scope opened by loadInternalLoadingPage()
// for an application-owned loadFile() call.  The scope is one-shot and is
// revoked when that load operation settles, preventing a stale global boolean
// from authorizing a later remote redirect.
// A stack keeps nested loadFile() calls independent.  Each caller owns one
// scope, so a redirect can consume only a token created by that explicit
// application call; no renderer/current-URL state is used as authorization.
const loadingNavigationScopes = new WeakMap();

function beginInternalLoadingNavigation(win) {
  if (!isLiveHandle(win)) throw new Error('窗口不可用');
  const scope = createScopedNavigationAuthorizer(PAGE_URLS.loading);
  scope.begin();
  const scopes = loadingNavigationScopes.get(win) || [];
  scopes.push(scope);
  loadingNavigationScopes.set(win, scopes);
  return scope;
}

function consumeInternalLoadingNavigation(win, u) {
  if (u !== PAGE_URLS.loading) return false;
  const scopes = loadingNavigationScopes.get(win);
  if (!scopes || !scopes.length) return false;
  // Prefer the most recently opened scope when nested/overlapping calls are
  // unwinding.  A consumed scope is removed immediately; its finally block
  // may still run later and will only revoke that same scope.
  for (let i = scopes.length - 1; i >= 0; i--) {
    const scope = scopes[i];
    if (!scope.consume(u)) continue;
    scopes.splice(i, 1);
    if (!scopes.length) loadingNavigationScopes.delete(win);
    return true;
  }
  return false;
}

async function loadInternalLoadingPage(win) {
  const scope = beginInternalLoadingNavigation(win);
  try {
    return await win.loadFile(path.join(__dirname, 'loading.html'));
  } finally {
    const scopes = loadingNavigationScopes.get(win);
    if (scopes) {
      const index = scopes.indexOf(scope);
      if (index >= 0) scopes.splice(index, 1);
      if (scopes.length) {
        loadingNavigationScopes.set(win, scopes);
      } else {
        loadingNavigationScopes.delete(win);
      }
    }
    scope.end();
  }
}

function isMainPageNavigationAllowed(u, win) {
  if (u === PAGE_URLS.loading) {
    // Exact loading.html navigations are authorized only by the one-shot
    // scope opened immediately around an application-owned loadFile().  In
    // particular, do not inspect the current document URL: during a remote
    // 30x it may still report loading.html and would otherwise bless it.
    return consumeInternalLoadingNavigation(win, u);
  }
  try {
    const candidate = new URL(u);
    const target = new URL(config.targetUrl);
    // 目标页可以在自己的 origin 内导航（例如 DSH 的 SPA 路由），但不能离开该 origin。
    return isHttpUrl(u) && candidate.origin === target.origin;
  } catch {
    return false;
  }
}

function isTopLevelNavigation(event, win) {
  try {
    return isLiveHandle(win) && (!event.frame || event.frame === win.webContents.mainFrame);
  } catch {
    return false;
  }
}

function handleMainNavigation(event, u, win) {
  if (!isTopLevelNavigation(event, win) || isMainPageNavigationAllowed(u, win)) return;
  event.preventDefault();
  if (isHttpUrl(u)) {
    shell.openExternal(u).catch((err) => log('打开外部链接失败:', err.message));
  }
}

function handleSettingsNavigation(event, u, win) {
  if (isTopLevelNavigation(event, win) && u !== PAGE_URLS.settings) event.preventDefault();
}

async function checkServer(urlStr, timeoutMs = 3000) {
  let timer = null;
  try {
    const ac = new AbortController();
    timer = setTimeout(() => ac.abort(), timeoutMs);
    const res = await fetch(urlStr, { signal: ac.signal, redirect: 'follow' });
    return res.status < 500;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function getIconPath() {
  const p = path.join(__dirname, 'assets', 'icon.png');
  return fs.existsSync(p) ? p : undefined;
}

function getTrayColorIconPath() {
  // Linux tray hosts commonly request a 2x source on HiDPI panels; Windows
  // expects the compact 16px source. Both are derived from the same color icon.
  const size = process.platform === 'linux' ? '32x32.png' : '16x16.png';
  const preferred = path.join(__dirname, 'assets', 'linux-icons', size);
  if (fs.existsSync(preferred)) return preferred;
  const fallback = path.join(__dirname, 'assets', 'linux-icons', '16x16.png');
  if (fs.existsSync(fallback)) return fallback;
  return getIconPath();
}

function getTrayTemplateIconPath() {
  if (process.platform !== 'darwin') return undefined;
  const p = path.join(__dirname, 'assets', 'trayTemplate@2x.png');
  return fs.existsSync(p) ? p : undefined;
}

function createTrayImage() {
  const templatePath = getTrayTemplateIconPath();
  const iconPath = templatePath || getTrayColorIconPath();
  if (!iconPath) return nativeImage.createEmpty();
  try {
    const image = nativeImage.createFromPath(iconPath);
    if (image.isEmpty()) throw new Error(`托盘图标为空: ${iconPath}`);
    if (templatePath && process.platform === 'darwin') image.setTemplateImage(true);
    return image;
  } catch (error) {
    log('读取托盘图标失败:', error && error.message ? error.message : String(error));
    const fallbackPath = getIconPath();
    return fallbackPath ? nativeImage.createFromPath(fallbackPath).resize({ width: 16, height: 16 }) : nativeImage.createEmpty();
  }
}

// ---------------- DSH 服务管理 ----------------
let serverProc = null;
const DSH_PACKAGE_NAME = '@deepseek-ai/dsh';
const NPX_MANIFEST_SCHEMA_VERSION = 1;
const NPX_MANIFEST_PATH = path.join(app.getPath('userData'), 'dsh-runtime-manifest.json');
let dshRuntimeEnv = { ...process.env };

function trimTail(value, max = 2400) {
  return maskSensitiveText(String(value || '').slice(-max).trim());
}

function quoteWindowsArg(value) {
  const text = String(value);
  if (!/[\s"&|<>^]/.test(text)) return text;
  return `"${text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1')}"`;
}

// Node cannot execute .cmd/.bat files with shell:false on Windows. Use the
// system command interpreter only as a compatibility adapter and quote every
// controlled argument; user config is tokenized/rejected before it reaches
// this path.
function launcherInvocation(launcher, args = []) {
  const executable = String(launcher || '');
  if (process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable)) {
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', [quoteWindowsArg(executable), ...args.map(quoteWindowsArg)].join(' ')]
    };
  }
  return { file: executable, args: [...args] };
}

function findExecutableOnPath(command) {
  const candidate = String(command || '').trim();
  if (!candidate) return '';
  if (path.isAbsolute(candidate) || candidate.includes(path.sep) || (process.platform === 'win32' && candidate.includes('/'))) {
    return fs.existsSync(candidate) ? path.resolve(candidate) : '';
  }
  const names = process.platform === 'win32'
    ? [candidate, `${candidate}.cmd`, `${candidate}.exe`, `${candidate}.bat`]
    : [candidate];
  const pathValue = process.env.PATH || '';
  for (const directory of pathValue.split(path.delimiter)) {
    if (!directory) continue;
    for (const name of names) {
      const candidatePath = path.join(directory, name);
      try {
        if (fs.statSync(candidatePath).isFile()) return path.resolve(candidatePath);
      } catch { /* inaccessible PATH entry */ }
    }
  }
  return '';
}

function spawnObserved(launcher, args, options = {}) {
  const invocation = launcherInvocation(launcher, args);
  const child = spawn(invocation.file, invocation.args, {
    ...options,
    shell: false,
    windowsHide: true
  });
  child.__dshStderr = '';
  child.__dshStdout = '';
  child.__dshError = null;
  child.__dshExit = null;
  child.stdout?.on('data', (chunk) => { child.__dshStdout = trimTail(`${child.__dshStdout}${String(chunk)}`); });
  child.stderr?.on('data', (chunk) => { child.__dshStderr = trimTail(`${child.__dshStderr}${String(chunk)}`); });
  child.once('error', (error) => { child.__dshError = error; });
  child.once('exit', (code, signal) => { child.__dshExit = { code, signal: signal || '' }; });
  return child;
}

function waitObservedExit(child, timeoutMs = 1200) {
  if (!child || !isChildProcessRunning(child)) return Promise.resolve(true);
  const deadline = Date.now() + Math.max(0, timeoutMs);
  return new Promise((resolve) => {
    const poll = () => {
      if (!isChildProcessRunning(child)) return resolve(true);
      if (Date.now() >= deadline) return resolve(false);
      setTimeout(poll, 40);
    };
    poll();
  });
}

async function terminateObservedChild(child, { graceMs = 1200 } = {}) {
  if (!child || !isChildProcessRunning(child)) return true;
  try {
    if (process.platform === 'win32') {
      await new Promise((resolve) => {
        let settled = false;
        let killerTimer = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (killerTimer) clearTimeout(killerTimer);
          resolve();
        };
        let killer;
        try {
          killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.once('close', finish);
          killer.once('error', finish);
          killerTimer = setTimeout(finish, Math.max(1000, graceMs));
        } catch { finish(); }
      });
    } else if (child.pid) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill?.('SIGTERM'); }
      if (!(await waitObservedExit(child, graceMs)) && isChildProcessRunning(child)) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill?.('SIGKILL'); }
      }
    }
    await waitObservedExit(child, Math.max(200, graceMs));
  } catch {
    try { child.kill?.('SIGKILL'); } catch { /* ignore */ }
  }
  return !isChildProcessRunning(child);
}

function waitForChild(child, timeoutMs = 10000) {
  if (!child) return Promise.resolve({ error: new Error('进程未创建') });
  if (child.exitCode !== null && child.exitCode !== undefined) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode || '', stderr: child.__dshStderr || '' });
  }
  return new Promise((resolve) => {
    let done = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      if (done) return;
      timedOut = true;
      void terminateObservedChild(child).then(() => finish({ error: new Error('验证命令超时') }));
    }, timeoutMs);
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.removeListener('error', onError);
      child.removeListener('exit', onExit);
      resolve({ ...result, stderr: child.__dshStderr || '' });
    };
    const onError = (error) => { if (!timedOut) finish({ error }); };
    const onExit = (code, signal) => { if (!timedOut) finish({ code, signal: signal || '' }); };
    child.once('error', onError);
    child.once('exit', onExit);
  });
}

async function verifyLauncher(launcher) {
  const absolute = findExecutableOnPath(launcher) || (path.isAbsolute(String(launcher || '')) ? String(launcher) : '');
  if (!absolute || !fs.existsSync(absolute)) return { found: false, version: '', launcher: absolute, detail: '找不到启动器' };
  let child;
  try {
    child = spawnObserved(absolute, ['--version'], {
      cwd: config.serverCwd || app.getPath('home'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: dshRuntimeEnv
    });
  } catch (error) {
    return { found: false, version: '', launcher: absolute, detail: error.message || String(error) };
  }
  const result = await waitForChild(child, 10000);
  const output = trimTail(`${child.__dshStdout || ''}\n${result.stderr || ''}`, 800);
  if (result.error || result.code !== 0) {
    return { found: false, version: '', launcher: absolute, detail: formatChildFailure({
      code: result.code,
      signal: result.signal,
      stderr: output,
      error: result.error && result.error.message
    }) };
  }
  return { found: true, version: output.split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '', launcher: absolute, detail: '' };
}

function readNpxManifest() {
  try {
    const manifest = JSON.parse(fs.readFileSync(NPX_MANIFEST_PATH, 'utf8'));
    if (!isValidPinnedRuntimeManifest(manifest, NPX_MANIFEST_SCHEMA_VERSION)) return null;
    return manifest;
  } catch {
    return null;
  }
}

function resolveNpxLauncher() {
  const names = process.platform === 'win32' ? ['npx.cmd', 'npx.exe', 'npx'] : ['npx'];
  for (const name of names) {
    const resolved = findExecutableOnPath(name);
    if (resolved) return resolved;
  }
  return '';
}

function parseDshVersion(output) {
  const matches = String(output || '').match(/\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/g);
  return matches && matches.length ? matches[matches.length - 1] : '';
}

async function runNpx(args, timeoutMs = 120000) {
  const launcher = resolveNpxLauncher();
  if (!launcher) return { error: new Error('PATH 中未找到 npx'), launcher: '' };
  let child;
  try {
    child = spawnObserved(launcher, args, {
      cwd: config.serverCwd || app.getPath('home'),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      env: dshRuntimeEnv
    });
  } catch (error) {
    return { error, launcher };
  }
  const result = await waitForChild(child, timeoutMs);
  return {
    ...result,
    launcher,
    stdout: trimTail(child.__dshStdout || '', 2400),
    stderr: trimTail(child.__dshStderr || '', 2400)
  };
}

async function detectPinnedNpxDsh() {
  const manifest = readNpxManifest();
  if (!manifest) return { found: false, version: '', launcher: '', detail: '未找到已缓存的固定 npx 版本' };
  const result = await runNpx(buildNpxArgs(manifest.pinnedVersion), 30000);
  const output = `${result.stdout || ''}\n${result.stderr || ''}`;
  const actualVersions = output.match(/\b\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?\b/g) || [];
  if (result.error || result.code !== 0 || !actualVersions.includes(manifest.pinnedVersion)) {
    return { found: false, version: manifest.pinnedVersion, launcher: result.launcher, detail: formatChildFailure({
      code: result.code,
      signal: result.signal,
      stderr: output,
      error: result.error && result.error.message
    }) };
  }
  return { found: true, version: manifest.pinnedVersion, launcher: result.launcher, npx: true };
}

async function prepareNpxDsh() {
  const result = await runNpx(['--yes', '--prefer-offline', '--package', DSH_PACKAGE_NAME, 'dsh', '--version'],
    Math.max(120000, (Number(config.serverTimeout) || 600) * 1000));
  const version = parseDshVersion(`${result.stdout || ''}\n${result.stderr || ''}`);
  if (result.error || result.code !== 0 || !version) {
    throw new Error(`npx 准备 DSH 失败：${formatChildFailure({
      code: result.code,
      signal: result.signal,
      stderr: `${result.stdout || ''}\n${result.stderr || ''}`,
      error: result.error && result.error.message
    })}`);
  }
  fs.writeFileSync(NPX_MANIFEST_PATH, JSON.stringify({
    schemaVersion: NPX_MANIFEST_SCHEMA_VERSION,
    package: DSH_PACKAGE_NAME,
    pinnedVersion: version,
    resolvedAt: new Date().toISOString()
  }, null, 2));
  const verified = await detectPinnedNpxDsh();
  if (!verified.found) throw new Error(`npx 固定版本验证失败：${verified.detail}`);
  return verified;
}

function resolveNpmLauncher() {
  const names = process.platform === 'win32' ? ['npm.cmd', 'npm.exe', 'npm'] : ['npm'];
  for (const name of names) {
    const resolved = findExecutableOnPath(name);
    if (resolved) return resolved;
  }
  return '';
}

async function installGlobalDsh() {
  const npm = resolveNpmLauncher();
  if (!npm) throw new Error('PATH 中未找到 npm，无法安装全局 DSH');
  const child = spawnObserved(npm, ['install', '-g', DSH_PACKAGE_NAME], {
    cwd: config.serverCwd || app.getPath('home'),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    env: dshRuntimeEnv
  });
  const result = await waitForChild(child, Math.max(120000, (Number(config.serverTimeout) || 600) * 1000));
  if (result.error || result.code !== 0) throw new Error(`全局 DSH 安装失败：${formatChildFailure({
    code: result.code,
    signal: result.signal,
    stderr: `${child.__dshStdout || ''}\n${child.__dshStderr || ''}`,
    error: result.error && result.error.message
  })}`);
  const global = await detectGlobalDsh();
  if (!global.found) throw new Error(`全局 DSH 安装完成但验证失败：${global.detail || 'dsh --version 失败'}`);
  return global;
}

function resolveCustomLaunch() {
  const parsed = parseCommandLine(effectiveServerCommand());
  if (!parsed.ok) throw new Error(parsed.message || '自定义启动命令无效');
  const launcher = findExecutableOnPath(parsed.args[0]);
  if (!launcher) throw new Error(`找不到自定义启动器：${parsed.args[0]}`);
  return { kind: 'custom', launcher, args: parsed.args.slice(1), command: effectiveServerCommand() };
}

function startServer(launchSpec) {
  if (serverProc && isChildProcessRunning(serverProc)) return serverProc;
  if (!launchSpec || !launchSpec.launcher) throw new Error('未解析出 DSH 启动器');
  const isWin = process.platform === 'win32';
  const label = `[dsh:${launchSpec.kind || 'runtime'}]`;
  const child = spawnObserved(launchSpec.launcher, launchSpec.args || ['web'], {
    cwd: config.serverCwd || app.getPath('home'),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !isWin,
    env: dshRuntimeEnv
  });
  child.__dshLaunchSpec = launchSpec;
  child.stdout?.on('data', (d) => log(label, trimTail(String(d), 4000)));
  child.stderr?.on('data', (d) => log(`${label}:err`, trimTail(String(d), 4000)));
  child.once('error', (error) => log(label, '启动失败:', error.message || String(error)));
  child.once('exit', (code, signal) => {
    log(label, '进程退出:', code === null ? `signal ${signal || 'unknown'}` : code);
    if (serverProc === child) serverProc = null;
  });
  serverProc = child;
  log('已执行 DSH 启动器:', launchSpec.launcher, ...(launchSpec.args || ['web']));
  return child;
}

async function killServer(proc = serverProc) {
  if (!proc) return true;
  const stopped = await terminateObservedChild(proc);
  if (serverProc === proc) {
    serverProc = resolveStoppedChildReference(
      serverProc,
      proc,
      stopped,
      !isChildProcessRunning(proc)
    );
  }
  if (!stopped) log('停止服务进程后仍未确认退出:', proc.pid || 'unknown');
  return stopped;
}

// ---------------- 主窗口 ----------------
let mainWindow = null;
let tray = null;

function focusWindow(win) {
  if (!isLiveHandle(win)) return false;
  try {
    win.show();
    win.focus();
    return true;
  } catch {
    return false;
  }
}

function showMainWindow() {
  if (app.isQuitting) return false;
  if (!isLiveHandle(mainWindow)) {
    if (!app.isReady()) return false;
    createWindow();
  }
  return focusWindow(mainWindow);
}

function hasLiveWebContents(win) {
  if (!isLiveHandle(win) || !win.webContents) return false;
  try { return !win.webContents.isDestroyed(); } catch { return false; }
}

function createWindow() {
  if (isLiveHandle(mainWindow)) {
    focusWindow(mainWindow);
    return mainWindow;
  }
  // A destroyed BrowserWindow must not remain the target of a later lifecycle
  // callback (activate/second-instance/close). Clear it before constructing a
  // replacement.
  mainWindow = null;
  const saved = loadValidWindowState();
  const win = new BrowserWindow({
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
      sandbox: true,
      spellcheck: false,
      zoomFactor: Math.pow(1.2, config.zoomLevel || 0),
      // Sandboxed preloads normally provide the `url` module, but keep an
      // explicit main-process canonical URL as a fallback for Electron
      // builds where pathToFileURL is unavailable in the preload sandbox.
      additionalArguments: [`--dsh-loading-page-url=${encodeURIComponent(PAGE_URLS.loading)}`]
    }
  });
  mainWindow = win;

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
  win.webContents.setWindowOpenHandler(({ url: u }) => {
    if (/^https?:/i.test(u)) shell.openExternal(u);
    return { action: 'deny' };
  });

  // 顶层页面只能停留在等待页或目标页同源；其它 HTTP(S) 链接交给系统浏览器。
  win.webContents.on('will-navigate', (event, u) => handleMainNavigation(event, u, win));
  win.webContents.on('will-redirect', (event, u) => handleMainNavigation(event, u, win));

  win.once('ready-to-show', () => focusWindow(win));

  win.on('resize', () => scheduleSaveWindowState(win));
  win.on('move', () => scheduleSaveWindowState(win));
  win.on('close', (e) => {
    if (mainWindow !== win) return;
    if (userSettings.closeAction === 'tray' && !app.isQuitting) {
      e.preventDefault();
      try { if (isLiveHandle(win)) win.hide(); } catch { /* ignore */ }
    } else {
      saveWindowState(win);
      // On macOS window-all-closed intentionally does not quit.  The explicit
      // "退出进程" setting must therefore request app termination here.
      if (process.platform === 'darwin' && userSettings.closeAction === 'exit' && !app.isQuitting) {
        app.isQuitting = true;
        try { app.quit(); } catch (error) {
          log('退出应用失败:', error && error.message ? error.message : String(error));
        }
      }
    }
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    if (updateWin === win) updateWin = null;
  });

  // 渲染进程崩溃 → 指数退避自动恢复，连续崩溃过多则停止并提示
  let crashCount = 0;
  win.webContents.on('render-process-gone', (_e, details) => {
    crashCount++;
    const delay = Math.min(1000 * Math.pow(2, crashCount - 1), 30000); // 1s,2s,4s...上限30s
    if (crashCount > 5) {
      log(`渲染进程连续崩溃 ${crashCount} 次，已停止自动恢复。原因: ${details.reason}`);
      sendStatus('error', '页面多次异常崩溃，已停止自动恢复。\n请点击「重试连接」重新加载。');
      return;
    }
    log('渲染进程异常:', details.reason, `，${delay / 1000} 秒后自动重载（第 ${crashCount} 次）`);
    setTimeout(() => {
      if (isLiveHandle(win) && mainWindow === win) {
        try { win.reload(); } catch { /* ignore */ }
      }
    }, delay);
  });
  // 正常加载成功后清零崩溃计数
  win.webContents.on('did-finish-load', () => { crashCount = 0; });

  buildMenu();
  createTray();
  loadWithConnectFlow().catch((error) => {
    log('连接流程异常:', error && error.message ? error.message : String(error));
  });
  return win;
}

// 连接流程：等待页 → 解析/启动 DSH → 服务就绪 → 进入 DSH
let connecting = false;
let connectingWindow = null;
let lastConnectionStatus = null;
let connectionStartedAt = 0;
let connectionPhaseStartedAt = 0;
let connectionCurrentPhase = '';

function isExactLoadingDocument(win = mainWindow) {
  if (!hasLiveWebContents(win)) return false;
  try { return win.webContents.getURL() === PAGE_URLS.loading; } catch { return false; }
}

function sendConnectionStatus(status) {
  lastConnectionStatus = { ...status };
  // A remote target page must never receive loading IPC. The exact URL check
  // is repeated at send time as well as in the IPC authorization handler.
  if (isExactLoadingDocument(mainWindow)) {
    try { mainWindow.webContents.send('conn-status', lastConnectionStatus); } catch { /* ignore */ }
  }
  log('[status]', status.phase, status.text.replace(/\n/g, ' | '), status.detail ? `| ${status.detail.replace(/\n/g, ' | ')}` : '');
}

function setConnectionPhase(phase, text, options = {}) {
  const now = Date.now();
  if (!connectionStartedAt) connectionStartedAt = now;
  if (connectionCurrentPhase !== phase) {
    connectionCurrentPhase = phase;
    connectionPhaseStartedAt = now;
  }
  const status = createConnectionStatus({
    kind: options.kind || (phase === 'error' ? 'error' : (phase === 'ready' ? 'ready' : 'loading')),
    phase,
    text: maskSensitiveText(text),
    detail: maskSensitiveText(options.detail || ''),
    progress: options.progress,
    indeterminate: options.indeterminate,
    startedAt: connectionStartedAt,
    phaseStartedAt: connectionPhaseStartedAt,
    elapsedMs: getPhaseElapsedMs({ phaseStartedAt: connectionPhaseStartedAt }, now),
    timeoutMs: options.timeoutMs || (Number(config.serverTimeout) || 600) * 1000
  });
  sendConnectionStatus(status);
  return status;
}

function observeChildExit(child) {
  if (!child) return Promise.resolve({ error: new Error('进程未创建') });
  if (child.exitCode !== null && child.exitCode !== undefined) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode || '', stderr: child.__dshStderr || '' });
  }
  let cleanup = () => {};
  const promise = new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      cleanup();
      resolve({ ...result, stderr: child.__dshStderr || '' });
    };
    const onError = (error) => finish({ error });
    const onExit = (code, signal) => finish({ code, signal: signal || '' });
    cleanup = () => {
      child.removeListener('error', onError);
      child.removeListener('exit', onExit);
    };
    child.once('error', onError);
    child.once('exit', onExit);
  });
  promise.cleanup = cleanup;
  return promise;
}

function makeChildExitError(result) {
  const error = new Error(`DSH 启动进程在就绪前退出：${formatChildFailure({
    code: result && result.code,
    signal: result && result.signal,
    stderr: result && result.stderr,
    error: result && result.error && result.error.message
  })}`);
  error.code = result && result.code;
  error.signal = result && result.signal;
  error.stderr = result && result.stderr;
  return error;
}

async function waitForServerReady(url, child, timeoutMs, onTick) {
  const started = Date.now();
  const timeout = Math.max(1000, Number(timeoutMs) || 600000);
  const deadline = started + timeout;
  const exitPromise = observeChildExit(child);
  try {
    while (Date.now() < deadline && !app.isQuitting) {
      const remaining = Math.max(100, Math.min(1500, deadline - Date.now()));
      const check = checkServer(url, remaining);
      const result = await Promise.race([
        check.then((ok) => ({ type: 'probe', ok })),
        exitPromise.then((exit) => ({ type: 'exit', exit })),
        sleep(Math.min(250, remaining)).then(() => ({ type: 'tick' }))
      ]);
      if (result.type === 'exit') throw makeChildExitError(result.exit);
      if (result.type === 'probe' && result.ok) {
        // A probe response and child exit can land in the same turn. Yield
        // once, then inspect the observed child state before declaring ready.
        await new Promise((resolve) => setImmediate(resolve));
        if (child && (child.__dshError || child.__dshExit || !isChildProcessRunning(child))) {
          const observed = child.__dshExit || { error: child.__dshError || new Error('启动进程已退出') };
          throw makeChildExitError({ ...observed, stderr: child.__dshStderr || '' });
        }
        return true;
      }
      const elapsed = Date.now() - started;
      if (typeof onTick === 'function') onTick(elapsed, timeout);
    }
    if (app.isQuitting) return false;
    const timeoutError = new Error(`等待 DSH 服务就绪超时（${Math.round(timeout / 1000)} 秒）`);
    timeoutError.timeout = true;
    throw timeoutError;
  } finally {
    if (typeof exitPromise.cleanup === 'function') exitPromise.cleanup();
  }
}

let runtimeChoiceWaiter = null;

function waitForRuntimeChoice(reason = '') {
  if (runtimeChoiceWaiter) return runtimeChoiceWaiter.promise;
  setConnectionPhase('choose-runtime', '请选择 DSH 运行方式', {
    detail: reason === 'global-missing'
      ? '全局 dsh 当前不可用；可安装到全局或下载到当前用户缓存。'
      : reason === 'npx-missing'
        ? '尚未准备固定 npx 版本；可继续下载到缓存，或安装全局 dsh。'
        : '没有可复用的 DSH 运行时。请选择一次后，应用会记住当前形式。',
    indeterminate: true
  });
  let resolveChoice;
  const promise = new Promise((resolve) => { resolveChoice = resolve; });
  runtimeChoiceWaiter = { promise, resolve: resolveChoice };
  return promise;
}

async function prepareChosenRuntime(choice, report) {
  if (choice === 'global') {
    report('install-global', '正在安装全局 DSH…', { indeterminate: true });
    const global = await installGlobalDsh();
    persistRuntimePreference('global');
    return { kind: 'global', launcher: global.launcher, args: ['web'], version: global.version };
  }
  if (choice === 'npx') {
    report('prepare-npx', '正在准备固定 npx 版本…', { indeterminate: true });
    const npx = await prepareNpxDsh();
    persistRuntimePreference('npx');
    return { kind: 'npx', launcher: npx.launcher, args: buildNpxArgs(npx.version, ['dsh', 'web']), version: npx.version };
  }
  throw new Error('运行时选择无效');
}

async function resolveServerRuntime(report) {
  const mode = normalizeServerMode(userSettings.serverMode);
  const explicit = isExplicitServerCommand(config.serverCommand, DEFAULT_CONFIG.serverCommand);
  // A non-legacy config command is an intentional local override in auto. The
  // old shipped npx default is specifically ignored so the chooser can pick
  // a safe, fixed runtime instead.
  if (explicit && mode === 'auto') {
    report('launch-custom', '正在验证自定义 DSH 启动命令…');
    const custom = resolveCustomLaunch();
    const verified = await verifyLauncher(custom.launcher);
    if (!verified.found) throw new Error(`自定义 DSH 启动器不可用：${verified.detail}`);
    return custom;
  }

  const detected = {};
  let probedWithoutPreference = false;
  if (mode === 'auto' && !runtimePreference) {
    // An existing valid pinned manifest is itself an established app-local
    // form, so it wins before probing global dsh when no preference exists.
    report('detect-managed', '正在检查应用缓存中的固定 npx 版本…');
    detected.npx = await detectPinnedNpxDsh();
    report('detect-global', '正在验证全局 DSH…');
    detected.global = await detectGlobalDsh();
    probedWithoutPreference = true;
    const noPreferenceSelection = selectRuntimeStrategy({
      mode: 'auto',
      npxUsable: detected.npx.found,
      globalUsable: detected.global.found
    });
    if (noPreferenceSelection.kind === 'npx') {
      persistRuntimePreference('npx');
      return { kind: 'npx', launcher: detected.npx.launcher, args: buildNpxArgs(detected.npx.version, ['dsh', 'web']), version: detected.npx.version };
    }
    if (noPreferenceSelection.kind === 'global') {
      persistRuntimePreference('global');
      return { kind: 'global', launcher: detected.global.launcher, args: ['web'], version: detected.global.version };
    }
  }
  const order = probedWithoutPreference ? [] : (mode === 'npx'
    ? ['npx']
    : mode === 'global'
      ? ['global']
      : (runtimePreference === 'global' ? ['global', 'npx'] : ['npx', 'global']));
  for (const kind of order) {
    if (kind === 'npx') {
      report('detect-managed', '正在检查应用缓存中的固定 npx 版本…');
      detected.npx = await detectPinnedNpxDsh();
      if (detected.npx.found) {
        if (mode === 'auto') persistRuntimePreference('npx');
      return { kind: 'npx', launcher: detected.npx.launcher, args: buildNpxArgs(detected.npx.version, ['dsh', 'web']), version: detected.npx.version };
      }
    } else {
      report('detect-global', '正在验证全局 DSH…');
      detected.global = await detectGlobalDsh();
      if (detected.global.found) {
        if (mode === 'auto') persistRuntimePreference('global');
        return { kind: 'global', launcher: detected.global.launcher, args: ['web'], version: detected.global.version };
      }
    }
  }

  // No runtime is installed implicitly. The loading page owns this decision
  // and sends one exact-frame IPC choice; duplicate clicks are ignored.
  for (;;) {
    const choice = await waitForRuntimeChoice(
      mode === 'global' ? 'global-missing' : mode === 'npx' ? 'npx-missing' : 'no-runtime'
    );
    try {
      return await prepareChosenRuntime(choice, report);
    } catch (error) {
      setConnectionPhase('error', 'DSH 运行时准备失败', { detail: error.message || String(error) });
      // Let the user choose again; no implicit retry or network loop.
    }
  }
}

async function loadWithConnectFlow() {
  // 互斥：连接进行中忽略重复触发（如轮询等待期间多次点击「重试连接」）
  if (connecting) {
    if (connectingWindow === mainWindow) {
      log('连接流程已在进行中，忽略本次请求');
      return;
    }
    while (connecting && !app.isQuitting) await sleep(50);
    if (app.isQuitting) return;
    return loadWithConnectFlow();
  }
  connecting = true;
  const win = mainWindow;
  connectingWindow = win;
  connectionStartedAt = Date.now();
  connectionPhaseStartedAt = connectionStartedAt;
  connectionCurrentPhase = '';
  try {
    if (!isLiveHandle(win) || mainWindow !== win) return;
    await loadInternalLoadingPage(win);
    setConnectionPhase('probe', '正在探测 DS Harness…');
    let ok = await checkServer(config.targetUrl);
    let child = null;
    if (!ok && config.autoStartServer && isLocalUrl(config.targetUrl)) {
      let runtime;
      try {
        setConnectionPhase('detect-proxy', '正在检测网络代理…', { indeterminate: true });
        try {
          const proxyResult = await ensureProxy();
          dshRuntimeEnv = buildProxyEnvironment(proxyResult && proxyResult.proxy, process.env);
          if (proxyResult && proxyResult.proxy) {
            setConnectionPhase('detect-proxy', '已应用网络代理', {
              detail: `来源：${proxyResult.source || proxyResult.mode || '自动检测'}`
            });
          }
        } catch (proxyError) {
          // A failed probe must not deadlock startup. Fall back to the
          // inherited environment and surface the reason in the detail line.
          dshRuntimeEnv = { ...process.env };
          setConnectionPhase('detect-proxy', '代理检测失败，尝试直连', {
            detail: trimTail(proxyError && proxyError.message ? proxyError.message : String(proxyError))
          });
        }
        runtime = await resolveServerRuntime((phase, text, options) => setConnectionPhase(phase, text, options));
        const launchPhase = runtime.kind === 'global'
          ? 'launch-global'
          : runtime.kind === 'npx'
            ? 'launch-npx'
            : runtime.kind === 'custom' ? 'launch-custom' : 'launch-managed';
        setConnectionPhase(launchPhase, '正在启动 DSH 服务…', { detail: runtime.version ? `版本 ${runtime.version}` : '' });
        child = startServer(runtime);
        const timeoutMs = Math.max(1000, (Number(config.serverTimeout) || 600) * 1000);
        setConnectionPhase('wait-ready', '正在等待 DSH 服务就绪…', { timeoutMs });
        ok = await waitForServerReady(config.targetUrl, child, timeoutMs, (elapsed, timeout) => {
          const progress = connectionPhaseProgress('wait-ready', elapsed, timeout);
          setConnectionPhase('wait-ready', '正在等待 DSH 服务就绪…', { progress, timeoutMs: timeout });
        });
      } catch (error) {
        if (child) await killServer(child);
        const detail = error && error.stderr ? trimTail(error.stderr) : '';
        const text = error && error.timeout
          ? `DSH 服务在 ${Math.round((Number(config.serverTimeout) || 600))} 秒内未就绪`
          : (error && error.message ? error.message : String(error));
        setConnectionPhase('error', text, {
          detail: detail || '请检查日志、配置文件与 DSH 输出；~/.dsh 中的配置错误不会被应用修改。'
        });
        return;
      }
    }

    if (!isLiveHandle(win) || mainWindow !== win) return;
    if (ok) {
      setConnectionPhase('ready', '连接成功，正在进入…', { progress: 100, indeterminate: false });
      await win.loadURL(config.targetUrl).catch((err) => {
        log('loadURL 失败:', err.message);
        if (isLiveHandle(win) && mainWindow === win) {
          setConnectionPhase('error', '页面加载失败：' + err.message, { detail: err.stack || '' });
        }
      });
    } else {
      setConnectionPhase('error', `无法连接 ${config.targetUrl}`, {
        detail: '目标服务未就绪；可检查端口、代理和 DSH 日志后重试。'
      });
    }
  } finally {
    connecting = false;
    connectingWindow = null;
  }
}

// Backward-compatible internal call shape used by crash recovery. All new
// loading UI consumers receive the full structured snapshot above.
function sendStatus(kind, text) {
  const phase = kind === 'checking' ? 'probe' : kind === 'starting' ? 'launch-managed' : kind;
  setConnectionPhase(phase, text, { kind: kind === 'error' ? 'error' : 'loading' });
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
            { label: '设置…', accelerator: 'CmdOrCtrl+,', click: () => openSettingsWindow() },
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
        { label: '重新加载', accelerator: 'CmdOrCtrl+R', click: () => {
          if (isLiveHandle(mainWindow)) {
            try { mainWindow.reload(); } catch { /* ignore */ }
          }
        } },
        ...(!isMac ? [{ label: '设置…', accelerator: 'CmdOrCtrl+,', click: () => openSettingsWindow() }] : []),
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
          click: () => {
            try {
              const parent = isLiveHandle(mainWindow) ? mainWindow : undefined;
              dialog.showMessageBox(parent, {
                type: 'info',
                title: '关于',
                message: 'DS Harness 桌面版',
                detail:
                  '桌面壳：内嵌浏览器内核渲染 DSH Web UI\n' +
                  '目标地址：' + config.targetUrl + '\n' +
                  '配置文件：' + CONFIG_PATH
              }).catch((error) => log('打开关于窗口失败:', error && error.message ? error.message : String(error)));
            } catch (error) {
              log('打开关于窗口失败:', error && error.message ? error.message : String(error));
            }
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function refreshTray(trayInstance) {
  if (!isLiveHandle(trayInstance)) {
    if (tray === trayInstance) tray = null;
    return false;
  }
  try {
    trayInstance.setToolTip(trayUpdateVersion ? 'DS Harness — 有可用更新' : 'DS Harness');
    trayInstance.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => showMainWindow() },
        { label: '设置…', click: () => openSettingsWindow() },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ])
    );
    return true;
  } catch (error) {
    log('刷新托盘失败:', error && error.message ? error.message : String(error));
    return false;
  }
}

function createTray() {
  // createWindow() runs on startup and can run again after macOS activate;
  // never create a second native Tray while the existing one is alive.
  if (!shouldCreateTray(tray)) {
    refreshTray(tray);
    return tray;
  }
  tray = null;
  let createdTray = null;
  try {
    const img = createTrayImage();
    createdTray = new Tray(img);
    tray = createdTray;
    if (!refreshTray(createdTray)) throw new Error('托盘初始化失败');
    createdTray.on('destroyed', () => {
      if (tray === createdTray) tray = null;
    });
    createdTray.on('balloon-click', openSettingsForUpdateNotice);
    createdTray.on('click', () => {
      if (!isLiveHandle(createdTray)) {
        if (tray === createdTray) tray = null;
        return;
      }
      if (trayUpdateVersion && !isSettingsWindowVisible()) {
        openSettingsForUpdateNotice();
        return;
      }
      focusWindow(mainWindow);
    });
    return createdTray;
  } catch (error) {
    if (tray === createdTray) tray = null;
    try { if (isLiveHandle(createdTray)) createdTray.destroy(); } catch { /* ignore */ }
    log('托盘创建失败:', error && error.message ? error.message : String(error));
    return null;
  }
}

function destroyTray() {
  const currentTray = tray;
  // Clear first so late click/balloon callbacks cannot reuse a destroyed Tray.
  tray = null;
  if (!isLiveHandle(currentTray)) return;
  try { currentTray.destroy(); } catch (error) {
    log('销毁托盘失败:', error && error.message ? error.message : String(error));
  }
}

// ---------------- 设置窗口 ----------------
let settingsWindow = null;

// IPC 只能由对应 BrowserWindow 的顶层、预期本地页面发起。
// 这会拒绝目标 DSH 页面、嵌套 frame，以及任何其它 file:// 页面。
function isAuthorizedFrame(event, expectedWindow, expectedPageUrl) {
  try {
    if (!hasLiveWebContents(expectedWindow)) return false;
    if (!event || event.sender !== expectedWindow.webContents) return false;
    const frame = event.senderFrame;
    return !!frame && frame === event.sender.mainFrame && frame.url === expectedPageUrl;
  } catch {
    return false;
  }
}

function requireAuthorizedFrame(event, windowKind) {
  const expectedWindow = windowKind === 'main' ? mainWindow : settingsWindow;
  const expectedPageUrl = windowKind === 'main' ? PAGE_URLS.loading : PAGE_URLS.settings;
  if (!isAuthorizedFrame(event, expectedWindow, expectedPageUrl)) {
    throw new Error('未授权的 IPC 调用');
  }
}

function openSettingsWindow() {
  if (app.isQuitting) return null;
  if (isLiveHandle(settingsWindow)) {
    focusWindow(settingsWindow);
    return;
  }
  settingsWindow = null;
  const win = new BrowserWindow({
    width: 540,
    height: 720,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'DS Harness 设置',
    backgroundColor: '#0b1220',
    icon: getIconPath(),
    autoHideMenuBar: process.platform !== 'darwin',
    webPreferences: {
      preload: path.join(__dirname, 'settings-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });
  settingsWindow = win;
  win.webContents.on('will-navigate', (event, u) => handleSettingsNavigation(event, u, win));
  win.webContents.on('will-redirect', (event, u) => handleSettingsNavigation(event, u, win));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.loadFile(path.join(__dirname, 'settings.html')).catch((error) => {
    log('设置窗口加载失败:', error && error.message ? error.message : String(error));
  });
  win.on('closed', () => {
    if (updateWin === win) updateWin = null;
    if (settingsWindow === win) settingsWindow = null;
  });
}

// 探测全局安装的 dsh。先解析 PATH 得到绝对 launcher，再以 --version
// 验证，避免把命令交给 shell 或把“存在但不可执行”的残留误判为可用。
async function detectGlobalDsh() {
  const launcher = findExecutableOnPath('dsh');
  if (!launcher) return { found: false, version: '', launcher: '', detail: 'PATH 中未找到 dsh' };
  const verified = await verifyLauncher(launcher);
  return { ...verified, global: true, launcher };
}

// 全局更新 DSH；使用已解析的 npm launcher 与专用代理环境，不经 shell。
function updateGlobalDsh(onData, onDone) {
  if (dshUpdating || isChildProcessRunning(dshUpdateProc)) {
    onDone(false, 'DSH 更新进行中');
    return null;
  }
  const npm = resolveNpmLauncher();
  if (!npm) {
    onDone(false, 'PATH 中未找到 npm');
    return null;
  }
  dshUpdating = true;
  let proc = null;
  const complete = createOnceCompletion((ok, message) => {
    if (dshUpdateProc === proc) dshUpdateProc = null;
    if (dshUpdateCompletion === complete) dshUpdateCompletion = null;
    dshUpdating = false;
    onDone(ok, message);
  });
  dshUpdateCompletion = complete;
  try {
    proc = spawnObserved(npm, ['install', '-g', DSH_PACKAGE_NAME], {
      cwd: app.getPath('home'),
      detached: process.platform !== 'win32',
      env: dshRuntimeEnv
    });
    dshUpdateProc = proc;
    proc.stdout?.on('data', (d) => onData(maskSensitiveText(String(d))));
    proc.stderr?.on('data', (d) => onData(maskSensitiveText(String(d))));
    proc.once('error', (e) => complete(false, e && e.message ? e.message : String(e)));
    proc.once('close', (code) => complete(code === 0, `退出码 ${code}`));
  } catch (error) {
    complete(false, error && error.message ? error.message : String(error));
    throw error;
  }
  return proc;
}

function isDshUpdateRunning() {
  return dshUpdating || isChildProcessRunning(dshUpdateProc);
}

async function stopGlobalDshUpdate(reason = '应用正在退出') {
  const proc = dshUpdateProc;
  const complete = dshUpdateCompletion;
  // Complete first so renderer/UI state and the global guard are released even
  // if the child never delivers a close event after termination.
  if (complete) complete(false, reason);
  dshUpdateProc = null;
  dshUpdateCompletion = null;
  dshUpdating = false;
  if (!proc || !isChildProcessRunning(proc)) return true;
  try {
    return await terminateObservedChild(proc);
  } catch (error) {
    log('停止 DSH 更新进程时出错:', error && error.message ? error.message : String(error));
    return false;
  }
}

// ---------------- IPC ----------------
ipcMain.handle('retry-connect', (e) => {
  requireAuthorizedFrame(e, 'main');
  return loadWithConnectFlow();
});
ipcMain.handle('loading:subscribe', (e) => {
  requireAuthorizedFrame(e, 'main');
  // Replay only to the exact loading frame that registered. Future sends are
  // likewise gated by isExactLoadingDocument(), so a target page never sees
  // connection state even if it reuses the BrowserWindow.
  if (lastConnectionStatus && isExactLoadingDocument(mainWindow)) {
    try { mainWindow.webContents.send('conn-status', lastConnectionStatus); } catch { /* ignore */ }
  }
  return { ok: true };
});
ipcMain.handle('connection:choose-runtime', (e, choice) => {
  requireAuthorizedFrame(e, 'main');
  if (choice !== 'global' && choice !== 'npx') return { ok: false, message: '运行时选择无效' };
  if (!runtimeChoiceWaiter) return { ok: false, message: '当前没有等待中的运行时选择' };
  const waiter = runtimeChoiceWaiter;
  runtimeChoiceWaiter = null;
  try { waiter.resolve(choice); } catch { /* ignore */ }
  return { ok: true, choice };
});
ipcMain.handle('open-config-folder', (e) => {
  requireAuthorizedFrame(e, 'main');
  shell.showItemInFolder(CONFIG_PATH);
});
ipcMain.handle('app:get-version', (e) => {
  requireAuthorizedFrame(e, 'settings');
  return { version: app.getVersion(), ...getUpdateCapability() };
});

// 设置相关
ipcMain.handle('settings:get', (e) => {
  requireAuthorizedFrame(e, 'settings');
  return {
    ok: true,
    settings: { ...userSettings },
    runtimePreference,
    loginItemActual: getLoginItemStatus(),
    closeToTrayLegacy: config.closeToTray // 兼容提示：config.json 的旧字段已由设置界面取代
  };
});
ipcMain.handle('settings:set', async (e, patch) => {
  requireAuthorizedFrame(e, 'settings');
  const validation = validateSettingsPatch(patch);
  if (!validation.ok) return validation;

  const prevMode = userSettings.serverMode;
  const previousPreference = runtimePreference;
  const hasProxyPatch = Object.prototype.hasOwnProperty.call(validation.patch, 'proxy');
  const prevProxy = userSettings.proxy;
  const previousSettings = userSettings;
  userSettings = { ...userSettings, ...validation.patch };
  if (Object.prototype.hasOwnProperty.call(validation.patch, 'serverMode')) {
    runtimePreference = validation.patch.serverMode === 'global' || validation.patch.serverMode === 'npx'
      ? validation.patch.serverMode
      : '';
  }
  const persisted = saveSettings();
  if (!persisted.ok) {
    userSettings = previousSettings;
    runtimePreference = previousPreference;
    return { ok: false, message: `保存设置失败：${persisted.message || '无法写入设置文件'}` };
  }
  const loginItemResult = applyLoginItem();
  if (Object.prototype.hasOwnProperty.call(validation.patch, 'loginItem') && !loginItemResult.ok) {
    userSettings = previousSettings;
    runtimePreference = previousPreference;
    const rollback = saveSettings();
    return {
      ok: false,
      message: `开机自启动应用失败：${loginItemResult.message || '系统拒绝设置'}${rollback.ok ? '' : '；且回滚保存失败'}`
    };
  }
  // 服务模式变化且正在轮询/已连接时提示用户重启应用生效
  const result = { ok: true, modeChanged: prevMode !== userSettings.serverMode };
  if (hasProxyPatch) {
    const requestedProxy = validation.patch.proxy;
    const proxyChanged = prevProxy !== requestedProxy;
    // 仅在目标已经稳定应用时复用；相同的磁盘值若仍是
    // uninitialized（例如刚启动或上次应用失败），仍必须实际应用。
    const proxyStable = requestedProxy
      ? activeProxyMode === 'manual' && activeProxy === requestedProxy
      : (activeProxyMode === 'auto' || activeProxyMode === 'system');
    // Saving an empty value explicitly switches back to automatic mode. Even
    // when the previous value was already empty, re-probe so a newly started
    // system/local proxy is not hidden behind a cached result.
    const shouldApplyProxy = proxyChanged || !proxyStable || !requestedProxy;
    if (!shouldApplyProxy) {
      result.proxyApplied = activeProxyMode !== 'uninitialized';
      result.proxyMode = activeProxyMode;
    } else {
      try {
        const proxyResult = await applyConfiguredProxy(requestedProxy);
        result.proxyApplied = !!proxyResult.ok;
        result.proxyMode = proxyResult.mode;
      } catch (err) {
        result.proxyApplied = false;
        result.proxyMode = activeProxyMode;
        result.ok = false;
        result.saved = true;
        result.message = `设置已保存，但代理应用失败：${err && err.message ? err.message : String(err)}`;
      }
    }
  }
  return result;
});
ipcMain.handle('dsh:detect', (e) => {
  requireAuthorizedFrame(e, 'settings');
  return detectGlobalDsh();
});
ipcMain.handle('dsh:update:start', async (e) => {
  requireAuthorizedFrame(e, 'settings');
  const lock = getUpdateOperationLock('dsh');
  if (!lock.ok) return { started: false, message: lock.message, retryable: !!lock.retryable };
  if (app.isQuitting) {
    return { started: false, message: '应用更新正在安装或应用正在退出' };
  }

  try {
    const proxyResult = await ensureProxy();
    dshRuntimeEnv = buildProxyEnvironment(proxyResult && proxyResult.proxy, process.env);
  } catch (proxyError) {
    dshRuntimeEnv = { ...process.env };
    log('DSH 更新代理检测失败，回退直连:', maskSensitiveText(proxyError && proxyError.message ? proxyError.message : String(proxyError)));
  }

  const win = settingsWindow;
  let completed = false;
  const done = (ok, msg) => {
    if (completed) return;
    completed = true;
    dshUpdating = false;
    if (hasLiveWebContents(win)) {
      try { win.webContents.send('dsh-update-done', { ok, msg }); } catch { /* ignore */ }
    }
  };
  try {
    const proc = updateGlobalDsh(
      (chunk) => {
        if (hasLiveWebContents(win)) {
          try { win.webContents.send('dsh-update-log', chunk); } catch { /* ignore */ }
        }
      },
      done
    );
    if (!proc) return { started: false, message: 'DSH 更新进行中' };
  } catch (err) {
    done(false, err.message);
    return { started: false, message: err.message };
  }
  return { started: true };
});

// 应用更新相关
ipcMain.handle('app-update:set-window', (e) => {
  requireAuthorizedFrame(e, 'settings');
  updateWin = settingsWindow;
  // The renderer registers onUpdateStatus before invoking this handler. Replay
  // the snapshot through that one event channel; future statuses use the same
  // settingsWindow channel. Returning the snapshot as well would duplicate it
  // and could let a newer event be overwritten by a late Promise continuation.
  if (lastUpdateStatus && hasLiveWebContents(updateWin)) {
    try { updateWin.webContents.send('update-status', lastUpdateStatus); } catch { /* ignore */ }
  }
  return { ok: true };
});
ipcMain.handle('app-update:check', async (e) => {
  requireAuthorizedFrame(e, 'settings');
  return checkAppUpdateOperation();
});
ipcMain.handle('app-update:download', async (e) => {
  requireAuthorizedFrame(e, 'settings');
  const capability = getUpdateCapability();
  if (!capability.updateSupported) return { ok: false, ...capability, message: capability.updateReason };
  const lock = getUpdateOperationLock('app-download');
  if (!lock.ok) return { ok: false, ...capability, ...lock };
  updating = true;
  try {
    appUpdateDownloaded = false;
    await autoUpdater.downloadUpdate();
    return { ok: true, ...capability };
  } catch (err) {
    const result = { ok: false, ...capability, message: err && err.message ? err.message : String(err) };
    sendUpdateErrorIfNeeded(result);
    return result;
  } finally {
    finishAppUpdateOperation();
  }
});
ipcMain.handle('app-update:install', async (e) => {
  requireAuthorizedFrame(e, 'settings');
  const capability = getUpdateCapability();
  if (!capability.updateSupported) return { ok: false, ...capability, message: capability.updateReason };
  const lock = getUpdateOperationLock('app-install');
  if (!lock.ok) {
    return updateInstallFailure(capability, lock.message, !!lock.installStarted, {
      retryableInstall: !!lock.retryableInstall,
      ...(lock.restartRequired ? { restartRequired: true } : {})
    });
  }
  if (updateInstallState !== 'idle') {
    return updateInstallFailure(
      capability,
      updateInstallState === 'started'
        ? '更新安装已启动'
        : (updateInstallState === 'failed-restart' ? '安装失败；请重启应用后重试' : '更新安装请求进行中'),
      updateInstallState === 'started',
      updateInstallState === 'failed-restart' ? { restartRequired: true } : {}
    );
  }
  if (!appUpdateDownloaded) return { ok: false, ...capability, message: '更新尚未下载完成' };
  const result = await startDownloadedUpdateInstall(capability);
  if (!result.ok) sendUpdateErrorIfNeeded(result);
  return result;
});

// 代理探测（设置保存复用 settings:get/settings:set，不再提供重复别名）
ipcMain.handle('proxy:detect', async (e, force) => {
  requireAuthorizedFrame(e, 'settings');
  // force=true 忽略当前手填值开始探测；detectProxyForSettings 会在异步
  // 探测返回后重新核对 generation，避免旧结果覆盖期间保存的手动值。
  return detectProxyForSettings(!!force);
});

// ---------------- 生命周期 ----------------
let quitCleanupPromise = null;
let quitCleanupFinished = false;
let quitCleanupFailed = false;
let quitCleanupServerRef = null;
let quitCleanupUpdateRef = null;

function hasActiveQuitChildren() {
  return isDshUpdateRunning()
    || [serverProc, quitCleanupServerRef, quitCleanupUpdateRef]
      .some((proc) => isChildProcessRunning(proc));
}

function beginQuitCleanup() {
  if (quitCleanupPromise) return quitCleanupPromise;
  const serverRef = serverProc;
  const updateRef = dshUpdateProc;
  quitCleanupServerRef = serverRef;
  quitCleanupUpdateRef = updateRef;
  quitCleanupFailed = false;

  const forceStop = async (proc, label) => {
    if (!proc || !isChildProcessRunning(proc)) return true;
    try {
      return await terminateObservedChild(proc);
    } catch (error) {
      log(`强制停止${label}失败:`, maskSensitiveText(error && error.message ? error.message : String(error)));
      return false;
    }
  };

  const cleanup = (async () => {
    const [updateStopped, serverStopped] = await Promise.all([
      Promise.resolve().then(() => stopGlobalDshUpdate()).catch((error) => {
        log('停止 DSH 更新进程失败:', maskSensitiveText(error && error.message ? error.message : String(error)));
        return false;
      }),
      Promise.resolve().then(() => killServer(serverRef)).catch((error) => {
        log('停止服务进程失败:', maskSensitiveText(error && error.message ? error.message : String(error)));
        return false;
      })
    ]);

    let updateOk = updateStopped === true && !isChildProcessRunning(updateRef);
    let serverOk = serverStopped === true && !isChildProcessRunning(serverRef);
    // A false result gets one separate, bounded tree termination using the
    // original references. Never report success until liveness is observed.
    if (!updateOk) updateOk = await forceStop(updateRef, 'DSH 更新进程');
    if (!serverOk) serverOk = await forceStop(serverRef, '服务进程');

    const result = evaluateQuitCleanup({
      stopUpdateOk: updateOk,
      stopServerOk: serverOk,
      updateAlive: isChildProcessRunning(updateRef),
      serverAlive: isChildProcessRunning(serverRef)
    });
    if (!result.ok) {
      if (isChildProcessRunning(updateRef)) dshUpdateProc = updateRef;
      if (isChildProcessRunning(serverRef)) serverProc = serverRef;
      log('退出清理失败:', maskSensitiveText(result.message));
      return false;
    }
    return true;
  })();

  quitCleanupPromise = cleanup.then((ok) => {
    quitCleanupFinished = ok === true;
    quitCleanupFailed = !quitCleanupFinished;
    // The work promise is settled before this callback clears the gate. A
    // second before-quit event during the callback therefore still sees the
    // confirmed finished flag, while an in-flight cleanup remains blocked.
    quitCleanupPromise = null;
    if (quitCleanupFinished) {
      quitCleanupServerRef = null;
      quitCleanupUpdateRef = null;
      try { app.quit(); } catch (error) {
        log('清理后退出应用失败:', maskSensitiveText(error && error.message ? error.message : String(error)));
      }
    } else {
      // Explicit final strategy: leave the app open so the user can retry;
      // never recurse into app.quit after an unconfirmed termination.
      app.isQuitting = false;
    }
    return quitCleanupFinished;
  }, (error) => {
    quitCleanupFinished = false;
    quitCleanupFailed = true;
    quitCleanupPromise = null;
    app.isQuitting = false;
    log('退出清理子进程失败:', maskSensitiveText(error && error.message ? error.message : String(error)));
    return false;
  });
  return quitCleanupPromise;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(() => {
    cleanOldLogs();
    applyLoginItem();
    createWindow();
    // 启动后 10 秒自动检查（仅检查，不自动下载）。能力检查在 helper 内，
    // 因此开发模式/portable/未知 Linux 格式不会触碰 autoUpdater；失败会缓存
    // error 状态或通过 available 通知反馈，不再完全静默。
    setTimeout(async () => {
      try {
        const result = await checkAppUpdateOperation();
        sendUpdateErrorIfNeeded(result);
        if (result && result.updateSupported === false) log('跳过应用更新:', result.updateReason);
      } catch (err) {
        const message = err && err.message ? err.message : String(err);
        sendUpdateEvent('update-status', { state: 'error', message });
      }
    }, 10_000);
    app.on('activate', () => {
      showMainWindow();
    });
  });

  app.on('before-quit', (event) => {
    app.isQuitting = true;
    const gate = shouldDeferQuit({
      cleanupInFlight: !!quitCleanupPromise,
      cleanupFinished: quitCleanupFinished,
      hasActiveChildren: hasActiveQuitChildren() || quitCleanupFailed
    });
    if (gate.prevent) {
      event.preventDefault();
      void beginQuitCleanup();
      return;
    }
    destroyTray();
  });

  app.on('will-quit', () => {
    destroyTray();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('quit', () => {
    destroyTray();
  });
}
