'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeProxySetting,
  sanitizeSettings,
  validateSettingsPatch,
  parseWindowsProxyRegistry,
  parseWindowsProxyServer,
  determineUpdateCapability,
  localDateStamp,
  logFileName,
  shouldCreateTray,
  createOnceCompletion,
  createScopedNavigationAuthorizer,
  decideUpdateOperationLock,
  isChildProcessRunning,
  resetFailedUpdaterInstallFlag
} = require('../runtime-helpers');

test('settings values are cleaned and patches are allow-listed', () => {
  assert.deepEqual(sanitizeSettings({
    loginItem: true,
    closeAction: 'tray',
    serverMode: 'global',
    proxy: '  socks5://127.0.0.1:1080  ',
    unexpected: 'discard me'
  }), {
    loginItem: true,
    closeAction: 'tray',
    serverMode: 'global',
    proxy: 'socks5://127.0.0.1:1080'
  });
  assert.equal(normalizeProxySetting('127.0.0.1:8080'), null);
  assert.equal(validateSettingsPatch({ closeAction: 'nope' }).ok, false);
  assert.equal(validateSettingsPatch({ proxy: 'https://proxy.example:8443' }).patch.proxy,
    'https://proxy.example:8443');
  assert.equal(validateSettingsPatch({ arbitrary: true }).ok, false);
});

test('Windows proxy parser honors enable flag, keyed values, and SOCKS port 1080', () => {
  const keyed = [
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ       http=proxy.local:8080;https=secure-proxy.local:8443'
  ].join('\r\n');
  assert.equal(parseWindowsProxyRegistry(keyed), 'https://secure-proxy.local:8443');
  assert.equal(parseWindowsProxyRegistry(keyed.replace('0x1', '0x0')), '');
  assert.equal(parseWindowsProxyServer('127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(parseWindowsProxyServer('127.0.0.1:1080'), 'socks5://127.0.0.1:1080');
  assert.equal(parseWindowsProxyServer('socks=127.0.0.1:1080'), 'socks5://127.0.0.1:1080');
});

test('update capability rejects unsupported runtime formats', () => {
  assert.equal(determineUpdateCapability({ packaged: false, platform: 'win32' }).updateSupported, false);
  assert.equal(determineUpdateCapability({
    packaged: true,
    platform: 'win32',
    portable: true,
    updaterType: 'NsisUpdater'
  }).updateSupported, false);
  assert.equal(determineUpdateCapability({ packaged: true, platform: 'darwin' }).updateSupported, false);
  assert.equal(determineUpdateCapability({
    packaged: true,
    platform: 'linux',
    linuxPackageType: 'rpm',
    updaterType: 'AppImageUpdater'
  }).updateSupported, false);
  assert.equal(determineUpdateCapability({
    packaged: true,
    platform: 'linux',
    linuxPackageType: 'deb',
    updaterType: 'DebUpdater'
  }).updateSupported, true);
  assert.equal(determineUpdateCapability({
    packaged: true,
    platform: 'linux',
    linuxPackageType: 'appimage',
    updaterType: 'DebUpdater'
  }).updateSupported, false);
});

test('log filename uses local calendar date and changes at midnight', () => {
  const before = new Date(2026, 7, 25, 23, 59, 59);
  const after = new Date(2026, 7, 26, 0, 0, 1);
  assert.equal(localDateStamp(before), '2026-08-25');
  assert.equal(logFileName(before), 'dsh-desktop-2026-08-25.log');
  assert.equal(logFileName(after), 'dsh-desktop-2026-08-26.log');
});

test('tray rule reuses a live tray and creates only for missing/destroyed trays', () => {
  assert.equal(shouldCreateTray(null), true);
  assert.equal(shouldCreateTray({ isDestroyed: () => false }), false);
  assert.equal(shouldCreateTray({ isDestroyed: () => true }), true);
});

test('once completion ignores a child error followed by close', () => {
  const calls = [];
  const complete = createOnceCompletion((...args) => calls.push(args));
  assert.equal(complete(false, 'spawn error'), true);
  assert.equal(complete(false, '退出码 1'), false);
  assert.deepEqual(calls, [[false, 'spawn error']]);
});

test('loading navigation authorization is scoped and one-shot', () => {
  const guard = createScopedNavigationAuthorizer('file:///app/loading.html');
  assert.equal(guard.consume('file:///app/loading.html'), false);
  guard.begin();
  // A remote 30x can arrive while the old document still reports loading.html;
  // only the exact token URL is eligible, regardless of that stale current URL.
  assert.equal(guard.consume('https://remote.example/'), false);
  assert.equal(guard.consume('file:///app/loading.html'), true);
  assert.equal(guard.consume('file:///app/loading.html'), false);
  guard.begin();
  guard.end();
  assert.equal(guard.consume('file:///app/loading.html'), false);
});

test('child process liveness and guarded updater retry reset are testable', () => {
  assert.equal(isChildProcessRunning({ exitCode: null, signalCode: null }), true);
  assert.equal(isChildProcessRunning({ exitCode: 1, signalCode: null }), false);

  const updater = {};
  Object.defineProperty(updater, 'quitAndInstallCalled', {
    value: true,
    writable: true,
    configurable: true
  });
  assert.equal(resetFailedUpdaterInstallFlag(updater, '6.8.9'), true);
  assert.equal(updater.quitAndInstallCalled, false);
  assert.equal(resetFailedUpdaterInstallFlag(updater, '6.9.0'), false);
  assert.equal(resetFailedUpdaterInstallFlag({ quitAndInstallCalled: true }, '6.8.9'), true);
});

test('update operation lock rejects install during download finalization and retries after release', () => {
  const duringDownload = decideUpdateOperationLock({
    operation: 'app-install',
    updating: true,
    dshUpdating: false,
    installState: 'idle'
  });
  assert.equal(duringDownload.ok, false);
  assert.equal(duringDownload.retryableInstall, true);
  assert.match(duringDownload.message, /收尾/);

  // A normally downloaded-but-not-installed update is idle and must not make
  // the DSH operation appear busy.
  assert.deepEqual(decideUpdateOperationLock({
    operation: 'dsh',
    updating: false,
    dshUpdating: false,
    installState: 'idle'
  }), { ok: true });
  assert.deepEqual(decideUpdateOperationLock({
    operation: 'app-install',
    updating: false,
    dshUpdating: false,
    installState: 'idle'
  }), { ok: true });
});
