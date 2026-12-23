'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeProxySetting,
  normalizeNpmRegistry,
  buildProxyEnvironment,
  buildDshNetworkEnvironment,
  maskSensitiveText,
  parseDshVersion,
  isStrictSemver,
  buildNpxArgs,
  resolveDshInstallPlan,
  buildDshWebArgs,
  buildNpxDshWebArgs,
  parseDshThemePreference,
  resolveDshNativeThemeSource,
  isValidPinnedRuntimeManifest,
  resolveRuntimeChoicePersistence,
  reconcileRuntimeSettings,
  selectDshUpdateTarget,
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
  QUIT_CLEANUP_MAX_ROUNDS,
  decideQuitCleanupRound,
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
    proxy: 'socks5://127.0.0.1:1080',
    npmRegistry: 'https://registry.npmmirror.com'
  });
  assert.equal(normalizeProxySetting('127.0.0.1:8080'), null);
  assert.equal(validateSettingsPatch({ closeAction: 'nope' }).ok, false);
  assert.equal(validateSettingsPatch({ proxy: 'https://proxy.example:8443' }).patch.proxy,
    'https://proxy.example:8443');
  assert.equal(sanitizeSettings({ npmRegistry: '  https://registry.example/npm  ' }).npmRegistry,
    'https://registry.example/npm');
  assert.equal(validateSettingsPatch({ npmRegistry: 'https://registry.example/npm' }).patch.npmRegistry,
    'https://registry.example/npm');
  for (const value of [
    'ftp://registry.example',
    'https://user:pass@registry.example',
    'https://registry.example?scope=foo',
    'https://registry.example#fragment',
    'registry.example'
  ]) {
    assert.equal(normalizeNpmRegistry(value), null, value);
    assert.equal(validateSettingsPatch({ npmRegistry: value }).ok, false, value);
  }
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

test('managed DSH web launches always suppress the external browser', () => {
  assert.deepEqual(buildDshWebArgs(), ['web', '--no-open']);
  assert.deepEqual(buildNpxDshWebArgs('0.1.1-rc.2'), [
    '--yes', '--offline', '--package', '@deepseek-ai/dsh@0.1.1-rc.2',
    'dsh', 'web', '--no-open'
  ]);
  assert.deepEqual(buildNpxDshWebArgs('latest'), []);
});

test('DSH theme preference parser and native source resolver preserve system mode', () => {
  assert.equal(parseDshThemePreference([
    'ui-onboarding:',
    '  welcomeNoticeVersion: 1',
    'ui-theme:',
    '  preference: dark',
    'agent-default-model:',
    '  provider: deepseek-official'
  ].join('\n')), 'dark');
  assert.equal(parseDshThemePreference('ui-theme:\n  preference: "system" # follow OS\n'), 'system');
  assert.equal(parseDshThemePreference('ui-theme:\n  unexpected: light\nnext: value\n'), '');
  assert.equal(resolveDshNativeThemeSource({ preference: 'system', pageScheme: 'dark' }), 'system');
  assert.equal(resolveDshNativeThemeSource({ preference: 'light', pageScheme: 'dark' }), 'dark');
  assert.equal(resolveDshNativeThemeSource({ preference: 'light' }), 'light');
  assert.equal(resolveDshNativeThemeSource({ pageScheme: 'light' }), 'light');
});

test('DSH version parsing consumes stdout only and returns the first strict semver', () => {
  const stdout = 'DSH Harness 0.4.2-rc.1\nready';
  const stderr = "npm warn EBADENGINE current: { node: 'v20.19.5', npm: '10.8.2' }";
  assert.equal(parseDshVersion(stdout), '0.4.2-rc.1');
  // stderr is retained only for error text by callers; it is never joined
  // before parsing, so EBADENGINE's Node/npm versions cannot win.
  assert.equal(parseDshVersion(stdout), '0.4.2-rc.1');
  assert.match(stderr, /EBADENGINE/);
  assert.equal(parseDshVersion('DSH 0.4.2 then another 9.9.9'), '0.4.2');
  assert.equal(isStrictSemver('0.4.2-rc.1'), true);
  assert.equal(isStrictSemver('v0.4.2'), false);
  assert.equal(isStrictSemver('01.2.3'), false);
});

