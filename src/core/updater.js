const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_REPO = 'rk2356/storylabs-exe';

function parseVersion(v) {
  return String(v || '0.0.0')
    .replace(/^v/i, '')
    .split('.')
    .map(n => parseInt(n, 10) || 0);
}

function isNewerVersion(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff > 0) return true;
    if (diff < 0) return false;
  }
  return false;
}

class StorylabsUpdater {
  constructor({ currentVersion, repo = DEFAULT_REPO, onProgress }) {
    this.currentVersion = currentVersion;
    this.repo = repo;
    this.onProgress = onProgress || (() => {});
    this.latestRelease = null;
  }

  async checkForUpdates() {
    const url = `https://api.github.com/repos/${this.repo}/releases/latest`;
    const resp = await fetch(url, {
      headers: {
        'User-Agent': `Storylabs-Desktop/${this.currentVersion}`,
        Accept: 'application/vnd.github+json'
      }
    });

    if (resp.status === 404) {
      return {
        ok: true,
        updateAvailable: false,
        currentVersion: this.currentVersion,
        latestVersion: this.currentVersion,
        message: 'No GitHub Releases published yet. You are on the latest build.'
      };
    }

    if (!resp.ok) {
      throw new Error(`Could not check updates (GitHub HTTP ${resp.status}).`);
    }

    const release = await resp.json();
    const latestVersion = String(release.tag_name || release.name || '').replace(/^v/i, '');
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const setupAsset =
      assets.find(a => /setup.*\.exe$/i.test(a.name)) ||
      assets.find(a => /\.exe$/i.test(a.name));

    const updateAvailable = Boolean(latestVersion && isNewerVersion(latestVersion, this.currentVersion) && setupAsset);
    this.latestRelease = {
      version: latestVersion || this.currentVersion,
      notes: release.body || 'Bug fixes and performance improvements.',
      htmlUrl: release.html_url || '',
      assetName: setupAsset?.name || '',
      downloadUrl: setupAsset?.browser_download_url || '',
      size: setupAsset?.size || 0
    };

    return {
      ok: true,
      updateAvailable,
      currentVersion: this.currentVersion,
      latestVersion: this.latestRelease.version,
      notes: this.latestRelease.notes,
      assetName: this.latestRelease.assetName,
      size: this.latestRelease.size,
      message: updateAvailable
        ? `Storylabs v${this.latestRelease.version} is available!`
        : `You are up to date (v${this.currentVersion}).`
    };
  }

  async downloadAndInstall(quitAppFn) {
    if (!this.latestRelease?.downloadUrl) {
      const check = await this.checkForUpdates();
      if (!check.updateAvailable) {
        return { ok: false, message: check.message };
      }
    }

    const { downloadUrl, assetName } = this.latestRelease;
    const safeName = (assetName || `Storylabs-Setup-${this.latestRelease.version}.exe`).replace(/[<>:"/\\|?*]/g, '-');
    const destPath = path.join(os.tmpdir(), safeName);

    this.onProgress({ status: 'downloading', percent: 0, message: `Downloading ${safeName}…` });

    const resp = await fetch(downloadUrl, {
      headers: { 'User-Agent': `Storylabs-Desktop/${this.currentVersion}` }
    });
    if (!resp.ok) {
      throw new Error(`Update download failed (HTTP ${resp.status}).`);
    }

    const total = Number(resp.headers.get('content-length')) || this.latestRelease.size || 0;
    const reader = resp.body.getReader();
    const fileStream = fs.createWriteStream(destPath);
    let downloaded = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        fileStream.write(Buffer.from(value));
        downloaded += value.byteLength;
        const percent = total > 0 ? Math.min(99, Math.round((downloaded / total) * 100)) : 50;
        this.onProgress({
          status: 'downloading',
          percent,
          downloaded,
          total,
          message: `Downloading update… ${percent}%`
        });
      }
    } finally {
      await new Promise(resolve => fileStream.end(resolve));
    }

    this.onProgress({ status: 'installing', percent: 100, message: 'Launching installer & restarting Storylabs…' });

    const child = spawn(destPath, [], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();

    setTimeout(() => {
      if (typeof quitAppFn === 'function') quitAppFn();
    }, 600);

    return { ok: true, installerPath: destPath };
  }
}

module.exports = { StorylabsUpdater, isNewerVersion };
