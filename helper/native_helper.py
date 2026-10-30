"""Native helper for the Dynamic Island.

Talks to the Electron app over stdin/stdout, one JSON object per line.

Out (stdout):
  {"type": "media", "data": {...} | null}      now-playing state, sent when it changes
  {"type": "art", "key": str, "dataUrl": str}  album art for the current track
  {"type": "resolved", "id": str, "claudePid": int|null}
  {"type": "fullscreen", "value": bool}         the active window covers its whole monitor
  {"type": "ctrl", "down": bool}                Ctrl pressed / released (anywhere)
  {"type": "lbutton", "down": bool}             left mouse button pressed / released (anywhere)
  {"type": "levels", "v": [5 floats 0..1]}      live sound levels, bass -> treble, while music plays
  {"type": "log", "msg": str}

In (stdin):
  {"cmd": "play_pause" | "next" | "prev"}
  {"cmd": "seek", "seconds": float}
  {"cmd": "resolve", "id": str, "pid": int}     find the claude.exe above a hook process
  {"cmd": "focus", "pid": int}                  bring the window hosting this process forward
  {"cmd": "visualizer", "on": bool}             listen to the speakers for the beat visualizer
"""
import asyncio
import base64
import ctypes
import ctypes.wintypes as wt
import datetime
import json
import sys
import threading
import time

from winrt.windows.media.control import (
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
)
from winrt.windows.storage.streams import DataReader

_out_lock = threading.Lock()


def emit(obj):
    with _out_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


def log(msg):
    emit({"type": "log", "msg": str(msg)})


# ---------------------------------------------------------------- processes / windows

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)

TH32CS_SNAPPROCESS = 0x2
INVALID_HANDLE = ctypes.c_void_p(-1).value


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wt.DWORD), ("cntUsage", wt.DWORD), ("th32ProcessID", wt.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wt.DWORD),
        ("cntThreads", wt.DWORD), ("th32ParentProcessID", wt.DWORD),
        ("pcPriClassBase", ctypes.c_long), ("dwFlags", wt.DWORD),
        ("szExeFile", ctypes.c_wchar * 260),
    ]


kernel32.CreateToolhelp32Snapshot.restype = wt.HANDLE
kernel32.CreateToolhelp32Snapshot.argtypes = [wt.DWORD, wt.DWORD]
kernel32.Process32FirstW.argtypes = [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.Process32NextW.argtypes = [wt.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
kernel32.CloseHandle.argtypes = [wt.HANDLE]


def process_table():
    """pid -> (parent pid, exe name lowercased)."""
    table = {}
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snap or snap == INVALID_HANDLE:
        return table
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        ok = kernel32.Process32FirstW(snap, ctypes.byref(entry))
        while ok:
            table[entry.th32ProcessID] = (entry.th32ParentProcessID, entry.szExeFile.lower())
            ok = kernel32.Process32NextW(snap, ctypes.byref(entry))
    finally:
        kernel32.CloseHandle(snap)
    return table


def ancestors(pid, table):
    seen = set()
    while pid in table and pid not in seen and pid != 0:
        seen.add(pid)
        yield pid, table[pid][1]
        pid = table[pid][0]


def find_claude_pid(hook_parent_pid):
    table = process_table()
    for pid, exe in ancestors(hook_parent_pid, table):
        if exe == "claude.exe":
            return pid
    return None


EnumWindowsProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]


def visible_windows_by_pid():
    result = {}

    def cb(hwnd, _):
        if user32.IsWindowVisible(hwnd) and user32.GetWindowTextLengthW(hwnd) > 0 \
                and not user32.GetWindow(hwnd, 4):  # GW_OWNER: skip owned popups
            pid = wt.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            result.setdefault(pid.value, hwnd)
        return True

    user32.EnumWindows(EnumWindowsProc(cb), 0)
    return result


class RECT(ctypes.Structure):
    _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]


