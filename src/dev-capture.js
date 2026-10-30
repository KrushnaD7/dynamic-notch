// Developer aid: `electron . --capture=<dir>` plays scripted states into the island and
// saves a PNG of each, then quits. Lets the UI be checked without a real Claude session.
const fs = require('fs');
const path = require('path');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function runCapture({ win, store, send, drag, dir }) {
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
  await dragTest({ win, drag });
}

// Exercises the drag logic in the main process directly (synthetic mouse input gets mixed up
// with the real cursor whenever it is over the window). pill = the compact pill's size.
async function dragTest({ win, drag }) {
  const { screen } = require('electron');
  const b = screen.getPrimaryDisplay().bounds;
  const home = { x: Math.round(b.x + (b.width - 560) / 2), y: b.y };
  const pill = { w: 76, h: 20 };
  const glide = () => wait(450);
  const pos = () => win.getPosition();
  const run = async (from, steps, dx, dy) => {
    win.setBounds({ ...from, width: 560, height: 460 });
    drag.dragStart();
    for (let i = 1; i <= steps; i++) drag.dragMove((dx * i) / steps, (dy * i) / steps, pill);
    drag.dragEnd();
    await glide();
    return pos();
  };
  const report = (name, [x, y], want) =>
    console.log(`[${name}] ended at (${x}, ${y}); want ${want.label} (${want.x}, ${want.y}) -> ${x === want.x && y === want.y ? 'PASS' : 'FAIL'}`);

  const mid = { x: home.x, y: b.y + 200 };
  report('drop in middle', await run(home, 10, 0, 200), { ...mid, label: 'stays put' });
  for (const [edge, dx, dy] of [['left', -3000, 0], ['right', 3000, 0], ['bottom', 0, 3000], ['top', 0, -3000]]) {
    report(`bump ${edge}`, await run(mid, 30, dx, dy), { ...home, label: 'home' });
  }
  report('slide along top from home', await run(home, 10, 300, 0), { x: home.x + 300, y: home.y, label: 'moved, not home' });
  report('drop near top centre', await run({ x: home.x + 200, y: b.y + 100 }, 10, -190, -95), { ...home, label: 'snap home' });
}

module.exports = { runCapture };
