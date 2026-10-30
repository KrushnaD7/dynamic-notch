// Per-account Claude usage (5-hour and weekly windows), fed by the status line script.
// Saved to disk so the meters survive restarts; a window past its reset time reads as 0%.
const fs = require('fs');
const os = require('os');
const path = require('path');

const WARN_AT = [80, 95];

function listAccounts() {
  const accounts = ['main'];
  const dir = path.join(os.homedir(), '.claude-profiles');
  try {
    for (const name of fs.readdirSync(dir)) {
      if (fs.existsSync(path.join(dir, name, 'settings.json')) || fs.existsSync(path.join(dir, name, '.claude.json'))) accounts.push(name);
    }
  } catch {}
  return accounts;
}

function windowOf(w) {
  if (!w || typeof w.used_percentage !== 'number') return null;
  return { pct: Math.max(0, Math.min(100, w.used_percentage)), resetsAt: w.resets_at ? w.resets_at * 1000 : null };
}

class UsageStore {
  constructor({ file, onChange, onWarn }) {
    this.file = file;
    this.onChange = onChange;
    this.onWarn = onWarn;
    this.data = {};   // account -> { fiveHour, sevenDay, model, updatedAt, warned: { key: true } }
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
    this.saveTimer = null;
  }

  update({ account, rate_limits: rl, model }) {
    if (!account) return;
    const prev = this.data[account] || { warned: {} };
    const fiveHour = windowOf(rl && rl.five_hour);
    const sevenDay = windowOf(rl && rl.seven_day);
    if (!fiveHour && !sevenDay) return;   // status line before the first API response
    const next = { ...prev, fiveHour: fiveHour || prev.fiveHour, sevenDay: sevenDay || prev.sevenDay, model: model || prev.model, updatedAt: Date.now() };
    next.warned = { ...(prev.warned || {}) };

    // One warning per threshold per window (keyed by its reset time).
    for (const [name, w, label] of [['5h', next.fiveHour, '5-hour'], ['week', next.sevenDay, 'weekly']]) {
      if (!w) continue;
      for (const level of WARN_AT) {
        const key = `${name}:${level}:${w.resetsAt}`;
        if (w.pct >= level && !next.warned[key]) {
          next.warned[key] = true;
          this.onWarn({ account, window: label, pct: w.pct, resetsAt: w.resetsAt, best: this.bestAccount(account) });
        }
      }
    }
    // Drop old warning keys.
    for (const k of Object.keys(next.warned)) if (!k.endsWith(`:${next.fiveHour && next.fiveHour.resetsAt}`) && !k.endsWith(`:${next.sevenDay && next.sevenDay.resetsAt}`)) delete next.warned[k];

    const changed = JSON.stringify(prev.fiveHour) !== JSON.stringify(next.fiveHour) || JSON.stringify(prev.sevenDay) !== JSON.stringify(next.sevenDay);
    this.data[account] = next;
    this.save();
    if (changed) this.onChange();
  }

  current(w) {
    if (!w) return null;
    if (w.resetsAt && Date.now() > w.resetsAt) return { pct: 0, resetsAt: null, reset: true };
    return w;
  }

  list() {
    return listAccounts().map((account) => {
      const d = this.data[account] || {};
      return { account, fiveHour: this.current(d.fiveHour), sevenDay: this.current(d.sevenDay), model: d.model || null, updatedAt: d.updatedAt || null };
    });
  }

  // The account with the most room: lowest 5-hour use, then lowest weekly use. Unknown counts as unused.
  bestAccount(exclude) {
    const scored = this.list()
      .filter((a) => a.account !== exclude)
      .map((a) => ({ a: a.account, s: (a.fiveHour ? a.fiveHour.pct : 0) * 2 + (a.sevenDay ? a.sevenDay.pct : 0) }))
      .sort((x, y) => x.s - y.s);
    return scored.length ? scored[0].a : null;
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2)); } catch {}
    }, 1000);
  }
}

module.exports = { UsageStore, listAccounts };
