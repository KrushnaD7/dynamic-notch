// Watches deploys (Railway, Vercel, ...) through GitHub Deployments, using the `gh` CLI you are
// already signed in to. Repos you pushed to recently that have deployments are picked up
// automatically. A running deploy shows in the island; success / failure pops a card.
const fs = require('fs');
const { execFile } = require('child_process');

const DISCOVER_EVERY = 30 * 60 * 1000;
const SLOW_POLL = 60 * 1000;
const FAST_POLL = 12 * 1000;
const FAST_AFTER_PUSH = 15 * 60 * 1000;
const RECENT = 2 * 60 * 60 * 1000;          // only deploys created in the last 2 hours matter
const ANNOUNCE_WINDOW = 10 * 60 * 1000;     // a finish we didn't watch still announces if this fresh
const ACTIVE = new Set(['queued', 'pending', 'in_progress']);

function gh(args) {
  return new Promise((resolve) => {
    execFile('gh', ['api', ...args], { windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
}

function prettyRepo(fullName) {
  return fullName.split('/')[1].replace(/[-_]+/g, ' ').replace(/\b(erp|edu|api|ui)\b/gi, (m) => m.toUpperCase());
}

class DeployWatcher {
  constructor({ file, store, onFinish }) {
    this.file = file;            // remembers which deploys were already announced
    this.store = store;
    this.onFinish = onFinish;
    this.repos = [];
    this.seenActive = new Set();
    this.announced = new Set();
    this.fastUntil = 0;
    this.timer = null;
    this.lastDiscover = 0;
    this.available = true;
    try { this.announced = new Set(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  }

  start() { this.loop(); }

  // A `git push` just happened (seen in a Claude hook): poll quickly for a while.
  nudge() {
    this.fastUntil = Date.now() + FAST_AFTER_PUSH;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.loop(), 4000);
  }

  async loop() {
    clearTimeout(this.timer);
    let anyActive = false;
    try {
      if (Date.now() - this.lastDiscover > DISCOVER_EVERY) await this.discover();
      for (const repo of this.repos) anyActive = (await this.check(repo)) || anyActive;
    } catch (e) { console.error('[deploys]', e.message); }
    const fast = anyActive || Date.now() < this.fastUntil;
    this.timer = setTimeout(() => this.loop(), fast ? FAST_POLL : SLOW_POLL);
  }

  async discover() {
    this.lastDiscover = Date.now();
    const repos = await gh(['/user/repos?sort=pushed&per_page=15&affiliation=owner,collaborator,organization_member']);
    if (!Array.isArray(repos)) { this.available = false; return; }
    this.available = true;
    const monthAgo = Date.now() - 30 * 24 * 3600 * 1000;
    const found = [];
    for (const r of repos) {
      if (Date.parse(r.pushed_at) < monthAgo) continue;
      const d = await gh([`/repos/${r.full_name}/deployments?per_page=1`]);
      if (Array.isArray(d) && d.length && Date.parse(d[0].created_at) > monthAgo) found.push(r.full_name);
    }
    this.repos = found;
  }

  // Returns true while any deploy of this repo is running.
  async check(repo) {
    const deployments = await gh([`/repos/${repo}/deployments?per_page=4`]);
    if (!Array.isArray(deployments)) return false;
    let active = false;
    for (const d of deployments) {
      const created = Date.parse(d.created_at);
      if (Date.now() - created > RECENT) continue;
      const statuses = await gh([`/repos/${repo}/deployments/${d.id}/statuses?per_page=1`]);
      const st = Array.isArray(statuses) && statuses[0];
      const state = st ? st.state : 'pending';
      const key = String(d.id);
      const env = d.environment || 'deploy';
      const title = `${prettyRepo(repo)}`;
      const url = (st && (st.log_url || st.target_url || st.environment_url)) || `https://github.com/${repo}/deployments`;

      if (ACTIVE.has(state)) {
        active = true;
        this.seenActive.add(key);
        this.store.handleActivity({ id: `deploy-${key}`, title, detail: `Deploying → ${env}`, state: 'working', icon: 'rocket', url, source: 'deploy', startedAt: created });
        continue;
      }
      if (this.announced.has(key)) continue;
      const finishedAt = st ? Date.parse(st.created_at) : created;
      const watched = this.seenActive.has(key);
      if (!watched && Date.now() - finishedAt > ANNOUNCE_WINDOW) continue;
      if (state === 'success') {
        this.markAnnounced(key);
        const secs = Math.round((finishedAt - created) / 1000);
        this.store.handleActivity({ id: `deploy-${key}`, title, detail: `Live on ${env}${secs > 0 ? ` · took ${Math.floor(secs / 60)}m ${secs % 60}s` : ''}`,
          doneTitle: `${title} deployed`, state: 'done', icon: 'rocket', url, source: 'deploy', startedAt: created });
        this.onFinish({ repo, env, ok: true });
      } else if (state === 'failure' || state === 'error') {
        this.markAnnounced(key);
        this.store.handleActivity({ id: `deploy-${key}`, title, detail: `Deploy failed on ${env}${st && st.description ? ` · ${st.description}` : ''}`,
          state: 'error', icon: 'rocket', url, source: 'deploy', startedAt: created });
        this.onFinish({ repo, env, ok: false });
      } else if (watched) {
        // inactive / superseded: just clear it
        this.markAnnounced(key);
        this.store.handleActivity({ id: `deploy-${key}`, state: 'end' });
      }
    }
    return active;
  }

  markAnnounced(key) {
    this.announced.add(key);
    this.seenActive.delete(key);
    const keep = [...this.announced].slice(-300);
    this.announced = new Set(keep);
    try { fs.writeFileSync(this.file, JSON.stringify(keep)); } catch {}
  }
}

module.exports = { DeployWatcher };
