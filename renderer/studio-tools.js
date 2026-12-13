export function initStudioTools({ listModels, getModel, setModel, useDraft }) {
  const $ = id => document.getElementById(id);

  function renderModelName() {
    const raw = getModel() || 'Flow Video';
    const parts = raw.trim().split(/\s+/);
    const el = $('modelName');
    el.replaceChildren();
    if (parts.length > 1) {
      const last = parts.pop();
      el.append(document.createTextNode(parts.join(' ') + ' '));
      const span = document.createElement('span');
      span.textContent = last;
      el.append(span);
    } else {
      el.textContent = raw;
    }
  }

  renderModelName();

  let list = ['Omni Flash 1.2', 'Veo 3.1 Lite'];
  let live = false;

  function modelList() {
    const el = $('modelList');
    el.replaceChildren();
    const choices = ['', ...list];
    const search = $('modelSearch').value.toLowerCase();
    for (const option of choices) {
      const name = option || 'Use current Flow model';
      if (!name.toLowerCase().includes(search)) continue;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'modelOption';
      b.textContent = name;
      b.setAttribute('aria-pressed', String(getModel() === option));
      b.onclick = () => {
        setModel(option);
        renderModelName();
        $('modelDesc').textContent = option
          ? 'Selection verified in your connected Flow project before each generation'
          : 'Uses the active model and settings in your connected Flow project';
        $('models').close();
      };
      el.append(b);
    }
    if (!el.children.length) el.textContent = 'No matches.';
  }

  async function refresh() {
    $('refreshModels').disabled = true;
    try {
      const { models } = await listModels();
      if (!Array.isArray(models) || !models.length) {
        throw Error('Open a Flow video project in Chrome, then click Refresh from Flow.');
      }
      list = models;
      live = true;
      $('modelStatus').textContent = 'Synced directly from your open Google Flow project.';
    } catch (e) {
      if (!live) {
        $('modelStatus').textContent =
          'Default Flow models shown (Omni Flash 1.2, Veo 3.1 Lite). Connect Flow to sync live options. ' + e.message;
      } else {
        $('modelStatus').textContent = e.message;
      }
    } finally {
      $('refreshModels').disabled = false;
      modelList();
    }
  }

  $('modelChange').onclick = () => {
    $('modelSearch').value = '';
    modelList();
    $('models').showModal();
    refresh();
  };
  $('refreshModels').onclick = refresh;
  $('modelSearch').oninput = modelList;

  for (const b of document.querySelectorAll('[data-dismiss]')) {
    b.onclick = () => $(b.dataset.dismiss).close();
  }

  // Story Bot
  let task = 'Cinematic prompt';
  let draft = '';
  let draftTask = '';
  let processing = false;

  const chips = () => document.querySelectorAll('[data-task]');
  function choose(t) {
    task = t;
    for (const b of chips()) b.classList.toggle('active', b.dataset.task === t);
  }
  for (const b of chips()) b.onclick = () => choose(b.dataset.task);
  choose(task);

  function openBot() {
    $('bot').showModal();
    if (!$('idea').value) $('idea').value = $('prompt').value;
    $('engine').textContent = 'Local Story Prompt Builder · Instant & Offline';
  }
  $('botNav').onclick = $('askBot').onclick = openBot;

  function localDraft(idea, t) {
    const subject = idea.trim().replace(/[.!?]+$/, '');
    if (t === 'Three-shot story') {
      return [
        subject + '. Establish the central conflict in a wide shot. Move toward the detail that first reveals the problem.',
        subject + '. Continue from the previous frame: the first attempt fails. Cut from the action to a tight reaction shot; keep wardrobe and screen direction consistent.',
        subject + '. Resolve the obstacle with one visible action, then hold the final reaction. Match the previous lighting, costume and camera axis.'
      ].join('\n');
    }
    if (t === 'Opening hook') {
      return subject + '. Open at the instant before the outcome. Show the cause and the reaction together, cut to the unexpected detail, and hold for a beat before revealing what happens next.';
    }
    return subject + '. Begin with an establishing shot, then track the subject through the action at eye level. Keep the subject sharp against a softly lit background. End on the detail that shows what changed. Use location sound and consistent character design.';
  }

  function bubble(text, who) {
    const p = document.createElement('p');
    p.className = 'bubble ' + who;
    p.textContent = text;
    $('chat').append(p);
    p.scrollIntoView({ block: 'nearest' });
  }

  $('sendBot').onclick = () => {
    const idea = $('idea').value.trim();
    const kind = task;
    if (!idea || processing) {
      $('idea').focus();
      return;
    }
    processing = true;
    $('sendBot').disabled = true;
    $('useBot').disabled = true;
    bubble(idea, 'user');
    draft = localDraft(idea, kind);
    draftTask = kind;
    bubble(draft, 'bot');
    $('useBot').disabled = !draft;
    $('sendBot').disabled = false;
    processing = false;
  };

  $('useBot').onclick = () => {
    if (!draft) return;
    if (
      $('prompt').value.trim() &&
      $('prompt').value.trim() !== $('idea').value.trim() &&
      !confirm('Replace the current scene draft?')
    ) {
      return;
    }
    $('bot').close();
    useDraft(draft, draftTask === 'Three-shot story');
  };

  // Lumos Pro Golden Cursor Hover Glow + Concentric Click Ripple Animation
  const glow = $('cursorGlow');
  const motionOK = matchMedia('(prefers-reduced-motion: no-preference)');
  const fine = matchMedia('(hover: hover) and (pointer: fine)');
  let frame = 0;
  let x = 0;
  let y = 0;

  document.addEventListener('pointermove', e => {
    if (!fine.matches || !motionOK.matches || e.pointerType === 'touch') return;
    x = e.clientX;
    y = e.clientY;
    const interactive = Boolean(e.target?.closest?.('button, a, select, .model, .ref-drop'));
    glow.classList.toggle('hovering', interactive);
    if (frame) return;
    frame = requestAnimationFrame(() => {
      glow.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      glow.style.opacity = '1';
      frame = 0;
    });
  });

  document.documentElement.addEventListener('pointerleave', () => {
    glow.style.opacity = '0';
    glow.classList.remove('hovering', 'pressing');
  });

  function spawnClickRipple(cx, cy) {
    if (!motionOK.matches) return;
    const wrap = document.createElement('div');
    wrap.className = 'click-ripple';
    wrap.style.left = `${cx}px`;
    wrap.style.top = `${cy}px`;
    const outer = document.createElement('span');
    outer.className = 'ring';
    const inner = document.createElement('span');
    inner.className = 'ring-inner';
    wrap.append(outer, inner);
    document.body.append(wrap);
    setTimeout(() => wrap.remove(), 680);
  }

  document.addEventListener('pointerdown', e => {
    if (!motionOK.matches) return;
    if (fine.matches && e.pointerType !== 'touch') glow.classList.add('pressing');
    spawnClickRipple(e.clientX, e.clientY);
  });

  document.addEventListener('pointerup', () => {
    glow.classList.remove('pressing');
  });
}
