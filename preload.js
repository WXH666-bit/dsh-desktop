/**
 * 预加载脚本：向等待页暴露最小化的桥接 API（contextIsolation 开启）
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshBridge', {
  retryConnect: () => ipcRenderer.invoke('retry-connect'),
  openConfigFolder: () => ipcRenderer.invoke('open-config-folder'),
  getTargetUrl: () => ipcRenderer.invoke('get-target-url'),
  onStatus: (cb) => ipcRenderer.on('conn-status', (_e, status) => cb(status)),
  // 设置界面
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  detectDsh: () => ipcRenderer.invoke('dsh:detect'),
  startDshUpdate: () => ipcRenderer.invoke('dsh:update:start'),
  onUpdateLog: (cb) => ipcRenderer.on('dsh-update-log', (_e, chunk) => cb(chunk)),
  onUpdateDone: (cb) => ipcRenderer.on('dsh-update-done', (_e, result) => cb(result)),
  // 应用更新
  setUpdateWindow: () => ipcRenderer.invoke('app-update:set-window'),
  checkAppUpdate: () => ipcRenderer.invoke('app-update:check'),
  downloadAppUpdate: () => ipcRenderer.invoke('app-update:download'),
  installAppUpdate: () => ipcRenderer.invoke('app-update:install'),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  onUpdateStatus: (cb) => ipcRenderer.on('update-status', (_e, s) => cb(s)),
  // 代理
  getProxySetting: () => ipcRenderer.invoke('settings:get'),
  setProxySetting: (patch) => ipcRenderer.invoke('settings:set', patch),
  detectProxy: (force) => ipcRenderer.invoke('proxy:detect', force)
});
