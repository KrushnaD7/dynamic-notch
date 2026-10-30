// Dynamic Island renderer: picks a mode (compact / toast / expanded), renders it and
// morphs the pill to the right size. The expanded panel has tabs: Now, Shelf, Launch, Today.
(() => {
  const { ICONS } = window;
  const $ = (id) => document.getElementById(id);
  const island = $('island');

  const state = {
    sessions: [],
    permissions: [],
    media: null,
    art: { key: null, dataUrl: null },
    lyrics: { key: null, lines: null },
    levels: null,
    levelsAt: 0,
    usage: { accounts: [], best: null },
    launcher: { accounts: [], recent: [] },
    shelf: [],
    recap: null,
    settings: { sounds: true, speak: true, lyrics: true, glow: true, tab: 'now' },
    toasts: [],
    toast: null,
    toastTimer: null,
    hovering: false,
    expanded: false,
    tab: 'now',
    dropHover: false,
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
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }
  function duration(ms) {
    const m = Math.round(ms / 60000);
    if (m < 1) return `${Math.max(0, Math.round(ms / 1000))}s`;
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }
  const timeOf = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function mediaPosition(m) {
    if (!m) return 0;
    const p = m.position + (m.playing ? (Date.now() - m.receivedAt) / 1000 : 0);
    return m.duration ? Math.min(p, m.duration) : p;
  }

  const byState = (st) => state.sessions.filter((s) => s.state === st);
  const unseenDone = () => state.sessions.filter((s) => s.state === 'done' && s.finishedAt > state.seenAt);
  const permissionFor = (sessionId) => state.permissions.find((p) => p.sessionId === sessionId);
  const usageOf = (account) => state.usage.accounts.find((a) => a.account === account);

  function sparkWithBadge(sparkCls, badge) {
    let b = '';
    if (badge === 'done') b = `<span class="badge done">${ICONS.check}</span>`;
    else if (badge === 'attention') b = `<span class="badge attention">${ICONS.bang}</span>`;
    else if (typeof badge === 'number') b = `<span class="badge num">${badge}</span>`;
    return `<span class="spark-wrap">${ICONS.spark(sparkCls)}${b}</span>`;
  }
  function eq(playing, bars = 4) {
    return `<span class="eq ${playing ? '' : 'paused'} ${liveLevels() ? 'live' : ''}" data-eq>${'<i></i>'.repeat(bars)}</span>`;
  }
  const artStyle = () => (state.art.dataUrl && state.media && state.art.key === state.media.artKey
    ? `style="background-image:url('${state.art.dataUrl}')"` : '');

  // ---------------------------------------------------------------- lyrics + live levels

  function currentLyric() {
    const m = state.media;
    const lines = state.lyrics.lines;
    if (!state.settings.lyrics || !m || !lines || !lines.length || state.lyrics.key !== m.artKey) return null;
    const pos = mediaPosition(m) + 0.25;
    let lo = 0, hi = lines.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= pos) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx < 0) return { i: -1, text: '', next: lines[0].text };
    return { i: idx, text: lines[idx].text || '♪', next: (lines[idx + 1] || {}).text || '' };
  }

  const liveLevels = () => state.levels && Date.now() - state.levelsAt < 600;
  // Bars use bass / low-mid / high-mid / mid (4) or all 5 bands.
  const BAR_BANDS = { 4: [0, 1, 3, 2], 5: [0, 1, 2, 3, 4] };
  let glowLevel = 0;
  function applyLevels() {
    const live = liveLevels();
    document.querySelectorAll('[data-eq]').forEach((el) => {
      el.classList.toggle('live', !!live);
      if (!live) return;
      const bars = el.children;
      const map = BAR_BANDS[bars.length] || BAR_BANDS[4];
      for (let i = 0; i < bars.length; i++) bars[i].style.transform = `scaleY(${(0.18 + 0.82 * (state.levels[map[i]] || 0)).toFixed(3)})`;
    });
    const target = live ? state.levels[0] : 0.35;
    glowLevel += (target - glowLevel) * (target > glowLevel ? 0.6 : 0.15);
    island.style.setProperty('--glow', glowLevel.toFixed(3));
  }

  // ---------------------------------------------------------------- compact

  function renderCompact() {
    const attention = byState('attention');
    const working = byState('working');
    const done = unseenDone();
    // Paused music is quiet: it stays in the hover panel but not on the pill.
    const m = state.media && state.media.playing ? state.media : null;
    const lyric = m ? currentLyric() : null;
    let left = '', text = '', textCls = '', right = '';

    if (attention.length) left = sparkWithBadge('attention', 'attention');
    else if (working.length) left = sparkWithBadge('working', working.length > 1 ? working.length : null);
    else if (done.length) left = sparkWithBadge('', 'done');
    else if (m) left = `<span class="mini-art" ${artStyle()}>${state.art.dataUrl ? '' : ICONS.note}</span>`;

    if (attention.length) {
      const p = attention.length === 1 && permissionFor(attention[0].id);
      text = attention.length > 1 ? `${attention.length} sessions need you` : p ? `${attention[0].project}: allow ${p.tool}?` : `${attention[0].project} needs you`;
      textCls = 'claude';
    } else if (lyric && lyric.text) {
      text = lyric.text;
      textCls = 'lyric';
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
    if (ct.textContent !== text) {
      ct.textContent = text;
      if (textCls === 'lyric') { ct.classList.remove('swap'); void ct.offsetWidth; ct.classList.add('swap'); }
    }
    ct.className = `c-text ${textCls}${textCls === 'lyric' ? ' swap' : ''}`;

    island.classList.toggle('attention', attention.length > 0);
    island.classList.toggle('glow', !!(m && state.settings.glow));
    island.dataset.empty = String(!left && !right && !text);

    if (text) return { w: attention.length ? 340 : textCls === 'lyric' ? 350 : 310, h: 36 };
    if (left && right) return { w: 210, h: 36 };
    if (left || right) return { w: 160, h: 34 };
    return { w: 76, h: 20 };   // quiet: nothing playing, no Claude activity
  }

  // ---------------------------------------------------------------- toasts

  function permissionButtons(p) {
    return `<div class="perm-btns">
      <button class="pbtn deny" data-perm="${esc(p.id)}" data-choice="deny">Deny</button>
      ${p.canAlways ? `<button class="pbtn always" data-perm="${esc(p.id)}" data-choice="always" title="Allow, and don't ask again for this">Always</button>` : ''}
      <button class="pbtn allow" data-perm="${esc(p.id)}" data-choice="allow">Allow</button>
    </div>`;
  }

  function renderToast(t) {
    const el = $('toast');
    const chip = t.account && t.account !== 'main' ? `<span class="chip">${esc(t.account)}</span>` : '';

    if (t.kind === 'recap') {
      const s = t.summary || {};
      el.className = 'layer toast recap';
      el.innerHTML = `
        <div class="recap-card">
          <div class="t-title">${esc(t.title)}</div>
          ${recapStats(s)}
          ${s.longest ? `<div class="t-sub">Longest task: <b>${esc(s.longest.project)}</b> · ${duration(s.longest.ms)}</div>` : ''}
        </div>`;
      return { w: 420, h: s.longest ? 156 : 132 };
    }

    if (t.kind === 'usage') {
      el.className = 'layer toast usage';
      el.innerHTML = `
        <div class="t-icon">${ICONS.gauge}</div>
        <div class="t-body"><div class="t-title">${esc(t.title)}</div><div class="t-sub">${esc(t.subtitle)}</div></div>`;
      return { w: 420, h: 76 };
    }

    const perm = t.kind === 'attention' && permissionFor(t.sessionId);
    if (perm) {
      el.className = 'layer toast attention perm-toast';
      el.innerHTML = `
        <div class="perm-head">
          <div class="t-icon small">${sparkWithBadge('attention', 'attention')}</div>
          <div class="t-body">
            <div class="t-title r-name"><span class="n">${esc(t.project)} wants to use ${esc(perm.tool)}</span>${chip}</div>
            ${perm.description ? `<div class="t-sub">${esc(perm.description)}</div>` : ''}
          </div>
        </div>
        <code class="perm-code">${esc(perm.summary)}</code>
        ${permissionButtons(perm)}`;
      return { w: 420, h: perm.description ? 138 : 122 };
    }

    el.className = `layer toast ${t.kind}`;
    const icon = t.icon === 'rocket'
      ? `<span class="spark-wrap">${ICONS.rocket}${t.kind === 'done' ? `<span class="badge done">${ICONS.check}</span>` : ''}</span>`
      : sparkWithBadge(t.kind === 'attention' ? 'attention' : '', t.kind === 'done' ? 'done' : 'attention');
    el.innerHTML = `
      <div class="t-icon">${icon}</div>
      <div class="t-body">
        <div class="t-title r-name"><span class="n">${esc(t.title)}</span>${chip}</div>
        <div class="t-sub">${esc(t.subtitle)}</div>
        ${t.text ? `<div class="t-text">${esc(t.text)}</div>` : ''}
      </div>
      <div class="t-action">${t.kind === 'attention' ? 'Go' : 'Open'}</div>`;
    return { w: 420, h: t.text ? 96 : 76 };
  }

  const TOAST_MS = { done: 6000, attention: 7000, usage: 8000, recap: 15000 };
  const PERMISSION_TOAST_MS = 30000;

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
      if (t.kind === 'done') {
        state.seenAt = Math.max(state.seenAt, t.at);
        if (t.source === 'claude' && t.interactive !== false) speakDone(t.project);
      }
      break;
    }
    render();
    if (state.toast) armToastTimer();
  }

  function armToastTimer() {
    clearTimeout(state.toastTimer);
    const t = state.toast;
    const ms = t.kind === 'attention' && (t.permission || permissionFor(t.sessionId)) ? PERMISSION_TOAST_MS : (TOAST_MS[t.kind] || 6000);
    state.toastTimer = setTimeout(() => { if (!state.hovering) showNextToast(); }, ms);
  }

  window.island.on('toast', (t) => {
    // A new recap replaces any queued one.
    if (t.kind === 'recap') state.toasts = state.toasts.filter((x) => x.kind !== 'recap');
    state.toasts.push(t);
    if (!state.toast) showNextToast();
  });

  // ---------------------------------------------------------------- expanded panel

  const TABS = [['now', 'Now'], ['shelf', 'Shelf'], ['launch', 'Launch'], ['today', 'Today']];

  function renderExpanded() {
    const tabs = TABS.map(([key, label]) => {
      const count = key === 'shelf' && state.shelf.length ? `<span class="tab-n">${state.shelf.length}</span>` : '';
      const dot = key === 'now' && state.sessions.some((s) => s.state === 'attention') ? '<span class="tab-dot"></span>' : '';
      return `<button class="tab ${state.tab === key ? 'on' : ''}" data-tab="${key}">${label}${count}${dot}</button>`;
    }).join('');

    let body = '';
    if (state.tab === 'shelf') body = renderShelf();
    else if (state.tab === 'launch') body = renderLaunch();
    else if (state.tab === 'today') body = renderToday();
    else body = renderNow();

    const el = $('expanded');
    el.innerHTML = `<div class="tabs">${tabs}</div><div class="tab-body">${body}</div>`;
    return { w: 420, h: Math.min(el.offsetHeight, 480) };
  }

  // ---- Now: music + Claude sessions + activities

  function renderNow() {
    const m = state.media;
    const sessions = state.sessions;
    let html = '';

    if (m) {
      const pos = mediaPosition(m);
      const pct = m.duration ? (pos / m.duration) * 100 : 0;
      const lyric = currentLyric();
      html += `
        <div class="music ${m.playing ? '' : 'paused'}">
          <div class="music-top">
            <div class="art" ${artStyle()}>${state.art.dataUrl ? '' : ICONS.note}</div>
            <div class="meta">
              <div class="m-title">${esc(m.title || 'Unknown title')}</div>
              <div class="m-artist">${esc(m.artist || '—')}</div>
              <div class="m-app">${eq(m.playing, 5)}${esc(m.app)}</div>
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
          ${lyric ? `<div class="lyrics" data-lyrics><div class="l-now">${esc(lyric.text || '♪')}</div><div class="l-next">${esc(lyric.next)}</div></div>` : ''}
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
    return html + '<div class="hint">Drag to move · bump an edge to send it home · hold <kbd>Ctrl</kbd> to click through</div>';
  }

  function renderRow(s) {
    const isActivity = s.kind === 'activity';
    const badge = s.state === 'done' ? 'done' : s.state === 'attention' ? 'attention' : null;
    const badgeHtml = badge ? `<span class="badge ${badge}">${badge === 'done' ? ICONS.check : ICONS.bang}</span>` : '';
    const icon = isActivity
      ? `<span class="spark-wrap"><span class="act-icon">${ICONS[s.icon] || ICONS.bolt}</span>${badgeHtml}</span>`
      : sparkWithBadge(s.state === 'working' ? 'working' : s.state === 'attention' ? 'attention' : '', badge);

    let detail = s.detail;
    if (s.state === 'done') detail = s.lastMessage || s.detail || 'Finished';
    if (s.state === 'working' && s.prompt && s.detail === 'Thinking…') detail = `Thinking · “${s.prompt}”`;

    let side = '';
    if (s.state === 'working') side = `<span class="timer" data-since="${s.turnStartedAt || s.updatedAt}"></span>`;
    else if (s.state === 'attention') side = '<span class="pill attention">Needs you</span>';
    else if (s.state === 'done') side = `<span data-ago="${s.finishedAt}">${ago(s.finishedAt)}</span>`;
    const canDismiss = s.state === 'done' || s.state === 'waiting' || isActivity;

    let chip = '';
    if (!isActivity && s.account) {
      const u = usageOf(s.account);
      const pct = u && u.fiveHour ? ` · ${Math.round(u.fiveHour.pct)}%` : '';
      if (s.account !== 'main' || pct) chip = `<span class="chip ${u && u.fiveHour && u.fiveHour.pct >= 80 ? 'hot' : ''}" title="5-hour usage">${esc(s.account)}${pct}</span>`;
    }
    const perm = permissionFor(s.id);

    return `
      <div class="row ${s.state}" data-session="${esc(s.id)}" title="${s.url ? 'Click to open the deploy' : s.pid ? 'Click to jump to this terminal' : ''}">
        ${icon}
        <div class="r-body">
          <div class="r-name"><span class="n">${esc(s.project)}</span>${chip}</div>
          <div class="r-detail">${esc(detail)}</div>
          ${typeof s.progress === 'number' && s.state === 'working' ? `<div class="r-progress"><i style="width:${s.progress * 100}%"></i></div>` : ''}
          ${perm ? `<code class="perm-code small">${esc(perm.summary)}</code>${permissionButtons(perm)}` : ''}
        </div>
        <div class="r-side">${side}${canDismiss ? `<button class="x" data-dismiss="${esc(s.id)}" title="Dismiss">${ICONS.close}</button>` : ''}</div>
      </div>`;
  }

  // ---- Shelf: parked files

  function renderShelf() {
    if (!state.shelf.length) {
      return `<div class="drop-zone ${state.dropHover ? 'over' : ''}">${ICONS.tray}<b>Drop files here</b><span>Park them for later, then drag them out into any app.<br>Or right-click a file → Send to → Dynamic Island.</span></div>`;
    }
    const tiles = state.shelf.map((f) => `
      <div class="tile" draggable="true" data-file="${esc(f.path)}" title="${esc(f.path)}">
        <div class="tile-icon">${f.icon ? `<img src="${f.icon}" alt="">` : (f.isDir ? ICONS.folder : ICONS.file)}</div>
        <div class="tile-name">${esc(f.name)}</div>
        <button class="tile-btn reveal" data-reveal="${esc(f.path)}" title="Show in folder">${ICONS.folder}</button>
        <button class="tile-btn remove" data-unshelf="${esc(f.path)}" title="Remove from shelf">${ICONS.close}</button>
      </div>`).join('');
    return `
      <div class="drop-strip ${state.dropHover ? 'over' : ''}">Drop to add · drag a file out to use it · click to open</div>
      <div class="shelf-grid">${tiles}</div>
      <div class="panel-actions"><button class="link" data-shelf-clear>Clear shelf</button></div>`;
  }

  // ---- Launch: accounts with usage + recent projects

  function meter(label, w) {
    if (!w) return `<div class="meter none"><span class="m-label">${label}</span><span class="m-bar"><i style="width:0"></i></span><span class="m-pct">–</span></div>`;
    const pct = Math.round(w.pct);
    const cls = pct >= 90 ? 'red' : pct >= 70 ? 'amber' : 'green';
    return `<div class="meter ${cls}" title="${w.resetsAt ? `Resets ${new Date(w.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}">
      <span class="m-label">${label}</span><span class="m-bar"><i style="width:${pct}%"></i></span><span class="m-pct">${pct}%</span></div>`;
  }

  function renderLaunch() {
    const accounts = state.launcher.accounts.length ? state.launcher.accounts : state.usage.accounts.map((a) => a.account);
    const best = state.usage.best;
    const rows = accounts.map((name) => {
      const u = usageOf(name) || {};
      const reset = u.fiveHour && u.fiveHour.resetsAt ? `resets ${timeOf(u.fiveHour.resetsAt)}` : u.updatedAt ? `updated ${ago(u.updatedAt)}` : 'no data yet — start a session';
      return `
        <div class="acct">
          <div class="acct-head">
            <span class="acct-name">${esc(name)}</span>${name === best ? '<span class="best">most room</span>' : ''}
            <span class="acct-sub">${esc(reset)}</span>
            <button class="mini-btn" data-launch="${esc(name)}" title="New Claude session on ${esc(name)}">${ICONS.play} New</button>
          </div>
          ${meter('5h', u.fiveHour)}${meter('week', u.sevenDay)}
        </div>`;
    }).join('');

    const pick = best || accounts[0] || 'main';
    const recent = state.launcher.recent.map((p) => `
      <div class="proj">
        <button class="proj-folder" data-folder="${esc(p.cwd)}" title="Open folder">${ICONS.folder}</button>
        <div class="proj-body"><div class="proj-name">${esc(p.project)}</div><div class="proj-path">${esc(p.cwd)}</div></div>
        <div class="proj-accts">${accounts.map((a) => `<button class="acct-chip ${a === pick ? 'on' : ''}" data-launch="${esc(a)}" data-cwd="${esc(p.cwd)}" title="Open Claude here on ${esc(a)}">${esc(a === 'main' ? 'main' : a.slice(0, 10))}</button>`).join('')}</div>
      </div>`).join('');

    return `
      <div class="section-title"><span>Accounts</span><span>usage</span></div>
      <div class="accts">${rows || '<div class="empty small">No accounts found.</div>'}</div>
      <div class="divider"></div>
      <div class="section-title"><span>Recent projects</span><span>open Claude in…</span></div>
      <div class="projs">${recent || '<div class="empty small">Projects you use with Claude will appear here.</div>'}</div>`;
  }

  // ---- Today: daily recap

  function recapStats(s) {
    const d = s.deploys || { ok: 0, failed: 0 };
    return `<div class="stats">
      <div class="stat"><b>${duration(s.busyMs || 0)}</b><span>Claude busy</span></div>
      <div class="stat"><b>${s.tasks || 0}</b><span>tasks done</span></div>
      <div class="stat"><b>${s.songs || 0}</b><span>songs</span></div>
      <div class="stat"><b>${d.ok}${d.failed ? `<em>/${d.failed}✕</em>` : ''}</b><span>deploys</span></div>
    </div>`;
  }

  function renderToday() {
    const s = state.recap;
    if (!s || (!s.tasks && !s.songs && !(s.deploys.ok + s.deploys.failed))) {
      return '<div class="empty"><b>Nothing yet today</b><br>Finished Claude tasks, songs and deploys add up here.</div>';
    }
    const max = Math.max(1, ...s.projects.map((p) => p.ms));
    const projects = s.projects.map((p) => `
      <div class="pbar"><span class="pb-name">${esc(p.project)}</span><span class="pb-track"><i style="width:${(p.ms / max) * 100}%"></i></span><span class="pb-val">${duration(p.ms)} · ${p.tasks}</span></div>`).join('');
    return `
      ${recapStats(s)}
      ${projects ? `<div class="section-title"><span>Projects</span><span>time · tasks</span></div>${projects}` : ''}
      <div class="facts">
        ${s.longest ? `<div>⏱ Longest task: <b>${esc(s.longest.project)}</b> · ${duration(s.longest.ms)}</div>` : ''}
        ${s.claudeMs > s.busyMs + 60000 ? `<div>⚡ Parallel bonus: ${duration(s.claudeMs - s.busyMs)} saved by running sessions side by side</div>` : ''}
        ${s.topArtist ? `<div>🎧 On repeat: <b>${esc(s.topArtist.name)}</b> · ${s.topArtist.plays} plays</div>` : ''}
      </div>`;
  }

  // ---------------------------------------------------------------- mode + morph

  let lastSize = null;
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
    if (!lastSize || lastSize.w !== size.w || lastSize.h !== size.h) {
      lastSize = size;
      // Main process needs the pill's area to catch file drops while the window ignores the mouse.
      window.island.islandRect({ x: (window.innerWidth - size.w) / 2, y: 8, w: size.w, h: size.h });
    }
    tick();
    applyLevels();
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

  // Lyrics move faster than once a second.
  let lastLyricIdx = null;
  setInterval(() => {
    if (!liveLevels()) applyLevels();
    const lyric = state.media && state.media.playing ? currentLyric() : null;
    const idx = lyric ? `${state.lyrics.key}|${lyric.i}` : null;
    if (idx === lastLyricIdx) return;
    lastLyricIdx = idx;
    if (state.toast) return;
    if (state.expanded) {
      const el = document.querySelector('[data-lyrics]');
      if (el && lyric) {
        el.innerHTML = `<div class="l-now swap">${esc(lyric.text || '♪')}</div><div class="l-next">${esc(lyric.next)}</div>`;
        return;
      }
    }
    render();
  }, 200);

  // ---------------------------------------------------------------- sounds + voice

  let audio = null;
  function chime(kind) {
    if (!state.settings.sounds || kind === 'recap') return;
    try {
      audio = audio || new AudioContext();
      const notes = kind === 'done' ? [659.25, 987.77] : kind === 'usage' ? [523.25, 440] : [880, 880];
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

  // "Flowmatic is done, boss." — spoken with a Windows voice when a Claude task finishes.
  const PHRASES = [
    (p) => `${p} is done, boss.`,
    (p) => `Boss, ${p} is finished.`,
    (p) => `${p} is ready for you, boss.`,
    (p) => `Done with ${p}, boss.`,
  ];
  function speakable(name) {
    return String(name || 'Your task')
      .replace(/[-_.]+/g, ' ')
      .replace(/\b(erp|api|ui|ai|ds|sih|ml|db)\b/gi, (m) => m.toUpperCase().split('').join(' '))
      .trim();
  }
  function pickVoice() {
    const voices = speechSynthesis.getVoices();
    return voices.find((v) => v.name === state.settings.voice)
      || voices.find((v) => v.lang === 'en-IN') || voices.find((v) => v.lang.startsWith('en')) || null;
  }
  function say(text, delay = 450) {
    setTimeout(() => {
      try {
        const u = new SpeechSynthesisUtterance(text);
        const v = pickVoice();
        if (v) u.voice = v;
        u.rate = 1.02;
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
      } catch {}
    }, delay);
  }
  function speakDone(project) {
    if (!state.settings.speak) return;
    say(PHRASES[Math.floor(Math.random() * PHRASES.length)](speakable(project)));
  }
  function reportVoices() {
    const names = speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en')).map((v) => v.name);
    if (names.length) window.island.voices(names);
  }
  speechSynthesis.onvoiceschanged = reportVoices;
  setTimeout(reportVoices, 500);
  window.island.on('speak-test', () => say('Voice check. Flowmatic is done, boss.', 0));

  // ---------------------------------------------------------------- album-art accent colour

  function setAccent(rgb) {
    document.documentElement.style.setProperty('--accent', rgb ? `rgb(${rgb.join(', ')})` : '#f5f5f7');
    document.documentElement.style.setProperty('--accent-rgb', rgb ? rgb.join(', ') : '245, 245, 247');
  }
  function updateAccent(dataUrl) {
    if (!dataUrl) { setAccent(null); return; }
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
      if (!best || bestScore < 30) { setAccent(null); return; }
      // Lift dark colours so they read on black.
      const lift = Math.max(0, 170 - Math.max(...best));
      setAccent(best.map((v) => Math.min(255, Math.round(v + lift))));
    };
    img.src = dataUrl;
  }

  // ---------------------------------------------------------------- data from main

  window.island.on('sessions', (list) => { state.sessions = list || []; render(); });
  window.island.on('permissions', (list) => {
    state.permissions = list || [];
    // A permission toast whose question was answered elsewhere moves on.
    const t = state.toast;
    if (t && t.kind === 'attention' && t.permission && !permissionFor(t.sessionId)) {
      const s = state.sessions.find((x) => x.id === t.sessionId);
      if (!s || s.state !== 'attention') { showNextToast(); return; }
    }
    render();
  });
  window.island.on('media', (m) => { state.media = m; render(); });
  window.island.on('art', (a) => { state.art = a; updateAccent(a.dataUrl); render(); });
  window.island.on('lyrics', (l) => { state.lyrics = l || { key: null, lines: null }; render(); });
  window.island.on('levels', (v) => { state.levels = v; state.levelsAt = Date.now(); applyLevels(); });
  window.island.on('usage', (u) => { state.usage = u || state.usage; if (state.expanded) render(); });
  window.island.on('launcher', (l) => { state.launcher = l || state.launcher; if (state.expanded && state.tab === 'launch') render(); });
  window.island.on('shelf', (s) => { state.shelf = s || []; if (state.expanded) render(); });
  window.island.on('recap', (r) => { state.recap = r; if (state.expanded && state.tab === 'today') render(); });
  window.island.on('settings', (s) => {
    state.settings = { ...state.settings, ...(s || {}) };
    if (!state.expanded && s && s.tab) state.tab = s.tab;
    render();
  });

  // ---------------------------------------------------------------- interaction

  // Hover opens the panel after a short pause, so sweeping the mouse past doesn't pop it open.
  const HOVER_OPEN_MS = 380;
  let hoverTimer = null;
  const drag = { active: false, moved: false, sx: 0, sy: 0, justDragged: false, pointerId: null };

  function openPanel(tab) {
    state.expanded = true;
    state.seenAt = Date.now();
    if (tab) state.tab = tab;
    else if (state.sessions.some((s) => s.state === 'attention')) state.tab = 'now';
    window.island.panelOpened();
    render();
  }

  function onEnter() {
    if (state.hovering) return;
    state.hovering = true;
    window.island.setInteractive(true);
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (state.hovering && !state.toast && !state.expanded && !drag.moved && !ghost) openPanel();
    }, HOVER_OPEN_MS);
  }
  function onLeave() {
    if (!state.hovering || drag.active) return;
    state.hovering = false;
    window.island.setInteractive(false);
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (state.hovering || state.dropHover) return;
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
    if (e.button !== 0 || e.target.closest('button, [data-seek], .tile')) return;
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

  // ---- files: drop onto the island -> shelf; drag shelf tiles out into other apps

  const hasFiles = (e) => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
  let dragDepth = 0;
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth++;
    if (!state.dropHover) {
      state.dropHover = true;
      state.hovering = true;
      window.island.setInteractive(true);
      state.toast = null;
      openPanel('shelf');
    }
  });
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) { state.dropHover = false; render(); onLeave(); }
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    state.dropHover = false;
    const paths = window.island.pathsForFiles(e.dataTransfer.files);
    if (paths.length) window.island.shelf('add', { paths });
    render();
  });
  island.addEventListener('dragstart', (e) => {
    const tile = e.target.closest('[data-file]');
    if (!tile) return;
    e.preventDefault();
    window.island.shelf('drag', { paths: [tile.dataset.file] });
  });
  // The helper saw the mouse button released after the main process let a drag through.
  window.island.on('pointer-release', () => {
    if (!state.hovering && !state.dropHover) window.island.setInteractive(false);
  });

  // ---- clicks

  island.addEventListener('click', (e) => {
    if (drag.justDragged) return;
    const permBtn = e.target.closest('[data-perm]');
    if (permBtn) {
      window.island.permission(permBtn.dataset.perm, permBtn.dataset.choice);
      state.permissions = state.permissions.filter((p) => p.id !== permBtn.dataset.perm);
      if (state.toast && state.toast.kind === 'attention') showNextToast(); else render();
      return;
    }
    const tab = e.target.closest('[data-tab]');
    if (tab) {
      state.tab = tab.dataset.tab;
      window.island.setSetting('tab', state.tab);
      if (state.tab !== 'now') window.island.panelOpened();
      render();
      return;
    }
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

    const launch = e.target.closest('[data-launch]');
    if (launch) { window.island.launch(launch.dataset.launch, launch.dataset.cwd || null); flash(launch); return; }
    const folder = e.target.closest('[data-folder]');
    if (folder) { window.island.openFolder(folder.dataset.folder); return; }

    const unshelf = e.target.closest('[data-unshelf]');
    if (unshelf) { window.island.shelf('remove', { path: unshelf.dataset.unshelf }); return; }
    const reveal = e.target.closest('[data-reveal]');
    if (reveal) { window.island.shelf('reveal', { path: reveal.dataset.reveal }); return; }
    if (e.target.closest('[data-shelf-clear]')) { window.island.shelf('clear'); return; }
    const tile = e.target.closest('[data-file]');
    if (tile) { window.island.shelf('open', { path: tile.dataset.file }); return; }

    if (state.toast) {
      if (state.toast.sessionId) window.island.focusSession(state.toast.sessionId);
      showNextToast();
      return;
    }
    const row = e.target.closest('[data-session]');
    if (row) window.island.focusSession(row.dataset.session);
  });

  function flash(el) {
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 700);
  }

  // Used by `--capture` (src/dev-capture.js) to screenshot each mode.
  window.__islandDebug = {
    expand(on, tab) {
      state.toast = null; state.toasts = [];
      if (on) openPanel(tab); else { state.expanded = false; render(); }
    },
  };

  render();
})();
