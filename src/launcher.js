// Opens a new terminal running Claude on a chosen account, in a chosen folder.
// Uses the `mc` tool when it is installed (each account = a profile), plain `claude` otherwise.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MC = path.join(os.homedir(), 'Projects', 'multi-claude', 'mc.ps1');

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'`; }

function openClaude({ account = 'main', cwd }) {
  const dir = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
  let run;
  if (fs.existsSync(MC)) run = `& ${psQuote(MC)} ${psQuote(account)}`;
  else if (account === 'main') run = 'claude';
  else run = `$env:CLAUDE_CONFIG_DIR = ${psQuote(path.join(os.homedir(), '.claude-profiles', account))}; claude`;
  const command = `Set-Location -LiteralPath ${psQuote(dir)}; ${run}`;
  // `start` gives it its own window in your default terminal (Windows Terminal).
  // The command line is built by hand: cmd needs `start ""` and the -Command text in one quoted piece.
  spawn('cmd.exe', [`/c start "" pwsh -NoLogo -NoExit -ExecutionPolicy Bypass -Command "${command}"`], {
    detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true,
  }).unref();
}

module.exports = { openClaude };
