// Time-synced lyrics from LRCLIB (https://lrclib.net, free, no key). Only the song title, artist,
// album and length are sent. Results (including "not found") are cached on disk.
const fs = require('fs');

const API = 'https://lrclib.net/api';
const HEADERS = { 'User-Agent': 'DynamicIsland/1.0 (personal Windows overlay)' };
const MISS_TTL = 6 * 60 * 60 * 1000;

function clean(s) {
  return String(s || '')
    .replace(/\s*[([{【][^)\]}】]*(official|video|audio|lyric|lyrics|visuali[sz]er|hd|4k|mv|remaster(ed)?|live|explicit|full song|from)[^)\]}】]*[)\]}】]/gi, '')
    .replace(/\s*\|.*$/, '')
    .replace(/\s+(ft\.?|feat\.?|featuring)\s.*$/i, '')
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLrc(text) {
  const lines = [];
  for (const row of String(text || '').split('\n')) {
    const stamps = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const words = row.replace(/\[[^\]]*\]/g, '').trim();
    for (const m of stamps) lines.push({ t: Number(m[1]) * 60 + Number(m[2]), text: words });
  }
  return lines.sort((a, b) => a.t - b.t);
}

async function getJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(8000) });
  if (!res.ok) return null;
  return res.json();
}

function pickBest(results, duration) {
  const synced = (results || []).filter((r) => r && r.syncedLyrics);
  if (!synced.length) return null;
  if (!duration) return synced[0];
  return synced.slice().sort((a, b) => Math.abs((a.duration || 0) - duration) - Math.abs((b.duration || 0) - duration))[0];
}

class Lyrics {
  constructor({ file }) {
    this.file = file;
    this.cache = {};
    try { this.cache = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch {}
    this.inflight = new Map();
  }

  save() {
    const keys = Object.keys(this.cache);
    if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete this.cache[k];
    try { fs.writeFileSync(this.file, JSON.stringify(this.cache)); } catch {}
  }

  // Returns [{ t, text }] or null.
  async find({ title, artist, album, duration }) {
    const key = `${artist}|${title}`.toLowerCase();
    const hit = this.cache[key];
    if (hit && (hit.lines || Date.now() - hit.at < MISS_TTL)) return hit.lines;
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = this.lookup({ title, artist, album, duration })
      .catch(() => undefined)
      .then((lines) => {
        this.inflight.delete(key);
        if (lines === undefined) return null;          // network trouble: don't cache
        this.cache[key] = { at: Date.now(), lines };
        this.save();
        return lines;
      });
    this.inflight.set(key, p);
    return p;
  }

  async lookup({ title, artist, album, duration }) {
    const t = clean(title), a = clean(artist);
    const tries = [];
    if (t && a) {
      const q = new URLSearchParams({ track_name: t, artist_name: a });
      if (album) q.set('album_name', album);
      if (duration) q.set('duration', String(Math.round(duration)));
      tries.push(async () => { const r = await getJson(`${API}/get?${q}`); return r && r.syncedLyrics ? r : null; });
      tries.push(async () => pickBest(await getJson(`${API}/search?${new URLSearchParams({ track_name: t, artist_name: a })}`), duration));
    }
    // YouTube-style "Artist - Song" titles.
    const dash = t.split(/\s+[-–—]\s+/);
    if (dash.length >= 2) {
      tries.push(async () => pickBest(await getJson(`${API}/search?${new URLSearchParams({ artist_name: dash[0], track_name: dash.slice(1).join(' ') })}`), duration));
    }
    if (t) tries.push(async () => pickBest(await getJson(`${API}/search?${new URLSearchParams({ q: a && dash.length < 2 ? `${a} ${t}` : t })}`), duration));

    for (const attempt of tries) {
      const r = await attempt();
      if (r && r.syncedLyrics) {
        const lines = parseLrc(r.syncedLyrics);
        if (lines.length) return lines;
      }
    }
    return null;
  }
}

module.exports = { Lyrics, parseLrc, clean };
