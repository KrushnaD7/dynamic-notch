// Holds Claude's open permission requests while the hook waits for an answer.
// The hook's HTTP request stays open; we reply with { decision } when you press a button, or
// { decision: null } when the question was answered in the terminal (Claude moved on).
let nextId = 1;

function summarize(tool, input = {}) {
  if (input.command) return String(input.command);
  if (input.file_path) return String(input.file_path);
  if (input.url) return String(input.url);
  if (input.query) return String(input.query);
  if (input.pattern) return String(input.pattern);
  if (input.description) return String(input.description);
  return tool;
}

class PermissionBroker {
  constructor({ onChange }) {
    this.pending = new Map();
    this.onChange = onChange;
  }

  list() {
    return [...this.pending.values()].map(({ res, ...p }) => p);
  }

  forSession(sessionId) {
    return this.list().filter((p) => p.sessionId === sessionId);
  }

  add(payload, res) {
    const id = String(nextId++);
    const input = payload.tool_input || {};
    const entry = {
      id,
      sessionId: payload.session_id,
      tool: payload.tool_name || 'Tool',
      summary: summarize(payload.tool_name, input).replace(/\s+/g, ' ').slice(0, 300),
      description: input.description ? String(input.description).slice(0, 140) : '',
      canAlways: Array.isArray(payload.permission_suggestions) && payload.permission_suggestions.length > 0,
      suggestions: payload.permission_suggestions || [],
      interactive: !!(payload._island && payload._island.interactive),
      at: Date.now(),
      res,
    };
    this.pending.set(id, entry);
    // The hook gave up (timeout) or Claude killed it: forget the request.
    res.on('close', () => {
      if (this.pending.get(id) === entry) { this.pending.delete(id); this.onChange(); }
    });
    this.onChange();
    return entry;
  }

  decide(id, choice) {
    const p = this.pending.get(id);
    if (!p) return false;
    let decision;
    if (choice === 'deny') {
      decision = { behavior: 'deny', message: 'Denied from the Dynamic Island.' };
    } else {
      decision = { behavior: 'allow' };
      if (choice === 'always' && p.suggestions.length) decision.updatedPermissions = p.suggestions;
    }
    this.reply(p, decision);
    return true;
  }

  // Claude moved on (answered in the terminal, new prompt, turn ended): release waiting hooks.
  releaseSession(sessionId) {
    let any = false;
    for (const p of this.pending.values()) {
      if (p.sessionId === sessionId) { this.reply(p, null); any = true; }
    }
    return any;
  }

  reply(p, decision) {
    this.pending.delete(p.id);
    try {
      p.res.writeHead(200, { 'Content-Type': 'application/json' });
      p.res.end(JSON.stringify({ decision }));
    } catch {}
    this.onChange();
  }
}

module.exports = { PermissionBroker };
