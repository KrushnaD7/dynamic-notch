// Dynamic Island renderer: picks a mode (compact / toast / expanded), renders it and
// morphs the pill to the right size.
(() => {
  const { ICONS } = window;
  const $ = (id) => document.getElementById(id);
  const island = $('island');

  const state = {
    sessions: [],
    media: null,
    art: { key: null, dataUrl: null },
    settings: { sounds: true },
    toasts: [],
    toast: null,
    toastTimer: null,
    hovering: false,
    expanded: false,
    seenAt: Date.now(),   // done sessions finished after this are "unseen" (badge on the pill)
  };

  // ---------------------------------------------------------------- helpers

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function clock(sec) {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function ago(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    return `${Math.floor(s / 3600)}h ago`;
  }
  function mediaPosition(m) {
    if (!m) return 0;
    const p = m.position + (m.playing ? (Date.now() - m.receivedAt) / 1000 : 0);
    return m.duration ? Math.min(p, m.duration) : p;
  }

  const byState = (st) => state.sessions.filter((s) => s.state === st);
  const unseenDone = () => state.sessions.filter((s) => s.state === 'done' && s.finishedAt > state.seenAt);

  function sparkWithBadge(sparkCls, badge) {
    let b = '';
    if (badge === 'done') b = `<span class="badge done">${ICONS.check}</span>`;
    else if (badge === 'attention') b = `<span class="badge attention">${ICONS.bang}</span>`;
    else if (typeof badge === 'number') b = `<span class="badge num">${badge}</span>`;
    return `<span class="spark-wrap">${ICONS.spark(sparkCls)}${b}</span>`;
  }
  const eq = (playing) => `<span class="eq ${playing ? '' : 'paused'}"><i></i><i></i><i></i><i></i></span>`;
  const artStyle = () => (state.art.dataUrl && state.media && state.art.key === state.media.artKey
    ? `style="background-image:url('${state.art.dataUrl}')"` : '');

  // ---------------------------------------------------------------- compact

  function renderCompact() {
    const attention = byState('attention');
    const working = byState('working');
    const done = unseenDone();
    // Paused music is quiet: it stays in the hover panel but not on the pill.
    const m = state.media && state.media.playing ? state.media : null;
    let left = '', text = '', textCls = '', right = '';

    if (attention.length) left = sparkWithBadge('attention', 'attention');
    else if (working.length) left = sparkWithBadge('working', working.length > 1 ? working.length : null);
    else if (done.length) left = sparkWithBadge('', 'done');
    else if (m) left = `<span class="mini-art" ${artStyle()}>${state.art.dataUrl ? '' : ICONS.note}</span>`;

    if (attention.length) {
      text = attention.length > 1 ? `${attention.length} sessions need you` : `${attention[0].project} needs you`;
      textCls = 'claude';
    } else if (working.length && !m) {
      text = working.length > 1 ? `${working.length} Claude sessions working` : working[0].detail;
      textCls = 'muted';
    } else if (done.length && !working.length && !m) {
      text = done.length > 1 ? `${done.length} sessions done` : `${done[0].project} is done`;
      textCls = 'muted';
    }

    if (m) right = eq(m.playing);
    else if (working.length && !attention.length) right = `<span class="timer" data-since="${working[0].turnStartedAt || Date.now()}"></span>`;

    $('c-left').innerHTML = left;
    $('c-right').innerHTML = right;
    const ct = $('c-text');
    ct.textContent = text;
    ct.className = `c-text ${textCls}`;

    island.classList.toggle('attention', attention.length > 0);
    const empty = !left && !right && !text;
    island.dataset.empty = String(empty);

    if (text) return { w: attention.length ? 330 : 310, h: 36 };
    if (left && right) return { w: 210, h: 36 };
    if (left || right) return { w: 160, h: 34 };
    return { w: 76, h: 20 };   // quiet: nothing playing, no Claude activity
  }

  // ---------------------------------------------------------------- toast

  function renderToast(t) {
    const el = $('toast');
    el.className = `layer toast ${t.kind}`;
    const badge = t.kind === 'done' ? 'done' : 'attention';
    el.innerHTML = `
      <div class="t-icon">${sparkWithBadge(t.kind === 'attention' ? 'attention' : '', badge)}</div>
      <div class="t-body">
        <div class="t-title r-name"><span class="n">${esc(t.title)}</span>${t.account && t.account !== 'main' ? `<span class="chip">${esc(t.account)}</span>` : ''}</div>
        <div class="t-sub">${esc(t.subtitle)}</div>
        ${t.text ? `<div class="t-text">${esc(t.text)}</div>` : ''}
      </div>
      <div class="t-action">${t.kind === 'attention' ? 'Go' : 'Open'}</div>`;
    return { w: 420, h: t.text ? 96 : 76 };
  }

  // ---------------------------------------------------------------- expanded

  function renderExpanded() {
    const m = state.media;
    const sessions = state.sessions;
    let html = '';

    if (m) {
      const pos = mediaPosition(m);
      const pct = m.duration ? (pos / m.duration) * 100 : 0;
      html += `
        <div class="music ${m.playing ? '' : 'paused'}">
          <div class="music-top">
            <div class="art" ${artStyle()}>${state.art.dataUrl ? '' : ICONS.note}</div>
            <div class="meta">
              <div class="m-title">${esc(m.title || 'Unknown title')}</div>
              <div class="m-artist">${esc(m.artist || '—')}</div>
              <div class="m-app">${eq(m.playing)}${esc(m.app)}</div>
            </div>
            <div class="controls">
              <button class="btn" data-media="prev" ${m.canPrev ? '' : 'disabled'} title="Previous">${ICONS.prev}</button>
              <button class="btn big" data-media="play_pause" title="${m.playing ? 'Pause' : 'Play'}">${m.playing ? ICONS.pause : ICONS.play}</button>
              <button class="btn" data-media="next" ${m.canNext ? '' : 'disabled'} title="Next">${ICONS.next}</button>
            </div>
          </div>
          ${m.duration ? `
          <div class="progress">
            <span data-pos>${clock(pos)}</span>
            <div class="bar" data-seek><i style="width:${pct}%"></i></div>
            <span>${clock(m.duration)}</span>
          </div>` : ''}
        </div>`;
    }

    if (sessions.length) {
      if (m) html += '<div class="divider"></div>';
      const claudeCount = sessions.filter((s) => s.kind === 'claude').length;
      html += `<div class="section-title"><span>${claudeCount ? 'Claude Code' : 'Activity'}</span><span>${sessions.length}</span></div>`;
      html += `<div class="sessions">${sessions.map(renderRow).join('')}</div>`;
    }

    if (!m && !sessions.length) {
      html = `<div class="empty"><b>Nothing playing</b><br>Play music anywhere, or start <b>claude</b> in a terminal —<br>it will show up here.</div>`;
    }

    html += '<div class="hint">Drag to move · hold <kbd>Ctrl</kbd> to click through</div>';
    const el = $('expanded');
    el.innerHTML = html;
    return { w: 420, h: Math.min(el.offsetHeight, 440) };
  }

  function renderRow(s) {
    const isActivity = s.kind === 'activity';
    const badge = s.state === 'done' ? 'done' : s.state === 'attention' ? 'attention' : null;
    const icon = isActivity
      ? `<span class="spark-wrap"><span class="act-icon">${ICONS.bolt}</span>${badge ? `<span class="badge ${badge}">${badge === 'done' ? ICONS.check : ICONS.bang}</span>` : ''}</span>`
      : sparkWithBadge(s.state === 'working' ? 'working' : s.state === 'attention' ? 'attention' : '', badge);

    let detail = s.detail;
    if (s.state === 'done') detail = s.lastMessage || 'Finished';
    if (s.state === 'working' && s.prompt && s.detail === 'Thinking…') detail = `Thinking · “${s.prompt}”`;

    let side = '';
    if (s.state === 'working') side = `<span class="timer" data-since="${s.turnStartedAt || s.updatedAt}"></span>`;
    else if (s.state === 'attention') side = '<span class="pill attention">Needs you</span>';
    else if (s.state === 'done') side = `<span data-ago="${s.finishedAt}">${ago(s.finishedAt)}</span>`;
    const canDismiss = s.state === 'done' || s.state === 'waiting' || isActivity;

    return `
      <div class="row ${s.state}" data-session="${esc(s.id)}" title="${s.pid ? 'Click to jump to this terminal' : ''}">
        ${icon}
        <div class="r-body">
          <div class="r-name"><span class="n">${esc(s.project)}</span>${s.account && s.account !== 'main' ? `<span class="chip">${esc(s.account)}</span>` : ''}</div>
          <div class="r-detail">${esc(detail)}</div>
          ${typeof s.progress === 'number' && s.state === 'working' ? `<div class="r-progress"><i style="width:${s.progress * 100}%"></i></div>` : ''}
        </div>
        <div class="r-side">${side}${canDismiss ? `<button class="x" data-dismiss="${esc(s.id)}" title="Dismiss">${ICONS.close}</button>` : ''}</div>
      </div>`;
  }

  // ---------------------------------------------------------------- mode + morph

  function render() {
    let size, mode;
    if (state.toast) { mode = 'toast'; size = renderToast(state.toast); }
    else if (state.expanded) { mode = 'expanded'; size = renderExpanded(); }
    else { mode = 'compact'; }
    // The compact pill always renders so its contents are ready when we morph back.
    const compactSize = renderCompact();
    if (mode === 'compact') size = compactSize;

    island.classList.remove('mode-compact', 'mode-toast', 'mode-expanded');
    island.classList.add(`mode-${mode}`);
    island.style.width = `${size.w}px`;
    island.style.height = `${size.h}px`;
    island.style.borderRadius = mode === 'compact' ? `${size.h / 2}px` : mode === 'toast' ? '30px' : '28px';
    tick();
  }

  // Once a second: timers, "x ago", progress bar — without rebuilding the DOM.
  function tick() {
    document.querySelectorAll('[data-since]').forEach((el) => {
      el.textContent = clock((Date.now() - Number(el.dataset.since)) / 1000);
    });
    document.querySelectorAll('[data-ago]').forEach((el) => { el.textContent = ago(Number(el.dataset.ago)); });
    const m = state.media;
    if (m && state.expanded) {
      const pos = mediaPosition(m);
      const p = document.querySelector('[data-pos]');
      if (p) p.textContent = clock(pos);
      const bar = document.querySelector('[data-seek] > i');
      if (bar && m.duration) bar.style.width = `${(pos / m.duration) * 100}%`;
    }
  }
  setInterval(tick, 1000);

  // ---------------------------------------------------------------- toasts

  function showNextToast() {
    clearTimeout(state.toastTimer);
    state.toast = null;
    while (state.toasts.length) {
      const t = state.toasts.shift();
      // An attention alert that was already answered is old news.
      if (t.kind === 'attention') {
        const s = state.sessions.find((x) => x.id === t.sessionId);
        if (!s || s.state !== 'attention') continue;
      }
      state.toast = t;
      chime(t.kind);
      if (t.kind === 'done') state.seenAt = Math.max(state.seenAt, t.at);
      break;
    }
    render();
    if (state.toast) armToastTimer();
  }

  function armToastTimer() {
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { if (!state.hovering) showNextToast(); }, state.toast.kind === 'attention' ? 7000 : 6000);
  }

  window.island.on('toast', (t) => {
    state.toasts.push(t);
    if (!state.toast) showNextToast();
  });

  // ---------------------------------------------------------------- sounds

  let audio = null;
  function chime(kind) {
    if (!state.settings.sounds) return;
    try {
      audio = audio || new AudioContext();
      const notes = kind === 'done' ? [659.25, 987.77] : [880, 880];
      notes.forEach((freq, i) => {
        const t0 = audio.currentTime + i * 0.13;
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
        osc.connect(gain).connect(audio.destination);
        osc.start(t0);
        osc.stop(t0 + 0.5);
      });
    } catch {}
  }

  // ---------------------------------------------------------------- album-art accent colour

  function updateAccent(dataUrl) {
    if (!dataUrl) { document.documentElement.style.setProperty('--accent', '#f5f5f7'); return; }
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = 12;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 12, 12);
      const px = ctx.getImageData(0, 0, 12, 12).data;
      let best = null, bestScore = -1;
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const score = (max - min) * (max / 255); // vivid and not too dark
        if (score > bestScore) { bestScore = score; best = [r, g, b]; }
      }
      if (!best || bestScore < 30) { document.documentElement.style.setProperty('--accent', '#f5f5f7'); return; }
      // Lift dark colours so they read on black.
      const lift = Math.max(0, 170 - Math.max(...best));
      const [r, g, b] = best.map((v) => Math.min(255, v + lift));
      document.documentElement.style.setProperty('--accent', `rgb(${r}, ${g}, ${b})`);
    };
    img.src = dataUrl;
  }

  // ---------------------------------------------------------------- data from main

  window.island.on('sessions', (list) => { state.sessions = list || []; render(); });
  window.island.on('media', (m) => { state.media = m; render(); });
  window.island.on('art', (a) => { state.art = a; updateAccent(a.dataUrl); render(); });
  window.island.on('settings', (s) => { state.settings = s || state.settings; });

  // ---------------------------------------------------------------- interaction

  // Hover opens the panel after a short pause, so sweeping the mouse past doesn't pop it open.
  const HOVER_OPEN_MS = 380;
  let hoverTimer = null;
  const drag = { active: false, moved: false, sx: 0, sy: 0, justDragged: false };

  function onEnter() {
    if (state.hovering) return;
    state.hovering = true;
    window.island.setInteractive(true);
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (state.hovering && !state.toast && !state.expanded && !drag.moved && !ghost) {
        state.expanded = true;
        state.seenAt = Date.now();
        render();
      }
    }, HOVER_OPEN_MS);
  }
  function onLeave() {
    if (!state.hovering || drag.active) return;
    state.hovering = false;
    window.island.setInteractive(false);
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (state.hovering) return;
      if (state.expanded) { state.expanded = false; render(); }
      if (state.toast) armToastTimer();
    }, 320);
  }
  island.addEventListener('mouseenter', () => { if (ctrlDown) setGhost(true); else onEnter(); });
  island.addEventListener('mouseleave', onLeave);

  // Hold Ctrl over the island: it fades out and clicks go through to whatever is behind it.
  // Ctrl state comes from the helper (we are never the focused window); the mouse position from
  // the moves Electron forwards while the window ignores the mouse.
  let ghost = false;
  let ctrlDown = false;
  const mouse = { x: -1, y: -1 };
  function overIsland(p = mouse) {
    const r = island.getBoundingClientRect();
    return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
  }
  function setGhost(on) {
    if (ghost === on) return;
    ghost = on;
    island.classList.toggle('ghost', on);
    if (on) {
      state.hovering = false;
      clearTimeout(hoverTimer);
      window.island.setInteractive(false);
      if (state.expanded) { state.expanded = false; render(); }
    }
  }
  function syncGhost() {
    if (drag.active) return;
    const over = overIsland();
    if (ctrlDown && over) setGhost(true);
    else if (ghost) {
      setGhost(false);
      if (over) onEnter();
    }
  }
  document.addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; syncGhost(); });
  document.addEventListener('mouseleave', () => { mouse.x = mouse.y = -1; syncGhost(); });
  window.island.on('ctrl', (down) => { ctrlDown = down; syncGhost(); });

  // Drag the pill to move it. A press that moves less than a few pixels is still a click.
  island.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, [data-seek]')) return;
    drag.active = true; drag.moved = false;
    drag.sx = e.screenX; drag.sy = e.screenY;
    drag.pointerId = e.pointerId;
    island.setPointerCapture(e.pointerId);
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag.active) return;
    const dx = e.screenX - drag.sx, dy = e.screenY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) < 5) return;
    if (!drag.moved) {
      drag.moved = true;
      clearTimeout(hoverTimer);
      island.classList.add('dragging');
      window.island.dragStart();
      if (state.expanded) { state.expanded = false; render(); }
    }
    window.island.dragMove(dx, dy, island.offsetWidth, island.offsetHeight);
  });
  // Main process says the pill bumped a screen edge and is flying home: let go of the drag.
  window.island.on('drag-cancel', () => {
    if (!drag.active) return;
    drag.active = false;
    drag.moved = false;
    drag.justDragged = true;
    setTimeout(() => { drag.justDragged = false; }, 300);
    island.classList.remove('dragging');
    if (island.hasPointerCapture(drag.pointerId)) island.releasePointerCapture(drag.pointerId);
    onLeave();
  });
  function endDrag(e) {
    if (!drag.active) return;
    drag.active = false;
    if (island.hasPointerCapture(e.pointerId)) island.releasePointerCapture(e.pointerId);
    if (drag.moved) {
      drag.moved = false;
      drag.justDragged = true;       // swallow the click that follows the drop
      setTimeout(() => { drag.justDragged = false; }, 50);
      island.classList.remove('dragging');
      window.island.dragEnd();
      // If the mouse ended up off the pill, stop catching clicks (mouseleave fired mid-drag and was ignored).
      setTimeout(() => { if (!overIsland()) onLeave(); }, 260);
    }
  }
  // Listen on the whole window: the pill is small and the mouse can outrun it.
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);

  island.addEventListener('click', (e) => {
    if (drag.justDragged) return;
    const mediaBtn = e.target.closest('[data-media]');
    if (mediaBtn) {
      window.island.media(mediaBtn.dataset.media);
      if (mediaBtn.dataset.media === 'play_pause' && state.media) {
        // Optimistic flip so the button responds instantly.
        state.media = { ...state.media, position: mediaPosition(state.media), receivedAt: Date.now(), playing: !state.media.playing };
        render();
      }
      return;
    }
    const seek = e.target.closest('[data-seek]');
    if (seek && state.media && state.media.duration) {
      const r = seek.getBoundingClientRect();
      const seconds = ((e.clientX - r.left) / r.width) * state.media.duration;
      window.island.media({ cmd: 'seek', seconds });
      state.media = { ...state.media, position: seconds, receivedAt: Date.now() };
      tick();
      return;
    }
    const dismiss = e.target.closest('[data-dismiss]');
    if (dismiss) { window.island.dismissSession(dismiss.dataset.dismiss); return; }

    if (state.toast) {
      window.island.focusSession(state.toast.sessionId);
      showNextToast();
      return;
    }
    const row = e.target.closest('[data-session]');
    if (row) window.island.focusSession(row.dataset.session);
  });

  // Used by `--capture` (scripts/capture) to screenshot each mode.
  window.__islandDebug = {
    expand(on) { state.expanded = !!on; state.toast = null; state.toasts = []; if (on) state.seenAt = Date.now(); render(); },
  };

  render();
})();