class MONITORINFO(ctypes.Structure):
    _fields_ = [("cbSize", wt.DWORD), ("rcMonitor", RECT), ("rcWork", RECT), ("dwFlags", wt.DWORD)]


user32.GetForegroundWindow.restype = wt.HWND
user32.MonitorFromWindow.restype = wt.HANDLE
user32.MonitorFromWindow.argtypes = [wt.HWND, wt.DWORD]
user32.GetMonitorInfoW.argtypes = [wt.HANDLE, ctypes.POINTER(MONITORINFO)]
user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(RECT)]
user32.GetClassNameW.argtypes = [wt.HWND, ctypes.c_wchar_p, ctypes.c_int]
DESKTOP_CLASSES = {"progman", "workerw", "shell_traywnd"}


def foreground_is_fullscreen():
    """True when the active window covers its whole monitor (video, game, presentation)."""
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return False
    cls = ctypes.create_unicode_buffer(64)
    user32.GetClassNameW(hwnd, cls, 64)
    if cls.value.lower() in DESKTOP_CLASSES:
        return False
    rect, info = RECT(), MONITORINFO()
    info.cbSize = ctypes.sizeof(MONITORINFO)
    if not user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        return False
    if not user32.GetMonitorInfoW(user32.MonitorFromWindow(hwnd, 2), ctypes.byref(info)):
        return False
    m = info.rcMonitor
    return rect.left <= m.left and rect.top <= m.top and rect.right >= m.right and rect.bottom >= m.bottom


def focus_process_window(pid):
    """Walk up from pid to the first ancestor that owns a window (terminal / VS Code) and raise it."""
    table = process_table()
    windows = visible_windows_by_pid()
    for ancestor, _exe in ancestors(pid, table):
        hwnd = windows.get(ancestor)
        if hwnd:
            if user32.IsIconic(hwnd):
                user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            # Windows only lets the foreground app hand focus away; a synthetic Alt press unlocks it.
            user32.keybd_event(0x12, 0, 0, 0)
            user32.keybd_event(0x12, 0, 2, 0)
            user32.SetForegroundWindow(hwnd)
            return True
    return False


# ---------------------------------------------------------------- media

FRIENDLY_APPS = {
    "spotify": "Spotify", "chrome": "Chrome", "msedge": "Edge", "firefox": "Firefox",
    "brave": "Brave", "opera": "Opera", "zunemusic": "Media Player", "microsoft.media": "Media Player",
    "vlc": "VLC", "applemusic": "Apple Music", "itunes": "iTunes", "youtube": "YouTube Music",
    "amazon": "Amazon Music", "deezer": "Deezer", "tidal": "TIDAL",
}


def friendly_app(app_id):
    low = (app_id or "").lower()
    for key, name in FRIENDLY_APPS.items():
        if key in low:
            return name
    base = low.split("!")[0].split("\\")[-1].replace(".exe", "")
    return base.capitalize() if base else "Media"


def seconds(td):
    try:
        return max(0.0, td.total_seconds())
    except Exception:
        return 0.0


