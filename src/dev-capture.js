// Developer aid: `electron . --capture=<dir>` plays scripted states into the island and
// saves a PNG of each, then quits. Lets the UI be checked without a real Claude session.
const fs = require('fs');
const path = require('path');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function runCapture({ win, store, send, dir }) {
  fs.mkdirSync(dir, { recursive: true });
  const shot = async (name) => {
    await wait(900); // let the morph animation settle
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG());
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const claude = (id, event, extra = {}) => store.handleClaude({
    session_id: id, hook_event_name: event, cwd: `C:\\Users\\me\\Projects\\${extra.project || id}`,
    _island: { account: extra.account || 'main' }, ...extra,
  });
  const media = (m) => send('media', m && { app: 'Spotify', canPrev: true, canNext: true, artKey: 'k', receivedAt: Date.now(), ...m });

  await shot('01-empty');

  media({ title: 'Blinding Lights', artist: 'The Weeknd', playing: true, position: 74, duration: 200 });
  await shot('02-music');

  claude('flowmatic', 'UserPromptSubmit', { prompt: 'fix the attendance report export' });
  claude('flowmatic', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'C:/x/attendance.service.ts' } });
  await shot('03-music+working');

  media(null);
  await shot('04-working-only');

  claude('school-erp', 'UserPromptSubmit', { prompt: 'add the fee receipt', account: 'CSMSS-ERP' });
  claude('school-erp', 'Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash', account: 'CSMSS-ERP' });
  await shot('05-attention-toast');
  await wait(7500);
  await shot('06-attention-compact');

  claude('school-erp', 'PostToolUse', { tool_name: 'Bash' });
  claude('cashout', 'UserPromptSubmit', { prompt: 'train the model' });
  store.sessions.get('cashout').turnStartedAt = Date.now() - 95000;
  claude('cashout', 'Stop', { last_assistant_message: 'Training finished: F1 0.91 on the holdout set. Model saved to models/cashout_v3.pkl.' });
  await shot('07-done-toast');

  media({ title: 'Blinding Lights', artist: 'The Weeknd', playing: true, position: 74, duration: 200 });
  store.handleActivity({ id: 'build', title: 'npm run build', detail: 'Compiling 412 modules', state: 'working', progress: 0.62, source: 'script' });
  await wait(300);
  await js('window.__islandDebug.expand(true)');
  await shot('08-expanded');

  media(null);
  for (const id of [...store.sessions.keys()]) store.sessions.delete(id);
  store.changed();
  await js('window.__islandDebug.expand(true)');
  await shot('09-expanded-empty');

  await js('window.__islandDebug.expand(false)');
  await wait(600);
  await dragTest({ win, send, js });
}

// Drives a mouse drag with synthetic input (screen-consistent while the window moves),
// then a Ctrl-hold, and logs what happened.
async function dragTest({ win, send, js }) {
  const [x0, y0] = win.getPosition();
  const start = { x: x0 + 280, y: y0 + 25 };       // centre of the compact pill, in screen DIP
  const at = (sx, sy, type, extra = {}) => {
    const [wx, wy] = win.getPosition();
    win.webContents.sendInputEvent({ type, x: sx - wx, y: sy - wy, globalX: sx, globalY: sy, button: 'left', clickCount: 1, ...extra });
  };
  at(start.x, start.y, 'mouseMove');
  await wait(100);
  at(start.x, start.y, 'mouseDown');
  for (let i = 1; i <= 10; i++) { at(start.x + i * 25, start.y + i * 12, 'mouseMove'); await wait(30); }
  at(start.x + 250, start.y + 120, 'mouseUp');
  await wait(400);
  const [x1, y1] = win.getPosition();
  console.log(`[drag] window moved by (${x1 - x0}, ${y1 - y0}); expected about (250, 120)`);

  // Ctrl held with the mouse over the pill -> ghost.
  at(start.x + 250, start.y + 120, 'mouseMove');
  send('ctrl', true);
  await wait(200);
  console.log(`[ctrl] down -> ghost=${await js("document.getElementById('island').classList.contains('ghost')")}`);
  send('ctrl', false);
  await wait(200);
  console.log(`[ctrl] up   -> ghost=${await js("document.getElementById('island').classList.contains('ghost')")}`);
}

module.exports = { runCapture };
