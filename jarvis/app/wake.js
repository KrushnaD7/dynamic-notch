const spec = require("./wake.json");
const clean = (raw) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/[,.!?]+/g, "")
    .replace(/\s+/g, " ");
const phrases = new Map(
  Object.entries(spec.commands).flatMap(([command, said]) =>
    said.map((phrase) => [phrase, command]),
  ),
);
// Names Windows speech can say. The recognizer's grammar and this listener
// use the same list, so only an installed app is ever heard as one.
function speakable(names) {
  const list = names
    .map((name) =>
      String(name)
        .toLowerCase()
        .replace(/\([^)]*\)/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim(),
    )
    .filter((name) => /[a-z]{3}/.test(name) && name.split(" ").length < 5);
  return [...new Set(list)].slice(0, 200);
}
const verbs = {
  open: ["open", "launch", "start"],
  close: ["close"],
  "switch to": ["switch to", "go to"],
  minimize: ["minimize"],
  maximize: ["maximize"],
};
const suffixes = {
  open: ["kholo", "khol do", "open karo"],
  close: ["band karo", "band kar do", "close karo"],
};
class Listener {
  until = 0;
  constructor(apps = []) {
    this.apps = new Set(apps);
  }
  // The command a phrase stands for: a listed one, an app by name, or a level.
  command(s) {
    if (phrases.has(s)) return phrases.get(s);
    const level =
      /^(?:set )?(?:the )?(volume|brightness) (?:to )?(\d{1,3})(?: percent)?$/.exec(s);
    if (level && Number(level[2]) <= 100) return level[1] + " " + level[2];
    for (const [verb, said] of Object.entries(verbs))
      for (const start of said)
        if (s.startsWith(start + " ") && this.apps.has(s.slice(start.length + 1)))
          return verb + " " + s.slice(start.length + 1);
    for (const [verb, said] of Object.entries(suffixes))
      for (const end of said)
        if (s.endsWith(" " + end) && this.apps.has(s.slice(0, -end.length - 1)))
          return verb + " " + s.slice(0, -end.length - 1);
  }
  hear(raw, now = Date.now(), requirePrefix = false) {
    let s = clean(raw);
    const prefix = spec.wake.find((p) => s === p || s.startsWith(p + " "));
    if (prefix) s = s.slice(prefix.length).trim();
    const command = this.command(s);
    if (command === "stop") return "stop";
    if (!prefix && (requirePrefix || now >= this.until)) return;
    if (command === "sleep") {
      this.until = 0;
      return command;
    }
    if (!command && (!prefix || s)) return;
    this.until = now + 30000;
    return command || "wake";
  }
  // A phrase heard without enough confidence never runs. Stop still stops.
  // A command said with the wake words is named back, so the person can say
  // it again. Anything else, such as noise near the wake words, is ignored.
  doubt(raw) {
    const s = clean(raw);
    const prefix = spec.wake.find((p) => s.startsWith(p + " "));
    const command = this.command(prefix ? s.slice(prefix.length).trim() : s);
    if (command === "stop") return "stop";
    if (prefix && command) return command;
  }
}
module.exports = { Listener, speakable, verbs, suffixes };