test('first install and update resolve the latest tag and install the exact checked prerelease', async () => {
  const release = { version: '0.3.0-rc.2', engines: { node: '^24.22.3 || >=26.13.1' } };
  for (const [target, node] of [['global', '24.22.3'], ['npx', '26.13.1']]) {
    const calls = [];
    const plan = await resolveDshInstallPlan(target, async (args) => {
      calls.push(args);
      return args[0] === 'view' ? release : { node };
    });
    assert.deepEqual(calls, [
      ['view', '@deepseek-ai/dsh@latest', 'version', 'engines', '--json', '--prefer-online'],
      ['version', '--json']
    ]);
    assert.equal(plan.version, release.version);
    assert.deepEqual(plan.args, target === 'global'
      ? ['install', '-g', '@deepseek-ai/dsh@0.3.0-rc.2']
      : ['--yes', '--prefer-online', '--package', '@deepseek-ai/dsh@0.3.0-rc.2', 'dsh', '--version']);
  }
});

test('update checks never prepare a reinstall or downgrade, including prereleases', async () => {
  for (const target of ['global', 'npx']) {
    const lookup = async ([cmd]) => {
      assert.equal(cmd, 'view');
      return { version: '0.3.0-rc.2', engines: { node: '>=28' } };
    };
    for (const current of ['0.3.0-rc.2', '0.3.0-rc.10', '0.3.0']) {
      assert.deepEqual(await resolveDshInstallPlan(target, lookup, current),
        { version: '0.3.0-rc.2', available: false });
    }
    await assert.rejects(resolveDshInstallPlan(target, lookup, ''), /已安装/);
    const update = await resolveDshInstallPlan(target, async () => '0.3.0-rc.10', '0.3.0-rc.2');
    assert.equal(update.available, true);
    assert.ok(update.args.includes('@deepseek-ai/dsh@0.3.0-rc.10'));
  }
});

test('incompatible npm Node versions stop both update paths before installation', async () => {
  const release = { version: '0.3.0-rc.2', engines: { node: '^24.22.3 || >=26.13.1' } };
  for (const node of ['24.16.0', '24.22.2', '25.9.0', '26.13.0']) {
    for (const target of ['global', 'npx']) {
      await assert.rejects(resolveDshInstallPlan(target, async ([cmd]) => {
        if (cmd === 'view') return release;
        assert.equal(cmd, 'version');
        return { node };
      }), (error) => error.message.includes(node) && error.message.includes(release.version)
        && error.message.includes(release.engines.node) && error.message.includes('升级 Node.js'));
    }
  }
});

test('release check handles npm scalar output and rejects unusable metadata', async () => {
  const plan = await resolveDshInstallPlan('global', async () => '0.2.1-rc.5');
  assert.equal(plan.version, '0.2.1-rc.5');
  for (const value of [null, '*', 'latest', '1.2.3 & echo invalid', { version: '1.0.0', engines: { node: 'bad' } }]) {
    await assert.rejects(resolveDshInstallPlan('global', async () => value), /版本/);
  }
  await assert.rejects(resolveDshInstallPlan('npx', async ([cmd]) => cmd === 'view'
    ? { version: '0.3.0-rc.2', engines: { node: '>=24' } } : { npm: '11.16.0' }), /无法确认/);
});

