'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { resolveDshInstallPlan, selectDshUpdateTarget, maskSensitiveText } = require('../runtime-helpers');

// Run the IPC handlers with controlled npm, updater and restart endpoints.
const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const start = main.indexOf("ipcMain.handle('dsh:update:check'");
const end = main.indexOf("ipcMain.handle('app-update:install'", start);
assert.ok(start > 0 && end > start);

function harness(source = 'global') {
  const handlers = {};
  const actions = [];
  const detected = {
    target: 'auto', source, version: '0.3.0-rc.2', launcher: source, canUpdate: true,
    global: { found: source === 'global' }, npx: { found: source === 'npx' }
  };
  const update = (plan, log, done, token) => {
    actions.push(plan);
    ctx.releaseDshOperationReservation(token);
    done(true, 'ok');
    return {};
  };
  const ctx = {
    ipcMain: { handle: (key, handle) => { handlers[key] = handle; } },
    app: { relaunch: () => actions.push('relaunch'), quit: () => actions.push('quit') },
    setImmediate: fn => fn(), quitCleanupPromise: null, requireAuthorizedFrame() {},
    checkedDshUpdate: null, pendingDshRestart: null, runtimePreference: '',
    runtimeSettingsGeneration: 0, proxyGeneration: 0, dshUpdateReservation: null,
    getUpdateOperationLock: () => ({ ok: true }),
    acquireDshOperationReservation: () => (ctx.dshUpdateReservation = {}),
    releaseDshOperationReservation: token => {
      assert.equal(token, ctx.dshUpdateReservation);
      ctx.dshUpdateReservation = null;
    },
    prepareDshRuntimeNetwork: async () => {}, detectDshRuntime: async () => detected,
    resolveDshInstallPlan, selectDshUpdateTarget, maskSensitiveText,
    queryNpmJson: async () => '0.3.0-rc.3',
    updateGlobalDsh: update, updateNpxDsh: update, settingsWindow: null, hasLiveWebContents: () => false,
    getUpdateCapability: () => ({ updateSupported: true }), lastUpdateStatus: null,
    sendUpdateEvent: (_, status) => { ctx.lastUpdateStatus = status; },
    finishAppUpdateOperation() {}, autoUpdater: { downloadUpdate: async () => actions.push('download') }
  };
  vm.runInNewContext(main.slice(start, end), ctx);
  return { call: (name, ...args) => handlers[name]({}, ...args), ctx, actions, detected };
}

test('DSH checks do not install, and approval runs the exact checked version once', async () => {
  for (const target of ['global', 'npx']) {
    const { call, actions, ctx } = harness(target);
    assert.equal((await call('dsh:update:start', target, '0.3.0-rc.3')).started, false);
    assert.equal(call('dsh:update:restart').ok, false);
    const result = await call('dsh:update:check', target);
    assert.equal(result.available, true);
    assert.equal(ctx.dshUpdateReservation, null);
    assert.deepEqual(actions, []);
    ctx.queryNpmJson = async () => '0.4.0';
    assert.equal((await call('dsh:update:start', target, result.version)).started, true);
    assert.ok(actions[0].args.includes('@deepseek-ai/dsh@0.3.0-rc.3'));
    assert.equal((await call('dsh:update:start', target, result.version)).started, false);
    assert.equal(actions.length, 1);
    assert.equal(call('dsh:update:restart').ok, true);
    assert.deepEqual(actions.slice(1), ['relaunch', 'quit']);
  }
});

test('an outdated runtime, settings change or mismatched approval requires another check', async () => {
  for (const mismatch of ['runtime', 'mode', 'proxy', 'target', 'version']) {
    const { call, actions, ctx, detected } = harness();
    const result = await call('dsh:update:check', 'global');
    if (mismatch === 'runtime') detected.version = '0.3.0';
    if (mismatch === 'mode') ctx.runtimeSettingsGeneration++;
    if (mismatch === 'proxy') ctx.proxyGeneration++;
    const target = mismatch === 'target' ? 'npx' : 'global';
    const version = mismatch === 'version' ? '0.4.0' : result.version;
    assert.equal((await call('dsh:update:start', target, version)).started, false, mismatch);
    assert.equal(ctx.dshUpdateReservation, null);
    assert.deepEqual(actions, []);
  }
});

test('the app download requires approval for the version currently on offer', async () => {
  const { call, actions, ctx } = harness();
  const download = version => call('app-update:download', version);
  assert.equal((await download('1.2.8')).ok, false);
  ctx.lastUpdateStatus = { state: 'available', version: '1.2.8' };
  assert.equal((await download('1.2.9')).ok, false);
  assert.deepEqual(actions, []);
  assert.equal((await download('1.2.8')).ok, true);
  assert.equal((await download('1.2.8')).ok, false);
  assert.deepEqual(actions, ['download']);
});
