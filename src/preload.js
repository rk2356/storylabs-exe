const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('storylabs', {
  getState: () => ipcRenderer.invoke('studio:get-state'),
  updatePrefs: patch => ipcRenderer.invoke('studio:update-prefs', patch),

  // Multi-account Flow login (G-Labs style + Background Headless)
  addAccount: name => ipcRenderer.invoke('flow:add-account', name),
  setActiveAccount: id => ipcRenderer.invoke('flow:set-active-account', id),
  removeAccount: id => ipcRenderer.invoke('flow:remove-account', id),
  openFlowChrome: accountId => ipcRenderer.invoke('flow:open-chrome', accountId),
  checkStatus: accountId => ipcRenderer.invoke('flow:check-status', accountId),
  listModels: () => ipcRenderer.invoke('flow:list-models'),

  // Batch queue
  enqueueAndRun: items => ipcRenderer.invoke('batch:enqueue-and-run', items),
  runQueued: () => ipcRenderer.invoke('batch:run-queued'),
  pauseBatch: () => ipcRenderer.invoke('batch:pause'),
  retryScene: sceneId => ipcRenderer.invoke('batch:retry-scene', sceneId),
  removeScene: sceneId => ipcRenderer.invoke('batch:remove-scene', sceneId),

  // Local folder, Auto-save & Manual Save As
  pickOutputDir: () => ipcRenderer.invoke('media:pick-output-dir'),
  openOutputDir: () => ipcRenderer.invoke('media:open-output-dir'),
  revealFile: filePath => ipcRenderer.invoke('media:reveal-file', filePath),
  saveClipAs: clipId => ipcRenderer.invoke('media:save-clip-as', clipId),
  saveClipToOutput: clipId => ipcRenderer.invoke('media:save-clip-to-output', clipId),
  importClips: () => ipcRenderer.invoke('media:import-clips'),
  removeClip: clipId => ipcRenderer.invoke('media:remove-clip', clipId),

  // In-app Updater
  getVersion: () => ipcRenderer.invoke('updater:get-version'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadAndInstallUpdate: () => ipcRenderer.invoke('updater:download-and-install'),

  onUpdate: callback => {
    const handler = (_e, payload) => callback(payload);
    ipcRenderer.on('studio:update', handler);
    return () => ipcRenderer.removeListener('studio:update', handler);
  }
});
