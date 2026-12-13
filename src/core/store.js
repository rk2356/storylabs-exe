const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

class StorylabsStore {
  constructor(baseDir, defaultOutputDir) {
    this.baseDir = baseDir;
    this.profilesDir = path.join(baseDir, 'profiles');
    this.cacheDir = path.join(baseDir, 'preview-cache');
    this.dataFile = path.join(baseDir, 'studio-state.json');
    this.defaultOutputDir = defaultOutputDir;
    ensureDir(this.baseDir);
    ensureDir(this.profilesDir);
    ensureDir(this.cacheDir);
    ensureDir(this.defaultOutputDir);

    const initial = readJson(this.dataFile, null);
    if (initial && typeof initial === 'object') {
      this.state = {
        schemaVersion: 2,
        outputDir: initial.outputDir || defaultOutputDir,
        activeAccountId: initial.activeAccountId || null,
        accounts: Array.isArray(initial.accounts) ? initial.accounts : [],
        scenes: Array.isArray(initial.scenes) ? initial.scenes : [],
        clips: Array.isArray(initial.clips) ? initial.clips : [],
        preferences: {
          outputs: 1,
          resolution: '1080p',
          ratio: '16:9',
          model: '',
          autoSave: true,
          headlessMode: true,
          ...(initial.preferences || {})
        }
      };
    } else {
      const firstId = 'acc-' + crypto.randomBytes(4).toString('hex');
      this.state = {
        schemaVersion: 2,
        outputDir: defaultOutputDir,
        activeAccountId: firstId,
        accounts: [
          {
            id: firstId,
            name: 'Flow Account 1',
            email: '',
            port: 9331,
            profileDir: path.join(this.profilesDir, firstId),
            lastProject: '',
            lastProjectUrl: '',
            lastCheckedAt: null,
            createdAt: Date.now()
          }
        ],
        scenes: [],
        clips: [],
        preferences: {
          outputs: 1,
          resolution: '1080p',
          ratio: '16:9',
          model: '',
          autoSave: true,
          headlessMode: true
        }
      };
      this.save();
    }

    let recovered = false;
    for (const scene of this.state.scenes) {
      if (scene.state === 'submitting' || scene.state === 'running' || scene.state === 'saving') {
        scene.state = 'needs-review';
        scene.errorCode = 'interrupted';
        scene.detail = 'App closed mid-generation. Check Flow project before retrying to avoid double credits.';
        recovered = true;
      }
    }
    if (recovered) this.save();
  }

  save() {
    writeJsonAtomic(this.dataFile, this.state);
  }

  getSnapshot() {
    return {
      outputDir: this.state.outputDir,
      activeAccountId: this.state.activeAccountId,
      accounts: this.state.accounts,
      scenes: this.state.scenes,
      clips: this.state.clips,
      preferences: this.state.preferences
    };
  }

  setOutputDir(dir) {
    ensureDir(dir);
    this.state.outputDir = dir;
    this.save();
    return dir;
  }

  updatePreferences(patch) {
    this.state.preferences = { ...this.state.preferences, ...patch };
    this.save();
    return this.state.preferences;
  }

  addAccount(name) {
    const id = 'acc-' + crypto.randomBytes(4).toString('hex');
    const usedPorts = new Set(this.state.accounts.map(a => a.port));
    let port = 9331;
    while (usedPorts.has(port)) port++;
    const account = {
      id,
      name: (name || '').trim() || `Flow Account ${this.state.accounts.length + 1}`,
      email: '',
      port,
      profileDir: path.join(this.profilesDir, id),
      lastProject: '',
      lastProjectUrl: '',
      lastCheckedAt: null,
      createdAt: Date.now()
    };
    ensureDir(account.profileDir);
    this.state.accounts.push(account);
    this.state.activeAccountId = id;
    this.save();
    return account;
  }

  setActiveAccount(id) {
    if (!this.state.accounts.some(a => a.id === id)) {
      throw new Error('Account not found.');
    }
    this.state.activeAccountId = id;
    this.save();
    return this.getActiveAccount();
  }

  getActiveAccount() {
    return (
      this.state.accounts.find(a => a.id === this.state.activeAccountId) ||
      this.state.accounts[0] ||
      null
    );
  }

  updateAccount(id, patch) {
    const acc = this.state.accounts.find(a => a.id === id);
    if (!acc) return null;
    Object.assign(acc, patch);
    this.save();
    return acc;
  }

  removeAccount(id) {
    if (this.state.accounts.length <= 1) {
      throw new Error('Keep at least one Flow account profile.');
    }
    this.state.accounts = this.state.accounts.filter(a => a.id !== id);
    if (this.state.activeAccountId === id) {
      this.state.activeAccountId = this.state.accounts[0].id;
    }
    this.save();
    return this.getSnapshot();
  }

  enqueueScenes(items) {
    const batchId = 'batch-' + crypto.randomBytes(4).toString('hex');
    const created = items.map((item, idx) => ({
      id: 'scene-' + crypto.randomUUID(),
      batchId,
      ordinal: idx + 1,
      prompt: item.prompt,
      mode: item.mode || 'single',
      outputs: Number(item.outputs) || 1,
      resolution: item.resolution || '1080p',
      ratio: item.ratio || '16:9',
      model: item.model || '',
      referencePath: item.referencePath || '',
      state: 'queued',
      errorCode: '',
      detail: '',
      attempts: [],
      clipIds: [],
      createdAt: Date.now()
    }));
    this.state.scenes.push(...created);
    this.save();
    return created;
  }

  updateScene(id, patch) {
    const scene = this.state.scenes.find(s => s.id === id);
    if (!scene) return null;
    Object.assign(scene, patch);
    this.save();
    return scene;
  }

  removeScene(id) {
    this.state.scenes = this.state.scenes.filter(s => s.id !== id);
    this.save();
  }

  addClip(clip) {
    this.state.clips.unshift(clip);
    this.save();
    return clip;
  }

  updateClip(id, patch) {
    const c = this.state.clips.find(x => x.id === id);
    if (!c) return null;
    Object.assign(c, patch);
    this.save();
    return c;
  }

  removeClip(id) {
    this.state.clips = this.state.clips.filter(c => c.id !== id);
    this.save();
  }
}

module.exports = { StorylabsStore, ensureDir };
