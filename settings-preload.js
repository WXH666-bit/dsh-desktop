/**
 * 设置窗口预加载脚本：仅暴露设置页所需的显式桥接 API。
 * 每个 IPC handler 还会在主进程核对 settings.html 顶层 frame。
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshBridge', {
  // 设置
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),

  // DSH 运行时检测与更新（返回 target/source；更新目标由主进程按实际形式选择）
  detectDsh: () => ipcRenderer.invoke('dsh:detect'),
  checkDshUpdate: (target) => ipcRenderer.invoke('dsh:update:check', target),
  startDshUpdate: (target, version) => ipcRenderer.invoke('dsh:update:start', target, version),
  restartAfterDshUpdate: () => ipcRenderer.invoke('dsh:update:restart'),
  onUpdateLog: (cb) => ipcRenderer.on('dsh-update-log', (_e, chunk) => cb(chunk)),
  onUpdateDone: (cb) => ipcRenderer.on('dsh-update-done', (_e, result) => cb(result)),

  // 应用更新
  setUpdateWindow: () => ipcRenderer.invoke('app-update:set-window'),
  checkAppUpdate: () => ipcRenderer.invoke('app-update:check'),
  downloadAppUpdate: (version) => ipcRenderer.invoke('app-update:download', version),
  installAppUpdate: () => ipcRenderer.invoke('app-update:install'),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  onUpdateStatus: (cb) => ipcRenderer.on('update-status', (_e, status) => cb(status)),

  // 代理探测；代理值的读写复用 settings:get/settings:set，避免重复别名
  detectProxy: (force) => ipcRenderer.invoke('proxy:detect', force)
});
