const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const WebSocket = require('ws');
const { ensureDir } = require('../core/store');

function findChromeBinary() {
  const candidates = [];
  if (process.platform === 'win32') {
    const pf = process.env['PROGRAMFILES'] || 'C:\\Program Files';
    const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = process.env['LOCALAPPDATA'] || '';
    candidates.push(
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    );
  } else {
    candidates.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  return candidates.find(p => p && fs.existsSync(p)) || null;
}

function httpGetJson(url, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('CDP request timed out'));
    });
  });
}

function isFlowUrl(url) {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      (u.hostname === 'flow.google' ||
        u.hostname === 'flow.google.com' ||
        (u.hostname === 'labs.google' && /\/flow(\/|$)/.test(u.pathname)))
    );
  } catch {
    return false;
  }
}

function isGoogleLoginUrl(url) {
  try {
    const u = new URL(url);
    return u.hostname === 'accounts.google.com';
  } catch {
    return false;
  }
}

class ChromeBridge {
  constructor() {
    this.processes = new Map();
  }

  async listTargets(port) {
    return await httpGetJson(`http://127.0.0.1:${port}/json/list`);
  }

  async isDebuggingReady(port) {
    try {
      await httpGetJson(`http://127.0.0.1:${port}/json/version`, 1200);
      return true;
    } catch {
      return false;
    }
  }

  async launchForAccount(account, startUrl = 'https://flow.google/', { headless = false } = {}) {
    const chromePath = findChromeBinary();
    if (!chromePath) {
      throw Object.assign(
        new Error('Google Chrome not found. Install Chrome on your PC to connect Google Flow.'),
        { code: 'chrome_missing' }
      );
    }

    ensureDir(account.profileDir);

    if (await this.isDebuggingReady(account.port)) {
      return { launched: false, reused: true, headless, chromePath };
    }

    const targetUrl = startUrl || account.lastProjectUrl || 'https://flow.google/';
    const args = [
      `--remote-debugging-port=${account.port}`,
      `--user-data-dir=${account.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1366,900'
    ];
    if (headless) {
      args.push('--headless=new');
    }
    args.push(targetUrl);

    const child = spawn(chromePath, args, {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();
    this.processes.set(account.id, child);

    for (let i = 0; i < 20; i++) {
      if (await this.isDebuggingReady(account.port)) {
        // Give headless page a brief moment to load Flow DOM
        if (headless) await new Promise(r => setTimeout(r, 2500));
        return { launched: true, reused: false, headless, chromePath };
      }
      await new Promise(r => setTimeout(r, 500));
    }

    throw Object.assign(
      new Error('Chrome did not respond on its debugging port. Close other Chrome windows using this Storylabs profile and try again.'),
      { code: 'disconnected' }
    );
  }

  async ensureConnectedTarget(account, { allowHeadlessAutoLaunch = true } = {}) {
    if (!(await this.isDebuggingReady(account.port))) {
      if (allowHeadlessAutoLaunch && account.lastProjectUrl) {
        await this.launchForAccount(account, account.lastProjectUrl, { headless: true });
      } else {
        throw Object.assign(
          new Error('Flow Chrome window is not open. Click "Open Chrome & Login" once and open a Flow project.'),
          { code: 'disconnected' }
        );
      }
    }
    return await this.findFlowTarget(account.port);
  }

  async findFlowTarget(port) {
    let targets;
    try {
      targets = await this.listTargets(port);
    } catch {
      throw Object.assign(
        new Error('Flow Chrome window is not open. Click "Open Chrome & Login" first.'),
        { code: 'disconnected' }
      );
    }

    const pages = targets.filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
    const flowPage = pages.find(t => isFlowUrl(t.url));
    if (flowPage) return flowPage;

    const loginPage = pages.find(t => isGoogleLoginUrl(t.url));
    if (loginPage) {
      throw Object.assign(
        new Error('Google sign-in is required. Click "Open Chrome & Login" to sign in to your Flow account.'),
        { code: 'session_expired' }
      );
    }

    throw Object.assign(
      new Error('Open a Google Flow video project tab in the Storylabs Chrome window.'),
      { code: 'project_not_open' }
    );
  }

  async evaluate(wsUrl, expression, timeoutMs = 60000) {
    return await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { maxPayload: 128 * 1024 * 1024 });
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { ws.close(); } catch {}
        reject(Object.assign(new Error('Flow tab did not respond in time.'), { code: 'temporary_failure' }));
      }, timeoutMs);

      const finish = (err, val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try { ws.close(); } catch {}
        if (err) reject(err);
        else resolve(val);
      };

      ws.on('open', () => {
        ws.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: {
              expression,
              awaitPromise: true,
              returnByValue: true
            }
          })
        );
      });

      ws.on('message', raw => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.id !== 1) return;
          if (msg.error) {
            return finish(Object.assign(new Error(msg.error.message || 'CDP error'), { code: 'temporary_failure' }));
          }
          const result = msg.result?.result;
          if (msg.result?.exceptionDetails) {
            const text =
              msg.result.exceptionDetails.exception?.description ||
              msg.result.exceptionDetails.text ||
              'Script error in Flow tab';
            return finish(Object.assign(new Error(text), { code: 'temporary_failure' }));
          }
          finish(null, result ? result.value : undefined);
        } catch (e) {
          finish(e);
        }
      });

      ws.on('error', err => {
        finish(Object.assign(new Error(err.message || 'Lost connection to Chrome'), { code: 'disconnected' }));
      });
    });
  }
}

module.exports = { ChromeBridge, findChromeBinary, isFlowUrl, isGoogleLoginUrl };
