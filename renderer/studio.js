import { initStudioTools } from './studio-tools.js';

const api = window.storylabs;
const $ = id => document.getElementById(id);
const say = s => { $('msg').textContent = s; };

let mode = 'single';
let view = 'studio';
let busy = false;
let online = false;
let canRunBackground = false;
let state = null;
let currentClip = null;
let refFileName = '';
let selectedModel = '';
let updateDownloading = false;

function element(tag, txt, cls) {
  const el = document.createElement(tag);
  if (txt != null) el.textContent = txt;
  if (cls) el.className = cls;
  return el;
}

function button(label, fn, cls) {
  const b = element('button', label, cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
}

function row(title, sub, ...actions) {
  const el = element('article', null, 'row');
  const body = element('div');
  body.append(element('strong', title), element('p', sub));
  el.append(body, ...actions);
  return el;
}

function mediaUrl(filePath) {
  return `storylabs-media://clip?path=${encodeURIComponent(filePath)}`;
}

function getActiveAccount() {
  if (!state?.accounts?.length) return null;
  return state.accounts.find(a => a.id === state.activeAccountId) || state.accounts[0];
}

function renderAccounts() {
  const list = $('accountList');
  list.replaceChildren();
  const active = getActiveAccount();
  if (active) {
    $('activeAccountLabel').textContent = active.name;
  }
  for (const acc of state?.accounts || []) {
    const isActive = acc.id === state.activeAccountId;
    const item = element('div', null, 'acc-item' + (isActive ? ' active' : ''));
    const info = element('div', null, 'acc-info');
    const title = element('strong', acc.name + (isActive ? ' (Active)' : ''));
    const bgTag = acc.lastProjectUrl ? 'Background Ready ✓' : 'Open 1 Flow project once';
    const sub = element(
      'p',
      [acc.email || `Profile :${acc.port}`, acc.lastProject || 'Not paired', bgTag].filter(Boolean).join(' · ')
    );
    info.append(title, sub);

    const actions = element('div', null, 'acc-actions');
    if (!isActive) {
      actions.append(
        button('Use', async () => {
          state = { ...state, ...(await api.setActiveAccount(acc.id)) };
          renderAccounts();
          await checkConnection();
        })
      );
    }
    actions.append(
      button('Login', async () => {
        $('pairmsg').textContent = `Opening real Chrome for ${acc.name}…`;
        try {
          await api.openFlowChrome(acc.id);
          $('pairmsg').textContent = `Chrome opened for ${acc.name}. Sign in, open a Flow video project, then click Check Connection once.`;
        } catch (e) {
          $('pairmsg').textContent = e.message;
        }
      })
    );
    if ((state?.accounts?.length || 0) > 1) {
      actions.append(
        button('×', async () => {
          if (!confirm(`Remove ${acc.name} from Storylabs?`)) return;
          state = { ...state, ...(await api.removeAccount(acc.id)) };
          renderAccounts();
        })
      );
    }
    item.append(info, actions);
    list.append(item);
  }
}

async function checkConnection() {
  const res = await api.checkStatus();
  if (res.snapshot) state = { ...state, ...res.snapshot };
  online = Boolean(res.connected);
  canRunBackground = Boolean(res.canRunBackground);
  document.body.classList.toggle('online', online || canRunBackground);
  const acc = getActiveAccount();
  $('activeAccountLabel').textContent = acc?.name || 'Google Flow';

  if (online) {
    $('state').textContent = `${res.project || 'Flow Connected'}${res.email ? ' · ' + res.email : ''}`;
    $('connectTopLabel').textContent = res.project ? `Flow: ${res.project.slice(0, 22)}` : 'Flow Connected';
    $('pairmsg').textContent = res.hasPromptField
      ? `Connected & saved project URL for background mode (${res.project}). You can close Chrome anytime!`
      : `Connected to ${res.project}. Open a Video Project tab and click Check Connection once to enable background mode.`;
  } else if (canRunBackground) {
    $('state').textContent = `Background Ready · ${acc?.lastProject || 'Saved Flow Project'}${acc?.email ? ' · ' + acc.email : ''}`;
    $('connectTopLabel').textContent = 'Flow Ready (Background)';
    $('pairmsg').textContent = 'Chrome is closed, and Background Mode is ready — clicking Generate will auto-run Flow silently.';
  } else {
    $('state').textContent = res.message || 'Sign in once & open a Flow project.';
    $('connectTopLabel').textContent = res.code === 'session_expired' ? 'Sign In Required' : 'Connect Google Flow';
    $('pairmsg').textContent = res.message || 'Not connected.';
  }
  renderAccounts();
  return online || canRunBackground;
}

// --- In-App Auto-Updater ---
async function runUpdateCheck(silent = false) {
  if (!silent) {
    $('latestVerText').textContent = 'Checking…';
    $('updateStatus').textContent = 'Checking GitHub Releases for new version…';
    $('installUpdateBtn').hidden = true;
    $('updateNotes').hidden = true;
    $('checkUpdateBtn').disabled = true;
  }
  try {
    const res = await api.checkForUpdates();
    if (!res.ok) {
      if (!silent) {
        $('latestVerText').textContent = 'Unavailable';
        $('updateStatus').textContent = res.message || 'Could not check for updates.';
      }
      return;
    }
    $('currentVerText').textContent = `v${res.currentVersion}`;
    $('latestVerText').textContent = `v${res.latestVersion}`;
    $('updateDot').hidden = !res.updateAvailable;
    $('updateBadge').hidden = !res.updateAvailable;

    if (res.updateAvailable) {
      $('updateStatus').textContent = res.message || `Storylabs v${res.latestVersion} is ready to install!`;
      $('installUpdateBtn').hidden = false;
      $('installUpdateBtn').disabled = false;
      $('installUpdateBtn').textContent = `Download & Install v${res.latestVersion}`;
      if (res.notes) {
        $('updateNotes').textContent = res.notes;
        $('updateNotes').hidden = false;
      }
      if (silent) {
        say(`Update available: Storylabs v${res.latestVersion} — click "Check for Updates" in the sidebar.`);
      }
    } else if (!silent) {
      $('updateStatus').textContent = res.message || `You are up to date (v${res.currentVersion}).`;
      $('installUpdateBtn').hidden = true;
    }
  } catch (err) {
    if (!silent) {
      $('latestVerText').textContent = 'Error';
      $('updateStatus').textContent = err.message || 'Update check failed.';
    }
  } finally {
    if (!silent) $('checkUpdateBtn').disabled = false;
  }
}

$('updateNav').onclick = () => {
  $('updateDialog').showModal();
  if (!updateDownloading) runUpdateCheck(false);
};
$('checkUpdateBtn').onclick = () => {
  if (!updateDownloading) runUpdateCheck(false);
};
$('closeUpdateBtn').onclick = () => $('updateDialog').close();
$('installUpdateBtn').onclick = async () => {
  if (updateDownloading) return;
  updateDownloading = true;
  $('installUpdateBtn').disabled = true;
  $('checkUpdateBtn').disabled = true;
  $('updateProgressWrap').hidden = false;
  $('updateProgressBar').style.width = '2%';
  $('updateProgressPct').textContent = '0%';
  $('updateProgressLabel').textContent = 'Starting download…';
  $('updateStatus').textContent = 'Downloading update installer from GitHub…';

  try {
    const r = await api.downloadAndInstallUpdate();
    if (!r.ok) {
      $('updateStatus').textContent = r.message || 'Update failed to download.';
      updateDownloading = false;
      $('installUpdateBtn').disabled = false;
      $('checkUpdateBtn').disabled = false;
    }
  } catch (err) {
    $('updateStatus').textContent = err.message || 'Update failed.';
    updateDownloading = false;
    $('installUpdateBtn').disabled = false;
    $('checkUpdateBtn').disabled = false;
  }
};

function show(v) {
  view = v;
  document.querySelectorAll('.nav[data-view]').forEach(b => b.classList.toggle('selected', b.dataset.view === v));
  $('previewTab').classList.toggle('active', v === 'studio');
  $('historyTab').classList.toggle('active', v === 'history');
  $('queueTab').classList.toggle('active', v === 'queue');
  render();
}

function play(id) {
  currentClip = (state?.clips || []).find(c => c.id === id) || null;
  show('studio');
}

function render() {
  const clips = state?.clips || [];
  const scenes = state?.scenes || [];
  const activeCount = scenes.filter(s => ['queued', 'submitting', 'running', 'saving'].includes(s.state)).length;

  $('hc').textContent = clips.length;
  $('historyTab').textContent = `History (${clips.length})`;
  $('qc').textContent = activeCount;
  $('queueTab').textContent = `Queue (${scenes.length})`;
  $('run').disabled = busy;
  $('stop').hidden = !busy;

  if (state?.outputDir) {
    const modeTxt = state.preferences?.autoSave !== false ? 'Auto-save ON' : 'Manual Save mode';
    $('outputPathInfo').innerHTML = `<strong>Output folder (${modeTxt}):</strong> ${state.outputDir.replace(/</g, '&lt;')}`;
  }

  $('items').replaceChildren();
  $('screen').replaceChildren();
  $('screen').classList.remove('has-content');

  if (view === 'studio' && currentClip) {
    $('screen').classList.add('has-content');
    const video = element('video');
    video.src = mediaUrl(currentClip.filePath);
    video.controls = true;
    video.playsInline = true;

    const head = element('div', null, 'clip-head');
    head.append(element('h3', currentClip.title));

    const pills = element('div', null, 'clip-pills');
    if (currentClip.model) pills.append(element('span', currentClip.model, 'clip-pill'));
    if (currentClip.resolution) pills.append(element('span', currentClip.resolution, 'clip-pill'));
    if (currentClip.ratio) pills.append(element('span', currentClip.ratio, 'clip-pill'));
    pills.append(element('span', currentClip.savedToOutput ? 'Saved on PC ✓' : 'Preview Only (Unsaved)', 'clip-pill'));
    pills.append(element('span', new Date(currentClip.createdAt).toLocaleString(), 'clip-pill'));

    const actions = element('div', null, 'clip-actions');
    actions.append(
      button(
        '💾 Save As…',
        async () => {
          const r = await api.saveClipAs(currentClip.id);
          if (!r.canceled && r.snapshot) {
            state = { ...state, ...r.snapshot };
            currentClip = state.clips.find(c => c.id === currentClip.id) || currentClip;
            say(`Saved clip to ${r.filePath}`);
            render();
          }
        },
        'accent'
      )
    );
    if (!currentClip.savedToOutput) {
      actions.append(
        button('📁 Save to Output Folder', async () => {
          const r = await api.saveClipToOutput(currentClip.id);
          if (r.ok && r.snapshot) {
            state = { ...state, ...r.snapshot };
            currentClip = state.clips.find(c => c.id === currentClip.id) || currentClip;
            say(`Saved clip to ${r.filePath}`);
            render();
          }
        })
      );
    } else {
      actions.append(button('Show in Folder', () => api.revealFile(currentClip.filePath)));
    }
    actions.append(
      button('Remove', async () => {
        if (!confirm('Remove this clip from Storylabs History?')) return;
        state = { ...state, ...(await api.removeClip(currentClip.id)) };
        currentClip = state.clips[0] || null;
        render();
      })
    );

    $('screen').append(video, head, pills, actions);
  } else if (view === 'history' && clips.length) {
    $('screen').classList.add('has-content');
    $('screen').append(
      element('h2', 'Clip History'),
      element('p', 'Play, Save As, or reveal any clip directly on your PC.')
    );
    for (const c of clips) {
      const meta = [
        c.model,
        c.resolution,
        c.ratio,
        c.savedToOutput ? 'Saved ✓' : 'Preview only',
        new Date(c.createdAt).toLocaleString()
      ]
        .filter(Boolean)
        .join(' · ');
      $('items').append(
        row(
          c.title,
          meta,
          button('Play', () => play(c.id)),
          button('Save As', async () => {
            const r = await api.saveClipAs(c.id);
            if (!r.canceled && r.snapshot) {
              state = { ...state, ...r.snapshot };
              say(`Saved clip to ${r.filePath}`);
              render();
            }
          }),
          button('Folder', () => api.revealFile(c.filePath))
        )
      );
    }
  } else if (view === 'queue' && scenes.length) {
    $('screen').classList.add('has-content');
    $('screen').append(
      element('h2', 'Live Queue'),
      element('p', 'Strict attempt-bound queue: generates in Flow, upscales if selected, and saves cleanly.')
    );
    for (const s of scenes) {
      const actions = [];
      if ((s.state === 'needs-review' || s.state === 'failed') && !busy) {
        actions.push(
          button('Retry', async () => {
            if (s.state === 'needs-review' && !confirm('Check this scene in Google Flow first. Retrying may consume credits. Continue?')) {
              return;
            }
            const r = await api.retryScene(s.id);
            if (r.snapshot) state = { ...state, ...r.snapshot };
            render();
          })
        );
      }
      if (!busy && !['submitting', 'running', 'saving'].includes(s.state)) {
        actions.push(
          button('Remove', async () => {
            state = { ...state, ...(await api.removeScene(s.id)) };
            render();
          })
        );
      }
      const sub = [s.state.toUpperCase(), s.model || 'Flow default', s.resolution, s.ratio, s.detail].filter(Boolean).join(' · ');
      $('items').append(row(`#${s.ordinal} ${s.prompt}`, sub, ...actions));
    }
    if (!busy && scenes.some(s => s.state === 'queued')) {
      const footer = element('div', null, 'row-footer');
      footer.append(
        button(
          'Run queued scenes',
          async () => {
            say('Connecting to Google Flow (background mode if Chrome is closed)…');
            const r = await api.runQueued();
            if (!r.ok) {
              say(r.message || 'Connect Google Flow first.');
              $('setup').showModal();
            }
          },
          'accent'
        )
      );
      $('items').append(footer);
    }
  } else {
    const empty = element('div', null, 'empty');
    const mark = element('div', view === 'queue' ? '⚡' : view === 'history' ? '◷' : '▷', 'playmark');
    empty.append(
      mark,
      element('h2', view === 'queue' ? 'Queue is empty' : view === 'history' ? 'No saved clips yet' : 'Video Preview'),
      element(
        'p',
        view === 'queue'
          ? 'Paste 1 or 10 prompts on the left and click Generate to watch your batch run.'
          : view === 'history'
          ? 'Generated and imported videos appear here for instant local playback and manual saving.'
          : 'Sign in once in Flow Accounts, then generate anytime — even with Chrome closed. Finished 1080p clips play right here.'
      )
    );
    $('screen').append(empty);
  }
}

$('sidebarToggle').onclick = () => {
  const collapsed = document.body.classList.toggle('collapsed');
  localStorage.setItem('storylabs-sidebar', collapsed ? '1' : '0');
};
if (localStorage.getItem('storylabs-sidebar') === '1') {
  document.body.classList.add('collapsed');
}

function changeMode(v) {
  mode = v;
  const labels = {
    single: ['Text to Video', 'TEXT TO VIDEO', '✧  Generate Video', 'Describe the scene, lighting, camera movement and action…'],
    reference: ['Reference to Video', 'REFERENCE TO VIDEO', '✧  Generate from Reference', 'Describe how the character or reference image should move in this scene…'],
    batch: ['Batch Prompts', 'BATCH PROMPTS', '✧  Generate Batch', 'Enter one scene prompt per line (e.g. 10 scenes for a full story)…']
  };
  const [badge, sub, cta, ph] = labels[v] || labels.single;
  $('single').classList.toggle('active', v === 'single');
  $('reference').classList.toggle('active', v === 'reference');
  $('batch').classList.toggle('active', v === 'batch');
  $('refPanel').hidden = v !== 'reference';
  $('modeBadge').textContent = badge;
  $('modeSubLabel').textContent = sub;
  $('run').textContent = cta;
  $('prompt').placeholder = ph;
  updateCount();
}

function updateCount() {
  const val = $('prompt').value;
  if (mode === 'batch') {
    const lines = val.split(/\r?\n/).map(s => s.trim()).filter(Boolean).length;
    $('count').textContent = `${lines} scene${lines === 1 ? '' : 's'} · ${val.length} chars`;
  } else {
    $('count').textContent = `${val.length} characters`;
  }
}

$('single').onclick = () => changeMode('single');
$('reference').onclick = () => changeMode('reference');
$('batch').onclick = () => changeMode('batch');

$('refPick').onclick = () => $('refInput').click();
$('refInput').onchange = () => {
  const f = $('refInput').files[0];
  if (!f) return;
  refFileName = f.name;
  const reader = new FileReader();
  reader.onload = () => {
    $('refImg').src = String(reader.result || '');
    $('refName').textContent = f.name;
    $('refEmpty').hidden = true;
    $('refPreview').hidden = false;
  };
  reader.readAsDataURL(f);
  $('refInput').value = '';
};
$('refClear').onclick = () => {
  refFileName = '';
  $('refImg').removeAttribute('src');
  $('refPreview').hidden = true;
  $('refEmpty').hidden = false;
};

$('prompt').value = localStorage.getItem('storylabs-draft') || '';
$('prompt').oninput = () => {
  localStorage.setItem('storylabs-draft', $('prompt').value);
  updateCount();
};
updateCount();

$('example').onclick = () => {
  if ($('prompt').value && !confirm('Replace the current draft with an example?')) return;
  $('prompt').value =
    'A tiny red panda crosses a rain-soaked wooden bridge at dusk. The camera follows at paw level as lantern light ripples across the river.';
  $('prompt').oninput();
};

$('load').onclick = () => $('txt').click();
$('txt').onchange = async () => {
  const f = $('txt').files[0];
  if (f) {
    changeMode('batch');
    $('prompt').value = await f.text();
    $('prompt').oninput();
  }
  $('txt').value = '';
};

$('run').onclick = async () => {
  const lines =
    mode === 'batch'
      ? $('prompt').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      : [$('prompt').value.trim()].filter(Boolean);
  if (!lines.length) {
    say('Enter at least one scene prompt first.');
    $('prompt').focus();
    return;
  }
  const ready = await checkConnection();
  if (!ready) {
    $('setup').showModal();
    return;
  }
  if (!confirm(`Submit ${lines.length} scene(s) to Google Flow (${$('resolution').value})? Generation uses your Flow credits.`)) {
    return;
  }
  say('Starting Google Flow generation…');
  const items = lines.map(prompt => ({
    prompt,
    mode,
    outputs: Number($('outputs').value),
    resolution: $('resolution').value,
    ratio: $('ratio').value,
    model: selectedModel,
    referencePath: mode === 'reference' ? refFileName : ''
  }));
  const res = await api.enqueueAndRun(items);
  if (!res.ok) {
    say(res.message || 'Could not start batch.');
    $('setup').showModal();
    return;
  }
  if (res.snapshot) state = { ...state, ...res.snapshot };
  show('queue');
};

$('stop').onclick = async () => {
  await api.pauseBatch();
  say('Batch will pause after the current scene completes.');
};

$('connectTop').onclick = $('pair').onclick = () => {
  renderAccounts();
  $('setup').showModal();
  checkConnection();
};
$('close').onclick = () => $('setup').close();
$('check').onclick = async () => {
  if (await checkConnection()) {
    say('Google Flow is ready.');
  }
};
$('openChromeBtn').onclick = async () => {
  const acc = getActiveAccount();
  $('pairmsg').textContent = `Opening real Chrome for ${acc?.name || 'Flow'}…`;
  try {
    await api.openFlowChrome(acc?.id);
    $('pairmsg').textContent = 'Chrome opened. Sign in to Google Flow, open a video project, then click Check Connection once.';
  } catch (e) {
    $('pairmsg').textContent = e.message;
  }
};
$('addAccountBtn').onclick = async () => {
  const name = $('newAccountName').value.trim();
  state = { ...state, ...(await api.addAccount(name)) };
  $('newAccountName').value = '';
  renderAccounts();
};

$('autoSaveToggle').onchange = async () => {
  state = { ...state, ...(await api.updatePrefs({ autoSave: $('autoSaveToggle').checked })) };
  render();
};

$('headlessToggle').onchange = async () => {
  state = { ...state, ...(await api.updatePrefs({ headlessMode: $('headlessToggle').checked })) };
  await checkConnection();
};

$('pickFolderBtn').onclick = async () => {
  const r = await api.pickOutputDir();
  if (!r.canceled) {
    state.outputDir = r.outputDir;
    render();
    say(`Output folder updated: ${r.outputDir}`);
  }
};
$('openOutNav').onclick = () => api.openOutputDir();
$('import').onclick = async () => {
  const r = await api.importClips();
  if (!r.canceled && r.snapshot) {
    state = { ...state, ...r.snapshot };
    currentClip = state.clips[0] || null;
    show('studio');
  }
};

for (const b of document.querySelectorAll('.nav[data-view]')) {
  b.onclick = () => show(b.dataset.view);
}
$('historyTab').onclick = () => show('history');
$('previewTab').onclick = () => show('studio');
$('queueTab').onclick = () => show('queue');

api.onUpdate(payload => {
  if (payload.event === 'update-progress') {
    const pct = Math.max(0, Math.min(100, Number(payload.percent) || 0));
    $('updateProgressWrap').hidden = false;
    $('updateProgressBar').style.width = `${pct}%`;
    $('updateProgressPct').textContent = `${pct}%`;
    $('updateProgressLabel').textContent = payload.status === 'installing' ? 'Launching installer…' : 'Downloading update…';
    if (payload.message) $('updateStatus').textContent = payload.message;
    return;
  }
  if (typeof payload.running === 'boolean') busy = payload.running;
  if (payload.snapshot) state = { ...state, ...payload.snapshot };
  if (payload.event === 'clip-saved' && payload.clip) {
    currentClip = payload.clip;
    say(`Clip ready: ${payload.clip.title}`);
    show('studio');
    return;
  } else if (payload.event === 'batch-end') {
    say(payload.paused ? 'Batch paused. Remaining scenes are in Live Queue.' : 'Batch finished.');
  } else if (payload.event === 'error' && payload.message) {
    say(payload.message);
  }
  render();
});

state = await api.getState();
busy = Boolean(state.running);
selectedModel = state.preferences?.model || '';
if (state.preferences?.outputs) $('outputs').value = String(state.preferences.outputs);
if (state.preferences?.resolution) $('resolution').value = state.preferences.resolution;
if (state.preferences?.ratio) $('ratio').value = state.preferences.ratio;
$('autoSaveToggle').checked = state.preferences?.autoSave !== false;
$('headlessToggle').checked = state.preferences?.headlessMode !== false;

const verInfo = await api.getVersion();
if (verInfo?.version) {
  $('appVersionLabel').textContent = `Desktop v${verInfo.version}`;
  $('currentVerText').textContent = `v${verInfo.version}`;
}

for (const key of ['outputs', 'resolution', 'ratio']) {
  $(key).onchange = async () => {
    state = { ...state, ...(await api.updatePrefs({ [key]: key === 'outputs' ? Number($(key).value) : $(key).value })) };
  };
}

initStudioTools({
  listModels: () => api.listModels(),
  getModel: () => selectedModel,
  setModel: m => {
    selectedModel = m;
    api.updatePrefs({ model: m });
  },
  useDraft: (text, batch) => {
    changeMode(batch ? 'batch' : 'single');
    $('prompt').value = text;
    $('prompt').oninput();
    show('studio');
    $('prompt').focus();
  }
});

currentClip = state.clips?.[0] || null;
renderAccounts();
render();
checkConnection();
setTimeout(() => runUpdateCheck(true), 4000);
