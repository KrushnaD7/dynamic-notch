// Adds (or removes) the Dynamic Island hooks in every Claude Code settings file:
// ~/.claude/settings.json plus each `mc` profile in ~/.claude-profiles/<name>/settings.json.
// Existing hooks are kept; only entries pointing at island-hook.js are touched.
// Usage: node scripts/hooks.js install | uninstall
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOOK_SCRIPT = path.resolve(__dirname, '..', 'hooks', 'island-hook.js').replace(/\\/g, '/');
const COMMAND = `node "${HOOK_SCRIPT}"`;
const MARKER = 'island-hook.js';
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Notification', 'Stop', 'SessionEnd'];
const TOOL_EVENTS = new Set(['PreToolUse', 'PostToolUse']);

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

  for (const event of EVENTS) {
    const groups = (settings.hooks[event] || []).filter((g) => !isOurs(g));
    if (mode === 'install') {
      const group = { hooks: [{ type: 'command', command: COMMAND, timeout: 5 }] };
      if (TOOL_EVENTS.has(event)) group.matcher = '*';
      groups.push(group);
    }
    if (groups.length) settings.hooks[event] = groups;
    else delete settings.hooks[event];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;

  const next = JSON.stringify(settings, null, 2) + '\n';
  if (next === text) return 'unchanged';
  if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.island-backup`);
  fs.writeFileSync(file, next);
  return mode === 'install' ? 'installed' : 'removed';
}

const mode = process.argv[2];
if (mode !== 'install' && mode !== 'uninstall') {
  console.error('Usage: node scripts/hooks.js install | uninstall');
  process.exit(1);
}
for (const file of settingsFiles()) {
  try { console.log(`${apply(file, mode).padEnd(9)} ${file}`); }
  catch (e) { console.error(`FAILED    ${file}: ${e.message}`); }
}
