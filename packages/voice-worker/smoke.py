#!/usr/bin/env python3
"""Voice smoke test: drive the real voice worker the way the daemon does and print one table.

For the owner's morning check on the Mac (stdlib only; the worker itself runs under uv):

    python3 packages/voice-worker/smoke.py                       # default models
    python3 packages/voice-worker/smoke.py --stt parakeet-tdt-0.6b-v3-uk,parakeet-tdt-0.6b-v3
    python3 packages/voice-worker/smoke.py --tts-all zonos3-mini  # one voice for every language
    python3 packages/voice-worker/smoke.py --wav me-ru.wav=ru="Привет, как дела"   # your own recording
    python3 packages/voice-worker/smoke.py --fake                 # no models (what CI runs)

What it measures, per phrase (8 at most: 3 uk incl. one mixed uk+en, 3 ru, 2 en):
  - TTS: time to the first audio chunk (target ~1.2 s or less) and the whole phrase; the audio is
    saved as WAV in --out so you can listen to the voice.
  - STT round trip: the synthesized phrase is transcribed back; CER is the character error rate
    against the text (0 % is perfect) and "lang" is the language the worker reported.
  - VAD: the highest speech probability Silero gave the phrase (should be well above 0.5).
Synthetic speech is easier than a real voice, so the round trip ranks STT models but does not
predict their real error rate. --wav runs a real recording through STT the same way.

Privacy: only the assistant's synthesized speech is written (to --out). Recordings given with
--wav are read, never copied; transcripts go to this terminal only.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import queue
import re
import struct
import subprocess
import sys
import threading
import time
import unicodedata
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
WORKER = HERE / "voice_worker.py"
IN_RATE = 16000
OUT_RATE = 24000
FRAME = 512

DEFAULT_STT = "parakeet-tdt-0.6b-v3-uk"
DEFAULT_TTS = {"uk": "holos-uk", "en": "kokoro-en", "ru": "qwen3-tts-ru"}

# At most 8 phrases per test (the owner's listening budget).
PHRASES: list[tuple[str, str]] = [
    ("uk", "Привіт! Нагадай мені завтра о дев'ятій про зустріч."),
    ("uk", "Яка сьогодні погода в Києві?"),
    ("uk", "Окей, відкрий settings і увімкни dark mode."),
    ("ru", "Привет, как дела?"),
    ("ru", "Открой, пожалуйста, мой календарь на завтра."),
    ("ru", "Сколько сейчас времени в Нью-Йорке?"),
    ("en", "What's on my calendar for tomorrow?"),
    ("en", "Remind me to call mom at six."),
]

LOAD_TIMEOUT_S = 45 * 60  # the first run downloads several GB
CALL_TIMEOUT_S = 120


class WorkerError(Exception):
    pass


class Worker:
    """The worker over stdio JSON lines, as the daemon's worker-host speaks it."""

    def __init__(self, argv: list[str]) -> None:
        self.proc = subprocess.Popen(
            argv,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=None,  # worker logs go straight to this terminal (download progress with AGENTIC_VOICE_DEBUG=1)
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        self.lines: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self.events: list[dict[str, Any]] = []
        self._next = 0
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self) -> None:
        assert self.proc.stdout is not None
        for line in self.proc.stdout:
            try:
                self.lines.put(json.loads(line))
            except json.JSONDecodeError:
                self.lines.put({"ev": "garbage"})
        self.lines.put(None)

    def _get(self, deadline: float) -> dict[str, Any]:
        left = deadline - time.monotonic()
        if left <= 0:
            raise WorkerError("timed out waiting for the worker")
        try:
            msg = self.lines.get(timeout=left)
        except queue.Empty:
            raise WorkerError("timed out waiting for the worker") from None
        if msg is None:
            raise WorkerError(f"worker exited (code {self.proc.wait()})")
        return msg

    def wait_ready(self, timeout: float = 30 * 60) -> bool:  # first run: uv installs torch + MLX
        deadline = time.monotonic() + timeout
        while True:
            msg = self._get(deadline)
            if msg.get("ev") == "ready":
                return bool(msg.get("fake"))
            if msg.get("ev") == "fatal":
                raise WorkerError(f"worker failed to start: {msg.get('message')}")

    def send(self, op: str, **fields: Any) -> str:
        self._next += 1
        rid = f"s{self._next}"
        assert self.proc.stdin is not None
        try:
            self.proc.stdin.write(json.dumps({"op": op, "id": rid, **fields}, ensure_ascii=False) + "\n")
            self.proc.stdin.flush()
        except (BrokenPipeError, OSError):
            raise WorkerError(f"worker exited (code {self.proc.poll()})") from None
        return rid

    def call(self, op: str, timeout: float = CALL_TIMEOUT_S, **fields: Any) -> dict[str, Any]:
        rid = self.send(op, **fields)
        deadline = time.monotonic() + timeout
        while True:
            msg = self._get(deadline)
            if "ev" in msg and "id" not in msg:
                self.events.append(msg)
                continue
            if msg.get("id") != rid:
                continue
            if "error" in msg:
                raise WorkerError(f"{op}: {msg['error']}")
            return msg

    def tts(self, text: str, lang: str) -> tuple[bytes, float | None, float]:
        """PCM16 at 24 kHz, seconds to the first chunk, seconds in all."""
        rid = self.send("tts", text=text, lang=lang)
        t0 = time.monotonic()
        deadline = t0 + CALL_TIMEOUT_S
        first: float | None = None
        chunks: list[bytes] = []
        while True:
            msg = self._get(deadline)
            if msg.get("id") != rid:
                if "ev" in msg:
                    self.events.append(msg)
                continue
            if "error" in msg:
                raise WorkerError(f"tts: {msg['error']}")
            if "pcm" in msg:
                if first is None:
                    first = time.monotonic() - t0
                chunks.append(base64.b64decode(msg["pcm"]))
            if msg.get("done"):
                return b"".join(chunks), first, time.monotonic() - t0

    def close(self) -> None:
        if self.proc.stdin:
            try:
                self.proc.stdin.close()
            except OSError:
                pass
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()


