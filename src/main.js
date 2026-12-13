const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net } = require('electron');
const { StorylabsStore, ensureDir } = require('./core/store');
const { BatchRunner } = require('./core/batch-runner');
const { StorylabsUpdater } = require('./core/updater');
const { ChromeBridge } = require('./flow/chrome-bridge');
const { FlowAdapter } = require('./flow/flow-adapter');
const pkg = require('../package.json');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'storylabs-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
]);

let mainWindow = null;
let store = null;
let chromeBridge = null;
let flowAdapter = null;
let batchRunner = null;
let updater = null;

function broadcast(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('studio:update', payload);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1020,
    minHeight: 680,
    backgroundColor: '#09080d',
    title: `Storylabs Desktop Studio v${pkg.version}`,
    icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  protocol.handle('storylabs-media', req => {
    const u = new URL(req.url);
    const filePath = decodeURIComponent(u.searchParams.get('path') || '');
    if (!filePath || !fs.existsSync(filePath)) {
      return new Response('Clip file not found on disk.', { status: 404 });
    }
    return net.fetch(pathToFileURL(filePath).toString());
  });

  const dataDir = path.join(app.getPath('userData'), 'StorylabsData');
  const defaultOutputDir = path.join(app.getPath('documents'), 'Storylabs', 'Outputs');

  store = new StorylabsStore(dataDir, defaultOutputDir);
  chromeBridge = new ChromeBridge();
  flowAdapter = new FlowAdapter(chromeBridge, {
    allowHeadless: () => store.state.preferences?.headlessMode !== false
  });
  batchRunner = new BatchRunner({
    store,
    adapter: flowAdapter,
    onUpdate: payload => broadcast(payload)
  });
  updater = new StorylabsUpdater({
    currentVersion: pkg.version,
    onProgress: progress => broadcast({ event: 'update-progress', progress })
  });

  ipcMain.handle('studio:get-state', () => ({
    ...store.getSnapshot(),
    version: pkg.version,
    running: batchRunner.running,
    paused: batchRunner.paused
  }));

  ipcMain.handle('studio:update-prefs', (_e, patch) => {
    store.updatePreferences(patch);
    return store.getSnapshot();
  });

  ipcMain.handle('updater:get-version', () => ({ version: pkg.version }));

  ipcMain.handle('updater:check', async () => {
    try {
      return await updater.checkForUpdates();
    } catch (e) {
      return { ok: false, updateAvailable: false, currentVersion: pkg.version, message: e.message };
    }
  });

  ipcMain.handle('updater:download-and-install', async () => {
    try {
      return await updater.downloadAndInstall(() => app.quit());
    } catch (e) {
      return { ok: false, message: e.message };
    }
  });

  ipcMain.handle('flow:add-account', (_e, name) => {
    store.addAccount(name);
    return store.getSnapshot();
  });

  ipcMain.handle('flow:set-active-account', (_e, id) => {
    store.setActiveAccount(id);
    return store.getSnapshot();
  });

  ipcMain.handle('flow:remove-account', (_e, id) => store.removeAccount(id));

  ipcMain.handle('flow:open-chrome', async (_e, accountId) => {
    const acc = accountId
      ? store.state.accounts.find(a => a.id === accountId) || store.getActiveAccount()
      : store.getActiveAccount();
    if (!acc) throw new Error('No Flow account profile available.');
    store.setActiveAccount(acc.id);
    return await chromeBridge.launchForAccount(acc, acc.lastProjectUrl || 'https://flow.google/', { headless: false });
  });

  ipcMain.handle('flow:check-status', async (_e, accountId) => {
    const acc = accountId
      ? store.state.accounts.find(a => a.id === accountId) || store.getActiveAccount()
      : store.getActiveAccount();
    if (!acc) return { connected: false, code: 'disconnected', message: 'No Flow account selected.' };
    const status = await flowAdapter.getStatus(acc, { autoLaunch: false });
    const patch = { lastCheckedAt: Date.now() };
    if (status.connected) {
      if (status.project) patch.lastProject = status.project;
      if (status.url && status.hasPromptField) patch.lastProjectUrl = status.url;
      if (status.email) patch.email = status.email;
    }
    store.updateAccount(acc.id, patch);
    const updatedAcc = store.getActiveAccount();
    return {
      ...status,
      canRunBackground: Boolean(updatedAcc?.lastProjectUrl && store.state.preferences?.headlessMode !== false),
      account: updatedAcc,
      snapshot: store.getSnapshot()
    };
  });

  ipcMain.handle('flow:list-models', async () => {
    const acc = store.getActiveAccount();
    if (!acc) throw new Error('Select a Flow account first.');
    return { models: await flowAdapter.listModels(acc) };
  });

  ipcMain.handle('batch:enqueue-and-run', async (_e, items) => {
    const acc = store.getActiveAccount();
    if (!acc) throw new Error('No Flow account selected.');
    const status = await flowAdapter.getStatus(acc, { autoLaunch: true });
    if (!status.connected) {
      return { ok: false, code: status.code, message: status.message };
    }
    if (status.url && status.hasPromptField) {
      store.updateAccount(acc.id, { lastProjectUrl: status.url, lastProject: status.project || acc.lastProject });
    }
    store.enqueueScenes(items);
    broadcast({ event: 'queued', running: batchRunner.running, paused: batchRunner.paused, snapshot: store.getSnapshot() });
    batchRunner.runQueued(store.getActiveAccount()).catch(err => {
      broadcast({ event: 'error', message: err.message, snapshot: store.getSnapshot() });
    });
    return { ok: true, snapshot: store.getSnapshot() };
  });

  ipcMain.handle('batch:run-queued', async () => {
    const acc = store.getActiveAccount();
    if (!acc) throw new Error('No Flow account selected.');
    const status = await flowAdapter.getStatus(acc, { autoLaunch: true });
    if (!status.connected) return { ok: false, code: status.code, message: status.message };
    batchRunner.runQueued(store.getActiveAccount()).catch(err => {
      broadcast({ event: 'error', message: err.message, snapshot: store.getSnapshot() });
    });
    return { ok: true };
  });

  ipcMain.handle('batch:pause', () => {
    batchRunner.pause();
    return { ok: true };
  });

  ipcMain.handle('batch:retry-scene', async (_e, sceneId) => {
    const acc = store.getActiveAccount();
    store.updateScene(sceneId, { state: 'queued', errorCode: '', detail: '' });
    broadcast({ event: 'scene-update', running: batchRunner.running, paused: batchRunner.paused, snapshot: store.getSnapshot() });
    if (!batchRunner.running && acc) {
      const status = await flowAdapter.getStatus(acc, { autoLaunch: true });
      if (status.connected) {
        batchRunner.runQueued(acc).catch(() => {});
      }
    }
    return { ok: true, snapshot: store.getSnapshot() };
  });

  ipcMain.handle('batch:remove-scene', (_e, sceneId) => {
    store.removeScene(sceneId);
    return store.getSnapshot();
  });

  ipcMain.handle('media:pick-output-dir', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose Storylabs Output Folder',
      defaultPath: store.state.outputDir,
      properties: ['openDirectory', 'createDirectory']
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true, outputDir: store.state.outputDir };
    const dir = store.setOutputDir(res.filePaths[0]);
    return { canceled: false, outputDir: dir };
  });

  ipcMain.handle('media:open-output-dir', async () => {
    await shell.openPath(store.state.outputDir);
    return { ok: true };
  });

  ipcMain.handle('media:reveal-file', (_e, filePath) => {
    if (filePath && fs.existsSync(filePath)) {
      shell.showItemInFolder(filePath);
    }
    return { ok: true };
  });

  ipcMain.handle('media:save-clip-as', async (_e, clipId) => {
    const clip = store.state.clips.find(c => c.id === clipId);
    if (!clip || !fs.existsSync(clip.filePath)) {
      return { canceled: true, error: 'Clip file not found.' };
    }
    const defaultName = clip.fileName || path.basename(clip.filePath);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Save Video Clip As',
      defaultPath: path.join(store.state.outputDir, defaultName),
      filters: [{ name: 'MP4 Video', extensions: ['mp4', 'webm'] }]
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    fs.copyFileSync(clip.filePath, res.filePath);
    store.updateClip(clip.id, { savedToOutput: true, filePath: res.filePath });
    return { canceled: false, filePath: res.filePath, snapshot: store.getSnapshot() };
  });

  ipcMain.handle('media:save-clip-to-output', (_e, clipId) => {
    const clip = store.state.clips.find(c => c.id === clipId);
    if (!clip || !fs.existsSync(clip.filePath)) {
      return { ok: false, error: 'Clip file not found.' };
    }
    ensureDir(store.state.outputDir);
    const dest = path.join(store.state.outputDir, clip.fileName || path.basename(clip.filePath));
    if (path.resolve(dest) !== path.resolve(clip.filePath)) {
      fs.copyFileSync(clip.filePath, dest);
    }
    store.updateClip(clip.id, { savedToOutput: true, filePath: dest });
    return { ok: true, filePath: dest, snapshot: store.getSnapshot() };
  });

  ipcMain.handle('media:import-clips', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Video Clips',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Videos', extensions: ['mp4', 'webm', 'mov', 'mkv'] }]
    });
    if (res.canceled) return { canceled: true, snapshot: store.getSnapshot() };
    for (const filePath of res.filePaths) {
      const stat = fs.statSync(filePath);
      store.addClip({
        id: 'clip-' + crypto.randomUUID(),
        sceneId: null,
        attemptId: null,
        accountId: store.state.activeAccountId,
        title: path.basename(filePath),
        fileName: path.basename(filePath),
        model: 'Imported',
        resolution: '',
        ratio: '',
        filePath,
        savedToOutput: true,
        mimeType: filePath.endsWith('.webm') ? 'video/webm' : 'video/mp4',
        bytes: stat.size,
        createdAt: Date.now()
      });
    }
    return { canceled: false, snapshot: store.getSnapshot() };
  });

  ipcMain.handle('media:remove-clip', (_e, clipId) => {
    store.removeClip(clipId);
    return store.getSnapshot();
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