class Media:
    def __init__(self):
        self.manager = None
        self.session = None
        self.last_sent = None
        self.art_key = None

    async def start(self):
        self.manager = await SessionManager.request_async()

    def pick_session(self):
        sessions = list(self.manager.get_sessions())
        current = self.manager.get_current_session()
        for s in ([current] if current else []) + sessions:
            info = s.get_playback_info()
            if info and info.playback_status == PlaybackStatus.PLAYING:
                return s
        return current or (sessions[0] if sessions else None)

    async def poll(self):
        try:
            self.session = self.pick_session()
        except Exception as e:
            log(f"pick_session: {e}")
            self.session = None
        s = self.session
        if s is None:
            self.send(None)
            return
        try:
            props = await s.try_get_media_properties_async()
        except Exception:
            props = None
        info = s.get_playback_info()
        playing = bool(info and info.playback_status == PlaybackStatus.PLAYING)
        title = (props.title if props else "") or ""
        artist = (props.artist if props else "") or (props.album_artist if props else "") or ""

        position = duration = 0.0
        try:
            tl = s.get_timeline_properties()
            duration = seconds(tl.end_time - tl.start_time)
            position = seconds(tl.position - tl.start_time)
            if playing and tl.last_updated_time:
                now = datetime.datetime.now(datetime.timezone.utc)
                updated = tl.last_updated_time
                if updated.tzinfo is None:
                    updated = updated.replace(tzinfo=datetime.timezone.utc)
                drift = (now - updated).total_seconds()
                if 0 < drift < 24 * 3600:
                    position += drift
            if duration and position > duration:
                position = duration
        except Exception:
            pass

        controls = info.controls if info else None
        key = f"{s.source_app_user_model_id}|{title}|{artist}"
        data = {
            "app": friendly_app(s.source_app_user_model_id),
            "title": title, "artist": artist, "album": (props.album_title if props else "") or "",
            "playing": playing, "position": round(position, 1), "duration": round(duration, 1),
            "canPrev": bool(controls and controls.is_previous_enabled),
            "canNext": bool(controls and controls.is_next_enabled),
            "artKey": key,
        }
        self.send(data)
        if key != self.art_key and props is not None:
            self.art_key = key
            await self.send_art(key, props.thumbnail)

    def send(self, data):
        # Position moves every second; only resend for it when the jump is unexpected (seek).
        compare = None if data is None else {k: v for k, v in data.items() if k != "position"}
        last = self.last_sent
        if last is not None and compare == last[0] and data is not None:
            expected = last[1] + (1.0 if data["playing"] else 0.0)
            if abs(data["position"] - expected) < 2.5:
                self.last_sent = (compare, data["position"])
                return
        if last is not None and data is None and last[0] is None:
            return
        self.last_sent = (compare, data["position"] if data else 0)
        emit({"type": "media", "data": data})

    async def send_art(self, key, thumbnail):
        url = None
        if thumbnail is not None:
            try:
                stream = await thumbnail.open_read_async()
                size = stream.size
                if 0 < size < 8 * 1024 * 1024:
                    reader = DataReader(stream.get_input_stream_at(0))
                    await reader.load_async(size)
                    buf = bytearray(size)
                    reader.read_bytes(buf)
                    mime = stream.content_type or "image/png"
                    url = f"data:{mime};base64,{base64.b64encode(bytes(buf)).decode()}"
            except Exception as e:
                log(f"art: {e}")
        emit({"type": "art", "key": key, "dataUrl": url})

    async def command(self, cmd, msg):
        s = self.session or (self.manager and self.manager.get_current_session())
        if s is None:
            return
        if cmd == "play_pause":
            await s.try_toggle_play_pause_async()
        elif cmd == "next":
            await s.try_skip_next_async()
        elif cmd == "prev":
            await s.try_skip_previous_async()
        elif cmd == "seek":
            tl = s.get_timeline_properties()
            ticks = int(float(msg.get("seconds", 0)) * 10_000_000)
            start_ticks = int(seconds(tl.start_time) * 10_000_000)
            await s.try_change_playback_position_async(start_ticks + ticks)
        await asyncio.sleep(0.15)
        await self.poll()


# ---------------------------------------------------------------- audio levels (visualizer)

