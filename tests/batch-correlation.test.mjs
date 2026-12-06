import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { StorylabsStore } = require('../src/core/store.js');
const { BatchRunner } = require('../src/core/batch-runner.js');

function tempWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'storylabs-test-'));
  return {
    root,
    dataDir: path.join(root, 'data'),
    outDir: path.join(root, 'outputs')
  };
}

test('out-of-order adapter results strictly bind to their own attemptId and prompt', async () => {
  const { dataDir, outDir } = tempWorkspace();
  const store = new StorylabsStore(dataDir, outDir);
  const account = store.getActiveAccount();

  const submitted = [];
  const fakeVideos = new Map();

  // Fixture adapter that deliberately injects an out-of-order foreign attempt result
  const fixtureAdapter = {
    async submit(_acc, scene, attemptId) {
      submitted.push({ prompt: scene.prompt, attemptId });
      const token = `tok-${attemptId}`;
      fakeVideos.set(token, Buffer.from(`MP4-DATA-FOR:${scene.prompt}`));
      return { ok: true, jobId: attemptId };
    },
    async pollResults(_acc, { attemptId }) {
      return {
        items: [
          // Foreign/stale result from another attempt arrives first (out-of-order!)
          { attemptId: 'att-foreign-unrelated', token: 'tok-wrong' },
          // Matching result for the active attempt
          { attemptId, token: `tok-${attemptId}` }
        ]
      };
    },
    async downloadClip(_acc, { token }) {
      const buf = fakeVideos.get(token);
      if (!buf) throw new Error('Wrong token requested: ' + token);
      return { buffer: buf, mimeType: 'video/mp4' };
    },
    async release() {}
  };

  store.enqueueScenes([
    { prompt: 'Scene 1 red panda on bridge', outputs: 1, model: 'Omni Flash 1.2' },
    { prompt: 'Scene 2 neon city rain', outputs: 1, model: 'Omni Flash 1.2' }
  ]);

  const runner = new BatchRunner({ store, adapter: fixtureAdapter, pollIntervalMs: 10 });
  const res = await runner.runQueued(account);

  assert.equal(res.ok, true);
  assert.equal(submitted.length, 2);
  assert.equal(store.state.scenes.every(s => s.state === 'saved'), true);
  assert.equal(store.state.clips.length, 2);

  for (const clip of store.state.clips) {
    assert.equal(fs.existsSync(clip.filePath), true);
    const content = fs.readFileSync(clip.filePath, 'utf8');
    assert.equal(content, `MP4-DATA-FOR:${clip.title}`);
  }
});

test('reopening store recovers interrupted running scenes as needs-review without duplicate submission', () => {
  const { dataDir, outDir } = tempWorkspace();
  const store1 = new StorylabsStore(dataDir, outDir);
  const [scene] = store1.enqueueScenes([{ prompt: 'Scene mid-crash', outputs: 1 }]);
  store1.updateScene(scene.id, { state: 'running', detail: 'Generating…' });

  // Simulate app restart
  const store2 = new StorylabsStore(dataDir, outDir);
  const recovered = store2.state.scenes.find(s => s.id === scene.id);
  assert.equal(recovered.state, 'needs-review');
  assert.equal(recovered.errorCode, 'interrupted');
});

test('multi-account manager creates isolated Chrome profiles and unique CDP ports', () => {
  const { dataDir, outDir } = tempWorkspace();
  const store = new StorylabsStore(dataDir, outDir);
  const acc1 = store.getActiveAccount();
  const acc2 = store.addAccount('Flow Account 2');

  assert.notEqual(acc1.id, acc2.id);
  assert.notEqual(acc1.port, acc2.port);
  assert.notEqual(acc1.profileDir, acc2.profileDir);
  assert.equal(fs.existsSync(acc2.profileDir), true);
});
