// Run with npm run test:connection. Uses a memory-only Electron session and a
// synthetic local server; never reads production DSH cookies or consumes tokens.
const { app, BrowserWindow, session, ipcMain } = require('electron');
const http = require('node:http');
const assert = require('node:assert/strict');
const { probeServer, exchangeAuthUrl } = require('../connection-helpers');
const { sessionRequest } = require('../electron-connection');
if (!process.env.DSH_TEST_USER_DATA) throw new Error('Run this test with npm run test:connection');
app.setPath('userData', process.env.DSH_TEST_USER_DATA);
let server;
let win;
const timer = setTimeout(() => app.exit(1), 30000);
app.whenReady().then(async () => {
  let mode = 'auth';
  let exchanges = 0;
  server = http.createServer((req, res) => {
    if (req.url === '/?token=test-token') {
      exchanges++;
      res.writeHead(303, { location: '/', 'set-cookie': 'dsh-auth-test=signed; HttpOnly; SameSite=Strict; Path=/' });
      return res.end();
    }
    if (mode === 'auth' && !req.headers.cookie?.includes('dsh-auth-test=signed')) {
      res.writeHead(401); return res.end('dsh web authentication required; reopen the URL printed by dsh web.');
    }
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>DeepSeek Harness</title><main>DSH test ready</main>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const target = `http://127.0.0.1:${server.address().port}/`;
  const isolated = session.fromPartition(`connection-test-${process.pid}`);
  const fetcher = (url, options) => sessionRequest(isolated, url, options);
  ipcMain.handle('loading:subscribe', (event) => {
    event.sender.send('conn-status', { phase: 'auth-required', kind: 'error', text: 'DSH 服务已启动，需要认证', detail: '请输入当前 dsh web 启动输出的完整认证地址。外部服务不会被关闭或替换。' });
  });
  win = new BrowserWindow({ show: false, width: 1000, height: 850, webPreferences: {
    preload: require('node:path').join(__dirname, '../preload.js'),
    additionalArguments: [`--dsh-loading-page-url=${encodeURIComponent(require('node:url').pathToFileURL(require('node:path').join(__dirname, '../loading.html')).href)}`],
    session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false
  } });
  await win.loadFile(require('node:path').join(__dirname, '../loading.html'));
  await new Promise((resolve) => setTimeout(resolve, 150));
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
  await win.loadFile(require('node:path').join(__dirname, '../loading.html'));
  assert.equal((await probeServer(fetcher, target)).state, 'ready');
  assert.equal(exchanges, 1);
  await isolated.clearStorageData();
  assert.equal((await probeServer(fetcher, target)).state, 'auth-required');
  await assert.rejects(exchangeAuthUrl(fetcher, `${target}?token=invalid`, target));
  assert.equal((await probeServer(fetcher, target)).state, 'auth-required');
  mode = 'legacy';
  assert.equal((await probeServer(fetcher, target)).state, 'ready');
  console.log('PASS: Electron Strict/HttpOnly cookie exchange, file-to-http navigation, cookie reuse, expiry and legacy DSH');
  win.destroy();
  server.close(() => { clearTimeout(timer); app.exit(0); });
}).catch((error) => { console.error(error); clearTimeout(timer); if (win) win.destroy(); server?.close(); app.exit(1); });
