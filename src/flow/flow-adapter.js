const FLOW_RUNTIME_SCRIPT = `(() => {
  if (globalThis.__storylabsFlow && globalThis.__storylabsFlow.v === 4) return { ready: true };

  const jobs = new Map();
  const clips = new Map();
  const normalize = s => (s || '').replace(/\\s+/g, ' ').trim();
  const visible = e => Boolean(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const labelOf = e => normalize(e.getAttribute('aria-label') || e.title || e.innerText || e.textContent);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const modelFamily = /\\b(?:veo|omni|imagen|nano banana|gemini)\\b/i;
  const enabled = e => !e.disabled && e.getAttribute('aria-disabled') !== 'true';
  const videos = () => [...document.querySelectorAll('video')];
  const videoSrc = v => v.currentSrc || v.src || v.querySelector('source')?.src || '';

  function detectSignedOut() {
    if (location.hostname === 'accounts.google.com') return true;
    const btns = [...document.querySelectorAll('a,button')].filter(visible);
    const hasSignIn = btns.some(b => /^sign in$/i.test(labelOf(b)));
    const hasPrompt = [...document.querySelectorAll('textarea,[contenteditable="true"]')].filter(visible).length > 0;
    return hasSignIn && !hasPrompt;
  }

  function nativeSelect() {
    return [...document.querySelectorAll('select')]
      .filter(visible)
      .find(s => /model/i.test(s.getAttribute('aria-label') || s.labels?.[0]?.innerText || '') || [...s.options].some(o => modelFamily.test(o.text)));
  }

  function modelTrigger() {
    return (
      [...document.querySelectorAll('button,[role="combobox"]')]
        .filter(visible)
        .find(e => e.getAttribute('aria-haspopup') !== null && (/model/i.test(labelOf(e)) || modelFamily.test(labelOf(e)))) ||
      [...document.querySelectorAll('button')]
        .filter(visible)
        .find(e => modelFamily.test(labelOf(e)) && labelOf(e).length < 140)
    );
  }

  function modelOptions() {
    const lists = [...document.querySelectorAll('[role=listbox],[role=menu]')].filter(visible);
    const candidates = lists.map(p =>
      [...p.querySelectorAll('[role=option],[role=menuitemradio],[role=menuitem],button')].filter(e => visible(e) && labelOf(e) && enabled(e))
    );
    return (
      candidates.find(arr => arr.some(e => modelFamily.test(labelOf(e)))) ||
      [...document.querySelectorAll('[role=option],[role=menuitemradio]')].filter(e => visible(e) && enabled(e) && modelFamily.test(labelOf(e)))
    );
  }

  async function manageModels(wanted) {
    const sel = nativeSelect();
    if (sel) {
      const opts = [...sel.options].filter(o => !o.disabled && o.value && normalize(o.text));
      if (wanted) {
        const o = opts.find(x => normalize(x.text) === wanted);
        if (!o) return { error: 'Selected model is unavailable in this project. Refresh models.', code: 'unavailable_model' };
        sel.value = o.value;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(220);
        if (nativeSelect()?.selectedOptions?.[0]?.text.trim() !== wanted) {
          return { error: 'Flow did not confirm the model change.', code: 'unavailable_model' };
        }
      }
      return { models: opts.map(o => normalize(o.text)) };
    }

    const opener = modelTrigger();
    let choices = modelOptions();
    let opened = false;
    if (!choices.length && opener) {
      opener.click();
      opened = true;
      for (let i = 0; i < 12 && !choices.length; i++) {
        await sleep(100);
        choices = modelOptions();
      }
    }
    if (!choices.length) {
      return { error: 'Open a Flow video project with the model menu visible, then refresh.', code: 'unavailable_model' };
    }
    const labels = [...new Set(choices.map(labelOf))];
    if (!wanted) {
      if (opened && opener.isConnected) opener.click();
      return { models: labels };
    }
    const target = choices.find(e => labelOf(e) === wanted);
    if (!target) return { error: 'This model is unavailable in your current Flow project.', code: 'unavailable_model' };
    if (target.getAttribute('aria-selected') === 'true' || target.getAttribute('aria-checked') === 'true') {
      if (opener) opener.click();
      return { models: labels };
    }
    target.click();
    await sleep(240);
    const t = modelTrigger();
    const selected = modelOptions().some(
      e => labelOf(e) === wanted && (e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-checked') === 'true')
    );
    if (!(selected || (t && labelOf(t).toLowerCase().includes(wanted.toLowerCase())))) {
      return { error: 'Flow did not confirm the selected model.', code: 'unavailable_model' };
    }
    if (selected && t && modelOptions().length) t.click();
    return { models: labels };
  }

  function findCardForVideo(v) {
    let card = v.parentElement;
    for (let i = 0; i < 6 && card && card !== document.body; i++) {
      if (card.querySelectorAll('button,[role="button"]').length >= 1) return card;
      card = card.parentElement;
    }
    return v.parentElement || document.body;
  }

  async function tryUpscaleInFlow(clipUrl, targetRes) {
    const want4k = /4k/i.test(targetRes || '');
    const resRegex = want4k ? /\\b(4k|upscale.*4k|2160p)\\b/i : /\\b(1080p|upscale|hd|enhance)\\b/i;
    const vidEl = videos().find(v => videoSrc(v) === clipUrl);
    if (!vidEl) return { upscaled: false, url: clipUrl };

    const card = findCardForVideo(vidEl);
    const beforeUrls = new Set(videos().map(videoSrc).filter(Boolean));

    card.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await sleep(300);

    const findUpscaleBtn = root =>
      [...root.querySelectorAll('button,[role="menuitem"],[role="option"],a')].find(
        b => visible(b) && enabled(b) && resRegex.test(labelOf(b))
      );

    let btn = findUpscaleBtn(card);
    if (!btn) {
      const menuBtn = [...card.querySelectorAll('button,[role="button"]')].find(
        b => visible(b) && enabled(b) && /(download|more_vert|more options|upscale|menu)/i.test(labelOf(b))
      );
      if (menuBtn) {
        menuBtn.click();
        await sleep(350);
        btn = findUpscaleBtn(document);
      }
    }

    if (!btn) return { upscaled: false, url: clipUrl };

    btn.click();
    const deadline = Date.now() + 90 * 1000;
    while (Date.now() < deadline) {
      await sleep(2500);
      const current = videoSrc(vidEl);
      if (current && current !== clipUrl && /^(https?:|blob:)/i.test(current)) {
        return { upscaled: true, url: current };
      }
      const brandNew = videos()
        .map(videoSrc)
        .find(u => u && !beforeUrls.has(u) && /^(https?:|blob:)/i.test(u));
      if (brandNew) {
        return { upscaled: true, url: brandNew };
      }
    }
    return { upscaled: false, url: clipUrl };
  }

  globalThis.__storylabsFlow = {
    v: 4,

    status() {
      if (detectSignedOut()) {
        return { signedOut: true, code: 'session_expired', project: document.title || 'Google Flow' };
      }
      const promptCount = [...document.querySelectorAll('textarea,[contenteditable="true"]')].filter(visible).length;
      const acctBtn = [...document.querySelectorAll('a[aria-label*="@"],button[aria-label*="@"]')].find(visible);
      const emailMatch = acctBtn ? (acctBtn.getAttribute('aria-label') || '').match(/[\\w.+-]+@[\\w.-]+\\.[a-z]{2,}/i) : null;
      return {
        signedOut: false,
        project: document.title || 'Google Flow Project',
        url: location.href,
        hasPromptField: promptCount > 0,
        email: emailMatch ? emailMatch[0] : ''
      };
    },

    async models(wanted) {
      if (detectSignedOut()) return { error: 'Google Flow session expired. Sign in again.', code: 'session_expired' };
      return await manageModels(wanted || '');
    },

    async submit({ attemptId, prompt, model }) {
      if (detectSignedOut()) return { error: 'Google Flow session expired. Sign in again.', code: 'session_expired' };
      if (jobs.has(attemptId)) return { error: 'Scene already submitted. Check Flow before retrying.', code: 'ambiguous_submission' };
      if (model) {
        const mRes = await manageModels(model);
        if (mRes.error) return mRes;
      }

      const inputs = [...document.querySelectorAll('textarea,[contenteditable="true"]')].filter(visible);
      if (inputs.length === 0) return { error: 'Open a Google Flow video project so the prompt box is visible.', code: 'project_not_open' };
      const field = inputs[0];
      const read = () => (field.value ?? field.innerText ?? '').trim();

      field.focus();
      if (field.tagName === 'TEXTAREA') {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(field, prompt);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        document.execCommand('selectAll', false);
        document.execCommand('insertText', false, prompt);
      }
      await sleep(450);

      const scope = field.closest('form') || document;
      const buttons = [...scope.querySelectorAll('button,[role="button"]')].filter(
        b =>
          visible(b) &&
          [b.title, b.getAttribute('aria-label'), b.innerText].some(x =>
            /^(generate( video)?|create video|create|arrow_forward|send)$/i.test((x || '').trim())
          )
      );
      if (!buttons.length) {
        return { error: 'Generate button not found. Make sure Video mode is selected in Google Flow.', code: 'project_not_open' };
      }
      const btn = buttons[buttons.length - 1];
      if (!read().includes(prompt.slice(0, 24)) || !btn.isConnected || btn.matches(':disabled,[aria-disabled=true]')) {
        return { error: 'Flow did not accept the prompt or Generate is disabled.', code: 'temporary_failure' };
      }

      jobs.set(attemptId, {
        prompt,
        before: new Set(videos().map(videoSrc).filter(Boolean)),
        seen: new Map()
      });
      btn.click();
      return { ok: true, jobId: attemptId };
    },

    poll({ attemptId }) {
      const j = jobs.get(attemptId);
      if (!j) return { error: 'Flow tab reloaded mid-generation. Check Flow before retrying.', code: 'ambiguous_submission' };

      const snippet = j.prompt.slice(0, 40).toLowerCase();
      const matched = [];
      const fallbackNew = [];

      for (const v of videos()) {
        const url = videoSrc(v);
        if (!url || j.before.has(url)) continue;
        if (!/^(https?:|blob:)/i.test(url)) continue;

        let textMatch = false;
        for (let p = v.parentElement; p && p !== document.body; p = p.parentElement) {
          if (p.querySelector('textarea,[contenteditable=true]')) break;
          if ((p.innerText || '').toLowerCase().includes(snippet)) {
            textMatch = true;
            break;
          }
          if (p.querySelectorAll('video').length > 8) break;
        }
        if (textMatch) matched.push(url);
        else fallbackNew.push(url);
      }

      const chosen = matched.length ? matched : fallbackNew;
      const items = [];
      for (const url of chosen) {
        if (!j.seen.has(url)) {
          const token = crypto.randomUUID();
          j.seen.set(url, token);
          clips.set(token, { url, blob: null, upscaled: false });
        }
        items.push({ attemptId, token: j.seen.get(url) });
      }
      return { items };
    },

    async upscale({ attemptId, token, targetResolution }) {
      const j = jobs.get(attemptId);
      const c = clips.get(token);
      if (!j || !c) return { upscaled: false };
      if (!targetResolution || /^720p$/i.test(targetResolution)) return { upscaled: false };
      const res = await tryUpscaleInFlow(c.url, targetResolution);
      if (res.upscaled && res.url) {
        c.url = res.url;
        c.blob = null;
        c.upscaled = true;
      }
      return { upscaled: Boolean(res.upscaled) };
    },

    clipInfo({ attemptId, token }) {
      const j = jobs.get(attemptId);
      const c = clips.get(token);
      if (!j || !c || ![...j.seen.values()].includes(token)) {
        return { error: 'Clip is no longer available in Flow tab.', code: 'storage_failure' };
      }
      return { url: c.url, upscaled: Boolean(c.upscaled) };
    },

    async chunk({ attemptId, token, offset }) {
      const j = jobs.get(attemptId);
      const c = clips.get(token);
      if (!j || !c || ![...j.seen.values()].includes(token)) {
        return { error: 'Clip is no longer available in Flow tab.', code: 'storage_failure' };
      }
      if (!c.blob) {
        const r = await fetch(c.url);
        if (!r.ok) return { error: 'Could not download Flow video blob (HTTP ' + r.status + ').', code: 'storage_failure' };
        const b = await r.blob();
        if (!b.size || /text\\/|json|mpegurl/i.test(b.type)) {
          return { error: 'Flow returned a streaming link instead of MP4.', code: 'storage_failure' };
        }
        c.blob = b;
      }
      const start = offset || 0;
      const slice = c.blob.slice(start, start + 512 * 1024);
      const bytes = new Uint8Array(await slice.arrayBuffer());
      let bin = '';
      for (let k = 0; k < bytes.length; k += 8192) {
        bin += String.fromCharCode(...bytes.subarray(k, k + 8192));
      }
      return { data: btoa(bin), total: c.blob.size, type: c.blob.type || 'video/mp4', upscaled: Boolean(c.upscaled) };
    },

    release({ attemptId }) {
      const j = jobs.get(attemptId);
      if (j) {
        for (const token of j.seen.values()) clips.delete(token);
        jobs.delete(attemptId);
      }
      return { ok: true };
    }
  };
  return { ready: true };
})()`;

