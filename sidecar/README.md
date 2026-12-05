# Transcription sidecar

Sous Chef transcribes with WhisperX, which runs in Python. The edit server
starts `transcribe.py` as a separate process when a transcript is needed.

## Setup on Windows (once, needs an NVIDIA card for usable speed)

```bash
uv venv --python 3.11 <somewhere>/sous-sidecar
uv pip install --python <somewhere>/sous-sidecar/Scripts/python.exe whisperx
uv pip install --python <somewhere>/sous-sidecar/Scripts/python.exe \
  --index https://download.pytorch.org/whl/cu128 --reinstall \
  torch==2.8.0 torchaudio==2.8.0 torchvision==0.23.0
```

Then tell Sous Chef where it is, in `%LOCALAPPDATA%\sous-chef\config.json`:

```json
{ "python": "<somewhere>/sous-sidecar/Scripts/python.exe", "hfHome": "<folder for model downloads>" }
```

The first transcription downloads about 3 GB of models into `hfHome`.

## Setup on macOS (once)

WhisperX runs on the processor here: it has no Apple GPU (MPS) path, and no
CUDA reinstall of torch is needed. On an M4, 25 s of speech took about 11 s
once the models were downloaded.

```bash
brew install ffmpeg uv
uv venv --python 3.11 ~/.local/share/sous-sidecar-env
uv pip install --python ~/.local/share/sous-sidecar-env/bin/python whisperx
```

Then write `~/.local/share/sous-chef/config.json`. Use full paths: `~` is not
expanded inside the file.

```json
{ "python": "/Users/<you>/.local/share/sous-sidecar-env/bin/python", "hfHome": "/Users/<you>/.local/share/sous-sidecar-models" }
```

Exports use the Mac's media engine (`h264_videotoolbox`) on Apple Silicon and
libx264 elsewhere. Homebrew's `ffmpeg` is built without libass, so burning in
captions or text overlays fails with it; `brew install ffmpeg-full` includes
libass (it is keg-only: put `$(brew --prefix ffmpeg-full)/bin` first on `PATH`).

## Language

Takes are transcribed as English unless you choose otherwise: Settings (the
gear) → Transcription → Language, or per request with the agent's `transcript`
tool (`action: "transcribe"`, `language: "ja"`; `redo: true` replaces an
existing transcript). Any WhisperX language code is passed through, and
WhisperX downloads that language's alignment model on first use. The setting is
kept as `transcribeLanguage` in `preferences.json`.

English and Japanese have a filler list and a priming prompt. Other languages
are transcribed unprimed and the rough cut offers no filler cuts for them.
Japanese characters, which WhisperX times one at a time, are joined into words.

## Tests

```bash
python3 -m unittest discover -s sidecar
```
