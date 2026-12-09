# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "numpy>=2", "mlx-whisper>=0.4", "parakeet-mlx>=0.8", "transformers>=5", "torch",
#   "websockets>=13", "httpx>=0.27", "holos-tts-mlx>=0.1", "mlx-audio>=0.2", "misaki[en]",
#   "ukrainian-word-stress @ git+https://github.com/patriotyk/ukrainian-word-stress.git",
#   "ipa-uk @ git+https://github.com/patriotyk/ipa-uk.git",
# ]
# ///
"""Offline speech-to-text check on the spike's phrase set (spike lane, never merges).

Speaks every phrase with a macOS system voice (Lesya / Samantha / Milena), runs it through each
speech-to-text option of the pipeline and prints word error rate and time per phrase. A synthetic
voice is an easy case: these numbers are a floor for errors, not a substitute for Lior's own voice.

Run:  uv run spikes/voice/local/stt_eval.py [--stt fast-then-whisper,parakeet-v3,whisper-turbo]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from pipeline import IN_RATE, STT  # noqa: E402

VOICES = {"uk": "Lesya", "en": "Samantha", "ru": "Milena"}


def speak(text: str, lang: str) -> np.ndarray:
    fd, path = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    try:
        subprocess.run(
            ["say", "-v", VOICES[lang], "--file-format=WAVE", f"--data-format=LEI16@{IN_RATE}", "-o", path, text],
            check=True,
            capture_output=True,
        )
        with wave.open(path, "rb") as w:
            return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    finally:
        os.unlink(path)


def words(text: str) -> list[str]:
    text = text.lower().replace("’", "'").replace("ʼ", "'").replace("ё", "е")
    return re.sub(r"[^\w' ]+", " ", text).split()


def wer(ref: str, hyp: str) -> float:
    r, h = words(ref), words(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)] / max(1, len(r))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stt", default="fast-then-whisper,parakeet-v3,whisper-turbo")
    args = ap.parse_args()
    phrases = json.loads((Path(__file__).parent.parent / "phrases.json").read_text())
    audio = {lang: [(p, speak(p["text"], lang)) for p in phrases[lang]] for lang in ("uk", "en", "ru")}

    for name in args.stt.split(","):
        stt = STT[name]()
        print(f"\n== {name}")
        for lang, items in audio.items():
            errs, times = [], []
            for p, a in items:
                t = time.monotonic()
                text, heard = stt.transcribe(a, lang)
                times.append((time.monotonic() - t) * 1000)
                w = wer(p["text"], text)
                if p["kind"] == "plain":
                    errs.append(w)
                if w > 0:
                    print(f"  {lang} {p['kind']:8} wer={w:.2f} heard={heard or '?'}: {text}  (said: {p['text']})")
            mean_wer = sum(errs) / max(1, len(errs))
            print(f"  {lang}: plain WER {mean_wer:.1%} over {len(errs)}, median {sorted(times)[len(times) // 2]:.0f} ms")


if __name__ == "__main__":
    main()
