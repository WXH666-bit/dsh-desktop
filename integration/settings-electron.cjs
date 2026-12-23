// Exercise the real settings page and preload with local IPC responses only.
const assert = require('node:assert/strict');
const path = require('node:path');
const { BrowserWindow, ipcMain } = require('electron');

module.exports = async function testSettings(root, isolated) {
  let dshVersion = '0.3.0-rc.2';
  let latest = dshVersion;
  let pendingDshRestart = null;
  let appStatus;
  const actions = [];
  const win = new BrowserWindow({
    show: false, frame: false, transparent: true, width: 552, height: 660,
    webPreferences: {
      preload: path.join(root, 'settings-preload.js'), session: isolated,
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false
    }
  });
  const ui = script => win.webContents.executeJavaScript(script);
  const click = id => ui(`document.getElementById('${id}').click()`);
  async function waitFor(condition) {
    for (let i = 0; i < 100; i++) {
      if (await ui(condition)) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('Settings did not reach ' + condition);
  }
  function sendStatus(status) {
    appStatus = status;
    win.webContents.send('update-status', status);
  }
  const handlers = {
    'settings:get': () => ({
      ok: true, connectionSource: 'global', connectionVersion: '0.3.0-rc.2', pendingDshRestart,
      settings: { loginItem: false, closeAction: 'exit', serverMode: 'auto', proxy: '', npmRegistry: 'https://registry.npmmirror.com' }
    }),
    'dsh:detect': () => ({ found: true, canUpdate: true, source: 'global', target: 'auto', version: dshVersion }),
    'dsh:update:check': (_, target) => ({ ok: true, target, current: dshVersion, available: latest !== dshVersion, version: latest }),
    'dsh:update:start': (_, target, version) => {
      actions.push(['update', target, version]);
      return { started: true };
    },
    'dsh:update:restart': () => { actions.push('restart'); return { ok: true }; },
    'app:get-version': () => ({ version: '1.2.7', updateSupported: true }),
    'app-update:set-window': () => { if (appStatus) sendStatus(appStatus); },
    'app-update:check': () => {
      sendStatus({ state: 'available', version: '1.2.8' });
      return { ok: true };
    },
    'app-update:download': (_, version) => {
      actions.push(['download', version]);
      sendStatus({ state: 'downloading', percent: 42 });
      return { ok: true };
    },
    'app-update:install': () => { actions.push('install'); return { ok: true }; }
  };
  for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, handler);
  try {
    const load = () => win.loadFile(path.join(root, 'settings.html'));
    await load();
    await waitFor('!btnUpdate.hidden && !btnUpdate.disabled && !btnCheckUpdate.disabled');
    await click('btnUpdate');
    await waitFor('dshUpdateStatus.innerText.includes("已是最新")');
    latest = '0.3.0-rc.3';
    await click('btnUpdate');
    await waitFor('dshUpdateStatus.innerText.includes("0.3.0-rc.3")');
    await click('btnCheckUpdate');
    await waitFor('appUpdateCapability.innerText.includes("1.2.8")');
    assert.deepEqual(actions, []);

    await click('btnUpdate');
    await waitFor('!updateLog.hidden && btnCheckUpdate.disabled');
    assert.deepEqual(actions, [['update', 'global', latest]]);
    win.webContents.send('dsh-update-done', { ok: false, msg: '模拟失败' });
    await waitFor('updateLog.innerText.includes("模拟失败")');
    assert.equal(await ui('confirmUpdate.open'), false);
    await click('btnUpdate');
    await waitFor('btnUpdate.innerText === "更新 DSH"');
    await click('btnUpdate');
    await waitFor('!updateLog.hidden && btnCheckUpdate.disabled');
    dshVersion = latest;
    pendingDshRestart = { target: 'global', version: latest };
    win.webContents.send('dsh-update-done', { ok: true, ...pendingDshRestart });
    await waitFor('confirmUpdate.open && acceptUpdate.innerText === "立即重启"');
    await click('cancelUpdate');
    assert.equal(await ui('pendingRestart.hidden'), false);
    assert.equal(actions.length, 2);

    await click('btnCheckUpdate');
    await waitFor('updateProgressBar.value === 42');
    assert.deepEqual(actions[2], ['download', '1.2.8']);
    sendStatus({ state: 'downloaded', version: '1.2.8' });
    await waitFor('confirmUpdate.open && acceptUpdate.innerText === "重启并安装"');
    await click('cancelUpdate');
    await load();
    await waitFor('!pendingRestart.hidden && !btnInstallUpdate.hidden && !btnInstallUpdate.disabled');
    assert.equal(await ui('confirmUpdate.open'), false);
    assert.equal(actions.length, 3);
    await click('restartDsh');
    await waitFor('restartDsh.disabled');
    assert.equal(actions[3], 'restart');
    await click('btnInstallUpdate');
    await waitFor('appUpdateCapability.innerText.includes("正在重启")');
    assert.equal(actions[4], 'install');
    console.log('PASS: DSH and app update checks, explicit actions, failure, restart prompts and deferral');
  } finally {
    for (const channel of Object.keys(handlers)) ipcMain.removeHandler(channel);
    win.destroy();
  }
};
