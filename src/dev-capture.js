// Developer aid: `electron . --capture=<dir>` plays scripted states into the island and
// saves a PNG of each, then quits. Lets the UI be checked without a real Claude session.
// Runs with its own temporary data folder (see main.js), so nothing real is touched.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Stands in for the hook's open HTTP response.
function fakeResponse(log) {
  const res = new EventEmitter();
  res.writeHead = () => {};
  res.end = (body) => log.push(body);
  return res;
}

async function runCapture({ win, store, send, broker, usage, shelf, recap, pushAll, drag, dir }) {
  fs.mkdirSync(dir, { recursive: true });
  const shot = async (name) => {
    await wait(900); // let the morph animation settle
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG());
  };
  const js = (code) => win.webContents.executeJavaScript(code);
  const claude = (id, event, extra = {}) => store.handleClaude({
    session_id: id, hook_event_name: event, cwd: extra.cwd || `C:\\Users\\me\\Projects\\${extra.project || id}`,
    _island: { account: extra.account || 'main', interactive: true }, ...extra,
  });
  const media = (m) => send('media', m && { app: 'Spotify', canPrev: true, canNext: true, artKey: 'k', album: '', receivedAt: Date.now(), ...m });

  // Quiet test run: no chimes, no voice.
  send('settings', { sounds: false, speak: false, lyrics: true, glow: true, visualizer: true, tab: 'now' });
  await shot('01-quiet');

  // Music with live lyrics and real-looking levels.
  media({ title: 'Blinding Lights', artist: 'The Weeknd', playing: true, position: 50, duration: 200 });
  send('lyrics', { key: 'k', lines: [{ t: 40, text: 'I said, ooh, I\'m blinded by the lights' }, { t: 49.5, text: 'I look around and Sin City\'s cold and empty' }, { t: 56, text: 'No one\'s around to judge me' }] });
  const levels = setInterval(() => send('levels', [0.4 + Math.random() * 0.6, Math.random(), Math.random() * 0.8, Math.random() * 0.6, Math.random() * 0.4]), 33);
  await shot('02-music-lyrics');

  claude('flowmatic', 'UserPromptSubmit', { prompt: 'fix the attendance report export' });
  claude('flowmatic', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: 'C:/x/attendance.service.ts' } });
  await shot('03-music+working');

  // Permission request -> Allow / Deny right in the island.
  const replies = [];
  const permPayload = { session_id: 'school-erp', hook_event_name: 'PermissionRequest', cwd: 'C:\\Users\\me\\Projects\\school-erp',
    tool_name: 'Bash', tool_input: { command: 'npm run test -- --runInBand fees', description: 'Run the fee module tests' },
    permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run test:*' }], behavior: 'allow', destination: 'localSettings' }],
    _island: { account: 'CSMSS-ERP', interactive: true } };
  claude('school-erp', 'UserPromptSubmit', { prompt: 'add the fee receipt', account: 'CSMSS-ERP' });
  store.handleClaude(permPayload);
  broker.add(permPayload, fakeResponse(replies));
  await shot('04-permission-toast');

  // Usage for the meters (+ a warning toast for CSMSS-ERP later).
  const in2h = Math.round(Date.now() / 1000) + 7200, in4d = Math.round(Date.now() / 1000) + 4 * 86400;
  usage.update({ account: 'main', rate_limits: { five_hour: { used_percentage: 34, resets_at: in2h }, seven_day: { used_percentage: 52, resets_at: in4d } } });
  usage.update({ account: 'Tayade-Sir', rate_limits: { five_hour: { used_percentage: 8, resets_at: in2h }, seven_day: { used_percentage: 19, resets_at: in4d } } });

  await js('window.__islandDebug.expand(true, "now")');
  await shot('05-expanded-now');

  // Answer from the island: the hook gets "allow".
  const permId = broker.list()[0] && broker.list()[0].id;
  await js(`document.querySelector('[data-perm="${permId}"][data-choice="allow"]').click()`);
  await wait(200);
  console.log(`[permission] hook received: ${replies[0] || '(nothing)'}`);
  claude('school-erp', 'PostToolUse', { tool_name: 'Bash', account: 'CSMSS-ERP' });
  await js('window.__islandDebug.expand(false)');

  usage.update({ account: 'CSMSS-ERP', rate_limits: { five_hour: { used_percentage: 86, resets_at: in2h }, seven_day: { used_percentage: 71, resets_at: in4d } } });
  await shot('06-usage-warning');
  await wait(8500);

  // A finished task (spoken aloud normally) and a deploy.
  claude('cashout', 'UserPromptSubmit', { prompt: 'train the model' });
  store.sessions.get('cashout').turnStartedAt = Date.now() - 95000;
  claude('cashout', 'Stop', { last_assistant_message: 'Training finished: F1 0.91 on the holdout set. Model saved to models/cashout_v3.pkl.' });
  await shot('07-done-toast');
  await wait(6500);
  store.handleActivity({ id: 'deploy-1', title: 'csmss ERP backend', detail: 'Deploying → Csmss-ERP / production', state: 'working', icon: 'rocket', source: 'deploy', startedAt: Date.now() - 64000 });
  await wait(300);

  // Shelf with a few files.
  const root = path.join(__dirname, '..');
  await shelf.add([path.join(root, 'README.md'), path.join(root, 'assets', 'icon.png'), path.join(root, 'src'), path.join(root, 'package.json')]);
  await js('window.__islandDebug.expand(true, "shelf")');
  await shot('08-shelf');

  // Recap data for Today.
  recap.song({ title: 'Blinding Lights', artist: 'The Weeknd' });
  recap.song({ title: 'Save Your Tears', artist: 'The Weeknd' });
  recap.turn({ account: 'main', project: 'flowmatic', cwd: 'C:\\Users\\me\\Projects\\flowmatic', start: Date.now() - 50 * 60000, end: Date.now() - 12 * 60000, interactive: true });
  recap.turn({ account: 'CSMSS-ERP', project: 'school-erp', cwd: 'C:\\Users\\me\\Projects\\school-erp', start: Date.now() - 40 * 60000, end: Date.now() - 20 * 60000, interactive: true });
  recap.deploy({ repo: 'x/csmss-erp-backend', env: 'production', ok: true });
  pushAll();

  await js('window.__islandDebug.expand(true, "launch")');
  await shot('09-launch');
  await js('window.__islandDebug.expand(true, "today")');
  await shot('10-today');

  await js('window.__islandDebug.expand(false)');
  send('toast', { kind: 'recap', sessionId: null, title: 'Your day with Claude', summary: recap.summary(), at: Date.now() });
  await shot('11-recap-toast');

  clearInterval(levels);
  await js('window.__islandDebug.expand(false)');
  await wait(600);
  await dragTest({ win, drag });
}

// Exercises the drag logic in the main process directly (synthetic mouse input gets mixed up
// with the real cursor whenever it is over the window). pill = the compact pill's size.
async function dragTest({ win, drag }) {
  const { screen } = require('electron');
  const b = screen.getPrimaryDisplay().bounds;
  const W = win.getBounds().width, H = win.getBounds().height;
  const home = { x: Math.round(b.x + (b.width - W) / 2), y: b.y };
  const pill = { w: 76, h: 20 };
  const glide = () => wait(450);
  const pos = () => win.getPosition();
  const run = async (from, steps, dx, dy) => {
    win.setBounds({ ...from, width: W, height: H });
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
