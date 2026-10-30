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
}

module.exports = { runCapture };
