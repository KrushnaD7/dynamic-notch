// Tracks every Claude Code session (and generic activities) from hook events.
//
// States, most urgent first:
//   attention  Claude is blocked on you: permission prompt, a question, a plan to approve
//   working    a turn is running
//   done       the last turn finished (a "done" toast fires when entering this state)
//   waiting    Claude has been idle at the prompt for a while
//   idle       session open, nothing happened yet
const fs = require('fs');
const path = require('path');

const PRIORITY = { attention: 0, working: 1, done: 2, waiting: 3, idle: 4 };
const STALE_MS = 6 * 60 * 60 * 1000;      // forget sessions with no events (and no known pid) after 6h
const ACTIVITY_DONE_MS = 15 * 1000;       // generic activities linger briefly after finishing

const TOOL_VERBS = {
  Bash: 'Running', PowerShell: 'Running', Read: 'Reading', Write: 'Writing', Edit: 'Editing',
  MultiEdit: 'Editing', NotebookEdit: 'Editing', Grep: 'Searching', Glob: 'Finding files',
  WebFetch: 'Fetching', WebSearch: 'Searching the web', Agent: 'Running an agent', Task: 'Running an agent',
  TodoWrite: 'Planning', Skill: 'Using skill', Workflow: 'Running a workflow',
};
// Tools that stop and wait for the user — the session needs attention while they are open.
const ASKING_TOOLS = {
  AskUserQuestion: 'Has a question for you',
  ExitPlanMode: 'Plan ready for your review',
};

function oneLine(text, max = 80) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function toolLabel(name, input = {}) {
  const verb = TOOL_VERBS[name] || (name && name.startsWith('mcp__') ? 'Using ' + name.split('__')[1] : `Using ${name}`);
  const file = input.file_path || input.notebook_path || input.path;
  if (file) return `${verb} ${path.basename(String(file))}`;
  if (input.description) return `${verb}: ${oneLine(input.description, 50)}`;
  if (input.command) return `${verb} ${oneLine(input.command, 50)}`;
  if (input.pattern) return `${verb} “${oneLine(input.pattern, 40)}”`;
  if (input.query) return `${verb} “${oneLine(input.query, 40)}”`;
  if (input.url) return `${verb} ${oneLine(input.url, 50)}`;
  return verb;
}

function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

// Last assistant text in a transcript (JSONL). Reads only the tail of the file.
function lastAssistantText(transcriptPath) {
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        if (entry.type !== 'assistant' || !entry.message) continue;
        const content = entry.message.content;
        const text = Array.isArray(content)
          ? content.filter((c) => c.type === 'text').map((c) => c.text).join(' ')
          : String(content || '');
        if (text.trim()) return text;
      }
    } finally { fs.closeSync(fd); }
  } catch {}
  return '';
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

class SessionStore {
  constructor({ onChange, onToast, resolvePid, onTurn = () => {} }) {
    this.sessions = new Map();
    this.onChange = onChange;
    this.onToast = onToast;
    this.resolvePid = resolvePid;
    this.onTurn = onTurn;          // a finished Claude turn, for the daily recap
    this.pending = null;
  }

  changed() {
    // Coalesce bursts (PreToolUse/PostToolUse pairs) into one UI update.
    if (this.pending) return;
    this.pending = setTimeout(() => { this.pending = null; this.onChange(); }, 30);
  }

  get(id) { return this.sessions.get(id); }