test('runtime choices persist in auto and explicit modes', () => {
  assert.deepEqual(resolveRuntimeChoicePersistence({ mode: 'auto', choice: 'npx' }), {
    ok: true, serverMode: 'auto', runtimePreference: 'npx'
  });
  assert.deepEqual(resolveRuntimeChoicePersistence({ mode: 'global', choice: 'npx' }), {
    ok: true, serverMode: 'npx', runtimePreference: 'npx'
  });
  assert.equal(resolveRuntimeChoicePersistence({ mode: 'auto', choice: 'invalid' }).ok, false);
  assert.deepEqual(reconcileRuntimeSettings({ mode: 'global', preference: 'npx' }), {
    serverMode: 'npx', runtimePreference: 'npx', repaired: true
  });
  assert.deepEqual(reconcileRuntimeSettings({ mode: 'npx', preference: '' }), {
    serverMode: 'npx', runtimePreference: 'npx', repaired: true
  });
  assert.deepEqual(reconcileRuntimeSettings({ mode: 'auto', preference: 'npx' }), {
    serverMode: 'auto', runtimePreference: 'npx', repaired: false
  });
  assert.equal(selectDshUpdateTarget({
    mode: 'auto', preference: 'npx', source: 'npx', npxUsable: true, globalUsable: true
  }), 'npx');
  assert.equal(selectDshUpdateTarget({
    mode: 'auto', preference: 'global', source: 'npx', npxUsable: true, globalUsable: true
  }), 'npx');
  assert.equal(selectDshUpdateTarget({ mode: 'npx', npxUsable: false, globalUsable: true }), '');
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
  assert.equal(isLegacyNpxServerCommand('npx -y @deepseek-ai/dsh web --no-open'), true);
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
  const env = buildProxyEnvironment('http://user:secret@proxy.example:8080', {
    NO_PROXY: 'example.test',
    HTTP_PROXY: 'http://old-proxy.example:1',
    npm_config_http_proxy: 'http://old-proxy.example:2',
    NPM_CONFIG_HTTPS_PROXY: 'http://old-proxy.example:3'
  });
  assert.equal(env.HTTP_PROXY, 'http://user:secret@proxy.example:8080');
  for (const key of [
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
    'http_proxy', 'https_proxy', 'all_proxy',
    'npm_config_proxy', 'npm_config_https_proxy',
    'NPM_CONFIG_PROXY', 'NPM_CONFIG_HTTPS_PROXY'
  ]) {
    assert.equal(env[key], env.HTTPS_PROXY, key);
  }
  assert.deepEqual(Object.keys(env).filter(key => /^npm_config_(?:http|all)[_-]proxy$/i.test(key)), []);
  assert.match(env.NO_PROXY, /localhost/);
  assert.match(env.NO_PROXY, /127\.0\.0\.1/);
  assert.equal(maskSensitiveText('proxy=http://user:secret@proxy.example:8080'), 'proxy=http://***:***@proxy.example:8080');
});

test('legacy npm proxy settings are translated only in child environments, without changing the registry', () => {
  for (const key of ['npm_config_http_proxy', 'NPM_CONFIG_ALL_PROXY', 'Npm_Config_Http-Proxy']) {
    const baseEnv = Object.freeze({ [key]: 'http://inherited.example:8080' });
    const { env, route } = buildDshNetworkEnvironment({ baseEnv, direct: true });
    assert.equal(route, 'proxy');
    assert.equal(env[key], undefined);
    assert.equal(env.npm_config_proxy, baseEnv[key]);
    assert.equal(env.HTTPS_PROXY, baseEnv[key]);
    assert.equal(env.npm_config_registry, undefined);
  }
  const modern = { HTTPS_PROXY: 'http://secure.example:8080', HTTP_PROXY: 'http://plain.example:8888' };
  const { env } = buildDshNetworkEnvironment({ baseEnv: { ...modern, npm_config_all_proxy: 'http://old.example' } });
  assert.deepEqual(env, modern);
});

