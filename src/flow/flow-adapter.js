const FLOW_RUNTIME_SCRIPT = `(() => {
  if (globalThis.__storylabsFlow) return { ready: true };

  const jobs = new Map();
  const clips = new Map();
  const normalize = s => (s || '').replace(/\\s+/g, ' ').trim();
  const visible = e => Boolean(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
  const labelOf = e => normalize(e.getAttribute('aria-label') || e.innerText || e.textContent);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const modelFamily = /\\b(?:veo|omni|imagen|nano banana|gemini)\\b/i;
  const enabled = e => !e.disabled && e.getAttribute('aria-disabled') !== 'true';
  const videos = () => [...document.querySelectorAll('video')];
  const videoSrc = v => v.currentSrc || v.src || '';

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

  globalThis.__storylabsFlow = {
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

      // Clear any leftover draft safely before typing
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
      const items = [];
      const snippet = j.prompt.slice(0, 60);
      for (const v of videos()) {
        const url = videoSrc(v);
        if (!url || j.before.has(url) || !v.readyState) continue;
        let match = false;
        for (let p = v.parentElement; p && p !== document.body; p = p.parentElement) {
          if (p.querySelector('textarea,[contenteditable=true]')) break;
          if ((p.innerText || '').includes(snippet)) {
            match = true;
            break;
          }
          if (p.querySelectorAll('video').length > 4) break;
        }
        if (!match) continue;
        if (!j.seen.has(url)) {
          const token = crypto.randomUUID();
          j.seen.set(url, token);
          clips.set(token, { url, blob: null });
        }
        items.push({ attemptId, token: j.seen.get(url) });
      }
      return { items };
    },

    async chunk({ attemptId, token, offset }) {
      const j = jobs.get(attemptId);
      const c = clips.get(token);
      if (!j || !c || ![...j.seen.values()].includes(token)) {
        return { error: 'Clip is no longer available in Flow tab.', code: 'storage_failure' };
      }
      if (!c.blob) {
        const r = await fetch(c.url);
        if (!r.ok) return { error: 'Could not download Flow video blob.', code: 'storage_failure' };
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
      return { data: btoa(bin), total: c.blob.size, type: c.blob.type || 'video/mp4' };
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

class FlowAdapter {
  constructor(chromeBridge) {
    this.chrome = chromeBridge;
  }

  async ensureRuntime(account) {
    const target = await this.chrome.findFlowTarget(account.port);
    await this.chrome.evaluate(target.webSocketDebuggerUrl, FLOW_RUNTIME_SCRIPT);
    return target;
  }

  async getStatus(account) {
    try {
      const target = await this.ensureRuntime(account);
      const res = await this.chrome.evaluate(target.webSocketDebuggerUrl, 'globalThis.__storylabsFlow.status()');
      if (res?.signedOut) {
        return {
          connected: false,
          code: 'session_expired',
          message: 'Google Flow session expired. Sign in inside Chrome.'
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
    const target = await this.ensureRuntime(account);
    const res = await this.chrome.evaluate(target.webSocketDebuggerUrl, 'globalThis.__storylabsFlow.models("")');
    if (res?.error) throw Object.assign(new Error(res.error), { code: res.code || 'unavailable_model' });
    return res?.models || [];
  }

  async submit(account, scene, attemptId) {
    const target = await this.ensureRuntime(account);
    const payload = JSON.stringify({ attemptId, prompt: scene.prompt, model: scene.model || '' });
    const res = await this.chrome.evaluate(
      target.webSocketDebuggerUrl,
      `globalThis.__storylabsFlow.submit(${payload})`
    );
    if (res?.error) throw Object.assign(new Error(res.error), { code: res.code || 'temporary_failure' });
    return res;
  }

  async pollResults(account, { attemptId }) {
    const target = await this.ensureRuntime(account);
    const payload = JSON.stringify({ attemptId });
    const res = await this.chrome.evaluate(
      target.webSocketDebuggerUrl,
      `globalThis.__storylabsFlow.poll(${payload})`
    );
    if (res?.error) throw Object.assign(new Error(res.error), { code: res.code || 'temporary_failure' });
    return res;
  }

  async downloadClip(account, { attemptId, token }) {
    const target = await this.ensureRuntime(account);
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
    } while (offset < total);

    return { buffer: Buffer.concat(chunks), mimeType };
  }

  async release(account, attemptId) {
    try {
      const target = await this.ensureRuntime(account);
      await this.chrome.evaluate(
        target.webSocketDebuggerUrl,
        `globalThis.__storylabsFlow.release(${JSON.stringify({ attemptId })})`
      );
    } catch {}
  }
}

module.exports = { FlowAdapter };