  list() {
    return [...this.sessions.values()]
      .map((s) => ({ ...s }))
      .sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || b.updatedAt - a.updatedAt);
  }

  ensure(id, payload) {
    let s = this.sessions.get(id);
    if (!s) {
      const cwd = payload.cwd || '';
      s = {
        id, kind: 'claude', cwd,
        project: cwd ? path.basename(cwd) : 'Claude',
        account: (payload._island && payload._island.account) || 'main',
        state: 'idle', detail: 'Ready', prompt: '', lastMessage: '',
        turnStartedAt: null, finishedAt: null, lastDuration: null,
        updatedAt: Date.now(), pid: null,
        // Background runs (`claude -p`) report interactive=false; older hook versions send nothing.
        interactive: !(payload._island && payload._island.interactive === false),
      };
      this.sessions.set(id, s);
    }
    if (payload.cwd && payload.cwd !== s.cwd) { s.cwd = payload.cwd; s.project = path.basename(payload.cwd); }
    if (!s.pid && payload._island && payload._island.hookParentPid && !s.resolving) {
      s.resolving = true;
      this.resolvePid(id, payload._island.hookParentPid);
    }
    return s;
  }

  setPid(id, pid) {
    const s = this.sessions.get(id);
    if (!s) return;
    s.resolving = false;
    if (pid) s.pid = pid;
  }

  // ---------------------------------------------------------------- Claude Code hooks

  handleClaude(payload) {
    const id = payload.session_id;
    const event = payload.hook_event_name;
    if (!id || !event) return;

    if (event === 'SessionEnd') {
      if (this.sessions.delete(id)) this.changed();
      return;
    }

    const s = this.ensure(id, payload);
    const now = Date.now();
    const wasAttention = s.state === 'attention';
    s.updatedAt = now;

    switch (event) {
      case 'SessionStart':
        if (s.state !== 'working') { s.state = 'idle'; s.detail = 'Ready'; }
        break;

      case 'UserPromptSubmit':
        s.state = 'working';
        s.prompt = oneLine(payload.prompt, 120);
        s.detail = 'Thinking…';
        s.turnStartedAt = now;
        break;

      case 'PreToolUse': {
        if (!s.turnStartedAt) s.turnStartedAt = now;
        const asking = ASKING_TOOLS[payload.tool_name];
        if (asking) {
          this.needsAttention(s, asking, wasAttention);
        } else {
          s.state = 'working';
          s.detail = toolLabel(payload.tool_name, payload.tool_input || {});
        }
        break;
      }

      case 'PermissionRequest':
        if (!s.turnStartedAt) s.turnStartedAt = now;
        const desc = payload.tool_input && payload.tool_input.description;
        this.needsAttention(s, `Wants to use ${payload.tool_name}${desc ? `: ${oneLine(desc, 60)}` : ''}`, wasAttention, true);
        break;

      case 'PostToolUse':
        if (!s.turnStartedAt) s.turnStartedAt = now;
        s.state = 'working';
        if (ASKING_TOOLS[payload.tool_name] || wasAttention) s.detail = 'Thinking…';
        break;

      case 'Notification': {
        const type = payload.notification_type || '';
        const message = oneLine(payload.message, 90);
        if (type === 'idle_prompt' || /waiting for your input/i.test(message)) {
          if (s.state !== 'working') { s.state = 'waiting'; s.detail = 'Waiting for your next message'; }
        } else if (type === 'auth_success' || type.startsWith('quota_') || type === 'elicitation_complete') {
          // nothing to show
        } else if (type === 'permission_prompt' && wasAttention) {
          // already showing the (more specific) PermissionRequest
        } else {
          this.needsAttention(s, message || 'Needs your attention', wasAttention);
        }
        break;
      }

      case 'Stop': {
        const started = s.turnStartedAt || now;
        s.state = 'done';
        s.finishedAt = now;
        s.lastDuration = now - started;
        s.turnStartedAt = null;
        const text = payload.last_assistant_message || lastAssistantText(payload.transcript_path);
        s.lastMessage = oneLine(text, 160);
        s.detail = 'Finished';
        this.onToast({
          kind: 'done', source: 'claude', sessionId: id, project: s.project, account: s.account,
          interactive: s.interactive,
          title: `${s.project} is done`, subtitle: `Took ${formatDuration(s.lastDuration)}`,
          text: s.lastMessage, at: now,
        });
        this.onTurn({ account: s.account, project: s.project, cwd: s.cwd, start: started, end: now, interactive: s.interactive });
        break;
      }

      default:
        return;
    }
    this.changed();
  }

  needsAttention(s, message, wasAttention, permission = false) {
    s.state = 'attention';
    s.detail = message;
    if (!wasAttention) {
      this.onToast({
        kind: 'attention', source: s.kind, sessionId: s.id, project: s.project, account: s.account,
        permission, title: `${s.project} needs you`, subtitle: message, text: '', at: Date.now(),
      });
    }
  }

  // ---------------------------------------------------------------- generic activities
  // POST /activity { id, title, detail?, state: working|done|attention|error|end, progress? (0..1) }

  handleActivity(a) {
    if (!a || !a.id) return;
    const id = `activity:${a.id}`;
    if (a.state === 'end') { this.sessions.delete(id); this.changed(); return; }
    let s = this.sessions.get(id);
    const now = Date.now();
    if (!s) {
      s = { id, kind: 'activity', project: a.title || a.id, account: a.source || '', state: 'working',
        detail: '', prompt: '', lastMessage: '', turnStartedAt: a.startedAt || now, finishedAt: null, lastDuration: null,
        updatedAt: now, pid: null, icon: a.icon || 'bolt', url: a.url || null };
      this.sessions.set(id, s);
    }
    if (a.title) s.project = a.title;
    if (a.url) s.url = a.url;
    s.detail = a.detail || s.detail;
    s.progress = typeof a.progress === 'number' ? Math.max(0, Math.min(1, a.progress)) : s.progress;
    s.updatedAt = now;
    const state = a.state === 'error' ? 'attention' : (a.state || 'working');
    if (state === 'done' && s.state !== 'done') {
      s.state = 'done';
      s.finishedAt = now;
      s.lastDuration = now - (s.turnStartedAt || now);
      this.onToast({ kind: 'done', source: 'activity', icon: s.icon, sessionId: id, project: s.project,
        title: a.doneTitle || `${s.project} is done`,
        subtitle: a.detail || `Took ${formatDuration(s.lastDuration)}`, text: '', at: now });
      setTimeout(() => { if (this.sessions.get(id) === s && s.state === 'done') { this.sessions.delete(id); this.changed(); } }, ACTIVITY_DONE_MS);
    } else if (state === 'attention' && s.state !== 'attention') {
      this.needsAttention(s, a.detail || (a.state === 'error' ? 'Failed' : 'Needs your attention'), false);
    } else if (state !== 'done' && state !== 'attention') {
      s.state = state in PRIORITY ? state : 'working';
    }
    this.changed();
  }

  // ---------------------------------------------------------------- housekeeping

  dismiss(id) {
    const s = this.sessions.get(id);
    if (!s) return;
    if (s.kind === 'activity' || s.state === 'done' || s.state === 'waiting') {
      if (s.kind === 'activity') this.sessions.delete(id);
      else { s.state = 'idle'; s.detail = 'Ready'; }
      this.changed();
    }
  }

  clearIdle() {
    for (const [id, s] of this.sessions) {
      if (s.state !== 'working' && s.state !== 'attention') this.sessions.delete(id);
    }
    this.changed();
  }

  // Drop sessions whose claude.exe has exited (terminal closed without SessionEnd).
  sweep() {
    const now = Date.now();
    let dirty = false;
    for (const [id, s] of this.sessions) {
      if (s.kind !== 'claude') continue;
      const dead = s.pid ? !isAlive(s.pid) : now - s.updatedAt > STALE_MS;
      if (dead) { this.sessions.delete(id); dirty = true; }
    }
    if (dirty) this.changed();
  }

  demo() {
    const id = 'demo';
    this.handleClaude({ session_id: id, hook_event_name: 'UserPromptSubmit', cwd: 'C:\\demo\\my-project', prompt: 'Demo' });
    const s = this.sessions.get(id);
    s.turnStartedAt = Date.now() - 83000;
    setTimeout(() => {
      this.handleClaude({ session_id: id, hook_event_name: 'Stop', cwd: 'C:\\demo\\my-project',
        last_assistant_message: 'All 42 tests pass. I fixed the login redirect and added a regression test.' });
      setTimeout(() => { this.sessions.delete(id); this.changed(); }, 12000);
    }, 2500);
  }
}

module.exports = { SessionStore, formatDuration };
