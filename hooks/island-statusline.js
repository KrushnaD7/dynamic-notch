#!/usr/bin/env node
// Claude Code status line -> Dynamic Island.
// Claude passes session data (including your 5-hour / weekly usage) on stdin. We forward the
// usage to the island and print a short status line for the terminal.
const http = require('http');
const path = require('path');

const PORT = Number(process.env.ISLAND_PORT) || 47823;
const account = process.env.CLAUDE_CONFIG_DIR ? path.basename(process.env.CLAUDE_CONFIG_DIR) : 'main';

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', () => {
  let data = {};
  try { data = JSON.parse(raw || '{}'); } catch {}
  process.stdout.write(statusLine(data));
  forward(data);
});
setTimeout(() => process.exit(0), 1200).unref();

function statusLine(d) {
  const dim = (s) => `\x1b[2m${s}\x1b[22m`;
  const pct = (n) => {
    const v = Math.round(n);
    const color = v >= 90 ? 31 : v >= 70 ? 33 : 32;
    return `\x1b[${color}m${v}%\x1b[39m`;
  };
  const parts = [`\x1b[38;2;217;119;87m✻\x1b[39m ${account}`];
  if (d.model && d.model.display_name) parts.push(dim(d.model.display_name));
  const rl = d.rate_limits || {};
  if (rl.five_hour && typeof rl.five_hour.used_percentage === 'number') parts.push(`5h ${pct(rl.five_hour.used_percentage)}`);
  if (rl.seven_day && typeof rl.seven_day.used_percentage === 'number') parts.push(`week ${pct(rl.seven_day.used_percentage)}`);
  const ctx = d.context_window && d.context_window.used_percentage;
  if (typeof ctx === 'number') parts.push(dim(`ctx ${Math.round(ctx)}%`));
  return parts.join(dim(' · '));
}

function forward(d) {
  const body = JSON.stringify({
    account,
    session_id: d.session_id,
    rate_limits: d.rate_limits || null,
    model: d.model && d.model.display_name,
    context: d.context_window && d.context_window.used_percentage,
    at: Date.now(),
  });
  const req = http.request({
    host: '127.0.0.1', port: PORT, path: '/status', method: 'POST', timeout: 400,
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  }, (res) => { res.resume(); res.on('end', () => process.exit(0)); });
  req.on('error', () => process.exit(0));
  req.on('timeout', () => { req.destroy(); process.exit(0); });
  req.end(body);
}
