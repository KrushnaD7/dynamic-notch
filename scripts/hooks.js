// Adds (or removes) the Dynamic Island hooks and status line in every Claude Code settings file:
// ~/.claude/settings.json plus each `mc` profile in ~/.claude-profiles/<name>/settings.json.
// Existing hooks are kept; only entries pointing at island-hook.js are touched. The status line
// is only set when the file has none (or already has ours).
// Usage: node scripts/hooks.js install | uninstall
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOKS_DIR = path.resolve(__dirname, '..', 'hooks').replace(/\\/g, '/');
const COMMAND = `node "${HOOKS_DIR}/island-hook.js"`;
const STATUS_COMMAND = `node "${HOOKS_DIR}/island-statusline.js"`;
const MARKER = 'island-hook.js';
const STATUS_MARKER = 'island-statusline.js';
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SessionEnd'];
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse', 'PermissionRequest']);
// PermissionRequest waits for your Allow / Deny on the island (up to 30 min in a terminal).
const TIMEOUTS = { PermissionRequest: 1900 };

function settingsFiles() {
  const home = os.homedir();
  const files = [path.join(home, '.claude', 'settings.json')];
  const profiles = path.join(home, '.claude-profiles');
  if (fs.existsSync(profiles)) {
    for (const name of fs.readdirSync(profiles)) {
      const f = path.join(profiles, name, 'settings.json');
      if (fs.existsSync(f)) files.push(f);
    }
  }
  return files;
}

function isOurs(group) {
  return (group.hooks || []).some((h) => typeof h.command === 'string' && h.command.includes(MARKER));
}

function apply(file, mode) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{}';
  const settings = JSON.parse(text || '{}');
  settings.hooks = settings.hooks || {};
  const notes = [];

  for (const event of EVENTS) {
    const groups = (settings.hooks[event] || []).filter((g) => !isOurs(g));
    if (mode === 'install') {
      const group = { hooks: [{ type: 'command', command: COMMAND, timeout: TIMEOUTS[event] || 5 }] };
      if (TOOL_EVENTS.has(event)) group.matcher = '*';
      groups.push(group);
    }
    if (groups.length) settings.hooks[event] = groups;
    else delete settings.hooks[event];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;

  const current = settings.statusLine && settings.statusLine.command;
  const oursNow = typeof current === 'string' && current.includes(STATUS_MARKER);
  if (mode === 'install') {
    if (!current || oursNow) settings.statusLine = { type: 'command', command: STATUS_COMMAND, padding: 0 };
    else notes.push('kept your own status line (usage meters need ours)');
  } else if (oursNow) {
    delete settings.statusLine;
  }

  const next = JSON.stringify(settings, null, 2) + '\n';
  if (next === text) return ['unchanged', notes];
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.island-backup`);
  fs.writeFileSync(file, next);
  return [mode === 'install' ? 'installed' : 'removed', notes];
}

const mode = process.argv[2];
if (mode !== 'install' && mode !== 'uninstall') {
  console.error('Usage: node scripts/hooks.js install | uninstall');
  process.exit(1);
}
for (const file of settingsFiles()) {
  try {
    const [result, notes] = apply(file, mode);
    console.log(`${result.padEnd(9)} ${file}${notes.length ? `  (${notes.join('; ')})` : ''}`);
  } catch (e) { console.error(`FAILED    ${file}: ${e.message}`); }
}
