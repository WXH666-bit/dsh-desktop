'use strict';

// Pure, dependency-free rules shared by the main process and node:test tests.
// Keep Electron objects and filesystem access out of this module so the state
// rules can be checked without starting an Electron process.

const DEFAULT_SETTINGS = Object.freeze({
  loginItem: false,
  closeAction: 'exit',
  serverMode: 'npx',
  proxy: ''
});

const SETTINGS_KEYS = new Set(['loginItem', 'closeAction', 'serverMode', 'proxy']);
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks5:']);

function normalizeProxySetting(value) {
  if (typeof value !== 'string') return null;
  const proxy = value.trim();
  if (!proxy) return '';
  if (!/^[a-z][a-z\d+.-]*:\/\//i.test(proxy)) return null;
  try {
    const parsed = new URL(proxy);
    if (!PROXY_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) return null;
  } catch {
    return null;
  }
  return proxy;
}

function sanitizeSettings(raw, defaults = DEFAULT_SETTINGS) {
  const sanitized = { ...defaults };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return sanitized;
  if (typeof raw.loginItem === 'boolean') sanitized.loginItem = raw.loginItem;
  if (raw.closeAction === 'exit' || raw.closeAction === 'tray') sanitized.closeAction = raw.closeAction;
  if (raw.serverMode === 'npx' || raw.serverMode === 'global') sanitized.serverMode = raw.serverMode;
  const proxy = normalizeProxySetting(raw.proxy);
  if (proxy !== null) sanitized.proxy = proxy;
  return sanitized;
}

function validateSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, message: '设置必须是对象' };
  }
  const unknownKeys = Object.keys(patch).filter((key) => !SETTINGS_KEYS.has(key));
  if (unknownKeys.length) {
    return { ok: false, message: `不支持的设置项：${unknownKeys.join(', ')}` };
  }
  const normalized = {};
  for (const key of Object.keys(patch)) {
    const value = patch[key];
    if (key === 'loginItem') {
      if (typeof value !== 'boolean') return { ok: false, message: 'loginItem 必须是布尔值' };
      normalized.loginItem = value;
    } else if (key === 'closeAction') {
      if (value !== 'exit' && value !== 'tray') return { ok: false, message: 'closeAction 值无效' };
      normalized.closeAction = value;
    } else if (key === 'serverMode') {
      if (value !== 'npx' && value !== 'global') return { ok: false, message: 'serverMode 值无效' };
      normalized.serverMode = value;
    } else if (key === 'proxy') {
      const proxy = normalizeProxySetting(value);
      if (proxy === null) return { ok: false, message: 'proxy 必须为空或 http/https/socks4/socks5 URL' };
      normalized.proxy = proxy;
    }
  }
  return { ok: true, patch: normalized };
}

function parseRegistryValue(output, valueName) {
  if (typeof output !== 'string') return '';
  const escaped = valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = output.match(new RegExp(`^\\s*${escaped}\\s+REG_\\S+\\s+(.+?)\\s*$`, 'im'));
  return match ? match[1].trim() : '';
}

function normalizeWindowsProxyEndpoint(value, protocolHint = '') {
  const endpoint = String(value || '').trim();
  if (!endpoint || endpoint === '<direct>') return '';
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(endpoint)) return endpoint;
  const hint = String(protocolHint || '').toLowerCase();
  const defaultProtocol = /:1080$/.test(endpoint) ? 'socks5' : 'http';
  const protocol = hint === 'https' || hint === 'http'
    ? hint
    : (/^socks(?:4|5)?$/.test(hint) ? (hint === 'socks4' ? 'socks4' : 'socks5') : defaultProtocol);
  return `${protocol}://${endpoint}`;
}

// Windows ProxyServer 常见值：host:port，或 http=host:port;https=host:port。
function parseWindowsProxyServer(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const parts = raw.split(';').map((part) => part.trim()).filter(Boolean);
  const keyed = [];
  for (const part of parts) {
    const separator = part.indexOf('=');
    if (separator > 0) keyed.push([part.slice(0, separator).trim(), part.slice(separator + 1).trim()]);
  }
  if (!keyed.length) return normalizeWindowsProxyEndpoint(parts[0]);
  const preferred = ['https', 'http', 'socks5', 'socks4', 'socks'];
  for (const key of preferred) {
    const entry = keyed.find(([name]) => name.toLowerCase() === key);
    if (entry) {
      const normalized = normalizeWindowsProxyEndpoint(entry[1], entry[0]);
      if (normalized) return normalized;
    }
  }
  for (const [key, endpoint] of keyed) {
    const normalized = normalizeWindowsProxyEndpoint(endpoint, key);
    if (normalized) return normalized;
  }
  return '';
}