const WebSocket = require('ws');

async function getCdpCookies(wsUrl, url) {
  return await new Promise(resolve => {
    const ws = new WebSocket(wsUrl);
    const done = val => { try { ws.close(); } catch {} resolve(val); };
    const timer = setTimeout(() => done(''), 5000);
    ws.on('open', () => {
      ws.send(JSON.stringify({ id: 9, method: 'Network.getCookies', params: { urls: [url] } }));
    });
    ws.on('message', raw => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.id !== 9) return;
        clearTimeout(timer);
        const list = msg.result?.cookies || [];
        done(list.map(c => `${c.name}=${c.value}`).join('; '));
      } catch {
        clearTimeout(timer);
        done('');
      }
    });
    ws.on('error', () => { clearTimeout(timer); done(''); });
  });
}

class FlowAdapter {
  constructor(chromeBridge, { allowHeadless = () => true } = {}) {
    this.chrome = chromeBridge;
    this.allowHeadless = allowHeadless;
  }

  async ensureRuntime(account, { autoLaunch = false } = {}) {
    const target = autoLaunch
      ? await this.chrome.ensureConnectedTarget(account, { allowHeadlessAutoLaunch: this.allowHeadless() })
      : await this.chrome.findFlowTarget(account.port);
    await this.chrome.evaluate(target.webSocketDebuggerUrl, FLOW_RUNTIME_SCRIPT);
    return target;
  }

