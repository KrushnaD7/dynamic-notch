#!/usr/bin/env node
// Show any process in the island.
//
//   node scripts/island.js run "<title>" -- <command...>    run a command; island shows working, then done/failed
//   node scripts/island.js <working|done|error|end> <id> "<title>" ["<detail>"] [progress 0..1]
//   node scripts/island.js shelf <file...>                   park files on the island's shelf
//
// Example: node scripts/island.js run "Backend build" -- npm run build
const http = require('http');
const { spawn } = require('child_process');

const PORT = Number(process.env.ISLAND_PORT) || 47823;

function post(activity, route = '/activity') {
  return new Promise((resolve) => {
    const body = JSON.stringify(route === '/activity' ? { source: 'script', ...activity } : activity);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: route, method: 'POST', timeout: 1000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
    (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', resolve);
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.end(body);
  });
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === 'run') {
    const sep = rest.indexOf('--');
    const title = rest[0];
    const cmd = sep >= 0 ? rest.slice(sep + 1) : [];
    if (!title || !cmd.length) return usage();
    const id = `run-${process.pid}`;
    const started = Date.now();
    await post({ id, title, detail: cmd.join(' '), state: 'working' });
    const child = spawn(cmd.join(' '), { stdio: 'inherit', shell: true });
    child.on('exit', async (code) => {
      const secs = Math.round((Date.now() - started) / 1000);
      if (code === 0) await post({ id, title, detail: `Finished in ${secs}s`, state: 'done' });
      else await post({ id, title, detail: `Failed (exit ${code}) after ${secs}s`, state: 'error' });
      process.exit(code ?? 1);
    });
    return;
  }
  if (mode === 'shelf') {
    const path = require('path');
    if (!rest.length) return usage();
    await post({ paths: rest.map((p) => path.resolve(p)) }, '/shelf');
    return;
  }
  if (['working', 'done', 'error', 'end'].includes(mode)) {
    const [id, title, detail, progress] = rest;
    if (!id) return usage();
    await post({ id, title, detail, state: mode, progress: progress !== undefined ? Number(progress) : undefined });
    return;
  }
  usage();
}

function usage() {
  console.log('Usage:\n  node scripts/island.js run "<title>" -- <command...>\n  node scripts/island.js <working|done|error|end> <id> "<title>" ["<detail>"] [progress]\n  node scripts/island.js shelf <file...>');
  process.exit(1);
}

main();
