"""Sous Chef transcription sidecar.

Usage: python transcribe.py <job.json>

The job file lists audio files (16 kHz mono WAV) and where to write each word
list. Progress is printed as one JSON object per line. Models are loaded once
for the whole job.

Engine: WhisperX (faster-whisper large-v3-turbo, then wav2vec2 forced
alignment), chosen in the transcription bake-off for the tightest word edges.
"""
from __future__ import annotations

import json
import os
import sys
import time


FILLER_PROMPTS = {
    "en": "Um, so, uh, I was, like, thinking that, um, we could, uh, you know, try it. Hmm, uh, okay. Um.",
    "ja": "えー、今日は、あのー、えっと、設定を、その、開いてみます。えーと、まあ、うーん、はい。えー。",
}
# WhisperX times these one character at a time and drops the spaces between any Latin words.
LANGUAGES_WITHOUT_SPACES = {"ja", "zh"}


def spaced_words(segment):
    """Positions in a segment's word list that had a space before them in the text."""
    found, index, gap = set(), 0, False
    words = [(w.get("word") or "").strip() for w in segment.get("words", [])]
    words = [w for w in words if w]
    text, at = segment.get("text") or "", 0
    while index < len(words) and at < len(text):
        if text[at].isspace():
            gap, at = True, at + 1
            continue
        if text.startswith(words[index], at):
            if gap:
                found.add(index)
            at += len(words[index])
            index += 1
        else:
            at += 1
        gap = False
    return found


def say(**event):
    print(json.dumps(event), flush=True)


def to_words(aligned, language="en"):
    """Flat word list in microseconds. Words the aligner could not time (often
    numbers) are placed between their neighbours so no text goes missing."""
    raw = []
    for seg_index, seg in enumerate(aligned.get("segments", [])):
        spaced = spaced_words(seg) if language in LANGUAGES_WITHOUT_SPACES else set()
        index = 0
        for w in seg.get("words", []):
            text = (w.get("word") or "").strip()
            if text:
                raw.append({"text": text, "spaced": index in spaced, "start": w.get("start"), "end": w.get("end"), "conf": w.get("score"),
                            "seg": seg_index, "seg_start": seg.get("start"), "seg_end": seg.get("end")})
                index += 1
    n = len(raw)
    i = 0
    while i < n:
        if raw[i]["start"] is not None and raw[i]["end"] is not None:
            i += 1
            continue
        j = i
        while j < n and (raw[j]["start"] is None or raw[j]["end"] is None):
            j += 1
        left = raw[i - 1]["end"] if i > 0 else (raw[i]["seg_start"] or 0.0)
        right = raw[j]["start"] if j < n else (raw[j - 1]["seg_end"] or left)
        right = max(right, left)
        step = (right - left) / (j - i)
        for k in range(i, j):
            raw[k]["start"] = left + step * (k - i)
            raw[k]["end"] = left + step * (k - i + 1)
            raw[k]["guessed"] = True
        i = j
    words = []
    last_end = 0
    for index, w in enumerate(raw):
        start = max(int(round(w["start"] * 1e6)), last_end if index else 0)
        end = max(int(round(w["end"] * 1e6)), start + 1000)
        last_end = end
        item = {"id": f"w{index}", "text": w["text"], "startUs": start, "endUs": end, "seg": w["seg"]}
        if w.get("conf") is not None:
            item["conf"] = round(float(w["conf"]), 3)
        if w.get("guessed"):
            item["guessed"] = True
        if w["spaced"]:
            item["spaced"] = True
        words.append(item)
    return words


def main():
    job = json.load(open(sys.argv[1], encoding="utf-8"))
    if job.get("hfHome"):
        os.environ.setdefault("HF_HOME", job["hfHome"])
    say(event="loading")
    import torch
    import whisperx

    device = "cuda" if torch.cuda.is_available() else "cpu"
    compute = "float16" if device == "cuda" else "int8"
    model_name = job.get("model", "large-v3-turbo")
    language = job.get("language", "en")
    # Whisper tidies speech up and drops "um" and "uh" unless the text it is primed with has them.
    # A prompt full of fillers makes it write them down, so they can be cut.
    # A language without a prompt here is transcribed unprimed: an English prompt would pull it toward English.
    prompt = job.get("prompt", FILLER_PROMPTS.get(language, ""))
    asr_options = {"initial_prompt": prompt} if prompt else {}
    model = whisperx.load_model(model_name, device, compute_type=compute, language=language, download_root=os.environ.get("HF_HOME"), asr_options=asr_options)
    align_model, metadata = whisperx.load_align_model(language_code=language, device=device, model_dir=os.environ.get("HF_HOME"))
    say(event="ready", device=device)
    for index, item in enumerate(job["items"]):
        say(event="start", index=index)
        try:
            t = time.perf_counter()
            raw = model.transcribe(item["audio"], batch_size=8 if device == "cuda" else 2, language=language)
            say(event="aligning", index=index)
            aligned = whisperx.align(raw["segments"], align_model, metadata, item["audio"], device, return_char_alignments=False)
            words = to_words(aligned, language)
            out = {"schema": 1, "engine": "whisperx", "model": model_name, "language": language, "device": device,
                   "seconds": round(time.perf_counter() - t, 2), "words": words}
            tmp = item["out"] + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(out, f, ensure_ascii=False)
            os.replace(tmp, item["out"])
            say(event="done", index=index, words=len(words), seconds=out["seconds"])
        except Exception as exc:  # one bad file must not sink the rest
            say(event="failed", index=index, error=f"{type(exc).__name__}: {exc}")
    say(event="finished")


if __name__ == "__main__":
    main()
