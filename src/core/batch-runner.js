const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { ensureDir } = require('./store');

function slugify(text) {
  return (text || 'scene')
    .replace(/[^\p{L}\p{N} _-]+/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 48) || 'scene';
}

class BatchRunner {
  constructor({ store, adapter, onUpdate, pollIntervalMs = 3500, sceneTimeoutMs = 12 * 60 * 1000 }) {
    this.store = store;
    this.adapter = adapter;
    this.onUpdate = onUpdate || (() => {});
    this.pollIntervalMs = pollIntervalMs;
    this.sceneTimeoutMs = sceneTimeoutMs;
    this.running = false;
    this.paused = false;
  }

  emit(event, payload = {}) {
    this.onUpdate({
      event,
      running: this.running,
      paused: this.paused,
      snapshot: this.store.getSnapshot(),
      ...payload
    });
  }

  pause() {
    this.paused = true;
    this.emit('paused');
  }

  async runQueued(account) {
    if (this.running) {
      return { ok: false, errorCode: 'already_running', message: 'A batch is already running.' };
    }
    this.running = true;
    this.paused = false;
    this.emit('batch-start');

    try {
      const queued = this.store.state.scenes.filter(s => s.state === 'queued');
      for (const scene of queued) {
        if (this.paused) break;
        await this.runOneScene(account, scene);
        if (scene.state === 'needs-review' || scene.state === 'failed') {
          if (['disconnected', 'session_expired', 'project_not_open', 'quota'].includes(scene.errorCode)) {
            break;
          }
        }
      }
      return { ok: true, paused: this.paused };
    } finally {
      this.running = false;
      this.emit('batch-end');
    }
  }

