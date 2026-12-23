// Run with npm run test:connection. Uses a memory-only Electron session and a
// synthetic local server; never reads production DSH cookies or consumes tokens.
const { app, BrowserWindow, session, ipcMain } = require('electron');
const http = require('node:http');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
// Also exercise the packaged renderer by pointing DSH_TEST_APP_ROOT to app.asar.
const root = process.env.DSH_TEST_APP_ROOT || path.resolve(__dirname, '..');
const loadingPage = path.join(root, 'loading.html');
const { probeServer, exchangeAuthUrl } = require(path.join(root, 'connection-helpers'));
const { sessionRequest } = require(path.join(root, 'electron-connection'));
if (!process.env.DSH_TEST_USER_DATA) throw new Error('Run this test with npm run test:connection');
app.setPath('userData', process.env.DSH_TEST_USER_DATA);
let server;
let win;
const timer = setTimeout(() => app.exit(1), 30000);
app.whenReady().then(async () => {
  let mode = 'login-page';
  let exchanges = 0;
  server = http.createServer((req, res) => {
    if (req.url === '/?token=test-token') {
      exchanges++;
      res.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-test=signed; HttpOnly; SameSite=Strict; Path=/' });
      return res.end();
    }
    if (mode !== 'legacy' && !req.headers.cookie?.includes('dsh-auth-test=signed')) {
      if (mode === 'login-page') {
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<title>Connect to this Host</title><section id="auth-card"><dsh-device-pairing></dsh-device-pairing></section>');
      }
      res.writeHead(401); return res.end('dsh web authentication required; reopen the URL printed by dsh web.');
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>DeepSeek Harness</title><main>DSH test ready</main>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${server.address().port}/`;
  const isolated = session.fromPartition(`connection-test-${process.pid}`);
  const fetcher = (url, options) => sessionRequest(isolated, url, options);
  ipcMain.handle('loading:subscribe', () => ({ ok: true }));
  win = new BrowserWindow({ show: false, width: 1000, height: 850, webPreferences: {
    preload: path.join(root, 'preload.js'),
    additionalArguments: [`--dsh-loading-page-url=${encodeURIComponent(pathToFileURL(loadingPage).href)}`],
    session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false
  } });
  const show = (phase, text, extra) => win.webContents.send('conn-status', { phase, text, ...extra });
  const ui = script => win.webContents.executeJavaScript(script);
  await win.loadFile(loadingPage);
  show('probe', '探测服务');
  show('wait-ready', '等待服务响应', { startedAt: Date.now() - 6000, timeoutMs: 30000 });
  const activeStep = 'document.querySelector(\'#steps [aria-current="step"]\').innerText';
  assert.equal(await ui(activeStep), '启动本地服务');
  assert.equal(await ui(`(() => {
    const whale = document.getElementById('whale');
    whale.click();
    return whale.classList.contains('greeting') && (
      matchMedia('(prefers-reduced-motion: reduce)').matches ||
      whale.getAnimations({ subtree: true }).some(animation => animation.animationName === 'dsh-hop')
    );
  })()`), true);
  assert.equal(await ui(activeStep), '启动本地服务');
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(await ui(activeStep), '启动本地服务');
  assert.equal(await ui('document.getElementById("diagnostics").hidden'), false);
  show('error', '运行时准备失败', { kind: 'error', detail: '<b>npm error</b>' });
  assert.equal(await ui('document.getElementById("dshBoot").dataset.mood'), 'puzzled');
  show('choose-runtime', '选择运行方式');
  assert.equal(await ui('document.getElementById("choices").hidden'), false);
  assert.equal(await ui('document.getElementById("detail").textContent'), '<b>npm error</b>');
  show('auth-required', 'DSH 服务已启动，需要认证', { kind: 'error', detail: '请输入当前 dsh web 启动输出的完整认证地址。外部服务不会被关闭或替换。' });
  assert.equal(await win.webContents.executeJavaScript('document.getElementById("authForm").hidden'), false);
  assert.equal(await win.webContents.executeJavaScript('typeof window.dshBridge.authenticate'), 'function');
  assert.equal((await probeServer(fetcher, target)).state, 'auth-required');
  assert.equal(exchanges, 0);
  await exchangeAuthUrl(fetcher, `${target}?token=test-token`, target);
  assert.equal((await probeServer(fetcher, target)).state, 'ready');
  await win.loadURL(target);
  assert.match(await win.webContents.executeJavaScript('document.body.textContent'), /DSH test ready/);
  assert.equal(await win.webContents.executeJavaScript('typeof window.dshBridge'), 'undefined');
  // A second launch reuses the signed cookie without another token exchange.
  await win.loadFile(loadingPage);
  assert.equal((await probeServer(fetcher, target)).state, 'ready');
  show('probe', '探测已有服务');
  show('ready', '已连接');
  assert.equal(await ui('document.getElementById("dshBoot").dataset.mood'), 'ready');
  assert.equal(await ui('document.querySelectorAll("#steps li:not([hidden])").length'), 2);
  console.log('PASS: mascot interaction, startup steps, diagnostics, runtime chooser and direct connection');
  assert.equal(exchanges, 1);
  await isolated.clearStorageData();
  assert.equal((await probeServer(fetcher, target)).state, 'auth-required');
  await assert.rejects(exchangeAuthUrl(fetcher, `${target}?token=invalid`, target));
  assert.equal((await probeServer(fetcher, target)).state, 'auth-required');
  mode = 'text-auth';
  assert.equal((await probeServer(fetcher, target)).state, 'auth-required');
  mode = 'legacy';
  assert.equal((await probeServer(fetcher, target)).state, 'ready');
  console.log('PASS: Electron Strict/HttpOnly cookie exchange, file-to-http navigation, cookie reuse, expiry and legacy DSH');
  await require('./settings-electron.cjs')(root, isolated);
  win.destroy();
  server.close(() => { clearTimeout(timer); app.exit(0); });
}).catch((error) => { console.error(error); clearTimeout(timer); if (win) win.destroy(); server?.close(); app.exit(1); });