  async getStatus(account, { autoLaunch = false } = {}) {
    try {
      const target = await this.ensureRuntime(account, { autoLaunch });
      const res = await this.chrome.evaluate(target.webSocketDebuggerUrl, 'globalThis.__storylabsFlow.status()');
      if (res?.signedOut) {
        return {
          connected: false,
          code: 'session_expired',
          message: 'Google Flow session expired. Click Open Chrome & Login to sign in again.'
        };
      }
      return {
        connected: true,
        code: 'connected',
        project: res?.project || target.title || 'Google Flow Project',
        url: res?.url || target.url,
        email: res?.email || '',
        hasPromptField: Boolean(res?.hasPromptField)
      };
    } catch (err) {
      return {
        connected: false,
        code: err.code || 'disconnected',
        message: err.message || 'Not connected to Google Flow.'
      };
    }
  }

  async listModels(account) {
    const target = await this.ensureRuntime(account, { autoLaunch: true });
    const res = await this.chrome.evaluate(target.webSocketDebuggerUrl, 'globalThis.__storylabsFlow.models("")');
    if (res?.error) throw Object.assign(new Error(res.error), { code: res.code || 'unavailable_model' });
    return res?.models || [];
  }

  async submit(account, scene, attemptId) {
    const target = await this.ensureRuntime(account, { autoLaunch: true });
    const payload = JSON.stringify({ attemptId, prompt: scene.prompt, model: scene.model || '' });
    const res = await this.chrome.evaluate(
      target.webSocketDebuggerUrl,
      `globalThis.__storylabsFlow.submit(${payload})`
    );
    if (res?.error) throw Object.assign(new Error(res.error), { code: res.code || 'temporary_failure' });
    return res;
  }

