<div align="center">

<img src="assets/icon.svg" width="96" alt="Jarvis logo" />

# Jarvis

A voice assistant for Windows, in **Hindi, English and Hinglish**, with a notch that shows music, lyrics and what it is doing.

</div>

## What it does

**Voice control**
- Say *"Hey Jarvis"* or press left **Ctrl twice**, then say what you want: open and close apps, click, type, scroll, search, control windows, sound and brightness.
- Risky commands, such as shutting down or emptying the recycle bin, always ask first.
- Chats, memory and activity are kept on your PC and shown in the dashboard.

**Notch**
- Four tabs: Home, Music, Controls and News. Drag it to any edge or corner of the screen and it stays there.
- **Lyrics** from [LRCLIB](https://lrclib.net): lyrics with timing follow the song, others can be scrolled. Pull the corner on the right for more lines, or use the icon for the full view.
- When a video has no timed lyrics it shows YouTube's own captions, or, if you allow it, captions made by Google from the sound of the PC.

## Start

You need Windows 10 or 11, [Node.js 22.13+](https://nodejs.org) and Python 3.10+.

```powershell
npm ci
pip install -r app/helper/requirements.txt
npm start
```

After that, `Start Jarvis.vbs` starts it without a console window. Open **Connections** in the dashboard to add your own AI key.

"Hey Jarvis" uses three [openWakeWord](https://github.com/dscripka/openWakeWord) files that are not part of this folder: `melspectrogram.onnx`, `embedding_model.onnx` and `hey_jarvis_v0.1.onnx`. Put them in `%APPDATA%\Jarvis\wake-model`.

```powershell
npm test
```

## Folders

| Folder | What is in it |
| --- | --- |
| `app/` | The app: main process, dashboard and notch (`notch*.js`), lyrics (`lyrics.js`, `follow.js`) |
| `app/helper/` | Python helpers: media, captions, wake word, start key |
| `app/controls/` | Clicking, typing and windows |
| `assets/` | Icons |
| `scripts/` | Start, build and check scripts |
| `test/` | Tests |

## Privacy

- API keys are encrypted by Windows and stay in `%APPDATA%\Jarvis`, never in this folder.
- Your voice and screen go only to the AI provider you choose, while a session runs. "Hey Jarvis" is recognised on the PC.
- Lyrics search sends the title and artist of the song to LRCLIB.
- Google captions send the sound of the PC (not the microphone) to Google. They can be switched off in the notch.
- Usage analytics is off unless you turn it on, see [ANALYTICS.md](ANALYTICS.md).

## Credits

Jarvis is built on [Jiwa](https://github.com/AryaBandhu/jiwa) by Aryabandhu and Yashu Developer, which is built on Opensky by Saad Kamal and contributors. [MIT License](LICENSE).
