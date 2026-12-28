"""Hears "Hey Jarvis" by its sound, not by its words.

Windows speech and small speech models miss the name in many accents. The
openWakeWord model knows only this one phrase. Listens to the default
microphone, on this computer only, and writes:
  READY                  it listens
  HEARD hey jarvis       the name alone
  ASK <base64 wav>       the name and more; the recording is for the AI
  CLOSE <score>          nearly the name; 1 would be enough
  MISSING                no library or model here
The last seconds stay in memory. Nothing is saved.
Usage: wake_ear.py <folder with the three model files>"""
import base64
import collections
import io
import os
import sys
import threading
import time
import wave

from pipe import lines

RATE = 16000
STEP = 1280  # 80 ms, what the models take at a time
# The model expects a quick "Hey Jarvis". Said slowly it scores low, so it also
# hears the sound a little faster. Each speed has its own score to reach.
SPEEDS = ((1.0, 0.85), (1.14, 0.85))
SURE = 1.0
NEAR = 0.6


def say(text):
    sys.stdout.write(text + "\n")
    sys.stdout.flush()


class Name:
    """How much the last second and a half sounds like the name, 0 to 1."""

    def __init__(self, folder):
        import numpy as np
        import onnxruntime as ort
        options = ort.SessionOptions()
        options.intra_op_num_threads = options.inter_op_num_threads = 1
        self.np = np
        self.mel, self.embed, self.judge = (
            ort.InferenceSession(os.path.join(folder, f), options, providers=["CPUExecutionProvider"])
            for f in ("melspectrogram.onnx", "embedding_model.onnx", "hey_jarvis_v0.1.onnx"))
        self.reset()

    def reset(self):
        np = self.np
        self.tail = np.zeros(480, "float32")
        self.mels = np.ones((76, 32), "float32")
        self.marks = np.zeros((16, 96), "float32")
        # Fill the memory with silence, so that nothing is guessed at first.
        for _ in range(26):
            self.score(np.zeros(STEP, "float32"))

    def score(self, block):
        np = self.np
        # The models were made for whole-number samples.
        sound = np.concatenate([self.tail, np.clip(block, -1, 1) * 32767]).astype("float32")
        self.tail = sound[-480:]
        mel = self.mel.run(None, {"input": sound[None]})[0].reshape(-1, 32) / 10 + 2
        self.mels = np.vstack([self.mels, mel])[-76:].astype("float32")
        mark = self.embed.run(None, {"input_1": self.mels[None, :, :, None]})[0].reshape(1, 96)
        self.marks = np.vstack([self.marks, mark])[-16:].astype("float32")
        return float(self.judge.run(None, {"x.1": self.marks[None]})[0][0][0])


class Paces:
    """The name at every speed. 1 or more means it was said."""

    def __init__(self, folder):
        self.all = [[speed, need, Name(folder), None] for speed, need in SPEEDS]
        self.reset()

    def reset(self):
        import numpy as np
        for one in self.all:
            one[2].reset()
            one[3] = np.zeros(0, "float32")

    def score(self, block):
        import numpy as np
        best = 0.0
        for one in self.all:
            speed, need, name, kept = one
            if speed == 1:
                best = max(best, name.score(block) / need)
                continue
            kept = np.concatenate([kept, block])
            while len(kept) > STEP * speed + 1:
                at = np.arange(STEP) * speed
                faster = np.interp(at, np.arange(len(kept)), kept).astype("float32")
                best = max(best, name.score(faster) / need)
                kept = kept[round(STEP * speed):]
            one[3] = kept
        return best


def wav(audio):
    import numpy as np
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
    return base64.b64encode(out.getvalue()).decode()


class Ear:
    """Takes 80 ms blocks. After the name it waits for the end of the sentence."""

    def __init__(self, name, out=say):
        self.name, self.out = name, out
        self.levels = collections.deque(maxlen=125)
        self.recent = collections.deque(maxlen=25)  # two seconds
        self.after = None
        self.near, self.rest = 0, 0

    def hear(self, block):
        import numpy as np
        level = float(np.sqrt(np.mean(block * block)))
        self.levels.append(level)
        score = self.name.score(block)
        if self.after is not None:
            return self.follow(block, level)
        self.recent.append(block)
        self.rest = max(0, self.rest - 1)
        if self.rest:
            return
        if score >= SURE:
            self.near = 0
            self.after, self.quiet, self.speech = [], 0, 0
            quietest = sorted(self.levels)[len(self.levels) // 5]
            self.floor = max(0.003, min(0.02, quietest * 2.5))
        elif score >= NEAR:
            self.near = max(self.near, score)
        elif self.near:
            self.out("CLOSE %.2f" % self.near)
            self.near = 0

    def follow(self, block, level):
        import numpy as np
        self.after.append(block)
        if level > self.floor:
            self.quiet = 0
            # The end of the name itself can still sound for a moment.
            self.speech += len(self.after) > 2
        else:
            self.quiet += 1
        # 0.7 s without a request, 0.6 s after one, or ten seconds.
        if self.quiet < (9 if self.speech < 2 else 8) and len(self.after) < 125:
            return
        if self.speech >= 2:
            self.out("ASK " + wav(np.concatenate([*self.recent, *self.after])))
        else:
            self.out("HEARD hey jarvis")
        self.after = None
        self.recent.clear()
        self.rest = 12


def main():
    def owner():
        for _ in lines():
            pass
        os._exit(0)  # Jarvis closed

    threading.Thread(target=owner, daemon=True).start()
    try:
        import warnings
        import soundcard as sc
        warnings.simplefilter("ignore")
        name = Paces(sys.argv[1])
    except Exception:
        return say("MISSING")
    blocks = collections.deque(maxlen=125)

    def listen():
        while True:
            try:
                mic = sc.default_microphone()
                checked = time.time()
                with mic.recorder(samplerate=RATE, channels=1, blocksize=STEP) as rec:
                    while True:
                        blocks.append(rec.record(numframes=STEP)[:, 0].astype("float32"))
                        if time.time() - checked > 5:
                            checked = time.time()
                            if sc.default_microphone().id != mic.id:
                                break
            except Exception:
                time.sleep(2)

    threading.Thread(target=listen, daemon=True).start()
    ear = Ear(name)
    say("READY")
    while True:
        while blocks:
            ear.hear(blocks.popleft())
        time.sleep(0.02)


if __name__ == "__main__":
    main()
