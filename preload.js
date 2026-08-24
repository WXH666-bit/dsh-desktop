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
  onUpdateDone: (cb) => ipcRenderer.on('dsh-update-done', (_e, result) => cb(result))
});
