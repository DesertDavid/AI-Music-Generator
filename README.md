# Desert Music Studio — AI Music Generator

Paste lyrics or describe a song, and get a full track with sung vocals. Runs on your own
GPU with the open-source [ACE-Step 1.5](https://github.com/ACE-Step/ACE-Step-1.5) engine;
ElevenLabs Music is an optional cloud engine.

## Features

- **Simple idea**: one sentence in, a song out. "Write lyrics first" drafts lyrics and a style you can edit before generating.
- **My lyrics**: section tags, structure templates, a line check for hard-to-sing lines, saved styles, optional tempo and key.
- **Takes**: up to four versions per request, with "Keep this take".
- **Studio quality**: slower, more detailed generation with the base model.
- **Split**: pull vocals, drums, bass, guitar or keys out of a finished song.
- **Library**: songs are saved to `songs/` with play, lyrics, download and delete.

## Run

Double-click `start.bat` (or run `npm start` and open http://localhost:5177). The app
starts the engine itself. It only accepts connections from this computer.

Requires Windows, [Node.js](https://nodejs.org) 20 or newer, and for the local engine an
NVIDIA GPU with 8 GB of memory.

## Setting up the local engine on a new PC

The engine and its models (about 16 GB) are not in this repository. They go in an `engine`
folder next to `server.mjs`. Windows cannot load the GPU libraries from a deep folder, so keep
the app itself at a short path (for example `D:\Apps\Music`). From the app folder:

```powershell
git clone --depth 1 https://github.com/ACE-Step/ACE-Step-1.5.git engine
cd engine
pip install uv
python -m uv sync
```

The models download on first use. To keep the engine somewhere else, put
`CADENCE_ENGINE_DIR=<path>` in a `.env` file next to `server.mjs`.

Models used: `acestep-v15-turbo` (fast), `acestep-v15-base` (studio quality and splitting),
`acestep-5Hz-lm-1.7B` (lyric and vocal planning). FLAC is used for local songs because MP3
export needs ffmpeg.

## Cloud engine

Open Settings in the app and paste an ElevenLabs API key (paid plan). The key is stored
only in `.env` on this computer, which is not committed.

## Tests

```powershell
npm test
```