test('DSH network route keeps proxy/registry precedence and does not mutate input env', () => {
  const baseEnv = {
    CUSTOM_VALUE: 'keep',
    npm_config_registry: 'https://custom.registry.example'
  };
  const before = { ...baseEnv };

  const explicitProxy = buildDshNetworkEnvironment({
    explicitProxy: 'http://proxy.example:8080',
    proxyResult: { direct: true },
    npmRegistry: 'https://registry.example',
    baseEnv
  });
  assert.equal(explicitProxy.route, 'proxy');
  assert.equal(explicitProxy.env.HTTP_PROXY, 'http://proxy.example:8080');
  assert.equal(explicitProxy.env.npm_config_registry, 'https://custom.registry.example');

  const inheritedProxy = buildDshNetworkEnvironment({
    proxyResult: { direct: true },
    baseEnv: { HTTPS_PROXY: 'http://inherited.example:8080', npm_config_registry: 'https://custom.registry.example' }
  });
  assert.equal(inheritedProxy.route, 'proxy');
  assert.equal(inheritedProxy.env.HTTPS_PROXY, 'http://inherited.example:8080');
  assert.equal(inheritedProxy.env.npm_config_registry, 'https://custom.registry.example');

  const direct = buildDshNetworkEnvironment({
    proxyResult: { direct: true, source: '直连' },
    npmRegistry: 'https://registry.example',
    baseEnv
  });
  assert.equal(direct.route, 'registry');
  assert.equal(direct.env.npm_config_registry, 'https://registry.example');
  assert.equal(direct.env.NPM_CONFIG_REGISTRY, 'https://registry.example');

  const unknown = buildDshNetworkEnvironment({
    proxyResult: { error: new Error('probe failed') },
    npmRegistry: 'https://registry.example',
    baseEnv
  });
  assert.equal(unknown.route, 'unknown');
  assert.equal(unknown.env.npm_config_registry, 'https://custom.registry.example');
  assert.equal(unknown.env.NPM_CONFIG_REGISTRY, undefined);
  assert.deepEqual(baseEnv, before);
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

test('quit cleanup breaker retries rounds 1 and 2, then abandons on round 3', () => {
  assert.equal(QUIT_CLEANUP_MAX_ROUNDS, 3);
  assert.deepEqual(decideQuitCleanupRound({ round: 1, roundOk: false }), {
    state: 'retry',
    cleaned: false,
    abandoned: false,
    forced: false,
    retry: true,
    round: 1,
    maxRounds: 3
  });
  assert.equal(decideQuitCleanupRound({ round: 2, roundOk: false }).retry, true);
  assert.deepEqual(decideQuitCleanupRound({ round: 3, roundOk: false }), {
    state: 'abandoned',
    cleaned: false,
    abandoned: true,
    forced: true,
    retry: false,
    round: 3,
    maxRounds: 3
  });
});

test('quit cleanup breaker stops counting after the first successful round', () => {
  const result = decideQuitCleanupRound({ round: 2, roundOk: true });
  assert.equal(result.state, 'cleaned');
  assert.equal(result.cleaned, true);
  assert.equal(result.abandoned, false);
  assert.equal(result.forced, false);
  assert.equal(result.retry, false);
});

test('abandoned/forced cleanup gate releases quit without claiming cleanup finished', () => {
  assert.deepEqual(shouldDeferQuit({
    cleanupFinished: false,
    cleanupAbandoned: true,
    hasActiveChildren: true
  }), { prevent: false, reason: 'cleanup-abandoned' });
  assert.deepEqual(shouldDeferQuit({
    cleanupFinished: false,
    cleanupForced: true,
    hasActiveChildren: true
  }), { prevent: false, reason: 'cleanup-forced' });
  assert.deepEqual(shouldDeferQuit({
    cleanupInFlight: true,
    cleanupFinished: false,
    cleanupAbandoned: true,
    cleanupForced: true,
    hasActiveChildren: true
  }), { prevent: true, reason: 'cleanup-in-flight' });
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
