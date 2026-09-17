/**
 * 主窗口预加载脚本：只向 loading.html 暴露连接等待所需 API；目标 DSH
 * 页面仅由隔离脚本读取主题标记并单向通知主进程，不获得 Electron API。
 * 设置窗口使用独立的 settings-preload.js；目标 DSH 页面即使看到了此桥也
 * 会在主进程 IPC 授权层被拒绝。
 */
const { contextBridge, ipcRenderer } = require('electron');

// Electron's sandboxed preload exposes a small `url` module in supported
// versions.  Build the expected file URL from __dirname when available, and
// fall back to the exact canonical URL injected by the main process.  The
// fallback is only a source of the expected value; the document URL is still
// compared as a complete href below.
function getExpectedLoadingUrl() {
  try {
    const { pathToFileURL } = require('url');
    if (typeof pathToFileURL === 'function' && typeof __dirname === 'string') {
      const directory = __dirname.endsWith('/') || __dirname.endsWith('\\')
        ? __dirname
        : `${__dirname}/`;
      return new URL('loading.html', pathToFileURL(directory)).href;
    }
  } catch { /* sandbox may not expose pathToFileURL */ }

  try {
    const argument = (typeof process !== 'undefined' && Array.isArray(process.argv))
      ? process.argv.find((value) => value.startsWith('--dsh-loading-page-url='))
      : '';
    if (argument) return decodeURIComponent(argument.slice('--dsh-loading-page-url='.length));
  } catch { /* malformed/missing fallback argument */ }
  return '';
}

const EXPECTED_LOADING_URL = getExpectedLoadingUrl();
const DSH_THEME_CHANNEL = 'dsh-page-theme';

function isExactLoadingDocument() {
  if (!EXPECTED_LOADING_URL) return false;
  try {
    const expected = new URL(EXPECTED_LOADING_URL);
    const actual = new URL(window.location.href);
    return expected.protocol === 'file:'
      && expected.host === ''
      && expected.search === ''
      && expected.hash === ''
      && actual.href === expected.href
      && actual.protocol === 'file:'
      && actual.host === ''
      && actual.search === ''
      && actual.hash === '';
  } catch {
    return false;
  }
}

// Observe only DSH's rendered theme marker. Nothing is exposed to the target
// page: the isolated preload sends a one-way, validation-gated hint to main.
function observeDshTheme() {
  const publish = (() => {
    let lastScheme = '';
    return () => {
      const body = document.body;
      if (!body) return;
      const rootScheme = String(document.documentElement.style.colorScheme || '').trim().toLowerCase();
      const scheme = body.hasAttribute('data-ds-dark-theme') || rootScheme === 'dark' ? 'dark' : 'light';
      if (scheme === lastScheme) return;
      lastScheme = scheme;
      ipcRenderer.send(DSH_THEME_CHANNEL, { scheme });
    };
  })();

  const start = () => {
    if (!document.body) return;
    publish();
    const observer = new MutationObserver(publish);
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['data-ds-dark-theme']
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style']
    });
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

// The sandbox preload is evaluated again for every document.  Expose the
// small loading-page bridge only for the exact local loading document; the
// main-process frame check remains the authoritative IPC boundary.
if (isExactLoadingDocument()) {
  contextBridge.exposeInMainWorld('dshBridge', {
    retryConnect: () => ipcRenderer.invoke('retry-connect'),
    openConfigFolder: () => ipcRenderer.invoke('open-config-folder'),
    chooseRuntime: (choice) => ipcRenderer.invoke('connection:choose-runtime', choice),
    authenticate: (url) => ipcRenderer.invoke('connection:authenticate', url),
    onStatus: (cb) => {
      const listener = (_e, status) => cb(status);
      ipcRenderer.on('conn-status', listener);
      // Register first, then ask the main process for the exact latest
      // snapshot; this closes the early-loading race without exposing the
      // bridge on any remote target document.
      void ipcRenderer.invoke('loading:subscribe').catch(() => {});
      return () => ipcRenderer.removeListener('conn-status', listener);
    }
  });
} else if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
  observeDshTheme();
}
