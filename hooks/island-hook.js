#!/usr/bin/env node
// Claude Code hook -> Dynamic Island.
// Reads the hook payload from stdin and forwards it to the island's local server.
// It must never slow Claude down or show errors: short timeout, silent, always exit 0.
const http = require('http');
const path = require('path');

const PORT = Number(process.env.ISLAND_PORT) || 47823;

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', send);
setTimeout(() => process.exit(0), 1500).unref();

function send() {
  let payload;
  try { payload = JSON.parse(raw || '{}'); } catch { payload = { raw }; }

  // Extra context the hook payload does not carry.
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  payload._island = {
    hookParentPid: process.ppid,
    // `mc` runs each account from ~/.claude-profiles/<name>; plain `claude` is the main account.
    account: configDir ? path.basename(configDir) : 'main',
    sentAt: Date.now(),
  };

  const body = JSON.stringify(payload);
  const req = http.request({
    host: '127.0.0.1', port: PORT, path: '/claude', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    timeout: 800,
  }, (res) => { res.resume(); res.on('end', () => process.exit(0)); });
  req.on('error', () => process.exit(0));      // island not running: ignore
  req.on('timeout', () => { req.destroy(); process.exit(0); });
  req.end(body);
}