class AudioLevels:
    """Listens to what the speakers play (WASAPI loopback) and emits 5 band levels ~30x a second.

    Runs only while music is playing. Each band has its own slowly decaying peak, so quiet songs
    still move the bars."""

    BANDS = [(40, 150), (150, 500), (500, 1800), (1800, 5000), (5000, 14000)]
    RATE = 48000
    BLOCK = 1600  # ~33 ms

    def __init__(self):
        self.enabled = False
        self.ok = True
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        try:
            import warnings
            warnings.filterwarnings("ignore")
            import numpy as np
            import soundcard as sc
        except Exception as e:
            log(f"visualizer off (soundcard/numpy missing): {e}")
            self.ok = False
            return
        freqs = np.fft.rfftfreq(self.BLOCK, 1.0 / self.RATE)
        masks = [(freqs >= lo) & (freqs < hi) for lo, hi in self.BANDS]
        window = np.hanning(self.BLOCK)
        while True:
            if not self.enabled:
                time.sleep(0.3)
                continue
            try:
                speaker = sc.default_speaker()
                mic = sc.get_microphone(id=str(speaker.name), include_loopback=True)
                peaks = np.full(len(self.BANDS), 1e-3)
                started = time.time()
                with mic.recorder(samplerate=self.RATE, blocksize=self.BLOCK) as rec:
                    while self.enabled and time.time() - started < 15:  # re-open now and then: default device may change
                        data = rec.record(numframes=self.BLOCK)
                        mono = data.mean(axis=1) if data.ndim > 1 else data
                        if len(mono) < self.BLOCK:
                            continue
                        spec = np.abs(np.fft.rfft(mono[: self.BLOCK] * window))
                        bands = np.array([spec[m].mean() if m.any() else 0.0 for m in masks])
                        peaks = np.maximum(peaks * 0.995, bands)
                        levels = np.clip(bands / np.maximum(peaks, 1e-3), 0, 1) ** 0.8
                        if bands.max() < 1e-4:
                            levels[:] = 0
                        emit({"type": "levels", "v": [round(float(x), 2) for x in levels]})
            except Exception as e:
                log(f"visualizer: {e}")
                time.sleep(2)


# ---------------------------------------------------------------- main loop

async def main():
    loop = asyncio.get_running_loop()
    queue = asyncio.Queue()

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if line:
                loop.call_soon_threadsafe(queue.put_nowait, line)
        loop.call_soon_threadsafe(queue.put_nowait, None)

    threading.Thread(target=reader, daemon=True).start()
    visualizer_on = [True]

    media = Media()
    await media.start()
    audio = AudioLevels()

    async def poller():
        fullscreen = None
        while True:
            try:
                await media.poll()
            except Exception as e:
                log(f"poll: {e}")
            last = media.last_sent
            audio.enabled = bool(visualizer_on[0] and last and last[0] and last[0].get("playing"))
            try:
                now_fs = foreground_is_fullscreen()
                if now_fs != fullscreen:
                    fullscreen = now_fs
                    emit({"type": "fullscreen", "value": now_fs})
            except Exception as e:
                log(f"fullscreen: {e}")
            await asyncio.sleep(1.0)

    async def ctrl_watcher():
        # The island is never the focused window, so it can't see key presses itself.
        # The left button matters too: a file dragged from Explorer needs the island to accept drops.
        state = {0x11: False, 0x01: False}  # VK_CONTROL, VK_LBUTTON
        names = {0x11: "ctrl", 0x01: "lbutton"}
        while True:
            for vk in state:
                now_down = bool(user32.GetAsyncKeyState(vk) & 0x8000)
                if now_down != state[vk]:
                    state[vk] = now_down
                    emit({"type": names[vk], "down": now_down})
            await asyncio.sleep(0.05)

    poll_task = asyncio.create_task(poller())
    ctrl_task = asyncio.create_task(ctrl_watcher())

    while True:
        line = await queue.get()
        if line is None:  # Electron went away
            break
        try:
            msg = json.loads(line)
            cmd = msg.get("cmd")
            if cmd in ("play_pause", "next", "prev", "seek"):
                await media.command(cmd, msg)
            elif cmd == "resolve":
                emit({"type": "resolved", "id": msg.get("id"),
                      "claudePid": find_claude_pid(int(msg.get("pid") or 0))})
            elif cmd == "focus":
                focus_process_window(int(msg.get("pid") or 0))
            elif cmd == "visualizer":
                visualizer_on[0] = bool(msg.get("on"))
        except Exception as e:
            log(f"command {line[:80]}: {e}")

    poll_task.cancel()
    ctrl_task.cancel()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