function parseWindowsProxyRegistry(output) {
  const enabled = parseRegistryValue(output, 'ProxyEnable');
  if (!/^0x0*1$|^1$/i.test(enabled)) return '';
  return parseWindowsProxyServer(parseRegistryValue(output, 'ProxyServer'));
}

function determineUpdateCapability({
  packaged,
  platform,
  portable = false,
  updaterType = '',
  linuxPackageType = '',
  appImagePath = '',
  macSigned = false
} = {}) {
  if (!packaged) {
    return { updateSupported: false, updateReason: '开发模式不支持应用自动更新' };
  }

  if (platform === 'win32') {
    if (portable) {
      return { updateSupported: false, updateReason: 'Windows 便携版不支持应用自动更新，请使用 NSIS 安装版' };
    }
    if (updaterType && updaterType !== 'NsisUpdater') {
      return { updateSupported: false, updateReason: `Windows 当前更新器类型为 ${updaterType}，仅 NSIS 安装版支持自动更新` };
    }
    return { updateSupported: true, updateReason: '' };
  }

  if (platform === 'darwin' && !macSigned) {
    return { updateSupported: false, updateReason: '当前 macOS 构建未签名，暂不支持应用自动更新' };
  }

  if (platform === 'linux') {
    const packageType = String(linuxPackageType || '').toLowerCase();
    if (packageType && packageType !== 'deb' && packageType !== 'appimage') {
      return { updateSupported: false, updateReason: `当前 Linux 打包格式为 ${packageType}，仅支持 AppImage 和 deb 自动更新` };
    }
    if (packageType === 'deb') {
      if (updaterType && updaterType !== 'DebUpdater') {
        return { updateSupported: false, updateReason: `Linux deb 运行时使用了 ${updaterType}，无法安全执行 deb 自动更新` };
      }
      return { updateSupported: true, updateReason: '' };
    }
    if (updaterType === 'DebUpdater') {
      if (packageType && packageType !== 'deb') {
        return { updateSupported: false, updateReason: `Linux ${packageType} 运行时使用了 DebUpdater，无法安全执行 deb 自动更新` };
      }
      return { updateSupported: true, updateReason: '' };
    }
    if (appImagePath) {
      if (!/^(?:[a-zA-Z]:[\\/]|\\\\|\/)/.test(String(appImagePath))) {
        return { updateSupported: false, updateReason: 'Linux AppImage 的 APPIMAGE 路径无效，无法执行应用自动更新' };
      }
      if (updaterType && updaterType !== 'AppImageUpdater') {
        return { updateSupported: false, updateReason: `Linux AppImage 运行时使用了 ${updaterType}，无法安全执行 AppImage 自动更新` };
      }
      return { updateSupported: true, updateReason: '' };
    }
    return { updateSupported: false, updateReason: '无法识别当前 Linux 打包格式（需要 AppImage 或 deb），已禁用应用自动更新' };
  }

  return { updateSupported: false, updateReason: '当前发行平台/格式不支持应用自动更新' };
}