  async runOneScene(account, scene) {
    const attemptId = 'att-' + crypto.randomUUID();
    const attempt = {
      id: attemptId,
      accountId: account.id,
      state: 'submitting',
      providerJobId: null,
      submittedAt: Date.now(),
      updatedAt: Date.now(),
      errorCode: ''
    };
    scene.attempts.push(attempt);
    this.store.updateScene(scene.id, {
      state: 'submitting',
      errorCode: '',
      detail: 'Connecting to Google Flow & submitting prompt…'
    });
    this.emit('scene-update', { sceneId: scene.id });

    let submitRes;
    try {
      submitRes = await this.adapter.submit(account, scene, attemptId);
    } catch (err) {
      const code = err.code || 'temporary_failure';
      attempt.state = code === 'ambiguous_submission' ? 'needs-review' : 'failed';
      attempt.errorCode = code;
      attempt.updatedAt = Date.now();
      this.store.updateScene(scene.id, {
        state: code === 'ambiguous_submission' ? 'needs-review' : 'failed',
        errorCode: code,
        detail: err.message || 'Submission failed.'
      });
      this.emit('scene-update', { sceneId: scene.id });
      return;
    }

    attempt.providerJobId = submitRes?.jobId || attemptId;
    attempt.state = 'running';
    attempt.updatedAt = Date.now();
    this.store.updateScene(scene.id, {
      state: 'running',
      detail: `Generating in Flow (0 / ${scene.outputs})…`
    });
    this.emit('scene-update', { sceneId: scene.id });

    const deadline = Date.now() + this.sceneTimeoutMs;
    const savedTokens = new Set();

    while (Date.now() < deadline) {
      let poll;
      try {
        poll = await this.adapter.pollResults(account, {
          attemptId,
          jobId: attempt.providerJobId,
          prompt: scene.prompt,
          expectedOutputs: scene.outputs
        });
      } catch (err) {
        const code = err.code || 'temporary_failure';
        attempt.state = 'needs-review';
        attempt.errorCode = code;
        attempt.updatedAt = Date.now();
        this.store.updateScene(scene.id, {
          state: 'needs-review',
          errorCode: code,
          detail: err.message || 'Could not check Flow results.'
        });
        this.emit('scene-update', { sceneId: scene.id });
        return;
      }

      const items = Array.isArray(poll?.items) ? poll.items : [];
      for (const item of items) {
        if (item.attemptId && item.attemptId !== attemptId) {
          continue;
        }
        if (!item.token || savedTokens.has(item.token)) continue;

        const wantsUpscale = scene.resolution === '1080p' || scene.resolution === '4K';
        this.store.updateScene(scene.id, {
          state: 'saving',
          detail: wantsUpscale
            ? `Upscaling to ${scene.resolution} in Flow & downloading clip ${savedTokens.size + 1} / ${scene.outputs}…`
            : `Downloading clip ${savedTokens.size + 1} / ${scene.outputs}…`
        });
        this.emit('scene-update', { sceneId: scene.id });

        try {
          const downloaded = await this.adapter.downloadClip(account, {
            attemptId,
            jobId: attempt.providerJobId,
            token: item.token,
            targetResolution: scene.resolution
          });
          if (!downloaded?.buffer || !downloaded.buffer.length) {
            throw Object.assign(new Error('Received empty video buffer from Flow.'), { code: 'storage_failure' });
          }

          const autoSave = this.store.state.preferences?.autoSave !== false;
          const destBase = autoSave
            ? path.join(this.store.state.outputDir, scene.batchId)
            : this.store.cacheDir;
          ensureDir(destBase);

          const ext = /webm/i.test(downloaded.mimeType || '') ? '.webm' : '.mp4';
          const indexSuffix = scene.outputs > 1 ? `-${savedTokens.size + 1}` : '';
          const fileName = `${String(scene.ordinal).padStart(2, '0')}-${slugify(scene.prompt)}${indexSuffix}${ext}`;
          const filePath = path.join(destBase, fileName);
          fs.writeFileSync(filePath, downloaded.buffer);

          const clip = {
            id: 'clip-' + crypto.randomUUID(),
            sceneId: scene.id,
            attemptId,
            accountId: account.id,
            title: scene.prompt + (scene.outputs > 1 ? ` · ${savedTokens.size + 1}` : ''),
            model: scene.model || 'Flow Video',
            resolution: downloaded.upscaled ? `${scene.resolution} (Upscaled)` : scene.resolution,
            ratio: scene.ratio,
            filePath,
            fileName,
            autoSaved: autoSave,
            savedToOutput: autoSave,
            mimeType: downloaded.mimeType || 'video/mp4',
            bytes: downloaded.buffer.length,
            createdAt: Date.now()
          };
          this.store.addClip(clip);
          scene.clipIds.push(clip.id);
          savedTokens.add(item.token);
          this.store.save();
          this.emit('clip-saved', { sceneId: scene.id, clip });
        } catch (err) {
          const code = err.code || 'storage_failure';
          attempt.state = 'needs-review';
          attempt.errorCode = code;
          attempt.updatedAt = Date.now();
          this.store.updateScene(scene.id, {
            state: 'needs-review',
            errorCode: code,
            detail: err.message || 'Failed saving clip to disk.'
          });
          this.emit('scene-update', { sceneId: scene.id });
          return;
        }
      }

      if (savedTokens.size >= scene.outputs) {
        if (typeof this.adapter.release === 'function') {
          await this.adapter.release(account, attemptId).catch(() => {});
        }
        attempt.state = 'saved';
        attempt.updatedAt = Date.now();
        const autoSave = this.store.state.preferences?.autoSave !== false;
        this.store.updateScene(scene.id, {
          state: 'saved',
          errorCode: '',
          detail: autoSave
            ? `${savedTokens.size} clip(s) auto-saved to output folder`
            : `${savedTokens.size} clip(s) ready in Preview (Manual save)`
        });
        this.emit('scene-update', { sceneId: scene.id });
        return;
      }

      this.store.updateScene(scene.id, {
        state: 'running',
        detail: `Generating in Flow (${savedTokens.size} / ${scene.outputs} saved)…`
      });
      this.emit('scene-update', { sceneId: scene.id });

      await new Promise(r => setTimeout(r, this.pollIntervalMs));
    }

    attempt.state = 'needs-review';
    attempt.errorCode = 'timeout';
    attempt.updatedAt = Date.now();
    this.store.updateScene(scene.id, {
      state: 'needs-review',
      errorCode: 'timeout',
      detail: 'Timed out waiting for Flow video. Check your Flow tab before retrying.'
    });
    this.emit('scene-update', { sceneId: scene.id });
  }
}

module.exports = { BatchRunner };
