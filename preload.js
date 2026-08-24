/**
 * 预加载脚本：向等待页暴露最小化的桥接 API（contextIsolation 开启）
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshBridge', {
  retryConnect: () => ipcRenderer.invoke('retry-connect'),
  openConfigFolder: () => ipcRenderer.invoke('open-config-folder'),
  getTargetUrl: () => ipcRenderer.invoke('get-target-url'),
  onStatus: (cb) => ipcRenderer.on('conn-status', (_e, status) => cb(status))
});
