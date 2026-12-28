const { BrowserWindow, ipcMain, app, shell } = require("electron");
const path = require("node:path"),
  fs = require("node:fs"),
  { promisify } = require("node:util"),
  { spawn, execFile } = require("node:child_process");

const {
  translateCommand,
  search,
  splitCommand,
  followUp,
} = require("./jiwa-commands");
function chrome() {
  for (const key of ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]) {
    const root = process.env[key];
    if (!root) continue;
    const exe = path.join(
      root,
      "Google",
      "Chrome",
      "Application",
      "chrome.exe",
    );
    if (fs.existsSync(exe)) return exe;
  }
  throw Error("Chrome installation not found.");
}
// Open a page in Chrome and say where it opened. chrome() only knows the
// Windows install folders. macOS finds Chrome by name, and without Chrome the
// page opens in the default browser, as it does on Linux.
async function openPage(url, platform = process.platform) {
  if (platform === "win32") {
    await new Promise((resolve, reject) => {
      const child = spawn(chrome(), ["--new-tab", url], {
        stdio: "ignore",
        detached: true,
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
    return "Chrome";
  }
  if (platform === "darwin")
    try {
      await promisify(execFile)("/usr/bin/open", ["-a", "Google Chrome", url]);
      return "Chrome";
    } catch {
      // Chrome isn't installed. The default browser will do.
    }
  await shell.openExternal(url);
  return "your browser";
}
// PowerShell can't read scripts inside the app archive. They ship unpacked.
const script = (name) =>
  path
    .join(__dirname, name)
    .replace("app.asar" + path.sep, "app.asar.unpacked" + path.sep);
const windows = process.platform === "win32";
// The offline Freefall test needs the developer's Python environment.
const labPython = path.resolve(__dirname, "../../.jiwa-env/Scripts/python.exe");
function start(adapter) {
  const { nativeTheme } = require("electron");
  const themePath = path.join(app.getPath("userData"), "jiwa-theme.txt");
  const themes = ["system", "dark", "light"];
  try {
    const t = fs.readFileSync(themePath, "utf8");
    if (themes.includes(t)) nativeTheme.themeSource = t;
  } catch {}
  // A soft chime tells the person Jarvis heard them, like a smart speaker.
  const soundPath = path.join(app.getPath("userData"), "jiwa-sound.txt");
  let sound = true;
  try {
    sound = fs.readFileSync(soundPath, "utf8") !== "off";
  } catch {}
  let listener,
    wakeState = "off",
    // "live" or "local" while the person wants Hey Jarvis. An AI voice session
    // pauses the listener; it comes back when that session ends.
    wakeMode = null,
    idle,
    pending = false;
  const state = () => ({
    ...adapter.state(),
    theme: nativeTheme.themeSource,
    wake: wakeState,
    // On, even while it starts or makes way for a task.
    wakeOn: !!wakeMode,
    wakeKind: wakeMode,
    micMuted,
    sound,
    speak: speak ?? !!adapter.state().jarvisVoice,
    recent: adapter.recent?.() || [],
    // Hey Jarvis, dictation and spoken replies use Windows speech.
    windows,
    lab: windows && fs.existsSync(labPython),
  });
  let chimed = 0;
  function chime(kind = "on") {
    if (!sound || pulse.isDestroyed()) return;
    const now = Date.now();
    // Hey Jarvis followed by the voice session starting is one moment, one sound.
    if (kind === "on" && now - chimed < 1500) return;
    chimed = now;
    pulse.webContents.send("jiwa:chime", kind);
  }
  // Hey Jarvis stays on between runs once someone turned it on, until they
  // turn it off with its own button.
  const wakePath = path.join(app.getPath("userData"), "jiwa-wake.txt");
  function saveWake(value) {
    try {
      fs.writeFileSync(wakePath, value);
    } catch {}
  }
  // Known before the window paints, so it never opens as if for the first time.
  if (windows)
    try {
      const saved = fs.readFileSync(wakePath, "utf8").trim();
      if (["live", "local"].includes(saved)) wakeMode = saved;
    } catch {}
  // The apps Hey Jarvis knows by name, for the speech process to read.
  const namesPath = path.join(app.getPath("userData"), "jarvis-names.json");
  function names(list) {
    const text = JSON.stringify({ apps: require("./wake").speakable(list) });
    try {
      if (fs.existsSync(namesPath) && fs.readFileSync(namesPath, "utf8") === text)
        return;
      fs.writeFileSync(namesPath, text);
    } catch {
      return;
    }
    // Listening already, without these names: start again with them.
    if (listener && !["awake", "starting"].includes(wakeState)) {
      disableWake();
      resumeWake(300);
    }
  }
  let micMuted = false;
  let resume,
    wakeFailures = 0;
  // A task, a spoken reply or an AI session pauses the listener. Bring it
  // back when nothing else needs the microphone or the speakers.
  function resumeWake(ms = 900) {
    clearTimeout(resume);
    if (!wakeMode) return;
    resume = setTimeout(() => {
      if (!wakeMode || listener || w.isDestroyed()) return;
      if (adapter.state().active || occupied() || adapter.speaking?.())
        return resumeWake(1500);
      enableWake(wakeMode === "live" && adapter.state().direct);
    }, ms);
  }
  function disableWake() {
    clearTimeout(idle);
    wakeState = "off";
    if (listener) {
      listener.kill();
      listener = null;
    }
  }
  // Windows speech misses "Hey Jarvis" in many accents. A second listener with
  // the openWakeWord model knows the sound of the name. It stays loaded between
  // sessions; without Python or the model there is only Windows speech.
  let ear = null,
    earLine = null,
    earFailures = 0;
  function leaveEar() {
    const child = ear;
    ear = null;
    child?.kill();
  }
  function listenEar() {
    if (ear || !windows || !wakeMode || earFailures > 3) return;
    const child = (ear = spawn("python", ["-u", script(path.join("helper", "wake_ear.py")), path.join(app.getPath("userData"), "wake-model")], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, PYTHONIOENCODING: "utf-8", HF_HUB_OFFLINE: "1" },
    }));
    const gone = () => {
      if (ear !== child) return;
      ear = null;
      earFailures++;
    };
    child.on("error", gone);
    child.on("exit", gone);
    child.stdin.on("error", () => {});
    require("node:readline")
      .createInterface({ input: child.stdout })
      .on("line", (line) => {
        if (ear !== child) return;
        if (line === "MISSING") {
          earFailures = 9;
          return adapter.log?.("Hey Jarvis", "The Hey Jarvis model is missing. Using Windows speech only.");
        }
        if (line.startsWith("CLOSE ")) return adapter.log?.("Hey Jarvis almost heard", line.slice(6));
        if (!line.startsWith("HEARD ") && !line.startsWith("ASK ")) return;
        if (listener) earLine?.(line);
        else if (beside && !adapter.speaking?.()) {
          chime("on");
          adapter.woken?.();
        }
      });
  }
  // In an AI session the AI gets the sound, but it can miss its name behind
  // music or a video. So Windows speech keeps an ear open for the name alone.
  let beside = null;
  function leaveBeside() {
    beside?.kill();
    beside = null;
  }
  function listenBeside() {
    leaveBeside();
    if (!windows || !wakeMode) return;
    const { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH } =
      process.env;
    const child = (beside = spawn(
      path.join(SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-File", script("wake.ps1")],
      {
        env: { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH },
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ));
    const gone = () => {
      if (beside === child) beside = null;
    };
    child.on("error", gone);
    child.on("exit", gone);
    require("node:readline")
      .createInterface({ input: child.stdout })
      .on("line", (line) => {
        if (beside !== child || adapter.speaking?.()) return;
        const named =
          line.startsWith("ASK ") ||
          (line.startsWith("HEARD ") && /^heard (?:hey|hi|hello|ok|okay) jarvis/i.test(line));
        if (!named) return;
        chime("on");
        adapter.woken?.();
      });
  }
  function enableWake(cloud) {
    wakeMode ??= cloud ? "live" : "local";
    const { Listener } = require("./wake");
    let apps = [];
    try {
      apps = JSON.parse(fs.readFileSync(namesPath, "utf8")).apps;
    } catch {}
    const session = new Listener(apps);
    const { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH } =
      process.env;
    const child = (listener = spawn(
      path.join(SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-File", script("wake.ps1"), "-Names", namesPath],
      {
        env: { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH },
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ));
    wakeState = "starting";
    listenEar();
    notify("wake", "Starting local speech recognition");
    const failed = () => {
      if (listener === child) {
        disableWake();
        // Right after signing in, the microphone or speech may not be ready.
        // Keep trying, less often each time, and say so once.
        wakeFailures++;
        resumeWake(Math.min(60000, 1500 * 2 ** wakeFailures));
        if (wakeFailures === 3)
          notify(
            "error",
            "Hey Jarvis can’t hear. Check the microphone, its permission and Windows English (US) speech. Trying again.",
          );
      }
    };
    child.on("error", failed);
    child.on("exit", failed);
    require("node:readline")
      .createInterface({ input: child.stdout })
      .on("line", (earLine = async (line) => {
        if (listener !== child) return;
        const standby = () => {
          wakeState = cloud ? "armed" : "standby";
          notify(
            "wake",
            cloud ? "Say Hey Jarvis to start AI voice" : "Say Hey Jarvis to wake",
          );
        };
        if (line === "READY") {
          wakeFailures = 0;
          standby();
          return;
        }
        if (line === "MUTED" || line === "UNMUTED") {
          micMuted = line === "MUTED";
          adapter.micMuted?.(micMuted);
          notify(
            micMuted ? "sync" : "wake",
            micMuted
              ? "Your microphone is muted in Windows"
              : "Microphone on. Say Hey Jarvis",
          );
          return;
        }
        if (line.startsWith("CLOSE ")) {
          adapter.log?.("wake word not clear enough", line.slice(6));
          notify("sync", "Almost heard “Hey Jarvis”. Say it again, a little louder.");
          return;
        }
        // Heard without enough confidence: never run it. Stop still stops.
        if (line.startsWith("UNSURE ")) {
          const doubt = session.doubt(line.slice(7));
          if (doubt === "stop") {
            chime("off");
            halt();
          } else if (doubt)
            notify("wake", "Did you say “" + doubt + "”? Say it again.");
          return;
        }
        // The wake words and then something of one's own: that is for the AI,
        // which gets the recording of the whole sentence.
        if (line.startsWith("ASK ")) {
          adapter.woken?.();
          if (!cloud) {
            notify("wake", "That needs AI voice. Choose it in Settings, Voice.");
            return;
          }
          if (pending || openingPage || adapter.state().active) return;
          const wav = Buffer.from(line.slice(4), "base64");
          const token = ++generation;
          clearTimeout(idle);
          chime("on");
          disableWake();
          if (w.isFocused()) w.minimize();
          pending = true;
          try {
            if (token === generation && adapter.state().direct)
              await adapter.dispatch("voice", "", wav);
          } catch {
            notify("error", "AI voice could not start");
          } finally {
            pending = false;
          }
          return;
        }
        if (!line.startsWith("HEARD ")) return;
        const cmd = session.hear(line.slice(6), Date.now(), cloud);
        if (!cmd) return;
        if (cmd === "wake") adapter.woken?.();
        if (cmd === "stop") {
          chime("off");
          halt();
          return;
        }
        const startLive = cloud && cmd === "wake";
        clearTimeout(idle);
        if (cmd === "sleep") {
          chime("off");
          generation++;
          standby();
          return;
        }
        chime("on");
        wakeState = cloud ? "armed" : "awake";
        idle = setTimeout(standby, 30000);
        if (cmd === "help") {
          notify(
            "wake",
            "Try open Spotify, close Chrome, volume 40, next song, turn off Bluetooth, lock the screen or take a screenshot.",
          );
          return;
        }
        if (cmd === "wake" && !cloud) {
          notify("wake", "Listening for commands for 30 seconds");
          return;
        }
        if (pending || openingPage || adapter.state().active) {
          notify("wake", "Busy. Repeat when ready.");
          return;
        }
        const token = ++generation;
        pending = true;
        if (startLive) {
          disableWake();
          notify(
            "wake",
            "Starting AI voice. Wait for Listening before speaking.",
          );
        } else notify("wake", "Heard · " + cmd);
        try {
          if (cmd === "youtube search") {
            disableWake();
            show();
            await new Promise((r) => setTimeout(r, 300));
            if (token === generation && !w.isDestroyed())
              dictate("YouTube par ");
            return;
          }
          // A site or a page of Jarvis, such as Gmail or recent projects.
          if (!startLive && (await web(cmd))) return adapter.record?.(cmd);
          if (!startLive && !adapter.understands(cmd)) {
            const name = /^(?:close|switch to|minimize|maximize) (.+)$/.exec(cmd);
            notify("error", name ? name[1] + " is not open." : "Could not do that.");
            return;
          }
          if (w.isFocused()) w.minimize();
          await new Promise((r) => setTimeout(r, 400));
          if (
            token !== generation ||
            w.isDestroyed() ||
            adapter.state().active ||
            (!startLive && listener !== child) ||
            (startLive && !adapter.state().direct)
          )
            return;
          await adapter.dispatch(
            startLive ? "voice" : "send",
            startLive ? "" : cmd,
          );
        } catch {
          notify("error", "Command interrupted");
        } finally {
          pending = false;
        }
      }));
  }
  // Fit the dashboard on small or scaled screens, centered in the work area.
  const area = require("electron").screen.getPrimaryDisplay().workArea;
  const width = Math.min(1060, area.width - 48),
    height = Math.min(738, area.height - 48);
  const w = new BrowserWindow({
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    minWidth: Math.min(920, width),
    minHeight: Math.min(600, height),
    show: false,
    backgroundColor: "#0c0405",
    autoHideMenuBar: true,
    title: "Jarvis",
    icon: path.join(__dirname, "../assets/jiwa.png"),
    webPreferences: {
      preload: path.join(__dirname, "jiwa-preload.js"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  w.removeMenu();
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  let generation = 0,
    lab,
    openingPage = false,
    dictation,
    fade,
    speaker,
    speak = null;
  // Kept between runs. Until someone chooses, only the Jarvis voice speaks.
  const speakPath = path.join(app.getPath("userData"), "jiwa-speak.txt");
  try {
    speak = fs.readFileSync(speakPath, "utf8") === "on";
  } catch {}
  const quiet = () =>
    !!(listener || dictation || adapter.state().voice);
  function speakReply(text) {
    if (!speak || quiet() || !text) return;
    if (speaker) speaker.kill();
    const { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH } =
      process.env;
    const p = (speaker = spawn(
      path.join(SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-File", script("speak.ps1")],
      {
        env: { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH },
        windowsHide: true,
        stdio: ["pipe", "ignore", "ignore"],
      },
    ));
    p.on("error", () => notify("error", "Speech unavailable"));
    p.on("exit", (code) => {
      if (speaker === p) {
        speaker = null;
        if (code) notify("error", "Windows speech could not play");
      }
    });
    p.stdin.on("error", () => {});
    p.stdin.end(String(text).slice(0, 450));
  }
  const pulse = new BrowserWindow({
    width: 340,
    height: 84,
    show: false,
    frame: false,
    transparent: true,
    focusable: false,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, "pulse-preload.js"),
      // The chime plays without a click, even while the card is hidden.
      autoplayPolicy: "no-user-gesture-required",
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  pulse.setIgnoreMouseEvents(true);
  pulse.setContentProtection(true);
  pulse.loadFile(path.join(__dirname, "pulse.html"));
  w.on("restore", () => pulse.isDestroyed() || pulse.hide());
  const notify = (kind, text = "") => {
    if (kind === "voice" || kind === "stop") disableWake();
    if (kind === "stop" || kind === "ended") leaveBeside();
    if (kind === "voice" && !beside) listenBeside();
    if (kind === "voice") chime("on");
    if (kind === "mute" || kind === "unmute") chime(kind);
    if (kind === "ended") {
      chime("off");
    }
    if (
      [
        "ended",
        "done",
        "reply",
        "note",
        "paused",
        "missed",
        "notice",
        "error",
      ].includes(kind)
    )
      resumeWake();
    if (!w.isDestroyed())
      w.webContents.send("jiwa:event", { kind, text, ...state() });
    if (pulse.isDestroyed() || w.isDestroyed()) return;
    if (kind === "stop") {
      pulse.hide();
      return;
    }
    // The Jarvis notch says it at the top, so no second card in the corner.
    if (adapter.announce) {
      if (!w.isFocused() || w.isMinimized()) adapter.announce(kind, text);
      return;
    }
    // On a Mac with a notch the island already shows this.
    if (
      !w.isFocused() &&
      !adapter.island?.() &&
      [
        "voice",
        "heard",
        "missed",
        "wake",
        "step",
        "busy",
        "done",
        "review",
        "notice",
        "reply",
        "paused",
      ].includes(kind)
    ) {
      const a = require("electron").screen.getPrimaryDisplay().workArea;
      const [width, height] = pulse.getSize();
      pulse.setPosition(a.x + a.width - width - 8, a.y + a.height - height - 8);
      pulse.webContents.send("jiwa:pulse", { kind, text });
      pulse.showInactive();
      clearTimeout(fade);
      // A question or a pause stays until the next event; news fades.
      const keep = ["review", "paused", "notice"].includes(kind);
      fade = setTimeout(
        () => {
          if (pulse.isDestroyed()) return;
          pulse.webContents.send("jiwa:pulse", null);
          fade = setTimeout(() => pulse.isDestroyed() || pulse.hide(), 260);
        },
        keep ? 9000 : kind === "voice" || kind === "wake" ? 4200 : 3200,
      );
    }
  };
  // Stop ends what is happening. Hey Jarvis only goes off with its own button.
  function halt(off = false) {
    if (off) {
      wakeMode = null;
      leaveEar();
    }
    adapter.hush?.();
    expires = 0;
    disableWake();
    generation++;
    if (speaker) {
      speaker.kill();
      speaker = null;
    }
    if (dictation) {
      dictation.kill();
      dictation = null;
    }
    if (lab) {
      lab.kill();
      lab = null;
    }
    adapter.stop();
    notify("stop", off ? "Hey Jarvis is off" : "Stopped");
    resumeWake(1200);
  }
  function dictate(prefix = "") {
    const { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH } =
      process.env;
    const p = (dictation = spawn(
      path.join(SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      ["-NoProfile", "-NonInteractive", "-File", script("dictate.ps1")],
      {
        env: { SystemRoot, APPDATA, LOCALAPPDATA, USERPROFILE, TEMP, PATH },
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    ));
    adapter.dictating?.();
    notify("dictating", "Starting Windows speech • English US");
    const resumeToken = generation;
    async function end(text) {
      if (dictation !== p) return;
      dictation = null;
      p.kill();
      if (prefix) {
        if (text?.trim()) await web(prefix + text.trim().slice(0, 300));
        else notify("error", "I missed the search. Say YouTube search again.");
        if (
          !w.isDestroyed() &&
          !listener &&
          !adapter.state().active &&
          resumeToken === generation
        )
          enableWake(wakeMode === "live");
        return;
      }
      if (text)
        w.webContents.send(
          "jiwa:transcript",
          prefix + text.slice(0, prefix ? 300 : 1500),
        );
      notify(
        text ? "dictated" : "error",
        text
          ? "Voice draft ready • review and send"
          : "No speech detected. Check your Windows microphone.",
      );
    }
    require("node:readline")
      .createInterface({ input: p.stdout })
      .on("line", (s) => {
        if (dictation !== p) return;
        if (s === "READY" && prefix)
          notify("dictating", "What should I search for on YouTube?");
        else if (s === "READY")
          notify("dictating", "Listening locally • one English command");
        if (s.startsWith("TEXT ")) end(s.slice(5));
      });
    p.on("exit", () => end());
    p.on("error", () => end());
    setTimeout(() => end(), 20000).unref();
  }
  function show() {
    if (!w.isDestroyed()) {
      w.restore();
      w.show();
      w.focus();
    }
  }
  function demo() {
    const env = {
      SystemRoot: process.env.SystemRoot,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
      APPDATA: process.env.APPDATA,
      USERPROFILE: process.env.USERPROFILE,
      PATH: process.env.PATH,
      TEMP: process.env.TEMP,
    };
    const child = (lab = spawn(
      labPython,
      ["-B", path.join(__dirname, "lab.py")],
      { env, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
    ));
    notify("lab", "Freefall • starting offline test");
    require("node:readline")
      .createInterface({ input: child.stdout })
      .on("line", (s) => {
        if (lab === child && s.length < 120) notify("lab", s);
      });
    child.on("error", () => {
      if (lab === child) {
        lab = null;
        notify("error", "Freefall environment unavailable");
      }
    });
    child.on("exit", (code) => {
      if (lab === child) {
        lab = null;
        notify(
          code ? "error" : "done",
          code ? "Freefall test failed" : "Offline test completed",
        );
      }
    });
  }
  let lastSite,
    expires = 0;
  async function web(text, chained = false) {
    const tool = adapter.tools?.toolCommand(text);
    if (tool?.page) {
      show();
      w.webContents.send("jiwa:tab", "tools");
      notify("done", "Tools opened");
      return "opened";
    }
    const dest =
      tool?.url || search(text, Date.now() < expires ? lastSite : undefined);
    if (!dest) return false;
    if (openingPage || adapter.state().active) {
      notify("error", "Finish the current task first.");
      return "blocked";
    }
    if (!chained) adapter.dropChain?.();
    if (dest === "query") {
      show();
      w.webContents.send(
        "jiwa:transcript",
        /google/i.test(text) ? "Google par " : "YouTube par ",
      );
      notify(
        "error",
        "Enter your search after the site name, then press Send.",
      );
      return "blocked";
    }
    const id = generation;
    openingPage = true;
    adapter.webCommand?.();
    try {
      // The site is open already: use that tab instead of a new one.
      const reused = await adapter.reusePage?.(dest);
      if (id !== generation) return "blocked";
      const where = reused ? "the tab that was open" : await openPage(dest);
      if (id === generation) {
        adapter.opened?.(dest, where);
        const site = /^https:\/\/www\.(youtube|google)\.com\//.exec(dest)?.[1];
        lastSite = site;
        adapter.replied?.(
          "Opened " + (site || new URL(dest).hostname) + " in " + where,
        );
        expires = site ? Date.now() + 120000 : 0;
        notify(
          "done",
          "Opened " + (site || new URL(dest).hostname) + " in " + where,
        );
        return "opened";
      }
    } catch {
      if (id === generation)
        notify("error", "Browser action interrupted. Check the active window.");
    } finally {
      openingPage = false;
    }
    return "blocked";
  }
  ipcMain.handle("jiwa:action", async (e, op, data) => {
    if (
      w.isDestroyed() ||
      e.sender !== w.webContents ||
      e.senderFrame !== w.webContents.mainFrame
    )
      return;
    if (op === "state") return state();
    if (op === "getApiData") return adapter.getApiData?.();
    if (op === "saveCombo") {
      return adapter.saveCombo?.(data) || adapter.getApiData?.();
    }
    if (op === "getChatData") return adapter.getChatData?.();
    if (op === "projects")
      return adapter.tools.recentProjects({ fresh: data === true });
    if (op === "github") return adapter.tools.github();
    if (op === "quit") return void app.quit();
    if (op === "typing") return void adapter.warmUp?.();
    if (op === "pc") return adapter.pcStatus();
    if (op === "system" && typeof data === "string")
      try {
        notify("done", await adapter.system(data));
        return;
      } catch (error) {
        return error.message;
      }
    if (["openProject", "openUrl", "compose"].includes(op))
      try {
        if (op === "openProject")
          notify("done", await adapter.tools.openFolder(data));
        else {
          const url =
            op === "compose"
              ? adapter.tools.composeURL(data)
              : adapter.tools.browseURL(data);
          notify(
            "done",
            "Opened " + new URL(url).hostname + " in " + (await openPage(url)),
          );
        }
        return;
      } catch (error) {
        return error.message;
      }
    if (op === "openVoiceStudio") {
      if (!adapter.openVoiceStudio()) return "VoiceStudio is not installed.";
      return state();
    }
    if (op === "testVoice")
      try {
        await adapter.testVoice();
        return;
      } catch {
        return "VoiceStudio could not speak. Check that it is open and its model is ready.";
      }
    if (op === "wakeOff") {
      saveWake("off");
      return halt(true);
    }
    if (op === "chats") return adapter.getChats?.(typeof data === "string" ? data : "");
    if (op === "chat" && typeof data === "string") return adapter.getChat?.(data);
    if (op === "activity") return adapter.getActivity?.();
    if (op === "clearActivity") {
      adapter.memoryAction?.(op);
      return adapter.getActivity?.();
    }
    if (op === "editMemory" && data && typeof data.id === "string" && typeof data.text === "string") {
      adapter.memoryAction?.("edit", data);
      return adapter.getChatData?.();
    }
    if (op === "newChat" || ((op === "openChat" || op === "deleteChat") && typeof data === "string")) {
      adapter.memoryAction?.(op, data);
      return adapter.getChats?.("");
    }
    if (op === "addMemory") {
      adapter.memoryAction?.("add", data);
      return adapter.getChatData?.();
    }
    if (op === "deleteMemory") {
      adapter.memoryAction?.("delete", data);
      return adapter.getChatData?.();
    }
    if (op === "clearMemory") {
      adapter.memoryAction?.("clearMemory");
      return adapter.getChatData?.();
    }
    if (op === "clearChatHistory") {
      adapter.memoryAction?.("clearHistory");
      return adapter.getChatData?.();
    }
    if (
      [
        "chooseFile",
        "showFile",
        "forgetFile",
        "routine",
        "spaceShortcuts",
        "shareDesktop",
        "shareControls",
      ].includes(op)
    ) {
      if (!w.isFocused() || adapter.state().active || occupied())
        return "Stop the current task first.";
      await adapter.taskSetting(op, data, w);
      return state();
    }
    if (op === "analytics" && typeof data === "boolean" && w.isFocused()) {
      await adapter.setAnalytics(data);
      return state();
    }
    if (op === "scan" || op === "install" || op === "daily") {
      if (op === "daily" && typeof data === "boolean") adapter.daily(data);
      if (op === "scan") await adapter.scan();
      if (op === "install" && typeof data === "string")
        await adapter.install(data);
      return state();
    }
    if (op === "theme" && themes.includes(data)) {
      nativeTheme.themeSource = data;
      fs.writeFileSync(themePath, data);
      return state();
    }
    if (op === "sound") {
      sound = data === true;
      fs.writeFileSync(soundPath, sound ? "on" : "off");
      if (sound) {
        chimed = 0;
        chime("on");
      }
      return state();
    }
    if (op === "jarvisKey" && typeof data === "string" && w.isFocused())
      return adapter.setJarvisKey(data) ? state() : "Another app already uses that key.";
    if (op === "liveReplies" && typeof data === "boolean" && w.isFocused()) {
      adapter.liveReplies(data);
      return state();
    }
    if (op === "speak") {
      speak = data === true;
      fs.writeFileSync(speakPath, speak ? "on" : "off");
      if (!speak && speaker) {
        speaker.kill();
        speaker = null;
      }
      notify(
        "note",
        speak ? "Spoken replies enabled for text tasks" : "Replies muted",
      );
      return;
    }
    if (
      op === "stop" ||
      (op === "send" &&
        typeof data === "string" &&
        /^(stop|ruko|रुको)$/i.test(data.trim()))
    )
      return halt();
    if (op === "quit") return app.quit();
    if (
      op === "send" &&
      typeof data === "string" &&
      data.length <= 1500 &&
      adapter.queueFollowUp(data)
    )
      return;
    if (openingPage || lab || dictation || pending || adapter.state().active)
      return "Stop the current task first.";
    if (op === "wake") {
      if (listener || wakeMode) {
        saveWake("off");
        halt(true);
        return;
      }
      const cloud = data === "live";
      if (cloud && !adapter.state().direct)
        return "Connect a direct voice provider first.";
      if (speaker) {
        speaker.kill();
        speaker = null;
      }
      wakeMode = null;
      leaveEar();
      enableWake(cloud);
      saveWake(cloud ? "live" : "local");
      return;
    }
    if (listener && op !== "bar") {
      disableWake();
      notify("sync", "Wake listening paused");
    }
    if (op === "voice-settings") {
      await adapter.panel("voice");
      return;
    }
    if (op === "dictate" || op === "voice") {
      if (speaker) {
        speaker.kill();
        speaker = null;
      }
      if (op === "dictate" || !adapter.state().direct) {
        dictate();
        return;
      }
    }
    if (op === "demo") {
      demo();
      return;
    }
    if (
      !["bar", "voice", "ai", "main", "ask", "send", "key", "server"].includes(
        op,
      )
    )
      return;
    const id = ++generation;
    const text = op === "send" && typeof data === "string" ? data.trim() : "";
    if (op === "send" && (!text || text.length > 1500))
      return "Use a command up to 1,500 characters.";
    if (op === "send" && (await web(text))) return adapter.record?.(text);
    if (["main", "ai", "ask", "key", "server"].includes(op)) {
      await adapter.panel(op);
      return;
    }
    notify(
      "route",
      op === "bar"
        ? "Floating controls opened"
        : op === "voice"
          ? "Voice requested"
          : "Command submitted",
    );
    // Keep foreground permission until Windows has activated the chosen app.
    // Minimizing first can hand the keyboard to an unrelated window.
    if (op === "send" && adapter.directOpen(text)) {
      await adapter.dispatch(op, text);
      return;
    }
    w.minimize();
    await new Promise((r) => setTimeout(r, 360));
    if (id === generation && !w.isDestroyed()) await adapter.dispatch(op, text);
  });
  // Closing puts the dashboard away; Jarvis goes on in the notch and the tray.
  // Only quitting ends it, so opening it again always finds a window to show.
  let quitting = false;
  app.on("before-quit", () => (quitting = true));
  w.on("close", (event) => {
    if (quitting || !adapter.stays?.()) return;
    event.preventDefault();
    w.hide();
    adapter.closed?.();
  });
  w.once("closed", () => {
    disableWake();
    leaveEar();
    leaveBeside();
    if (speaker) speaker.kill();
    if (dictation) dictation.kill();
    if (lab) lab.kill();
    clearTimeout(fade);
    clearTimeout(resume);
    app.quit();
  });
  w.once("ready-to-show", () => {
    if (!adapter.hidden) show();
    notify("ready", "Windows controller ready");
    resumeWake(200);
  });
  w.loadFile(path.join(__dirname, "jiwa.html"));
  const occupied = () =>
    !!(openingPage || lab || dictation || pending || speaker);
  return {
    notify,
    show,
    speakReply,
    // Stop frees the microphone for a moment. Hey Jarvis comes back by itself.
    pauseWake: () => {
      resumeWake(1200);
    },
    maySpeak: () => speak !== false && !quiet(),
    web,
    names,
    openTab: (id) => w.webContents.send("jiwa:tab", id),
    window: w,
    occupied,
    acknowledge: () => chime("complete"),
  };
}
module.exports = {
  start,
  translateCommand,
  search,
  splitCommand,
  followUp,
  chrome,
  openPage,
};