function localDateStamp(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('无效日期');
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function logFileName(value = new Date(), prefix = 'dsh-desktop') {
  return `${prefix}-${localDateStamp(value)}.log`;
}

function isLiveHandle(value) {
  if (!value || typeof value.isDestroyed !== 'function') return false;
  try {
    return !value.isDestroyed();
  } catch {
    return false;
  }
}

function shouldCreateTray(existingTray) {
  return !isLiveHandle(existingTray);
}

// Keep completion callbacks (notably child-process error/close handlers) at
// exactly-once semantics.  Node may emit both events for a failed spawn.
function createOnceCompletion(callback) {
  if (typeof callback !== 'function') throw new TypeError('callback 必须是函数');
  let completed = false;
  return (...args) => {
    if (completed) return false;
    completed = true;
    callback(...args);
    return true;
  };
}

function createScopedNavigationAuthorizer(expectedUrl) {
  let active = false;
  let consumed = false;
  return Object.freeze({
    begin() {
      active = true;
      consumed = false;
    },
    consume(url) {
      if (url !== expectedUrl || !active || consumed) return false;
      consumed = true;
      active = false;
      return true;
    },
    end() {
      active = false;
    },
    isActive() {
      return active;
    }
  });
}

// Keep the two update domains mutually exclusive.  `appUpdateDownloaded` is
// deliberately not an input here: a downloaded update is an idle, pending
// state and must not block a DSH update.  Only an in-flight app operation or
// an active install state is considered busy.
function decideUpdateOperationLock({
  operation,
  updating = false,
  dshUpdating = false,
  installState = 'idle'
} = {}) {
  const op = String(operation || '');
  const appInstallActive = installState === 'starting' || installState === 'started';
  const installNeedsRestart = installState === 'failed-restart';

  if (op === 'dsh') {
    if (dshUpdating) {
      return { ok: false, retryable: true, reason: 'dsh', message: 'DSH 更新进行中' };
    }
    if (updating) {
      return {
        ok: false,
        retryable: true,
        reason: 'app-update',
        message: '应用更新检查或下载正在进行，请完成后重试'
      };
    }
    if (appInstallActive || installNeedsRestart) {
      return {
        ok: false,
        retryable: true,
        reason: 'app-install',
        message: '应用更新正在安装或等待重启，请稍后重试'
      };
    }
    return { ok: true };
  }

  if (op === 'app-check' || op === 'app-download' || op === 'app-install') {
    if (dshUpdating) {
      return {
        ok: false,
        retryable: true,
        retryableInstall: op === 'app-install',
        reason: 'dsh',
        message: 'DSH 更新正在运行，请完成后重试'
      };
    }
    if (appInstallActive) {
      return {
        ok: false,
        retryable: true,
        retryableInstall: false,
        installStarted: installState === 'started',
        reason: 'app-install',
        message: '应用更新正在安装或等待重启，请稍后重试'
      };
    }
    if (updating) {
      return {
        ok: false,
        retryable: true,
        retryableInstall: op === 'app-install',
        reason: 'app-update',
        message: op === 'app-install'
          ? '应用更新检查或下载正在收尾，请稍后重试'
          : '应用更新操作进行中，请稍后重试'
      };
    }
    return { ok: true };
  }

  return { ok: false, retryable: false, reason: 'unknown', message: '未知更新操作' };
}

function isChildProcessRunning(proc) {
  if (!proc || typeof proc !== 'object') return false;
  // exitCode/signalCode stay null until the child has actually exited.  The
  // killed flag only means a kill request was sent, so it is intentionally not
  // used as the liveness signal here.
  return (proc.exitCode === null || proc.exitCode === undefined)
    && (proc.signalCode === null || proc.signalCode === undefined);
}

// electron-updater 6.8.9's BaseUpdater.install() sets this protected runtime
// field before doInstall(), but only BaseUpdater.quitAndInstall() resets it on
// a false result.  Access is deliberately version- and shape-guarded: a
// future updater must fall back to the "restart required" UI state instead of
// mutating an unknown private field.
function resetFailedUpdaterInstallFlag(updater, runtimeVersion, expectedVersion = '6.8.9') {
  if (runtimeVersion !== expectedVersion || !updater || typeof updater !== 'object') return false;
  const descriptor = Object.getOwnPropertyDescriptor(updater, 'quitAndInstallCalled');
  if (!descriptor || descriptor.writable !== true || typeof descriptor.value !== 'boolean') return false;
  try {
    updater.quitAndInstallCalled = false;
    return updater.quitAndInstallCalled === false;
  } catch {
    return false;
  }
}

module.exports = {
  DEFAULT_SETTINGS,
  SETTINGS_KEYS,
  PROXY_PROTOCOLS,
  normalizeProxySetting,
  sanitizeSettings,
  validateSettingsPatch,
  parseRegistryValue,
  normalizeWindowsProxyEndpoint,
  parseWindowsProxyServer,
  parseWindowsProxyRegistry,
  determineUpdateCapability,
  localDateStamp,
  logFileName,
  isLiveHandle,
  shouldCreateTray,
  createOnceCompletion,
  createScopedNavigationAuthorizer,
  decideUpdateOperationLock,
  isChildProcessRunning,
  resetFailedUpdaterInstallFlag
};
