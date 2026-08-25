'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeProxySetting,
  buildProxyEnvironment,
  maskSensitiveText,
  buildNpxArgs,
  isValidPinnedRuntimeManifest,
  sanitizeSettings,
  selectRuntimeStrategy,
  isLegacyNpxServerCommand,
  isExplicitServerCommand,
  parseCommandLine,
  connectionPhaseProgress,
  getPhaseElapsedMs,
  createConnectionStatus,
  validateSettingsPatch,
  buildLauncherInvocation,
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
  resolveStoppedChildReference,
  shouldDeferQuit,
  evaluateQuitCleanup,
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

test('legacy npx setting migrates once while explicit npx remains selectable', () => {
  assert.equal(sanitizeSettings({ serverMode: 'npx' }).serverMode, 'auto');
  assert.equal(sanitizeSettings({ serverMode: 'npx', serverModeMigrated: true }).serverMode, 'npx');
  assert.equal(sanitizeSettings({ serverMode: 'npx', settingsSchemaVersion: 2 }).serverMode, 'npx');
  assert.equal(validateSettingsPatch({ serverMode: 'npx' }).patch.serverMode, 'npx');
});

test('pinned npx args stay offline and manifests reject unknown/future schemas', () => {
  assert.deepEqual(buildNpxArgs('0.1.1-rc.2', ['dsh', 'web']), [
    '--yes', '--offline', '--package', '@deepseek-ai/dsh@0.1.1-rc.2', 'dsh', 'web'
  ]);
  assert.deepEqual(buildNpxArgs('0.1.1', ['dsh', '--version'], { offline: false }), [
    '--yes', '--prefer-offline', '--package', '@deepseek-ai/dsh@0.1.1', 'dsh', '--version'
  ]);
  const valid = { schemaVersion: 1, package: '@deepseek-ai/dsh', pinnedVersion: '0.1.1' };
  assert.equal(isValidPinnedRuntimeManifest(valid, 1), true);
  assert.equal(isValidPinnedRuntimeManifest({ ...valid, schemaVersion: 2 }, 1), false);
  assert.equal(isValidPinnedRuntimeManifest({ ...valid, schemaVersion: 0 }, 1), false);
  assert.equal(isValidPinnedRuntimeManifest({ ...valid, pinnedVersion: 'latest' }, 1), false);
});

test('auto runtime choice honors preference, otherwise pinned npx when both exist, then global/choice', () => {
  assert.deepEqual(selectRuntimeStrategy({ mode: 'auto', npxUsable: true, globalUsable: true }), { kind: 'npx' });
  assert.deepEqual(selectRuntimeStrategy({ mode: 'auto', npxUsable: false, globalUsable: true }), { kind: 'global' });
  assert.deepEqual(selectRuntimeStrategy({ mode: 'auto', npxUsable: false, globalUsable: false }), { kind: 'choose-runtime', reason: 'no-runtime' });
  assert.deepEqual(selectRuntimeStrategy({ mode: 'global', globalUsable: false }), { kind: 'choose-runtime', reason: 'global-missing' });
  assert.deepEqual(selectRuntimeStrategy({ mode: 'npx', npxUsable: false }), { kind: 'choose-runtime', reason: 'npx-missing' });
});

test('custom command recognition ignores only the shipped legacy npx default', () => {
  assert.equal(isLegacyNpxServerCommand('npx -y @deepseek-ai/dsh web'), true);
  assert.equal(isLegacyNpxServerCommand('  NPX   -Y   @DeepSeek-AI/DSH   WEB  '), true);
  assert.equal(isLegacyNpxServerCommand('npx -y @deepseek-ai/dsh@0.1.1 web'), false);
  assert.equal(isExplicitServerCommand('npx -y @deepseek-ai/dsh@0.1.1 web'), true);
  assert.equal(isExplicitServerCommand('npx -y @deepseek-ai/dsh web'), false);
  assert.equal(isExplicitServerCommand('dsh web'), true);
  assert.deepEqual(parseCommandLine('"C:\\Program Files\\dsh.cmd" web'), {
    ok: true,
    args: ['C:\\Program Files\\dsh.cmd', 'web']
  });
  assert.equal(parseCommandLine('dsh web & whoami').ok, false);
});

