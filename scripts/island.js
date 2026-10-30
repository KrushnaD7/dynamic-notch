#!/usr/bin/env node
// Show any process in the island.
//
//   node scripts/island.js run "<title>" -- <command...>    run a command; island shows working, then done/failed
//   node scripts/island.js <working|done|error|end> <id> "<title>" ["<detail>"] [progress 0..1]
//
// Example: node scripts/island.js run "Backend build" -- npm run build
const http = require('http');
const { spawn } = require('child_process');

const PORT = Number(process.env.ISLAND_PORT) || 47823;

function post(activity) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ source: 'script', ...activity });
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/activity', method: 'POST', timeout: 1000,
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
  if (['working', 'done', 'error', 'end'].includes(mode)) {
    const [id, title, detail, progress] = rest;
    if (!id) return usage();
    await post({ id, title, detail, state: mode, progress: progress !== undefined ? Number(progress) : undefined });
    return;
  }
  usage();
}

function usage() {
  console.log('Usage:\n  node scripts/island.js run "<title>" -- <command...>\n  node scripts/island.js <working|done|error|end> <id> "<title>" ["<detail>"] [progress]');
  process.exit(1);
}

main();