# ---------------------------------------------------------------- audio and text helpers


def samples(pcm: bytes) -> list[int]:
    return list(struct.unpack(f"<{len(pcm) // 2}h", pcm[: len(pcm) // 2 * 2]))


def resample(xs: list[int], src: int, dst: int) -> list[int]:
    """Linear resampling; good enough for speech going into STT."""
    if src == dst or not xs:
        return xs
    n = max(1, round(len(xs) * dst / src))
    out = []
    step = (len(xs) - 1) / max(1, n - 1)
    for i in range(n):
        pos = i * step
        j = int(pos)
        frac = pos - j
        nxt = xs[j + 1] if j + 1 < len(xs) else xs[j]
        out.append(int(round(xs[j] + (nxt - xs[j]) * frac)))
    return out


def b64(xs: list[int]) -> str:
    return base64.b64encode(struct.pack(f"<{len(xs)}h", *xs)).decode("ascii")


def write_wav(path: Path, pcm: bytes, rate: int) -> None:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)


def read_wav(path: Path) -> list[int]:
    """A 16-bit PCM WAV (mono, or the first channel) at any rate -> samples at 16 kHz."""
    with wave.open(str(path), "rb") as w:
        if w.getsampwidth() != 2:
            raise ValueError(f"{path}: need 16-bit PCM WAV")
        ch, rate = w.getnchannels(), w.getframerate()
        xs = samples(w.readframes(w.getnframes()))
    return resample(xs[::ch], rate, IN_RATE)


def normalize(text: str) -> str:
    t = unicodedata.normalize("NFC", text.lower()).replace("’", "'").replace("ʼ", "'")
    t = re.sub(r"[^\w' ]+", " ", t)
    return " ".join(t.split())


def cer(ref: str, hyp: str) -> float:
    """Character error rate (Levenshtein distance / reference length) on normalized text."""
    a, b = normalize(ref), normalize(hyp)
    if not a:
        return 0.0 if not b else 1.0
    prev = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        cur = [i]
        for j, cb in enumerate(b, 1):
            cur.append(min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca != cb)))
        prev = cur
    return prev[-1] / len(a)


# ---------------------------------------------------------------- the run


@dataclass
class Row:
    stt: str
    source: str  # "tts" or a wav file name
    lang: str
    text: str
    heard: str = ""
    heard_lang: str = ""
    cer: float = 0.0
    vad_max: float = 0.0
    ttfa: float | None = None
    tts_total: float | None = None
    error: str = ""


def vad_max(w: Worker, xs16k: list[int]) -> float:
    w.call("vad_reset")
    best = 0.0
    chunk = FRAME * 16
    for i in range(0, len(xs16k), chunk):
        probs = w.call("vad", pcm=b64(xs16k[i : i + chunk]))["probs"]
        best = max([best, *probs])
    return best


def transcribe(w: Worker, row: Row, xs16k: list[int]) -> None:
    row.vad_max = vad_max(w, xs16k)
    r = w.call("stt", pcm=b64(xs16k), prior="")
    row.heard, row.heard_lang = r.get("text", ""), r.get("lang", "")
    row.cer = cer(row.text, row.heard)


def parse_wav_arg(raw: str) -> tuple[Path, str, str]:
    m = re.fullmatch(r"(.+?)=(uk|en|ru)=(.+)", raw)
    if not m:
        raise argparse.ArgumentTypeError('--wav takes PATH=LANG="expected text" (LANG is uk, en or ru)')
    return Path(m.group(1)), m.group(2), m.group(3)