test('Windows launcher invocation quotes cmd scripts as one verbatim command', () => {
  const script = buildLauncherInvocation(
    'C:\\Program Files\\nodejs\\npx.cmd',
    ['--yes', 'value with spaces'],
    { platform: 'win32', comSpec: 'C:\\Windows\\System32\\cmd.exe' }
  );
  assert.deepEqual(script, {
    file: 'C:\\Windows\\System32\\cmd.exe',
    args: ['/d', '/s', '/c', '""C:\\Program Files\\nodejs\\npx.cmd" --yes "value with spaces""'],
    windowsVerbatimArguments: true
  });

  const executable = buildLauncherInvocation(
    'C:\\Program Files\\nodejs\\node.exe',
    ['-e', 'process.stdout.write("ok")'],
    { platform: 'win32', comSpec: 'C:\\Windows\\System32\\cmd.exe' }
  );
  assert.deepEqual(executable, {
    file: 'C:\\Program Files\\nodejs\\node.exe',
    args: ['-e', 'process.stdout.write("ok")'],
    windowsVerbatimArguments: false
  });
});

test('connection progress is phase-based and wait-ready never reaches fake 100', () => {
  assert.equal(connectionPhaseProgress('choose-runtime', 1000, 600000), null);
  assert.equal(connectionPhaseProgress('wait-ready', 0, 600000), 70);
  assert.equal(connectionPhaseProgress('wait-ready', 600000, 600000), 95);
  assert.equal(getPhaseElapsedMs({ phaseStartedAt: 1000, elapsedMs: 0 }, 2500), 1500);
  assert.equal(getPhaseElapsedMs({ phaseStartedAt: 1000, elapsedMs: 2200 }, 2500), 2200);
  const status = createConnectionStatus({ phase: 'wait-ready', text: '等待', startedAt: 100, phaseStartedAt: 100, elapsedMs: 1000, timeoutMs: 10000 });
  assert.equal(status.progress, 72.5);
  assert.equal(status.indeterminate, false);
  assert.equal(createConnectionStatus({ phase: 'error', text: '失败' }).kind, 'error');
});

test('proxy child environment preserves loopback exclusions and redacts credentials', () => {
  const env = buildProxyEnvironment('http://user:secret@proxy.example:8080', { NO_PROXY: 'example.test' });
  assert.equal(env.HTTP_PROXY, 'http://user:secret@proxy.example:8080');
  assert.equal(env.npm_config_https_proxy, env.HTTPS_PROXY);
  assert.match(env.NO_PROXY, /localhost/);
  assert.match(env.NO_PROXY, /127\.0\.0\.1/);
  assert.equal(maskSensitiveText('proxy=http://user:secret@proxy.example:8080'), 'proxy=http://***:***@proxy.example:8080');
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

test('quit gate remains closed while cleanup is in flight, even after child refs clear', () => {
  assert.deepEqual(shouldDeferQuit({
    cleanupInFlight: true,
    cleanupFinished: false,
    hasActiveChildren: false
  }), { prevent: true, reason: 'cleanup-in-flight' });
  assert.deepEqual(shouldDeferQuit({
    cleanupInFlight: false,
    cleanupFinished: false,
    hasActiveChildren: true
  }), { prevent: true, reason: 'cleanup-needed' });
  assert.equal(shouldDeferQuit({ cleanupFinished: true }).prevent, false);
});

test('quit cleanup requires true stop results and confirmed dead children', () => {
  assert.equal(evaluateQuitCleanup({
    stopUpdateOk: false,
    stopServerOk: true,
    updateAlive: false,
    serverAlive: false
  }).ok, false);
  assert.equal(evaluateQuitCleanup({
    stopUpdateOk: true,
    stopServerOk: true,
    updateAlive: true,
    serverAlive: false
  }).ok, false);
  assert.equal(evaluateQuitCleanup({
    stopUpdateOk: true,
    stopServerOk: true,
    updateAlive: false,
    serverAlive: false
  }).ok, true);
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

test('server stop reference cleanup preserves failed and replaced children', () => {
  const child = { pid: 11 };
  const replacement = { pid: 12 };
  assert.equal(resolveStoppedChildReference(child, child, false, false), child);
  assert.equal(resolveStoppedChildReference(child, child, true, false), null);
  assert.equal(resolveStoppedChildReference(child, child, false, true), null);
  assert.equal(resolveStoppedChildReference(replacement, child, true, true), replacement);
  assert.equal(resolveStoppedChildReference(null, child, false, true), null);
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
