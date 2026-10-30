#!/usr/bin/env node
// Claude Code hook -> Dynamic Island.
// Reads the hook payload from stdin and forwards it to the island's local server.
// It must never slow Claude down or show errors: silent, always exit 0.
//
// PermissionRequest is special: the hook waits for you to press Allow / Deny on the island and
// prints the decision. Claude shows its normal terminal prompt at the same time, so answering
// in the terminal still works; whichever answer comes first wins.
const http = require('http');
const path = require('path');

const PORT = Number(process.env.ISLAND_PORT) || 47823;
// `cli` = interactive terminal. Background runs (`claude -p`, SDK) have no prompt to fall back
// on, so they only wait briefly before Claude's default (deny) applies.
const INTERACTIVE = process.env.CLAUDE_CODE_ENTRYPOINT === 'cli';
const PERMISSION_WAIT_MS = INTERACTIVE ? 30 * 60 * 1000 : 45 * 1000;

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { raw += c; });
process.stdin.on('end', send);

function send() {
  let payload;
  try { payload = JSON.parse(raw || '{}'); } catch { payload = { raw }; }

  const configDir = process.env.CLAUDE_CONFIG_DIR;
  payload._island = {
    hookParentPid: process.ppid,
    // `mc` runs each account from ~/.claude-profiles/<name>; plain `claude` is the main account.
    account: configDir ? path.basename(configDir) : 'main',
    interactive: INTERACTIVE,
    sentAt: Date.now(),
  };

  const isPermission = payload.hook_event_name === 'PermissionRequest';
  const waitMs = isPermission ? PERMISSION_WAIT_MS : 800;
  setTimeout(() => process.exit(0), waitMs + 700).unref();

  const body = JSON.stringify(payload);
  const req = http.request({
    host: '127.0.0.1', port: PORT, path: isPermission ? '/permission' : '/claude', method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    timeout: waitMs,
  }, (res) => {
    let out = '';
    res.setEncoding('utf8');
    res.on('data', (c) => { out += c; });
    res.on('end', () => {
      if (isPermission) printDecision(out);
      process.exit(0);
    });
  });
  req.on('error', () => process.exit(0));      // island not running: ignore
  req.on('timeout', () => { req.destroy(); process.exit(0); });
  req.end(body);
}

function printDecision(text) {
  let decision = null;
  try { decision = JSON.parse(text).decision; } catch {}
  if (!decision || (decision.behavior !== 'allow' && decision.behavior !== 'deny')) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PermissionRequest', decision },
  }));
}