def run(args: argparse.Namespace) -> int:
    argv = [sys.executable, str(WORKER), "--fake"] if args.fake else ["uv", "run", "--script", str(WORKER)]
    tts = {lang: args.tts_all for lang in DEFAULT_TTS} if args.tts_all else dict(DEFAULT_TTS)
    for pair in args.tts or []:
        lang, _, model = pair.partition("=")
        if lang not in DEFAULT_TTS or not model:
            print(f"--tts takes LANG=MODEL, got {pair!r}", file=sys.stderr)
            return 2
        tts[lang] = model
    stt_models = [s for s in args.stt.split(",") if s]
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    rows: list[Row] = []
    load_times: dict[str, float] = {}
    w = Worker(argv)
    try:
        fake = w.wait_ready()
        print(f"worker ready ({'fake models' if fake else 'real models'})", file=sys.stderr)
        audio: dict[int, bytes] = {}
        for n, stt in enumerate(stt_models):
            t0 = time.monotonic()
            w.call("load", timeout=LOAD_TIMEOUT_S, stt=stt, tts=tts)
            load_times[stt] = time.monotonic() - t0
            for warn in [e for e in w.events if e.get("ev") == "warning"]:
                print(f"warning: {warn.get('message', warn)}", file=sys.stderr)
            w.events.clear()
            for i, (lang, text) in enumerate(PHRASES):
                row = Row(stt, "tts", lang, text)
                rows.append(row)
                try:
                    if n == 0:  # synthesize once; every STT model hears the same audio
                        pcm, row.ttfa, row.tts_total = w.tts(text, lang)
                        audio[i] = pcm
                        write_wav(out_dir / f"{i + 1}-{lang}-{tts[lang]}.wav", pcm, OUT_RATE)
                    transcribe(w, row, resample(samples(audio[i]), OUT_RATE, IN_RATE))
                except (WorkerError, KeyError) as e:
                    row.error = str(e)
            for path, lang, text in args.wav or []:
                row = Row(stt, path.name, lang, text)
                rows.append(row)
                try:
                    transcribe(w, row, read_wav(path))
                except (WorkerError, OSError, ValueError, wave.Error) as e:
                    row.error = str(e)
    except WorkerError as e:
        print(f"FAILED: {e}", file=sys.stderr)
        return 1
    finally:
        w.close()

    report(rows, load_times, tts, out_dir)
    return 1 if any(r.error for r in rows) else 0


def report(rows: list[Row], load_times: dict[str, float], tts: dict[str, str], out_dir: Path) -> None:
    def ms(x: float | None) -> str:
        return "-" if x is None else f"{x * 1000:.0f} ms"

    print()
    for stt, secs in load_times.items():
        print(f"load {stt} + tts {tts}: {secs:.1f} s")
    print()
    print(f"{'stt':<26} {'src':<6} {'lang':<4} {'heard':<4} {'CER':>5} {'VAD':>4} {'TTS 1st':>8} {'TTS all':>8}  text / heard")
    for r in rows:
        src = "tts" if r.source == "tts" else "wav"
        if r.error:
            print(f"{r.stt:<26} {src:<6} {r.lang:<4} ERROR {r.error}")
            continue
        flag = "" if r.heard_lang == r.lang else " (!)"
        print(
            f"{r.stt:<26} {src:<6} {r.lang:<4} {r.heard_lang + flag:<4} {r.cer * 100:4.0f}% {r.vad_max:4.2f} "
            f"{ms(r.ttfa):>8} {ms(r.tts_total):>8}  {r.text}\n{'':>72}→ {r.heard}"
        )
    print()
    print("summary (mean CER, language right):")
    for stt in load_times:
        for lang in ("uk", "ru", "en"):
            mine = [r for r in rows if r.stt == stt and r.lang == lang and not r.error]
            if mine:
                mean = sum(r.cer for r in mine) / len(mine)
                ok = sum(r.heard_lang == lang for r in mine)
                print(f"  {stt:<26} {lang}: CER {mean * 100:4.1f}%  lang {ok}/{len(mine)}")
    firsts = [r.ttfa for r in rows if r.ttfa is not None]
    if firsts:
        firsts.sort()
        print(f"  TTS first audio: median {ms(firsts[len(firsts) // 2])}, worst {ms(firsts[-1])} (target ≤ 1200 ms)")
    print(f"  voice samples: {out_dir}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--fake", action="store_true", help="the worker's stdlib fake models (no downloads)")
    ap.add_argument("--stt", default=DEFAULT_STT, help="STT model id(s), comma-separated, compared on the same audio")
    ap.add_argument("--tts", action="append", metavar="LANG=MODEL", help="override one language's voice")
    ap.add_argument("--tts-all", metavar="MODEL", help="one voice for every language, e.g. zonos3-mini")
    ap.add_argument("--wav", action="append", type=parse_wav_arg, metavar='PATH=LANG="TEXT"', help="your own recording")
    ap.add_argument("--out", default=os.path.join(os.path.expanduser("~"), "agentic-voice-smoke"), help="where WAVs go")
    return run(ap.parse_args())


if __name__ == "__main__":
    sys.exit(main())