  async pollResults(account, { attemptId }) {
    const target = await this.ensureRuntime(account, { autoLaunch: false });
    const payload = JSON.stringify({ attemptId });
    const res = await this.chrome.evaluate(
      target.webSocketDebuggerUrl,
      `globalThis.__storylabsFlow.poll(${payload})`
    );
    if (res?.error) throw Object.assign(new Error(res.error), { code: res.code || 'temporary_failure' });
    return res;
  }

  async downloadClip(account, { attemptId, token, targetResolution }) {
    const target = await this.ensureRuntime(account, { autoLaunch: false });

    let upscaled = false;
    if (targetResolution && /^(1080p|4k)$/i.test(targetResolution)) {
      const upPayload = JSON.stringify({ attemptId, token, targetResolution });
      const upRes = await this.chrome.evaluate(
        target.webSocketDebuggerUrl,
        `globalThis.__storylabsFlow.upscale(${upPayload})`,
        110000
      );
      upscaled = Boolean(upRes?.upscaled);
    }

    // Step 1: Ask Flow tab for the direct video URL
    const info = await this.chrome.evaluate(
      target.webSocketDebuggerUrl,
      `globalThis.__storylabsFlow.clipInfo(${JSON.stringify({ attemptId, token })})`
    );
    if (info?.error) throw Object.assign(new Error(info.error), { code: info.code || 'storage_failure' });
    if (info?.upscaled) upscaled = true;

    // Step 2: Download HTTP(S) video URLs directly from Node.js (bypasses Chrome CORS!)
    if (info?.url && /^https?:/i.test(info.url)) {
      let resp = await fetch(info.url);
      if (!resp.ok && (resp.status === 401 || resp.status === 403)) {
        const cookieHeader = await getCdpCookies(target.webSocketDebuggerUrl, info.url);
        if (cookieHeader) {
          resp = await fetch(info.url, { headers: { Cookie: cookieHeader } });
        }
      }
      if (!resp.ok) {
        throw Object.assign(new Error(`Direct clip download failed (HTTP ${resp.status}).`), { code: 'storage_failure' });
      }
      const mimeType = resp.headers.get('content-type') || 'video/mp4';
      if (/text\/|json|mpegurl/i.test(mimeType)) {
        throw Object.assign(new Error('Flow returned a streaming link instead of MP4.'), { code: 'storage_failure' });
      }
      const buffer = Buffer.from(await resp.arrayBuffer());
      if (!buffer.length) {
        throw Object.assign(new Error('Downloaded empty clip from Flow.'), { code: 'storage_failure' });
      }
      return { buffer, mimeType, upscaled };
    }

    // Step 3: Fallback for blob: URLs via in-page chunk transfer
    const chunks = [];
    let offset = 0;
    let total = 0;
    let mimeType = 'video/mp4';

    do {
      const payload = JSON.stringify({ attemptId, token, offset });
      const res = await this.chrome.evaluate(
        target.webSocketDebuggerUrl,
        `globalThis.__storylabsFlow.chunk(${payload})`
      );
      if (res?.error) throw Object.assign(new Error(res.error), { code: res.code || 'storage_failure' });
      const buf = Buffer.from(res.data || '', 'base64');
      if (!buf.length || !res.total) {
        throw Object.assign(new Error('Empty video chunk received from Flow.'), { code: 'storage_failure' });
      }
      chunks.push(buf);
      offset += buf.length;
      total = res.total;
      mimeType = res.type || mimeType;
      if (res.upscaled) upscaled = true;
    } while (offset < total);

    return { buffer: Buffer.concat(chunks), mimeType, upscaled };
  }

  async release(account, attemptId) {
    try {
      const target = await this.ensureRuntime(account, { autoLaunch: false });
      await this.chrome.evaluate(
        target.webSocketDebuggerUrl,
        `globalThis.__storylabsFlow.release(${JSON.stringify({ attemptId })})`
      );
    } catch {}
  }
}

module.exports = { FlowAdapter };
