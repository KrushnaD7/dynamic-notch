// Activity log (one JSON line per finished Claude task, song or deploy) and the daily recap.
const fs = require('fs');
const path = require('path');

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(t = Date.now()) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

class Recap {
  constructor({ file }) {
    this.file = file;
    this.entries = [];
    try {
      const cutoff = Date.now() - 14 * DAY;
      this.entries = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch { return null; } })
        .filter((e) => e && e.at >= cutoff);
      // Rewrite without the old lines so the file doesn't grow forever.
      fs.writeFileSync(file, this.entries.map((e) => JSON.stringify(e)).join('\n') + (this.entries.length ? '\n' : ''));
    } catch {}
  }

  add(entry) {
    const e = { at: Date.now(), ...entry };
    this.entries.push(e);
    try { fs.appendFileSync(this.file, JSON.stringify(e) + '\n'); } catch {}
  }

  turn({ account, project, cwd, start, end, interactive }) {
    this.add({ type: 'turn', account, project, cwd, start, end, ms: end - start, interactive, at: end });
  }
  song({ title, artist, app }) { this.add({ type: 'song', title, artist, app }); }
  deploy({ repo, env, ok }) { this.add({ type: 'deploy', repo, env, ok }); }

  summary(day = Date.now()) {
    const from = startOfDay(day), to = from + DAY;
    const today = this.entries.filter((e) => e.at >= from && e.at < to);
    const turns = today.filter((e) => e.type === 'turn');
    const songs = today.filter((e) => e.type === 'song');
    const deploys = today.filter((e) => e.type === 'deploy');

    const byProject = {};
    for (const t of turns) {
      const p = byProject[t.project] || (byProject[t.project] = { project: t.project, ms: 0, tasks: 0 });
      p.ms += t.ms; p.tasks += 1;
    }
    const byAccount = {};
    for (const t of turns) byAccount[t.account] = (byAccount[t.account] || 0) + t.ms;
    const artists = {};
    for (const s of songs) if (s.artist) artists[s.artist] = (artists[s.artist] || 0) + 1;
    const topArtist = Object.entries(artists).sort((a, b) => b[1] - a[1])[0];
    const longest = turns.reduce((m, t) => (!m || t.ms > m.ms ? t : m), null);

    // Wall-clock time with at least one Claude working (overlaps counted once).
    const spans = turns.map((t) => [t.start, t.end]).sort((a, b) => a[0] - b[0]);
    let busy = 0, curS = null, curE = null;
    for (const [s, e] of spans) {
      if (curE === null || s > curE) { if (curE !== null) busy += curE - curS; curS = s; curE = e; }
      else curE = Math.max(curE, e);
    }
    if (curE !== null) busy += curE - curS;

    return {
      date: from,
      tasks: turns.length,
      claudeMs: turns.reduce((a, t) => a + t.ms, 0),
      busyMs: busy,
      projects: Object.values(byProject).sort((a, b) => b.ms - a.ms).slice(0, 5),
      accounts: byAccount,
      longest: longest && { project: longest.project, ms: longest.ms },
      songs: songs.length,
      topArtist: topArtist ? { name: topArtist[0], plays: topArtist[1] } : null,
      deploys: { ok: deploys.filter((d) => d.ok).length, failed: deploys.filter((d) => !d.ok).length },
    };
  }

  // Folders Claude worked in recently (newest first), for the launcher.
  recentProjects(limit = 8) {
    const seen = new Map();
    for (let i = this.entries.length - 1; i >= 0 && seen.size < limit; i--) {
      const e = this.entries[i];
      if (e.type === 'turn' && e.cwd && e.interactive !== false && !seen.has(e.cwd.toLowerCase())) {
        seen.set(e.cwd.toLowerCase(), { cwd: e.cwd, project: path.basename(e.cwd), at: e.at, account: e.account });
      }
    }
    return [...seen.values()];
  }
}

module.exports = { Recap, startOfDay };
