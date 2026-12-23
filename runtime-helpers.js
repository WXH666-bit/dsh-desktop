'use strict';

// Rules shared by the main process and node:test tests.
// Keep Electron objects and filesystem access out of this module so the state
// rules can be checked without starting an Electron process.
const semver = require('semver');
const DSH_PACKAGE_NAME = '@deepseek-ai/dsh';

const DEFAULT_SETTINGS = Object.freeze({
  loginItem: false,
  closeAction: 'exit',
  serverMode: 'auto',
  proxy: '',
  npmRegistry: 'https://registry.npmmirror.com'
});

const SETTINGS_KEYS = new Set(['loginItem', 'closeAction', 'serverMode', 'proxy', 'npmRegistry']);
const PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks4:', 'socks5:']);
const NPM_REGISTRY_DEFAULT = 'https://registry.npmmirror.com';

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

// npm registry is intentionally narrower than the proxy setting.  npm only
// needs an HTTP(S) registry endpoint here; credentials, query strings and
// fragments must never be accepted from the settings page or persisted to
// disk.  Keep the original trimmed spelling (rather than URL#toString()) so
// a user supplied path and trailing slash are not unexpectedly rewritten.
function normalizeNpmRegistry(value) {
  if (typeof value !== 'string') return null;
  const registry = value.trim();
  if (!registry) return '';
  if (/[?#]/.test(registry)) return null;
  try {
    const parsed = new URL(registry);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || parsed.username || parsed.password) return null;
  } catch {
    return null;
  }
  return registry;
}

function maskSensitiveText(value) {
  return String(value || '')
    .replace(/([a-z][a-z\d+.-]*:\/\/)([^\s/@]+):([^\s/@]+)@/gi, '$1***:***@')
    .replace(/([?&]token=)[^\s&#"'<>]*/gi, '$1[REDACTED]');
}

// npm recognises proxy and https-proxy. HTTP_PROXY and ALL_PROXY are standard
// environment variables, but their npm_config_* counterparts trigger warnings.
const LEGACY_NPM_PROXY = /^npm_config_(?:http|all)[_-]proxy$/i;

function buildProxyEnvironment(proxyUrl, baseEnv = {}) {
  const env = { ...baseEnv };
  const inherited = findInheritedProxy(baseEnv);
  for (const key of Object.keys(env)) {
    if (LEGACY_NPM_PROXY.test(key)) delete env[key];
  }
  // Preserve the proxy route if an old alias was the user's only setting.
  const proxy = normalizeProxySetting(proxyUrl) ||
    (inherited && LEGACY_NPM_PROXY.test(inherited.key) && normalizeProxySetting(inherited.value));
  if (!proxy) return env;
  for (const key of INHERITED_PROXY_ENV_KEYS) env[key] = proxy;
  const noProxy = String(env.NO_PROXY || env.no_proxy || '').split(',').map((part) => part.trim()).filter(Boolean);
  for (const host of ['localhost', '127.0.0.1', '::1']) {
    if (!noProxy.includes(host)) noProxy.push(host);
  }
  env.NO_PROXY = noProxy.join(',');
  env.no_proxy = env.NO_PROXY;
  return env;
}

// Environment keys npm and Node commonly use for a proxy.  The lookup is
// deliberately explicit instead of normalising all environment keys: callers
// must receive the user's environment unchanged on proxy/unknown routes.
const INHERITED_PROXY_ENV_KEYS = Object.freeze([
  'HTTPS_PROXY', 'https_proxy',
  'HTTP_PROXY', 'http_proxy',
  'ALL_PROXY', 'all_proxy',
  'npm_config_proxy', 'NPM_CONFIG_PROXY',
  'npm_config_https_proxy', 'NPM_CONFIG_HTTPS_PROXY'
]);

function findInheritedProxy(baseEnv = {}) {
  if (!baseEnv || typeof baseEnv !== 'object') return null;
  for (const key of INHERITED_PROXY_ENV_KEYS) {
    const value = String(baseEnv[key] || '').trim();
    if (value) return { key, value };
  }
  for (const key of Object.keys(baseEnv)) {
    if (!LEGACY_NPM_PROXY.test(key)) continue;
    const value = String(baseEnv[key] || '').trim();
    if (value) return { key, value };
  }
  return null;
}

function resolveDshNetworkOptions(options = {}, maybeBaseEnv, maybeNpmRegistry) {
  // The object form is used by the app and tests.  Accepting the old-looking
  // positional shape keeps this helper convenient for small integrations and
  // does not alter the object API.
  if (typeof options === 'string') {
    return {
      proxyResult: options ? { proxy: options, source: '显式代理' } : null,
      baseEnv: maybeBaseEnv && typeof maybeBaseEnv === 'object' ? maybeBaseEnv : {},
      npmRegistry: maybeNpmRegistry
    };
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) return {};
  return options;
}

// Build the environment passed to every DSH/npm/npx child and report why the
// route was selected.  This is pure: neither `baseEnv` nor process.env is ever
// changed.  `route` is one of:
//   proxy   — explicit/detected/inherited proxy wins; keep registry untouched
//   registry — direct connectivity was explicitly confirmed; use app mirror
//   unknown — detection failed/was not confirmed; inherit the environment
//
// A result from ensureProxy may use `direct: true`, `confirmedDirect: true`,
// or `route: 'direct'`/`'registry'`; these spellings make the boundary robust
// to older callers while keeping the decision itself in this pure function.
function buildDshNetworkEnvironment(options = {}, maybeBaseEnv, maybeNpmRegistry) {
  const resolved = resolveDshNetworkOptions(options, maybeBaseEnv, maybeNpmRegistry);
  const baseEnvCandidate = resolved.baseEnv || resolved.env;
  const baseEnv = baseEnvCandidate && typeof baseEnvCandidate === 'object'
    ? baseEnvCandidate
    : {};
  const proxyResultValue = resolved.proxyResult !== undefined
    ? resolved.proxyResult
    : (resolved.detectedProxyResult !== undefined
      ? resolved.detectedProxyResult
      : (resolved.proxy && typeof resolved.proxy === 'object' ? resolved.proxy : null));
  const proxyResult = proxyResultValue && typeof proxyResultValue === 'object'
    ? proxyResultValue
    : (typeof proxyResultValue === 'string' ? { proxy: proxyResultValue } : {});
  const explicitValue = resolved.explicitProxy || resolved.manualProxy || resolved.configuredProxy
    || (typeof resolved.proxy === 'string' ? resolved.proxy : '') || '';
  const explicitProxy = normalizeProxySetting(String(explicitValue || '').trim());
  const detectedProxy = normalizeProxySetting(String(proxyResult.proxy || resolved.detectedProxy || resolved.proxyUrl || '').trim());
  const selectedProxy = explicitProxy || detectedProxy || '';
  const env = buildProxyEnvironment(selectedProxy, baseEnv);
  const inherited = findInheritedProxy(baseEnv);
  const registryValue = normalizeNpmRegistry(resolved.npmRegistry || resolved.registry);
  const npmRegistry = registryValue || NPM_REGISTRY_DEFAULT;

  if (selectedProxy) {
    return {
      env,
      route: 'proxy',
      source: explicitProxy ? '显式代理' : (proxyResult.source || proxyResult.mode || '探测代理'),
      proxy: selectedProxy,
      registry: '',
      registryApplied: false,
      inheritedProxy: inherited ? inherited.key : ''
    };
  }

  // An inherited proxy is authoritative even when its connectivity probe
  // failed.  The child must not silently switch to the mirror in that case.
  if (inherited) {
    return {
      env,
      route: 'proxy',
      source: '继承环境代理',
      proxy: inherited.value,
      registry: '',
      registryApplied: false,
      inheritedProxy: inherited.key
    };
  }

  // A caller may already have classified the route as proxy while omitting a
  // URL (for example, an OS proxy that npm should discover itself).  Honor
  // that classification and still avoid touching registry settings.
  if (proxyResult.route === 'proxy' || resolved.route === 'proxy') {
    return {
      env,
      route: 'proxy',
      source: proxyResult.source || resolved.source || '代理',
      proxy: '',
      registry: '',
      registryApplied: false,
      inheritedProxy: ''
    };
  }

  const direct = proxyResult.direct === true
    || proxyResult.confirmedDirect === true
    || proxyResult.route === 'direct'
    || proxyResult.route === 'registry'
    || proxyResult.mode === 'direct'
    || resolved.direct === true
    || resolved.confirmedDirect === true
    || resolved.route === 'direct'
    || resolved.route === 'registry';
  if (direct) {
    env.npm_config_registry = npmRegistry;
    env.NPM_CONFIG_REGISTRY = npmRegistry;
    return {
      env,
      route: 'registry',
      source: proxyResult.source || '已确认直连',
      proxy: '',
      registry: npmRegistry,
      registryApplied: true,
      inheritedProxy: ''
    };
  }

  return {
    env,
    route: 'unknown',
    source: proxyResult.source || resolved.source || (proxyResult.error || resolved.error ? '代理检测失败' : '沿用环境/默认网络'),
    proxy: '',
    registry: '',
    registryApplied: false,
    inheritedProxy: ''
  };
}

// `npx` was the pre-1.3 setting value.  Keep accepting it at the boundary,
// but never let it reach the runtime selector: auto owns the safe fallback
// chain now (cached pinned npx -> global -> explicit user choice).
function normalizeServerMode(value, fallback = 'auto') {
  if (value === 'auto' || value === 'global' || value === 'npx') return value;
  return fallback;
}

// DSH's --version output is intentionally parsed separately from stderr.
// npm may print Node/npm versions in an EBADENGINE warning on stderr; those
// values must never become the runtime version.  Keep the token grammar close
// to semver 2.0 so manifest and candidate validation use the same rule.
const STRICT_SEMVER_TOKEN = /(?:^|[^0-9A-Za-z.-])((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)(?![0-9A-Za-z.-])/g;

function isStrictSemver(value) {
  const text = String(value || '');
  if (!text) return false;
  STRICT_SEMVER_TOKEN.lastIndex = 0;
  const match = text.match(STRICT_SEMVER_TOKEN);
  return !!match && match.length === 1 && match[0] === text;
}

// Accept stdout only and return the first strict semver token.  Callers should
// pass stderr only to formatChildFailure when reporting a failed child.
function parseDshVersion(stdout) {
  const text = String(stdout || '');
  STRICT_SEMVER_TOKEN.lastIndex = 0;
  const match = STRICT_SEMVER_TOKEN.exec(text);
  return match ? match[1] : '';
}

function sanitizeSettings(raw, defaults = DEFAULT_SETTINGS) {
  const sanitized = { ...defaults };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return sanitized;
  if (typeof raw.loginItem === 'boolean') sanitized.loginItem = raw.loginItem;
  if (raw.closeAction === 'exit' || raw.closeAction === 'tray') sanitized.closeAction = raw.closeAction;
  // Files written before the runtime preference schema existed used npx as
  // the default. Treat only that unmarked value as legacy; an explicit npx
  // chosen after migration carries the marker and must remain npx.
  const marked = raw.serverModeMigrated === true || Number(raw.settingsSchemaVersion) >= 2;
  if (raw.serverMode === 'npx') sanitized.serverMode = marked ? 'npx' : 'auto';
  else sanitized.serverMode = normalizeServerMode(raw.serverMode, sanitized.serverMode);
  const proxy = normalizeProxySetting(raw.proxy);
  if (proxy !== null) sanitized.proxy = proxy;
  const npmRegistry = normalizeNpmRegistry(raw.npmRegistry);
  if (npmRegistry !== null) sanitized.npmRegistry = npmRegistry || defaults.npmRegistry || NPM_REGISTRY_DEFAULT;
  else if (!normalizeNpmRegistry(sanitized.npmRegistry)) sanitized.npmRegistry = defaults.npmRegistry || NPM_REGISTRY_DEFAULT;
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
      if (value !== 'npx' && value !== 'auto' && value !== 'global') {
        return { ok: false, message: 'serverMode 值无效' };
      }
      // Patch values originate from an explicit settings action, so npx is
      // intentionally preserved instead of being treated as legacy data.
      normalized.serverMode = value;
    } else if (key === 'proxy') {
      const proxy = normalizeProxySetting(value);
      if (proxy === null) return { ok: false, message: 'proxy 必须为空或 http/https/socks4/socks5 URL' };
      normalized.proxy = proxy;
    } else if (key === 'npmRegistry') {
      const npmRegistry = normalizeNpmRegistry(value);
      if (npmRegistry === null) {
        return { ok: false, message: 'npmRegistry 必须是无凭据、无查询/片段的 http/https URL' };
      }
      normalized.npmRegistry = npmRegistry || NPM_REGISTRY_DEFAULT;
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

function resolveStoppedChildReference(current, target, stopped, childExited) {
  if (current !== target) return current;
  return stopped === true || childExited === true ? null : current;
}

const QUIT_CLEANUP_MAX_ROUNDS = 3;

// Keep the retry/abort decision independent from Electron lifecycle state so
// the main process can run a bounded cleanup loop without treating a forced
// quit as a confirmed cleanup. `round` is one-based and represents the round
// that just completed.
function decideQuitCleanupRound({
  round = 1,
  maxRounds = QUIT_CLEANUP_MAX_ROUNDS,
  roundOk = false
} = {}) {
  const currentRound = Math.max(1, Math.trunc(Number(round) || 1));
  const limit = Math.max(1, Math.trunc(Number(maxRounds) || QUIT_CLEANUP_MAX_ROUNDS));
  if (roundOk === true) {
    return {
      state: 'cleaned',
      cleaned: true,
      abandoned: false,
      forced: false,
      retry: false,
      round: currentRound,
      maxRounds: limit
    };
  }
  const abandoned = currentRound >= limit;
  return {
    state: abandoned ? 'abandoned' : 'retry',
    cleaned: false,
    abandoned,
    forced: abandoned,
    retry: !abandoned,
    round: currentRound,
    maxRounds: limit
  };
}

function shouldDeferQuit({
  cleanupInFlight = false,
  cleanupFinished = false,
  cleanupAbandoned = false,
  cleanupForced = false,
  hasActiveChildren = false
} = {}) {
  if (cleanupInFlight && !cleanupFinished) return { prevent: true, reason: 'cleanup-in-flight' };
  // An abandoned/forced result is deliberately distinct from `finished`:
  // active children may remain, but the bounded breaker has decided to let
  // Electron quit. The caller can still report the state to the user.
  if (!cleanupFinished && !cleanupAbandoned && !cleanupForced && hasActiveChildren) {
    return { prevent: true, reason: 'cleanup-needed' };
  }
  if (!cleanupFinished && cleanupForced) return { prevent: false, reason: 'cleanup-forced' };
  if (!cleanupFinished && cleanupAbandoned) return { prevent: false, reason: 'cleanup-abandoned' };
  return { prevent: false, reason: '' };
}

function evaluateQuitCleanup({
  stopUpdateOk = false,
  stopServerOk = false,
  updateAlive = false,
  serverAlive = false
} = {}) {
  const updateStopped = stopUpdateOk === true && !updateAlive;
  const serverStopped = stopServerOk === true && !serverAlive;
  return {
    ok: updateStopped && serverStopped,
    updateStopped,
    serverStopped,
    message: updateStopped && serverStopped ? '' : '退出清理未确认所有子进程退出'
  };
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

const CONNECTION_PHASE_PROGRESS = Object.freeze({
  probe: 5,
  'detect-managed': 20,
  'detect-proxy': 12,
  'detect-global': 35,
  'choose-runtime': null,
  'install-global': null,
  'prepare-npx': null,
  'launch-npx': 60,
  'launch-managed': 60,
  'launch-global': 60,
  'launch-custom': 60,
  'wait-ready': 70,
  ready: 100,
  error: null
});

function normalizeCommandText(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

function isLegacyNpxServerCommand(value) {
  const command = normalizeCommandText(value);
  return /^npx(?:\.cmd)?\s+-y\s+@deepseek-ai\/dsh\s+web(?:\s+--no-open)?$/i.test(command);
}

function isExplicitServerCommand(value, legacyDefault = 'npx -y @deepseek-ai/dsh web') {
  const command = normalizeCommandText(value);
  if (!command || isLegacyNpxServerCommand(command)) return false;
  return normalizeCommandText(legacyDefault) !== command || !isLegacyNpxServerCommand(legacyDefault);
}

// A deliberately small argv parser for a user-supplied config override. It
// never invokes a shell: shell metacharacters are rejected and quotes only
// group an argument containing spaces. This supports the normal forms used in
// config.json (`dsh web`, `"C:\\tools\\dsh.cmd" web`) without pretending to
// implement a shell language.
function parseCommandLine(value) {
  const input = normalizeCommandText(value);
  if (!input || /[\r\n;&|<>`]/.test(input)) return { ok: false, args: [], message: '启动命令包含不安全字符' };
  const args = [];
  let token = '';
  let quote = '';
  let escaped = false;
  for (const char of input) {
    if (escaped) {
      token += char;
      escaped = false;
      continue;
    }
    if (quote) {
      if (char === quote) quote = '';
      else token += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
    } else if (/\s/.test(char)) {
      if (token) {
        args.push(token);
        token = '';
      }
    } else {
      token += char;
    }
  }
  if (escaped) token += '\\';
  if (quote) return { ok: false, args: [], message: '启动命令引号不匹配' };
  if (token) args.push(token);
  return args.length ? { ok: true, args } : { ok: false, args: [], message: '启动命令为空' };
}

function quoteWindowsArg(value) {
  const text = String(value);
  if (!/[\s"&|<>^]/.test(text)) return text;
  return '"' + text.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"';
}

// Node cannot execute .cmd/.bat files with shell:false on Windows. Build one
// verbatim cmd.exe invocation for those compatibility adapters, while leaving
// direct executables on Node's normal Windows argument quoting path.
function buildLauncherInvocation(launcher, args = [], {
  platform = process.platform,
  comSpec = 'cmd.exe'
} = {}) {
  const executable = String(launcher || '');
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable)) {
    const command = [quoteWindowsArg(executable), ...args.map(quoteWindowsArg)].join(' ');
    return {
      file: comSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', '"' + command + '"'],
      windowsVerbatimArguments: true
    };
  }
  return { file: executable, args: [...args], windowsVerbatimArguments: false };
}

function buildNpxArgs(pinnedVersion, command = ['dsh', '--version'], { offline = true } = {}) {
  const version = String(pinnedVersion || '').trim();
  if (!isStrictSemver(version)) return [];
  return ['--yes', offline ? '--offline' : '--prefer-offline', '--package', `${DSH_PACKAGE_NAME}@${version}`, ...command];
}

// A bare install resolves '*' and can report ETARGET for prerelease-only
// packages when latest requires a newer Node. Check the tag before installing
// and use that exact release even if the tag moves during the operation.
async function resolveDshInstallPlan(target, npmJson, currentVersion) {
  if (target !== 'global' && target !== 'npx') throw new Error('无效的 DSH 安装方式');
  if (currentVersion !== undefined && !semver.valid(currentVersion)) {
    throw new Error('无法确认已安装的 DSH 版本，请重新检测。');
  }
  const release = await npmJson(['view', `${DSH_PACKAGE_NAME}@latest`, 'version', 'engines', '--json', '--prefer-online']);
  // npm prints only the version string when the package has no engines field.
  const version = typeof release === 'string' ? release : release?.version;
  if (!semver.valid(version) || !isStrictSemver(version)) throw new Error('npm 未返回有效的 DSH 版本');
  // 镜像可能滞后。没有更新时无需检查新版本的引擎约束，也不生成安装命令。
  if (currentVersion && semver.gte(currentVersion, version)) return { version, available: false };
  const range = release?.engines?.node;
  if (range) {
    if (typeof range !== 'string' || !semver.validRange(range)) throw new Error('DSH 声明的 Node.js 版本范围无效');
    // Electron's embedded Node can differ from the one used by npm.cmd.
    const { node } = await npmJson(['version', '--json']);
    if (!semver.valid(node)) throw new Error('无法确认 npm 使用的 Node.js 版本');
    if (!semver.satisfies(node, range)) {
      throw new Error(`当前 Node.js 为 ${node}，DSH ${version} 要求 Node.js ${range}。请先升级 Node.js 后重试。`);
    }
  }
  const spec = `${DSH_PACKAGE_NAME}@${version}`;
  const args = target === 'global'
    ? ['install', '-g', spec]
    : ['--yes', '--prefer-online', '--package', spec, 'dsh', '--version'];
  return { version, args, available: true };
}

// Desktop-managed DSH instances render inside Electron. Keep the browser
// suppression flag in one place so global, cached-npx, chooser, and fallback
// launch paths cannot drift apart.
function buildDshWebArgs() {
  return ['web', '--no-open'];
}

function buildNpxDshWebArgs(pinnedVersion) {
  return buildNpxArgs(pinnedVersion, ['dsh', ...buildDshWebArgs()]);
}

// DSH persists its built-in appearance choice under the ui-theme namespace.
// Parse only that small YAML shape; malformed or unfamiliar documents simply
// return no preference and let the rendered page remain authoritative.
function parseDshThemePreference(documentText) {
  if (typeof documentText !== 'string' || !documentText) return '';
  const lines = documentText.split(/\r?\n/);
  let sectionIndent = -1;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed === '---') continue;
    const indent = (rawLine.match(/^[\t ]*/) || [''])[0].replace(/\t/g, '  ').length;

    if (sectionIndent < 0) {
      if (/^(?:ui-theme|"ui-theme"|'ui-theme')\s*:\s*(?:#.*)?$/i.test(trimmed)) {
        sectionIndent = indent;
      }
      continue;
    }

    if (indent <= sectionIndent) break;
    const match = trimmed.match(
      /^preference\s*:\s*(?:"(light|dark|system)"|'(light|dark|system)'|(light|dark|system))(?:\s+#.*)?$/i
    );
    if (match) return (match[1] || match[2] || match[3]).toLowerCase();
  }
  return '';
}

function resolveDshNativeThemeSource({ preference = '', pageScheme = '', fallback = 'dark' } = {}) {
  const normalizedPreference = String(preference || '').trim().toLowerCase();
  const normalizedPageScheme = String(pageScheme || '').trim().toLowerCase();
  const normalizedFallback = String(fallback || '').trim().toLowerCase();
  // Keeping Electron on `system` is important: forcing the currently resolved
  // color would also freeze DSH's prefers-color-scheme media query.
  if (normalizedPreference === 'system') return 'system';
  if (normalizedPageScheme === 'light' || normalizedPageScheme === 'dark') return normalizedPageScheme;
  if (normalizedPreference === 'light' || normalizedPreference === 'dark') return normalizedPreference;
  if (normalizedFallback === 'light' || normalizedFallback === 'dark' || normalizedFallback === 'system') {
    return normalizedFallback;
  }
  return 'system';
}

function isValidPinnedRuntimeManifest(manifest, schemaVersion = 1) {
  return !!manifest
    && typeof manifest === 'object'
    && !Array.isArray(manifest)
    && manifest.schemaVersion === schemaVersion
    && manifest.package === DSH_PACKAGE_NAME
    && typeof manifest.pinnedVersion === 'string'
    && isStrictSemver(manifest.pinnedVersion);
}

// A chooser result is one persisted state transition.  In auto mode the
// visible mode remains auto while the preference records the actual form;
// when an explicit mode was waiting for a missing runtime, the selected
// alternative becomes the explicit mode as well.
function resolveRuntimeChoicePersistence({ mode = 'auto', choice = '' } = {}) {
  const normalizedMode = normalizeServerMode(mode);
  if (choice !== 'global' && choice !== 'npx') {
    return { ok: false, message: '运行时选择无效' };
  }
  return {
    ok: true,
    serverMode: normalizedMode === 'auto' ? 'auto' : choice,
    runtimePreference: choice
  };
}

// Older builds could persist an explicit mode and the opposite preference
// while handling the chooser.  The preference is the evidence of the actual
// selected form, so repair the pair to it before startup/UI code observes it.
// This also fills the preference for an explicit mode that predates the field.
function reconcileRuntimeSettings({ mode = 'auto', preference = '' } = {}) {
  const normalizedMode = normalizeServerMode(mode);
  const normalizedPreference = preference === 'global' || preference === 'npx' ? preference : '';
  if (normalizedMode === 'auto') {
    return {
      serverMode: 'auto',
      runtimePreference: normalizedPreference,
      repaired: false
    };
  }
  const resolved = normalizedPreference || normalizedMode;
  return {
    serverMode: resolved,
    runtimePreference: resolved,
    repaired: normalizedPreference !== resolved || normalizedMode !== resolved
  };
}

function selectRuntimeStrategy({
  mode = 'auto',
  npxUsable = false,
  globalUsable = false,
  preference = ''
} = {}) {
  const normalizedMode = normalizeServerMode(mode);
  if (normalizedMode === 'global') {
    return globalUsable ? { kind: 'global' } : { kind: 'choose-runtime', reason: 'global-missing' };
  }
  if (normalizedMode === 'npx') {
    return npxUsable ? { kind: 'npx' } : { kind: 'choose-runtime', reason: 'npx-missing' };
  }
  if (preference === 'global' && globalUsable) return { kind: 'global' };
  if (preference === 'npx' && npxUsable) return { kind: 'npx' };
  if (preference === 'global' && npxUsable) return { kind: 'npx', fallback: true };
  if (preference === 'npx' && globalUsable) return { kind: 'global', fallback: true };
  if (!preference && npxUsable) return { kind: 'npx' };
  if (!preference && globalUsable) return { kind: 'global' };
  return { kind: 'choose-runtime', reason: 'no-runtime' };
}

// Resolve the single DSH update target from the actual detected source first,
// then the persisted preference/mode.  Availability is required so callers
// cannot start an update for a missing runtime merely because it is preferred.
function selectDshUpdateTarget({
  mode = 'auto',
  preference = '',
  source = '',
  npxUsable = false,
  globalUsable = false
} = {}) {
  const normalizedMode = normalizeServerMode(mode);
  // An auto-mode custom command is outside the managed global/npx update
  // paths. Never fall back to a preferred managed runtime in this case.
  if (source === 'custom' || normalizedMode === 'custom') return '';
  if (normalizedMode === 'global') return globalUsable ? 'global' : '';
  if (normalizedMode === 'npx') return npxUsable ? 'npx' : '';
  if (source === 'global' && globalUsable) return 'global';
  if (source === 'npx' && npxUsable) return 'npx';
  const selection = selectRuntimeStrategy({
    mode: 'auto',
    preference,
    npxUsable,
    globalUsable
  });
  return selection.kind === 'global' || selection.kind === 'npx' ? selection.kind : '';
}

function connectionPhaseProgress(phase, elapsedMs = 0, timeoutMs = 0) {
  if (phase === 'wait-ready') {
    const timeout = Math.max(1, Number(timeoutMs) || 1);
    const elapsed = Math.max(0, Number(elapsedMs) || 0);
    return Math.min(95, 70 + 25 * Math.min(1, elapsed / timeout));
  }
  const value = CONNECTION_PHASE_PROGRESS[phase];
  return Number.isFinite(value) ? value : null;
}

function getPhaseElapsedMs({ phaseStartedAt, elapsedMs = 0 } = {}, now = Date.now()) {
  const started = Number.isFinite(phaseStartedAt) ? phaseStartedAt : now;
  return Math.max(0, Number(elapsedMs) || 0, now - started);
}

function createConnectionStatus({
  kind,
  phase = 'probe',
  text = '',
  detail = '',
  progress,
  indeterminate,
  startedAt = Date.now(),
  phaseStartedAt = Date.now(),
  elapsedMs,
  timeoutMs = 0
} = {}) {
  const now = Date.now();
  const started = Number.isFinite(startedAt) ? startedAt : now;
  const phaseStarted = Number.isFinite(phaseStartedAt) ? phaseStartedAt : now;
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : Math.max(0, now - started);
  const resolvedProgress = progress === undefined ? connectionPhaseProgress(phase, elapsed, timeoutMs) : progress;
  return {
    kind: String(kind || (phase === 'error' ? 'error' : 'loading')),
    phase: String(phase || 'probe'),
    progress: Number.isFinite(resolvedProgress) ? Math.max(0, Math.min(100, resolvedProgress)) : null,
    indeterminate: indeterminate === undefined ? resolvedProgress === null : !!indeterminate,
    text: String(text || ''),
    detail: String(detail || ''),
    startedAt: started,
    phaseStartedAt: phaseStarted,
    elapsedMs: elapsed,
    timeoutMs: Math.max(0, Number(timeoutMs) || 0)
  };
}

function formatChildFailure({ code = null, signal = '', stderr = '', error = '' } = {}) {
  const tail = maskSensitiveText(String(stderr || '').trim().slice(-2000));
  const reason = error ? maskSensitiveText(String(error)) : (signal ? `信号 ${signal}` : `退出码 ${code === null || code === undefined ? '未知' : code}`);
  return tail ? `${reason}\n${tail}` : reason;
}

module.exports = {
  DEFAULT_SETTINGS,
  NPM_REGISTRY_DEFAULT,
  SETTINGS_KEYS,
  PROXY_PROTOCOLS,
  normalizeProxySetting,
  normalizeNpmRegistry,
  normalizeServerMode,
  isStrictSemver,
  parseDshVersion,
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
  resolveStoppedChildReference,
  QUIT_CLEANUP_MAX_ROUNDS,
  decideQuitCleanupRound,
  shouldDeferQuit,
  evaluateQuitCleanup,
  resetFailedUpdaterInstallFlag,
  CONNECTION_PHASE_PROGRESS,
  isLegacyNpxServerCommand,
  isExplicitServerCommand,
  parseCommandLine,
  buildNpxArgs,
  DSH_PACKAGE_NAME,
  resolveDshInstallPlan,
  buildDshWebArgs,
  buildNpxDshWebArgs,
  parseDshThemePreference,
  resolveDshNativeThemeSource,
  isValidPinnedRuntimeManifest,
  resolveRuntimeChoicePersistence,
  reconcileRuntimeSettings,
  selectDshUpdateTarget,
  selectRuntimeStrategy,
  connectionPhaseProgress,
  getPhaseElapsedMs,
  createConnectionStatus,
  formatChildFailure,
  quoteWindowsArg,
  buildLauncherInvocation,
  maskSensitiveText,
  buildProxyEnvironment,
  buildDshNetworkEnvironment,
  findInheritedProxy
};
