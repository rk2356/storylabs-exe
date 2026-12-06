const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net } = require('electron');
const { StorylabsStore } = require('./core/store');
const { BatchRunner } = require('./core/batch-runner');
const { ChromeBridge } = require('./flow/chrome-bridge');
const { FlowAdapter } = require('./flow/flow-adapter');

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
    title: 'Storylabs Studio',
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
  // Stream local saved MP4/WebM files safely to the HTML5 video player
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
  flowAdapter = new FlowAdapter(chromeBridge);
  batchRunner = new BatchRunner({
    store,
    adapter: flowAdapter,
    onUpdate: payload => broadcast(payload)
  });

  // IPC Handlers
  ipcMain.handle('studio:get-state', () => ({
    ...store.getSnapshot(),
    running: batchRunner.running,
    paused: batchRunner.paused
  }));

  ipcMain.handle('studio:update-prefs', (_e, patch) => store.updatePreferences(patch));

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
    return await chromeBridge.launchForAccount(acc, 'https://flow.google/');
  });

  ipcMain.handle('flow:check-status', async (_e, accountId) => {
    const acc = accountId
      ? store.state.accounts.find(a => a.id === accountId) || store.getActiveAccount()
      : store.getActiveAccount();
    if (!acc) return { connected: false, code: 'disconnected', message: 'No Flow account selected.' };
    const status = await flowAdapter.getStatus(acc);
    store.updateAccount(acc.id, {
      lastCheckedAt: Date.now(),
      ...(status.connected ? { lastProject: status.project || acc.lastProject } : {}),
      ...(status.email ? { email: status.email } : {})
    });
    return { ...status, account: store.getActiveAccount(), snapshot: store.getSnapshot() };
  });

  ipcMain.handle('flow:list-models', async () => {
    const acc = store.getActiveAccount();
    if (!acc) throw new Error('Select a Flow account first.');
    return { models: await flowAdapter.listModels(acc) };
  });

  ipcMain.handle('batch:enqueue-and-run', async (_e, items) => {
    const acc = store.getActiveAccount();
    if (!acc) throw new Error('No Flow account selected.');
    const status = await flowAdapter.getStatus(acc);
    if (!status.connected) {
      return { ok: false, code: status.code, message: status.message };
    }
    store.enqueueScenes(items);
    broadcast({ event: 'queued', running: batchRunner.running, paused: batchRunner.paused, snapshot: store.getSnapshot() });
    // Start batch asynchronously so UI stays snappy
    batchRunner.runQueued(acc).catch(err => {
      broadcast({ event: 'error', message: err.message, snapshot: store.getSnapshot() });
    });
    return { ok: true, snapshot: store.getSnapshot() };
  });

  ipcMain.handle('batch:run-queued', async () => {
    const acc = store.getActiveAccount();
    if (!acc) throw new Error('No Flow account selected.');
    const status = await flowAdapter.getStatus(acc);
    if (!status.connected) return { ok: false, code: status.code, message: status.message };
    batchRunner.runQueued(acc).catch(err => {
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
      const status = await flowAdapter.getStatus(acc);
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
        model: 'Imported',
        resolution: '',
        ratio: '',
        filePath,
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
