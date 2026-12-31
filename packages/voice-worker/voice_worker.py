# /// script
# requires-python = ">=3.12,<3.13" # pokka-tts needs 3.12
# dependencies = [
#   "numpy>=2", "mlx-whisper>=0.4", "parakeet-mlx>=0.8",
#   "onnxruntime>=1.20", "kaldi-native-fbank>=1.20",
#   "pokka-tts>=1.0.5", "holos-tts-mlx>=0.1", "mlx-audio>=0.6.6", "misaki[en]", "transformers>=5", "unicode-rbnf>=2.5", "babel>=2.17",
#   "mlx<0.33", # 0.33 has no build for macOS 14
#   "torch<2.16", # 2.16 breaks Kokoro (torch.jit.script is gone) and Holos (stanza ships old-format model files)
#   "en-core-web-sm @ https://github.com/explosion/spacy-models/releases/download/en_core_web_sm-3.8.0/en_core_web_sm-3.8.0-py3-none-any.whl",
#   "ukrainian-word-stress @ https://github.com/patriotyk/ukrainian-word-stress/archive/d5b37ea0abe9711930d9c3b0b13edec5a0675512.tar.gz",
#   "ipa-uk @ https://github.com/patriotyk/ipa-uk/archive/3faf05ec50fd4880965b6c76f8e479a4f82117f5.tar.gz",
# ]
#
# [tool.uv]
# # Archives, not git: a Mac without Apple's developer tools has no git. ukrainian-word-stress asks for this one through git.
# override-dependencies = ["ukrainian-accentor @ https://github.com/egorsmkv/ukrainian-accentor/archive/3dff5ecd2ac91e879086c0e2a7f1ce079603c9f1.tar.gz"]
# ///
"""Local voice worker: ears and mouth for the Engine daemon. No brain, no turn-taking.

The Bun daemon spawns it as `uv run --script packages/voice-worker/voice_worker.py [--fake]` and
talks one JSON object per line over stdin/stdout (spec: orchestration/docs/specs/voice-in-app-v1.md,
"Wire: daemon <-> worker"). Turn-taking lives in the daemon (TypeScript); this process only runs
model calls: Silero VAD, Smart Turn v3, speech-to-text, text-to-speech and voice prints.

The dependency block above is the voice spike's (spikes/voice/local/pipeline.py on
spike/voice-stack) minus `websockets` and `httpx`, which only the spike's brain and server used.
Keeping the rest identical lets uv reuse the packages already cached on the Mac. `parakeet-mlx` is
unused here but stays so the resolver picks the same `mlx` as the spike did. The versions are fixed
in `voice_worker.py.lock`, which uv reads by itself; README.md says how to update them.

`--fake` is stdlib only (no numpy/MLX/torch import at all) and deterministic, so the daemon's tests
and CI run without models. Every real-model import is lazy, inside the class that needs it.

Privacy: mic audio, transcripts and voice prints stay in memory. They are never written to disk and
never logged, and no sound or print is kept after its answer; stderr logs carry model names, timings,
sizes and error types only. The macOS `say` fallback writes the *assistant's* synthesized speech to a
temp file that is deleted right after it is read, as in the spike.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import binascii
import hashlib
import json
import logging
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import unicodedata
import warnings
import wave
from array import array
from collections.abc import Callable, Generator, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import closing, contextmanager
from dataclasses import dataclass, field
from functools import partial
from pathlib import Path
from typing import TYPE_CHECKING, Any, BinaryIO, NamedTuple

if TYPE_CHECKING:
    import numpy as np

IN_RATE = 16000
OUT_RATE = 24000
VAD_FRAME = 512
TURN_MAX_S = 8
MAX_PCM_S = 60
MAX_TEXT = 5000
TTS_CHUNK = OUT_RATE // 2
SPEEDS = {"slow": 0.85, "normal": 1.0, "fast": 1.2}
STRETCH_HOP = OUT_RATE * 15 // 1000
STRETCH_SEEK = OUT_RATE // 100
MAX_PCM_B64 = 4 * math.ceil(MAX_PCM_S * IN_RATE * 2 / 3)
MAX_LINE = MAX_PCM_B64 + 64 * 1024
LANGS = (
    "uk", "en", "ru", "ar", "bg", "bn", "ca", "cs", "da", "de",
    "el", "es", "fi", "fr", "he", "hi", "hr", "hu", "id", "it",
    "ja", "kk", "kn", "ko", "lt", "ms", "nl", "no", "pl", "pt",
    "ro", "sk", "sl", "sv", "ta", "te", "th", "tr", "vi", "zh",
)
SAY_VOICES = {
    "uk": "Lesya", "en": "Samantha", "ru": "Milena", "ar": "Majed", "bg": "Daria",
    "bn": "Piya", "ca": "Montse", "cs": "Zuzana", "da": "Sara", "de": "Anna",
    "el": "Melina", "es": "Mónica", "fi": "Satu", "fr": "Thomas", "he": "Carmit",
    "hi": "Lekha", "hr": "Lana", "hu": "Tünde", "id": "Damayanti", "it": "Alice",
    "ja": "Kyoko", "kk": "Aru", "kn": "Soumya", "ko": "Yuna", "lt": "Ona",
    "ms": "Amira", "nl": "Xander", "no": "Nora", "pl": "Zosia", "pt": "Luciana",
    "ro": "Ioana", "sk": "Laura", "sl": "Tina", "sv": "Alva", "ta": "Vani",
    "te": "Geeta", "th": "Kanya", "tr": "Yelda", "vi": "Linh", "zh": "Tingting",
}
SAY_LOCALES = {"no": "nb"}
QWEN_LANGS = {
    "de": "German", "en": "English", "es": "Spanish", "fr": "French", "it": "Italian",
    "ja": "Japanese", "ko": "Korean", "pt": "Portuguese", "ru": "Russian", "zh": "Chinese",
}
HEARD_P = 0.02
FOREIGN_P = 0.9
FOREIGN_GAIN = 0.05
PRINT_WINDOW = IN_RATE * 3 // 2
PRINT_STEP = PRINT_WINDOW // 2
PRINT_MIN = IN_RATE

FAKE_TTS_SAMPLES_PER_CHAR = OUT_RATE // 50
FAKE_TTS_CHUNK = OUT_RATE // 10

log = logging.getLogger("voice-worker")
os.environ["ORT_DISABLE_TELEMETRY"] = "1"
DEBUG = os.environ.get("AGENTIC_VOICE_DEBUG") == "1"


@dataclass(frozen=True)
class ModelSpec:
    """One model id from the spec's catalogue and where its weights come from."""

    kind: str
    repo: str | None
    langs: tuple[str, ...] | None = None
    allow_patterns: tuple[str, ...] | None = None
    revision: str | None = None


CATALOG: dict[str, ModelSpec] = {
    "parakeet-tdt-0.6b-v3-uk": ModelSpec(
        "stt",
        "ihnatov-yuri/parakeet-tdt-0.6b-v3-uk",
        allow_patterns=("config.json", "generation_config.json", "processor_config.json", "tokenizer*", "model.safetensors"),
    ),
    "parakeet-tdt-0.6b-v3": ModelSpec(
        "stt",
        "nvidia/parakeet-tdt-0.6b-v3",
        allow_patterns=("config.json", "generation_config.json", "processor_config.json", "tokenizer*", "model.safetensors"),
    ),
    "engine-parakeet": ModelSpec(
        "stt",
        "libradev/engine-parakeet",
        allow_patterns=("config.json", "generation_config.json", "processor_config.json", "tokenizer*", "model.safetensors"),
        revision="0c228916894a41b4d7436f8c15f9da16f8da30a8",
    ),
    "whisper-large-v3-turbo": ModelSpec("stt", "mlx-community/whisper-large-v3-turbo"),
    "holos-uk": ModelSpec(
        "tts",
        "patriotyk/HolosTTS",
        langs=("uk",),
        allow_patterns=("mlx/config.json", "mlx/model.safetensors", "mlx/voices.npz"),
    ),
    "kokoro-en": ModelSpec("tts", "mlx-community/Kokoro-82M-bf16", langs=("en",)),
    "qwen3-tts-ru": ModelSpec("tts", "mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16", langs=tuple(QWEN_LANGS)),
    "zonos3-mini": ModelSpec("tts", "mlx-community/ZONOS3-Mini", langs=("uk", "en", "ru")),
    "pokka": ModelSpec(
        "tts",
        "bgub/pokka",
        langs=(
            "uk", "en", "ru", "ar", "bn", "cs", "de", "es", "fr", "hi", "id",
            "it", "ko", "nl", "pl", "pt", "sv", "th", "tr", "vi", "zh",
        ),
        allow_patterns=("pokka-q8/*",),
    ),
    "macos-say": ModelSpec("tts", None),
    "silero-vad": ModelSpec("helper", "mlx-community/silero-vad"),
    "smart-turn-v3": ModelSpec("helper", "mlx-community/smart-turn-v3"),
    "campplus-voxceleb": ModelSpec(
        "helper",
        "Wespeaker/wespeaker-voxceleb-campplus",
        allow_patterns=("voxceleb_CAM++.onnx",),
        revision="acf623ad8ca746e50baa432255cf8fc57c669c45",
    ),
}
HELPERS = ("silero-vad", "smart-turn-v3")


class BadRequest(Exception):
    """A request the worker refuses; the message goes back to the daemon as is (never user data)."""


class Garbled(Exception):
    """A voice could not say this one text; the voice itself is fine."""


@dataclass(frozen=True)
class LoadConfig:
    stt: str | None
    tts: dict[str, str]
    added: tuple[str, ...] = ()
    listen: tuple[str, ...] = ()
    speakers: dict[str, str] = field(default_factory=dict)
    prints: bool = False


def is_listening_model(model: Any) -> bool:
    return isinstance(model, str) and CATALOG.get(model, ModelSpec("", None)).kind == "stt"


def parse_load(msg: dict[str, Any]) -> LoadConfig:
    stt = msg.get("stt")
    if stt is not None and not is_listening_model(stt):
        raise BadRequest(
            f"unknown stt model (expected one of {sorted(k for k, v in CATALOG.items() if v.kind == 'stt')})"
        )
    tts_in = msg.get("tts", {})
    if not isinstance(tts_in, dict):
        raise BadRequest("tts must be an object of language -> model id")
    tts: dict[str, str] = {}
    for lang, model in tts_in.items():
        if lang not in LANGS:
            raise BadRequest(f"unknown tts language (expected one of {list(LANGS)})")
        spec = CATALOG.get(model) if isinstance(model, str) else None
        if spec is None or spec.kind != "tts":
            raise BadRequest(f"unknown tts model for {lang}")
        if spec.langs is not None and lang not in spec.langs:
            raise BadRequest(f"{model} cannot speak {lang}")
        tts[lang] = model
    added = msg.get("added", [])
    if not isinstance(added, list) or any(lang not in LANGS for lang in added):
        raise BadRequest(f"added must be a list of languages (each one of {list(LANGS)})")
    listen = msg.get("listen", [])
    if not isinstance(listen, list) or not all(is_listening_model(m) for m in listen):
        raise BadRequest("listen must be a list of stt model ids")
    speakers = msg.get("speakers", {})
    if not isinstance(speakers, dict):
        raise BadRequest("speakers must be an object of tts model id -> voice id")
    for model, speaker in speakers.items():
        if CATALOG.get(model, ModelSpec("", None)).kind != "tts":
            raise BadRequest("speakers names an unknown tts model")
        if not isinstance(speaker, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", speaker):
            raise BadRequest(f"the voice of {model} must be a voice id")
    prints = msg.get("prints", False)
    if not isinstance(prints, bool):
        raise BadRequest("prints must be true or false")
    return LoadConfig(stt, tts, tuple(added), tuple(listen), dict(speakers), prints)


def pick_language(probs: dict[str, float], prior: str, added: tuple[str, ...]) -> str:
    """The language of one utterance, always one the user added: an accent or a mixed phrase can sound
    like a neighbouring language to the model even when it is sure. The prior (the conversation's
    language) nudges a close call x6, and stands when the phrase sounds like none of the added ones:
    the largest of tiny leftovers can be a language nobody spoke, and Whisper told English translates."""
    if prior in added and max(probs.get(c, 0.0) for c in added) < HEARD_P:
        return prior
    return max([c for c in LANGS if c in added] or ["en"], key=lambda c: probs.get(c, 0.0) * (6.0 if c == prior else 1.0))


def foreign_language(probs: dict[str, float], added: tuple[str, ...], offered: tuple[str, ...], logprob: float, hear_in: Callable[[str], float]) -> str:
    """The language a phrase is really in when the user has not added it, else "". `logprob` is the average
    one of the words it was heard as; `hear_in` hears it again in the language given and returns the same.

    An accent or a mixed phrase can sound like a neighbouring language with p of 0.99, so the words must
    also come out better in it. The two limits were set on Whisper turbo on a CPU, on 144 phrases of
    synthetic speech and FLEURS: they find 29 of 32 Russian ones and none of 112 in Ukrainian or mixed.

    A language in `offered` is one the user was already asked about. It is not asked about again, so its
    name is enough and the phrase is not heard a second time."""
    top = max(probs, key=lambda c: probs[c], default="")
    if top not in LANGS or top in added or probs[top] < FOREIGN_P:
        return ""
    if top in offered:
        return top
    if logprob >= -FOREIGN_GAIN:
        return ""
    return top if hear_in(top) - logprob > FOREIGN_GAIN else ""


def decode_pcm(value: Any, rate: int = IN_RATE) -> bytes:
    """Base64 PCM16 LE -> bytes. Size is checked before decoding so a huge line costs nothing."""
    if not isinstance(value, str):
        raise BadRequest("pcm must be a base64 string")
    if len(value) > 4 * math.ceil(MAX_PCM_S * rate * 2 / 3):
        raise BadRequest(f"pcm longer than {MAX_PCM_S} s")
    try:
        raw = base64.b64decode(value, validate=True)
    except (binascii.Error, ValueError):
        raise BadRequest("pcm is not valid base64") from None
    if len(raw) % 2:
        raise BadRequest("pcm must hold whole 16-bit samples")
    return raw


class Out:
    """The only writer of the protocol channel: one JSON object per line, flushed, under a lock."""

    def __init__(self, fd: int) -> None:
        self._f = os.fdopen(fd, "w", encoding="utf-8", newline="\n")
        self._lock = threading.Lock()

    def send(self, obj: dict[str, Any]) -> None:
        line = json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        with self._lock:
            try:
                self._f.write(line + "\n")
                self._f.flush()
            except BrokenPipeError:
                os._exit(1)

    def event(self, ev: str, **fields: Any) -> None:
        self.send({"ev": ev, **fields})


def finite(p: float) -> float:
    """JSON has no NaN; a model glitch must not kill the line."""
    return round(p, 4) if math.isfinite(p) else 0.0


def _samples(raw: bytes) -> array[int]:
    a = array("h")
    a.frombytes(raw)
    if sys.byteorder == "big":
        a.byteswap()
    return a


def print_windows(samples: int) -> list[slice]:
    """The pieces of a sound that get a voice print each: 1.5 s long, every 0.75 s, the last one at
    the very end. A sound of 1 to 1.5 s is one piece; a shorter one says too little about a voice."""
    if samples < PRINT_MIN:
        return []
    last = max(0, samples - PRINT_WINDOW)
    return [slice(at, at + PRINT_WINDOW) for at in (*range(0, last, PRINT_STEP), last)]


class Heard(NamedTuple):
    text: str
    lang: str
    foreign: str = ""


class FakeModels:
    """Deterministic stand-ins with the real models' shapes, for the daemon's tests and CI."""

    fake = True

    def __init__(self) -> None:
        self.loaded: set[str] = set()
        self.pending = b""
        self.prints = False

    async def load(self, cfg: LoadConfig, out: Out) -> bool:
        self.prints = cfg.prints
        for model in [*HELPERS, cfg.stt, *cfg.listen, *cfg.tts.values()]:
            if model is not None and model not in self.loaded:
                out.event("loading", model=model)
                self.loaded.add(model)
                out.event("loaded", model=model)
        return False

    def vad(self, raw: bytes) -> list[float]:
        buf = self.pending + raw
        whole = len(buf) // (2 * VAD_FRAME) * 2 * VAD_FRAME
        self.pending = buf[whole:]
        probs = []
        for i in range(0, whole, 2 * VAD_FRAME):
            frame = _samples(buf[i : i + 2 * VAD_FRAME])
            loud = sum(abs(s) for s in frame) / VAD_FRAME > 1000
            probs.append(0.9 if loud else 0.05)
        return probs

    def vad_reset(self) -> None:
        self.pending = b""

    def turn(self, raw: bytes) -> float:
        return 0.95

    def stt(self, raw: bytes, prior: str, model: str | None = None, lang: str = "", awaited: Awaited | None = None, offered: tuple[str, ...] | None = None) -> Heard:
        if model is not None:
            if model not in self.loaded:
                raise BadRequest(f"{model} is not loaded")
            return Heard(f"{model} heard {len(raw) // 2} samples", prior)
        return Heard(f"fake transcript {len(raw) // 2} samples", lang or "en")

    def voices(self, raw: bytes) -> list[list[float]]:
        """Two people: one speaks in samples that add up to zero or more, the other below zero."""
        samples = _samples(raw) if self.prints else []
        return [[1.0, 0.0] if sum(samples[w]) >= 0 else [0.0, 1.0] for w in print_windows(len(samples))]

    def tts(self, text: str, lang: str, out: Out, voice_of: str | None = None) -> Generator[bytes, None, None]:
        silence = bytes(2 * FAKE_TTS_CHUNK)
        left = len(text) * FAKE_TTS_SAMPLES_PER_CHAR
        while left > 0:
            n = min(left, FAKE_TTS_CHUNK)
            yield silence[: 2 * n]
            left -= n

    def at_speed(self, speech: Generator[bytes, None, None], factor: float) -> Generator[bytes, None, None]:
        with closing(speech):
            for pcm in speech:
                yield bytes(2 * round(len(pcm) // 2 / factor))

    def download(self, model: str) -> bool:
        return False


def to_float(raw: bytes) -> np.ndarray:
    import numpy as np

    return np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0


def to_pcm24k(audio: Any, rate: int) -> bytes:
    """Float audio at any rate -> PCM16 LE at 24 kHz (linear resampling, cheap and good enough for speech)."""
    import numpy as np

    a = np.asarray(audio, dtype=np.float32).reshape(-1)
    if rate != OUT_RATE and a.size:
        n = max(1, round(a.size * OUT_RATE / rate))
        a = np.interp(np.linspace(0, a.size - 1, n), np.arange(a.size), a).astype(np.float32)
    return (np.clip(a, -1, 1) * 32767).astype("<i2").tobytes()


def in_chunks(pcm: bytes) -> Iterator[bytes]:
    for i in range(0, len(pcm), 2 * TTS_CHUNK):
        yield pcm[i : i + 2 * TTS_CHUNK]


class TimeStretch:
    """Makes 24 kHz PCM16 speech faster or slower and keeps its pitch (WSOLA), chunk by chunk.

    Every 15 ms it fades from where the speech would go on by itself to the most similar place
    within 10 ms of where it should be by now. The samples are whole numbers, so the sums are exact
    and the result does not depend on how the speech was cut into chunks."""

    def __init__(self, factor: float) -> None:
        import numpy as np

        self.factor = factor
        self.fade = 0.5 - 0.5 * np.cos(np.pi * (np.arange(STRETCH_HOP) + 0.5) / STRETCH_HOP)
        self.audio = np.zeros(0)
        self.start = 0
        self.goes_on = 0
        self.hops = 0

    def feed(self, pcm: bytes) -> bytes:
        import numpy as np

        self.audio = np.concatenate([self.audio, np.frombuffer(pcm, dtype="<i2")])
        end = self.start + self.audio.size
        out = [np.zeros(0)]
        while max(self._due() + STRETCH_SEEK, self.goes_on) + STRETCH_HOP <= end:
            out.append(self._hop())
        keep = max(self.start, min(self.goes_on, self._due() - STRETCH_SEEK))
        self.audio, self.start = self.audio[keep - self.start :], keep
        return np.rint(np.concatenate(out)).astype("<i2").tobytes()

    def flush(self) -> bytes:
        return self.audio[self.goes_on - self.start :].astype("<i2").tobytes()

    def _due(self) -> int:
        return round(self.hops * STRETCH_HOP * self.factor)

    def _hop(self) -> np.ndarray:
        import numpy as np

        due = self._due()
        first = max(due - STRETCH_SEEK, self.start)
        near = self.audio[first - self.start : due + STRETCH_SEEK + STRETCH_HOP - self.start]
        old = self.audio[self.goes_on - self.start :][:STRETCH_HOP]
        power = np.concatenate([[0], np.cumsum(near**2)])
        likeness = np.correlate(near, old, "valid") / np.sqrt(power[STRETCH_HOP:] - power[:-STRETCH_HOP] + 1)
        best = int(np.argmax(likeness))
        self.goes_on = first + best + STRETCH_HOP
        self.hops += 1
        return old + (near[best : best + STRETCH_HOP] - old) * self.fade


class SileroVAD:
    """Silero VAD (MLX): one speech probability per 512-sample frame. State and leftover samples
    carry over between calls, so the daemon can send audio in any frame size."""

    def __init__(self) -> None:
        from mlx_audio.vad.utils import load_model

        self.model = load_model("mlx-community/silero-vad")
        self.reset()

    def reset(self) -> None:
        import numpy as np

        self.state: Any = None
        self.pending = np.zeros(0, dtype=np.float32)

    def feed(self, audio: np.ndarray) -> list[float]:
        import numpy as np

        self.pending = np.concatenate([self.pending, audio])
        probs = []
        while self.pending.size >= VAD_FRAME:
            chunk, self.pending = self.pending[:VAD_FRAME], self.pending[VAD_FRAME:]
            prob, self.state = self.model.feed(chunk, self.state, sample_rate=IN_RATE)
            probs.append(finite(float(np.asarray(prob).reshape(-1)[0])))
        return probs


class SmartTurn:
    """Smart Turn v3 (MLX, ~10 ms): probability that the speaker has finished, from the audio alone."""

    def __init__(self) -> None:
        from mlx_audio.vad.utils import load_model

        self.model = load_model("mlx-community/smart-turn-v3")

    def predict(self, audio: np.ndarray) -> float:
        audio = audio[-TURN_MAX_S * IN_RATE :]
        if audio.size == 0:
            return 0.0
        return finite(float(self.model.predict_endpoint(audio, sample_rate=IN_RATE).probability))


class VoicePrints:
    """Whose voice a sound is: WeSpeaker CAM++ (Apache-2.0) on the CPU, one unit vector per window.
    Two prints of one person have a larger product than prints of two people.

    One thread: more of them would take the cores from hearing and speaking. The features are part of
    the model: another window shape, floor or scale moves every product and the threshold with it."""

    SHA256 = "b50810498b5bcf5773d086f6993d344476bd0c88b566a41e8d801aaf8461efad"

    def __init__(self) -> None:
        import kaldi_native_fbank as knf
        import onnxruntime as ort
        from huggingface_hub import snapshot_download

        spec = CATALOG["campplus-voxceleb"]
        file = (spec.allow_patterns or ())[0]
        weights = Path(snapshot_download(spec.repo, revision=spec.revision, allow_patterns=[file], local_files_only=True), file).read_bytes()
        if hashlib.sha256(weights).hexdigest() != self.SHA256:
            raise ValueError("not the expected file")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        self.session = ort.InferenceSession(weights, options, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name
        self.knf = knf
        self.fbank = knf.FbankOptions()
        self.fbank.frame_opts.dither = 0
        self.fbank.frame_opts.samp_freq = IN_RATE
        self.fbank.frame_opts.window_type = "hamming"
        self.fbank.mel_opts.num_bins = 80
        self.fbank.energy_floor = 0

    def of(self, audio: np.ndarray) -> list[list[float]]:
        return [self._print(audio[w]) for w in print_windows(audio.size)]

    def _print(self, audio: np.ndarray) -> list[float]:
        import numpy as np

        bank = self.knf.OnlineFbank(self.fbank)
        bank.accept_waveform(IN_RATE, (audio * 32768).tolist())
        feats = np.stack([bank.get_frame(i) for i in range(bank.num_frames_ready)]).astype(np.float32)
        feats -= feats.mean(0)
        v = self.session.run(None, {self.input: feats[None]})[0].reshape(-1)
        return np.round((v / np.linalg.norm(v)).astype(np.float64), 5).tolist()


def voice_prints() -> VoicePrints | None:
    """Without this model voice works as it did before there was one, so its failure is nobody's error."""
    t0 = time.monotonic()
    try:
        prints = VoicePrints()
    except (Exception, SystemExit) as e:
        log.warning("no voice prints: %s", type(e).__name__, exc_info=DEBUG)
        return None
    log.info("loaded campplus-voxceleb in %.1f s", time.monotonic() - t0)
    return prints


Awaited = Callable[[], bool]


class GaveWay(BadRequest):
    """A live caption that stopped because a phrase waits for the same model."""


def give_way(awaited: Awaited | None) -> None:
    if awaited is not None and awaited():
        raise GaveWay("a phrase waits; the live caption gave way")


class Parakeet:
    """Parakeet TDT v3 through transformers on the Mac GPU (MPS): ~0.06-0.15 s per utterance.
    Three checkpoints, same architecture: the Ukrainian fine-tune (ihnatov-yuri/parakeet-tdt-0.6b-v3-uk,
    keeps English words in Ukrainian speech, no Russian in its training data), NVIDIA's
    multilingual base (nvidia/parakeet-tdt-0.6b-v3) and Engine's own for nine
    languages, merged from these two and Parakeet Ultra (libradev/engine-parakeet). All CC-BY-4.0. No language id: the daemon tells the language from the transcript."""

    def __init__(self, model: str) -> None:
        import numpy as np
        import torch
        from huggingface_hub import snapshot_download
        from transformers import AutoProcessor, ParakeetForTDT

        spec = CATALOG[model]
        source = snapshot_download(spec.repo, revision=spec.revision, allow_patterns=list(spec.allow_patterns or ()), local_files_only=True) if spec.revision else spec.repo
        self.torch = torch
        self.proc = AutoProcessor.from_pretrained(source)
        self.model = ParakeetForTDT.from_pretrained(source, dtype=torch.float16).to("mps").eval()
        self.transcribe(np.zeros(IN_RATE, dtype=np.float32))

    def transcribe(self, audio: np.ndarray, prior: str = "", lang: str = "", awaited: Awaited | None = None, offered: tuple[str, ...] | None = None) -> Heard:
        if audio.size < 1600:
            return Heard("", "")
        inputs = self.proc(audio, sampling_rate=IN_RATE, return_tensors="pt").to("mps", self.torch.float16)
        with self.torch.no_grad():
            out = self.model.generate(**inputs)
        seq = getattr(out, "sequences", out)
        text = self.proc.batch_decode(seq, skip_special_tokens=True)[0].strip()
        return Heard(text, "")


class WhisperMLX:
    """Whisper on MLX. One encoder pass: pick the utterance's language (pick_language), then decode.

    Each utterance is heard in one of the added languages, whichever it sounds most like. Only a live
    caption names its language, so that the words on screen do not switch it inside one phrase. With
    `offered` a phrase in a language that is not added is noticed too; one of these is only named, without hearing it again."""

    added: tuple[str, ...] = ()

    def __init__(self, repo: str) -> None:
        import mlx.core as mx
        import numpy as np
        from mlx_whisper.transcribe import ModelHolder

        self.mx = mx
        self.model = ModelHolder.get_model(repo, mx.float16)
        self.transcribe(np.zeros(IN_RATE // 2, dtype=np.float32))

    def transcribe(self, audio: np.ndarray, prior: str = "", lang: str = "", awaited: Awaited | None = None, offered: tuple[str, ...] | None = None) -> Heard:
        from mlx_whisper.audio import N_FRAMES, log_mel_spectrogram, pad_or_trim
        from mlx_whisper.decoding import DecodingOptions, decode, detect_language

        if audio.size < 1600:
            return Heard("", "")
        mel = pad_or_trim(log_mel_spectrogram(audio, n_mels=self.model.dims.n_mels), N_FRAMES, axis=-2)
        with self.giving_way(awaited):
            feats = self.model.encoder(mel.astype(self.mx.float16)[None])
        _, probs = detect_language(self.model, feats)
        lang = lang or pick_language(probs[0], prior, self.added)

        def hear(lang: str) -> Any:
            return decode(self.model, feats, DecodingOptions(language=lang, temperature=0.0, without_timestamps=True))[0]

        def hear_again(lang: str) -> float:
            t0 = time.monotonic()
            again = hear(lang).avg_logprob
            log.info("heard a phrase in a second language in %d ms", (time.monotonic() - t0) * 1000)
            return again

        out = hear(lang)
        text = out.text.strip()
        foreign = foreign_language(probs[0], self.added, offered, out.avg_logprob, hear_again) if text and offered is not None else ""
        return Heard(text, lang, foreign)

    @contextmanager
    def giving_way(self, awaited: Awaited | None) -> Iterator[None]:
        """Runs the encoder, most of the work, block by block, and stops it once a phrase waits."""
        encoder = self.model.encoder
        blocks = encoder.blocks

        def step(block: Any, x: Any, **kwargs: Any) -> Any:
            out = block(x, **kwargs)
            self.mx.eval(out[0])
            give_way(awaited)
            return out

        if awaited is not None:
            encoder.blocks = [partial(step, block) for block in blocks]
        try:
            yield
        finally:
            encoder.blocks = blocks


STT_MODELS: dict[str, Callable[[], Any]] = {
    "parakeet-tdt-0.6b-v3-uk": lambda: Parakeet("parakeet-tdt-0.6b-v3-uk"),
    "parakeet-tdt-0.6b-v3": lambda: Parakeet("parakeet-tdt-0.6b-v3"),
    "engine-parakeet": lambda: Parakeet("engine-parakeet"),
    "whisper-large-v3-turbo": lambda: WhisperMLX("mlx-community/whisper-large-v3-turbo"),
}


def say_voices(listing: str) -> dict[str, str]:
    """The voice for each language, from what `say -v ?` prints (name, locale, # sample). A language
    this Mac has no voice for is left out. An empty listing says nothing, so the usual names stand."""
    found = re.findall(r"^(.+?)\s+([a-z]{2,3})_\w+\s+#", listing, re.MULTILINE)
    out: dict[str, str] = {}
    for lang, name in SAY_VOICES.items():
        names = [n for n, code in found if code == SAY_LOCALES.get(lang, lang)]
        if names or not found:
            out[lang] = name if name in names or not names else names[0]
    return out


class MacSay:
    """Fallback voice: one macOS system voice per language. Zero download.

    `say` speaks with another voice, and still succeeds, when it does not know the name it was given.
    So the names are read from this Mac: a missing one is replaced by any voice of that language, and with none
    the language is refused rather than read by an English voice."""

    rate = OUT_RATE

    def __init__(self) -> None:
        if shutil.which("say") is None:
            raise RuntimeError("macOS `say` is not available")
        try:
            listing = subprocess.run(["say", "-v", "?"], check=True, capture_output=True, timeout=10).stdout.decode("utf-8", "replace")
        except (OSError, subprocess.SubprocessError) as e:
            log.warning("cannot list the system voices (%s); using the usual names", type(e).__name__)
            listing = ""
        self.voices = say_voices(listing)

    def stream(self, text: str, lang: str) -> Iterator[np.ndarray]:
        import numpy as np

        if lang not in self.voices:
            raise BadRequest(f"this Mac has no system voice for {lang}")
        fd, path = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            subprocess.run(
                [
                    "say",
                    "-v",
                    self.voices[lang],
                    "--file-format=WAVE",
                    f"--data-format=LEI16@{OUT_RATE}",
                    "-o",
                    path,
                    "--",
                    text,
                ],
                check=True,
                capture_output=True,
            )
            with wave.open(path, "rb") as w:
                self.rate = w.getframerate()
                pcm = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2")
        finally:
            os.unlink(path)
        yield pcm.astype(np.float32) / 32768.0


class Holos:
    """HolosTTS (Ukrainian) on MLX, streamed in small chunks. Text -> stress marks -> IPA -> audio."""

    def __init__(self) -> None:
        from holos_mlx import HolosTTS
        from ipa_uk import ipa

        self.model = HolosTTS()
        self.rate = int(getattr(self.model, "sample_rate", OUT_RATE))
        self.stressify = with_text_data("holos-uk", ukrainian_text)
        self.ipa = ipa
        voices = self.model.list_voices()
        wanted = os.environ.get("AGENTIC_HOLOS_VOICE")
        if wanted and wanted not in voices:
            log.warning("AGENTIC_HOLOS_VOICE is not a Holos voice; using %s", voices[0])
        self.voice = wanted if wanted in voices else voices[0]
        for _ in self.stream("Привіт.", "uk"):
            pass

    def stream(self, text: str, lang: str) -> Iterator[Any]:
        phonemes = self.ipa(self.stressify(text))
        yield from self.model.stream(phonemes, voice=self.voice, chunk_frames=20)


class ReadyVoices:
    """A model that comes with several voices. `VOICE` speaks until another one is chosen."""

    VOICE: str
    voice: str

    def knows(self, voice: str) -> bool:
        raise NotImplementedError

    def use_voice(self, voice: str | None) -> None:
        if voice is not None and not self.knows(voice):
            log.warning("%s has no such voice; using %s", type(self).__name__, self.VOICE)
            voice = None
        self.voice = voice or self.VOICE


class Kokoro(ReadyVoices):
    """Kokoro-82M (English) on MLX via mlx-audio. ~150-300 ms per sentence on Apple silicon.
    The first letter of a voice is its accent, American or British, and the text is read that way."""

    VOICE = "af_heart"

    def __init__(self) -> None:
        from mlx_audio.tts.utils import load

        self.model = load("mlx-community/Kokoro-82M-bf16")
        self.rate = int(getattr(self.model, "sample_rate", OUT_RATE))
        self.voice = self.VOICE
        self.warm_up()

    def warm_up(self) -> None:
        for _ in self.stream("Warm up.", "en"):
            pass

    def use_voice(self, voice: str | None) -> None:
        accent = self.voice[0]
        super().use_voice(voice)
        if self.voice[0] != accent:
            self.warm_up()

    def knows(self, voice: str) -> bool:
        return re.fullmatch(r"[ab][fm]_[a-z]+", voice) is not None

    def stream(self, text: str, lang: str) -> Iterator[Any]:
        for r in self.model.generate(text, voice=self.voice, lang_code=self.voice[0]):
            self.rate = int(getattr(r, "sample_rate", self.rate))
            yield r.audio


class Qwen3(ReadyVoices):
    """Qwen3-TTS 0.6B CustomVoice (Apache-2.0) for its ten languages, streamed: first audio ~0.25 s."""

    VOICE = "serena"

    def __init__(self) -> None:
        from mlx_audio.tts.utils import load_model

        self.model = load_model("mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16")
        self.rate = int(getattr(self.model, "sample_rate", OUT_RATE))
        self.voice = self.VOICE
        for _ in self.stream("Привет.", "ru"):
            pass

    def knows(self, voice: str) -> bool:
        return voice in self.model.get_supported_speakers()

    def stream(self, text: str, lang: str) -> Iterator[Any]:
        for r in self.model.generate_custom_voice(
            text=text, speaker=self.voice, language=QWEN_LANGS[lang], stream=True, streaming_interval=0.32
        ):
            self.rate = int(getattr(r, "sample_rate", self.rate))
            yield r.audio


class Zonos3:
    """ZONOS3-Mini (Zyphra, Apache-2.0 weights) on MLX via mlx-audio: one voice for uk, en and ru.

    The voice is a clone of AGENTIC_ZONOS_REF_AUDIO (a few seconds of a consenting speaker; no
    transcript needed) or else the preset AGENTIC_ZONOS_VOICE (default "jett", an English preset:
    test use only, the shipped voice must be one we have the rights to). The language comes from
    the text; mlx-audio's text normalizer is English-only, so it is off for uk/ru."""

    def __init__(self) -> None:
        from mlx_audio.tts.utils import load

        self.model = load("mlx-community/ZONOS3-Mini")
        self.rate = int(getattr(self.model, "sample_rate", 44100))
        ref = os.environ.get("AGENTIC_ZONOS_REF_AUDIO")
        if ref and not os.path.isfile(ref):
            log.warning("AGENTIC_ZONOS_REF_AUDIO is not a file; using a preset voice")
            ref = None
        self.embedding = self.model.extract_speaker_embedding(ref) if ref else None
        self.voice = None if ref else (os.environ.get("AGENTIC_ZONOS_VOICE") or "jett")
        for _ in self.stream("Привіт.", "uk"):
            pass

    def stream(self, text: str, lang: str) -> Iterator[Any]:
        for r in self.model.generate(
            text=text,
            voice=self.voice,
            speaker_embedding=self.embedding,
            lang_code="en",
            text_normalization=lang == "en",
            stream=True,
            streaming_interval=0.3,
        ):
            self.rate = int(getattr(r, "sample_rate", self.rate))
            yield r.audio


def spoken_seconds(text: str) -> float:
    """The longest a text may plausibly take to say, by its letters: one rule for every language.
    A digit, a sign or a letter of an acronym is a word of its own aloud, and a wide letter (Chinese,
    Korean) a syllable."""
    signs = sum(unicodedata.category(c)[0] in "NS" for c in text)
    signs += sum(len(run) for run in re.findall(r"[^\W\d_]{2,}", text) if run.isupper())
    letters = sum(0.35 if unicodedata.east_asian_width(c) == "W" else 0.1 for c in text)
    return 0.6 + letters + 0.4 * signs


GROUPED = re.compile(r"(?<![\w.,:/])(\+ ?)?(?:\d+|\(\d+\))(?:[ \u00a0\u202f-](?:\d+|\(\d+\)))*(?!\d|[.,:/]\d)")
THOUSANDS = re.compile(
    r"(?<!\d)(?<!\d[.,])(?:(?=\d{1,3}(?:[^\d \u00a0\u202f]|[ \u00a0\u202f]000))|(?<![^\W\d_])(?<![^\W\d_]-)(?<!\d:)(?<!(?<!\d)\d/)(?<!(?<!\d)\d\d/))"
    r"[1-9](?:\d?(?:,\d\d)+,\d{3}|\d{0,2}([ \u00a0\u202f.,'\u2019])\d{3}(?:\1\d{3})*)"
    r"(?:(?!\1)[.,](\d+))?(?!\d|[.,]\d|\1\d)"
)
NUMBER = re.compile(r"(?:(?<![\w)\]%\u00b0])[-\u2212]|(?<![^\s(])\u2013)?(?:(?<!\d)(?<!\d[.,])\d+[.,]\d+(?!\d|[.,:]\d)|\d+)")


def read_by_digits(number: str) -> bool:
    """A phone or card number, as opposed to an amount, a range of amounts or a date."""
    groups = re.findall(r"\d+", number)
    total = sum(map(len, groups))
    amount = r"[1-9]\d{0,2}(?:\s\d{3})+"
    if groups[-1].endswith("000") and re.fullmatch(rf"(?:{amount}|[1-9]\d*)", number.lstrip("+") if total < 11 else number):
        return False
    if number.startswith("+") or len(groups) == 1:
        return total >= 7 and (number[0] in "+0" or total >= 10)
    if len(groups) == 3 and max(map(len, groups)) == 4 and total <= 8:
        return False
    if re.search(r"\s", number) and all(re.fullmatch(rf"(?:\d{{4}}\s)?{amount}|\d+", part) for part in number.split("-")):
        return bool(re.fullmatch(r"\d{3}(?:\s\d{3}){2,}", number))
    return total >= 7 and (groups[0][0] == "0" or len(groups) > 2 and (total >= 9 or "-" in number))


def numbers_aloud(text: str, say: Callable[[str], str], point: str) -> str:
    """The text with its digits as words. `say` turns one number ("-5", "3.14") into words of the
    language and `point` is its decimal sign, which tells 1,250 from 1.250; the rest is decided here by
    the shape of the number, the same way for every language."""

    def digits(run: str) -> str:
        return " ".join(map(say, run))

    def grouped(m: re.Match[str]) -> str:
        if not read_by_digits(m[0]):
            return m[0]
        return (m[1] or "") + ", ".join(map(digits, re.findall(r"\d+", m[0])))

    def number(m: re.Match[str]) -> str:
        whole, dot, rest = re.sub("[\u2212\u2013]", "-", m[0]).replace(",", ".").partition(".")
        if re.fullmatch(r"0\d+", whole + dot) or len(whole) > 15:
            words = digits(re.sub(r"\D", "", whole + rest))
        else:
            words = say(whole + dot + rest[:9])
        before, after = text[: m.start()][-1:], text[m.end() :][:1]
        return " " * before.isalpha() + words + " " * after.isalpha()

    def amount(m: re.Match[str]) -> str:
        if m[1] == point and m[0].count(point) == 1 and not m[2]:
            return m[0]
        whole = re.sub(r"\D", "", m[0].removesuffix(m[2] or ""))
        return f"{whole}{point}{m[2]}" if m[2] else whole

    text = re.sub(r"\d", lambda m: str(int(m[0])), text)
    text = re.sub(r"(?<=\d)[\u066b\u066c](?=\d)", lambda m: point if m[0] == "\u066b" else " ", text)
    text = GROUPED.sub(grouped, text)
    text = THOUSANDS.sub(amount, text)
    foreign = "," if point == "." else r"\."
    text = re.sub(rf"\d+(?:[.,]\d+){{2,}}|(?<![\d.,])[1-9]\d*{foreign}\d*0(?!\d|[.,]\d)", lambda m: re.sub(r"[.,]", ", ", m[0]), text)
    text = re.sub(r"(?<=\d):(?=\d)", " ", text)
    text = re.sub(r"(?<=\d)[/\u2013-](?=\d)", ", ", text)
    return NUMBER.sub(number, text)


class Pokka(ReadyVoices):
    """Pokka (Apache-2.0): one voice for all its languages, also inside a mixed sentence. It knows
    Japanese too, but only with 100 MB of dictionaries that every voice user would have to download.

    Asked for only a few words it sometimes adds words of its own, before or after them, and then
    runs far longer than the text needs. So a short text is made whole and checked before anyone
    hears it, and tried again with another seed (an empty piece between tries lets a cancel
    through); when no try fits, `Garbled` hands that text to another voice. A long text is
    streamed, with a limit on how long each piece may run."""

    VOICE = "uk"
    SHORT_TOKENS = 25
    SEEDS = (470, 1470, 2470, 3470, 4470, 5470)
    STEPS_PER_S = 12.5

    def __init__(self) -> None:
        from pokka import PokkaTTS

        self.model = PokkaTTS.from_pretrained("bgub/pokka", variant="pokka")
        self.rate = int(self.model.SAMPLE_RATE)
        self.voices = frozenset(self.model.list_voices())
        self.voice = self.VOICE
        for _ in self.stream("The voice is ready, and this sentence is long enough to be streamed in pieces.", "en"):
            pass

    def knows(self, voice: str) -> bool:
        return voice in self.voices

    def aloud(self, text: str, lang: str) -> str:
        """Pokka turns digits into words by itself only for some of its languages, and mumbles the
        digits of the others. Those that it leaves are spelled here."""
        if not re.search(r"\d", text):
            return text
        from babel.numbers import get_decimal_symbol
        from pokka.frontend import normalize_text
        from unicode_rbnf import RbnfEngine

        read = normalize_text(text, lang)
        if not re.search(r"\d", read):
            return text
        try:
            engine = RbnfEngine.for_language(lang)
        except ValueError:
            return text
        hidden = str.maketrans("", "", "\u200b\u00ad")
        return numbers_aloud(read, lambda n: engine.format_number(n).text.translate(hidden), get_decimal_symbol(lang))

    def stream(self, text: str, lang: str) -> Iterator[Any]:
        if not any(c.isalnum() for c in text):
            return
        text = self.aloud(text, lang)
        tokens = len(self.model.frontend.encode(lang, text))
        limit_s = spoken_seconds(text)
        if tokens > self.SHORT_TOKENS:
            steps = min(300, math.ceil(1.45 * limit_s * self.STEPS_PER_S) + 25)
            yield from self.model.stream(text, lang=lang, voice=self.voice, max_steps=steps)
            return
        steps = math.ceil(limit_s * self.STEPS_PER_S) + 40
        tries: list[str] = []
        for seed in self.SEEDS:
            audio, _ = self.model.generate(text, lang=lang, voice=self.voice, seed=seed, max_steps=steps)
            if 0 < len(audio) <= limit_s * self.rate:
                yield audio
                return
            tries.append(f"{len(audio) / self.rate:.2f}")
            yield ()
        raise Garbled(f"{lang}, {tokens} tokens, limit {limit_s:.2f} s, tries {' '.join(tries)} s")


TTS_MODELS: dict[str, Callable[[], Any]] = {
    "pokka": Pokka,
    "zonos3-mini": Zonos3,
    "holos-uk": Holos,
    "kokoro-en": Kokoro,
    "qwen3-tts-ru": Qwen3,
    "macos-say": MacSay,
}


def ukrainian_text() -> Any:
    """Holos's stress marks: they fetch Stanza's Ukrainian models on first use."""
    from ukrainian_word_stress import Stressifier

    return Stressifier()


def has_ukrainian_text() -> bool:
    import stanza

    try:
        stanza.Pipeline("uk", processors="tokenize,pos,mwt", download_method=None, verbose=False)
    except Exception:
        return False
    return True


def with_text_data(voice: str, build: Callable[[], Any]) -> Any:
    """The daemon keeps this worker off the model hub (HF_HUB_OFFLINE), so that a model on disk never
    changes by itself. Text data comes through the same library, so a process of its own fetches it."""
    try:
        return build()
    except Exception:
        if os.environ.get("HF_HUB_OFFLINE") != "1":
            raise
        env = {k: v for k, v in os.environ.items() if k != "HF_HUB_OFFLINE"}
        subprocess.run(
            [sys.executable, os.path.abspath(__file__), "--prepare", voice],
            check=True, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        return build()


TEXT_DATA: dict[str, tuple[Callable[[], bool], Callable[[], Any]]] = {
    "holos-uk": (has_ukrainian_text, ukrainian_text),
}


def text_data(voices: list[str], fetch: bool) -> bool:
    """Whether everything these voices need besides their weights is on this Mac; `fetch` gets what
    is missing. Running this script at all means that uv has installed the libraries."""
    for voice in voices:
        if voice not in TEXT_DATA:
            continue
        present, get = TEXT_DATA[voice]
        if present():
            continue
        if not fetch:
            return False
        get()
    return True


class Locked:
    """A model and the one thread that loads and drives it.

    MLX and MPS are not safe to drive from two threads at once (a cancelled speculative STT can
    still be running when the next one starts), and MLX ties an array that is not evaluated yet to
    the thread that made it: evaluating it on another thread raises "RuntimeError: There is no
    Stream(gpu, 0) in current thread". A streaming voice keeps such state between two chunks, so
    its stream must never move between threads (asyncio.to_thread gives no such promise)."""

    def __init__(self, model: Any, pool: ThreadPoolExecutor | None = None) -> None:
        self.model = model
        self.pool = pool or ThreadPoolExecutor(max_workers=1, thread_name_prefix="model")

    @classmethod
    def build(cls, ctor: Callable[[], Any], shared: ThreadPoolExecutor | None = None) -> Locked:
        """Runs `ctor` (the load and its warm-up) on the model's own thread, or on a `shared` one. Blocks."""
        pool = shared or ThreadPoolExecutor(max_workers=1, thread_name_prefix="model")
        try:
            return cls(pool.submit(ctor).result(), pool)
        except BaseException:
            if shared is None:
                pool.shutdown(wait=False)
            raise

    def call(self, fn: Callable[..., Any], *args: Any) -> Any:
        """Runs fn(*args) on the model's thread and waits for it."""
        return self.pool.submit(fn, *args).result()


class ModelLoadExit(Exception):
    """A model library called sys.exit while it loaded. Only that model fails: letting the exit through
    leaves the worker hanging on its threads."""


class RealModels:
    """The spike's models behind the worker protocol."""

    fake = False

    def __init__(self) -> None:
        self.vad_model: SileroVAD | None = None
        self.turn_model: SmartTurn | None = None
        self.stt_id: str | None = None
        self.stt_model: Locked | None = None
        self.more_ears: dict[str, Locked] = {}
        self.ears_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="ears")
        self.tts_by_model: dict[str, Locked] = {}
        self.tts_by_lang: dict[str, Locked] = {}
        self.tts_ids: dict[str, str] = {}
        self.prints: Future[VoicePrints | None] | None = None
        self.prints_pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="prints")
        self._say_lock = threading.Lock()
        self.added: tuple[str, ...] = ()

    async def _load_one(self, model: str, ctor: Callable[[], Any], out: Out) -> Any:
        out.event("loading", model=model)
        t0 = time.monotonic()
        try:
            obj = await asyncio.to_thread(ctor)
        except SystemExit as e:
            raise ModelLoadExit(f"loading {model} called sys.exit") from e
        log.info("loaded %s in %.1f s", model, time.monotonic() - t0)
        out.event("loaded", model=model)
        return obj

    async def load(self, cfg: LoadConfig, out: Out) -> bool:
        """Returns True when a voice fell back to macOS say. That fallback is not remembered as the
        model: the next load tries the model again (e.g. after it was downloaded)."""
        if not cfg.prints:
            self.prints = None
        elif self.prints is None:
            self.prints = self.prints_pool.submit(voice_prints)
        degraded = False
        failed: dict[str, Locked | None] = {}
        why_failed: dict[str, str] = {}
        if self.vad_model is None:
            self.vad_model = await self._load_one("silero-vad", SileroVAD, out)
        if self.turn_model is None:
            self.turn_model = await self._load_one("smart-turn-v3", SmartTurn, out)
        if cfg.stt is None:
            self.stt_id, self.stt_model = None, None
        elif self.stt_id != cfg.stt:
            before, was = self.stt_id, self.stt_model
            try:
                model = self.more_ears.get(cfg.stt) or await self._load_one(cfg.stt, partial(Locked.build, STT_MODELS[cfg.stt], self.ears_pool), out)
            except Exception as e:
                log.error("stt %s failed to load: %s", cfg.stt, type(e).__name__, exc_info=DEBUG)
                raise BadRequest(f"stt model {cfg.stt} failed to load ({type(e).__name__})") from None
            self.stt_id, self.stt_model = cfg.stt, model
            if before is not None and was is not None:
                self.more_ears[before] = was
        self.added = cfg.added
        self.more_ears = {m: ear for m, ear in self.more_ears.items() if m in cfg.listen and m != cfg.stt}
        for ear_id in cfg.listen:
            if ear_id == cfg.stt or ear_id in self.more_ears:
                continue
            try:
                self.more_ears[ear_id] = await self._load_one(ear_id, partial(Locked.build, STT_MODELS[ear_id], self.ears_pool), out)
            except Exception as e:
                log.error("stt %s failed to load: %s", ear_id, type(e).__name__, exc_info=DEBUG)
                out.event("warning", message=f"{ear_id} failed to load ({type(e).__name__}); {cfg.stt} hears its languages", model=ear_id)
                degraded = True
        for lang, model_id in cfg.tts.items():
            if self.tts_ids.get(lang) == model_id:
                continue
            engine = self.tts_by_model.get(model_id)
            if engine is None and model_id not in failed:
                try:
                    ctor = TTS_MODELS[model_id]
                    engine = await self._load_one(model_id, lambda: Locked.build(ctor), out)
                    self.tts_by_model[model_id] = engine
                except Exception as e:
                    log.error("tts %s failed to load: %s", model_id, type(e).__name__, exc_info=DEBUG)
                    why_failed[model_id] = type(e).__name__
                    failed[model_id] = await self._say_fallback()
            if engine is None:
                degraded = True
                self.tts_ids.pop(lang, None)
                fallback = failed.get(model_id)
                why = why_failed.get(model_id, "error")
                if fallback is not None:
                    self.tts_by_lang[lang] = fallback
                    out.event(
                        "warning",
                        message=f"{model_id} failed to load ({why}); using macos-say for {lang}",
                        model=model_id,
                        lang=lang,
                        fallback="macos-say",
                        why=why,
                        during="loading",
                    )
                else:
                    self.tts_by_lang.pop(lang, None)
                    out.event("warning", message=f"{model_id} failed to load ({why}); no voice for {lang}", model=model_id, lang=lang, why=why, during="loading")
                continue
            self.tts_by_lang[lang], self.tts_ids[lang] = engine, model_id
        for model_id in sorted(set(cfg.tts.values()) & self.tts_by_model.keys()):
            engine = self.tts_by_model[model_id]
            if hasattr(engine.model, "use_voice"):
                try:
                    await asyncio.to_thread(engine.call, engine.model.use_voice, cfg.speakers.get(model_id))
                except (Exception, SystemExit) as e:
                    log.error("tts %s: the chosen voice did not start: %s", model_id, type(e).__name__, exc_info=DEBUG)
        return degraded

    async def _say_fallback(self) -> Locked | None:
        """A voice that failed to load must not take voice down: speak that language with `say`."""
        return await asyncio.to_thread(self._say_engine)

    def _say_engine(self) -> Locked | None:
        with self._say_lock:
            engine = self.tts_by_model.get("macos-say")
            if engine is None:
                try:
                    engine = Locked.build(TTS_MODELS["macos-say"])
                except RuntimeError:
                    return None
                self.tts_by_model["macos-say"] = engine
            return engine

    def _need(self, model: Any, name: str) -> Any:
        if model is None:
            raise BadRequest(f"{name} is not loaded; send load first")
        return model

    def vad(self, raw: bytes) -> list[float]:
        vad: SileroVAD = self._need(self.vad_model, "silero-vad")
        return vad.feed(to_float(raw))

    def vad_reset(self) -> None:
        if self.vad_model is not None:
            self.vad_model.reset()

    def turn(self, raw: bytes) -> float:
        model: SmartTurn = self._need(self.turn_model, "smart-turn-v3")
        return model.predict(to_float(raw))

    def stt(self, raw: bytes, prior: str, model: str | None = None, lang: str = "", awaited: Awaited | None = None, offered: tuple[str, ...] | None = None) -> Heard:
        own = model is not None and model != self.stt_id
        engine: Locked = self._need(self.more_ears.get(model or "") if own else self.stt_model, model or "stt")
        engine.model.added = self.added
        heard = engine.call(self._hear, engine.model, to_float(raw), prior, lang if lang in self.added else "", awaited, None if lang else offered)
        if not heard.text:
            return Heard("", prior if prior in LANGS else "en")
        return heard if heard.lang in LANGS else heard._replace(lang="")

    def voices(self, raw: bytes) -> list[list[float]]:
        prints = self.prints
        if prints is None:
            return []

        def run() -> list[list[float]]:
            model = prints.result()
            return [] if model is None else model.of(to_float(raw))

        return self.prints_pool.submit(run).result()

    @staticmethod
    def _hear(model: Any, audio: np.ndarray, prior: str, lang: str, awaited: Awaited | None, offered: tuple[str, ...] | None) -> Heard:
        give_way(awaited)
        return Heard(*model.transcribe(audio, prior, **({"lang": lang} if lang else {}), **({"awaited": awaited} if awaited else {}), **({} if offered is None else {"offered": offered})))

    def tts(self, text: str, lang: str, out: Out, voice_of: str | None = None) -> Generator[bytes, None, None]:
        langs = CATALOG.get(self.tts_ids.get(voice_of or "", ""), ModelSpec("tts", None)).langs
        shared = None if langs is not None and lang not in langs else self.tts_by_lang.get(voice_of or lang)
        engine = shared or self.tts_by_lang.get(lang)
        if engine is None:
            raise BadRequest(f"no voice loaded for {lang}")
        try:
            yield from self._stream(engine, text, lang)
        except Garbled as e:
            log.warning("a short text did not come out right (%s); the system voice says it", e)
            say = self._say_engine()
            if say is None:
                raise
            yield from self._stream(say, text, lang)
        except Exception as e:
            model_id = next((m for m, x in self.tts_by_model.items() if x is engine), "voice")
            log.error("tts %s failed: %s", model_id, type(e).__name__, exc_info=DEBUG)
            fallback = self._say_engine()
            if fallback is None or fallback is engine:
                raise
            self.tts_by_model.pop(model_id, None)
            for code, current in list(self.tts_by_lang.items()):
                if current is engine:
                    self.tts_by_lang[code] = fallback
                    self.tts_ids.pop(code, None)
                    out.event(
                        "warning",
                        message=f"{model_id} failed while speaking ({type(e).__name__}); using macos-say for {code}",
                        model=model_id,
                        lang=code,
                        fallback="macos-say",
                        why=type(e).__name__,
                        during="speaking",
                    )
            yield from self._stream(fallback, text, lang)

    def _stream(self, engine: Locked, text: str, lang: str) -> Generator[bytes, None, None]:
        gen = engine.model.stream(text, lang)

        def step() -> bytes | None:
            audio = next(gen, None)
            return None if audio is None else to_pcm24k(audio, int(getattr(engine.model, "rate", OUT_RATE)))

        try:
            while True:
                pcm = engine.call(step)
                if pcm is None:
                    return
                if not pcm:
                    yield b""
                yield from in_chunks(pcm)
        finally:
            try:
                engine.call(gen.close)
            except RuntimeError:
                pass

    def at_speed(self, speech: Generator[bytes, None, None], factor: float) -> Generator[bytes, None, None]:
        stretch = TimeStretch(factor)
        with closing(speech):
            for pcm in speech:
                stretched = stretch.feed(pcm)
                if not stretched:
                    yield b""
                yield from in_chunks(stretched)
            yield from in_chunks(stretch.flush())

    def download(self, model: str) -> bool:
        spec = CATALOG[model]
        if spec.repo is None:
            return False
        from huggingface_hub import snapshot_download

        snapshot_download(spec.repo, revision=spec.revision, allow_patterns=list(spec.allow_patterns) if spec.allow_patterns else None)
        return True


Models = FakeModels | RealModels


def _rid(msg: dict[str, Any]) -> str | int:
    rid = msg.get("id")
    if isinstance(rid, bool) or not isinstance(rid, (str, int)) or rid == "":
        raise BadRequest("missing or invalid id")
    return rid


class Worker:
    """Reads requests, answers them. vad/turn run inline on the loop thread so they answer in
    order and fast; stt/tts/voices/load/download run in tasks over threads, so a slow transcript or
    a long reply never delays a VAD answer (barge-in depends on that)."""

    def __init__(self, models: Models, out: Out) -> None:
        self.models = models
        self.out = out
        self.tasks: set[asyncio.Task[None]] = set()
        self.tts_cancel: dict[str | int, threading.Event] = {}
        self.load_lock = asyncio.Lock()
        self.phrases = 0

    def error(self, rid: str | int | None, message: str) -> None:
        self.out.send({"id": rid, "error": message} if rid is not None else {"error": message})

    def spawn(self, rid: str | int, op: str, coro: Any) -> None:
        async def guarded() -> None:
            try:
                await coro
            except BadRequest as e:
                self.error(rid, str(e))
            except Exception as e:
                log.error("%s failed: %s", op, type(e).__name__, exc_info=DEBUG)
                self.error(rid, f"{op} failed ({type(e).__name__})")

        task = asyncio.create_task(guarded())
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def handle_line(self, line: bytes) -> None:
        try:
            msg = json.loads(line)
        except (ValueError, UnicodeDecodeError):
            self.error(None, "bad JSON")
            return
        if not isinstance(msg, dict):
            self.error(None, "a request must be a JSON object")
            return
        rid: str | int | None = None
        op = msg.get("op")
        try:
            rid = _rid(msg)
            self.dispatch(rid, op, msg)
        except BadRequest as e:
            self.error(rid, str(e))
        except Exception as e:
            log.error("%s failed: %s", op, type(e).__name__, exc_info=DEBUG)
            self.error(rid, f"{op} failed ({type(e).__name__})")

    def dispatch(self, rid: str | int, op: Any, msg: dict[str, Any]) -> None:
        if op == "ping":
            self.out.send({"id": rid, "ok": True})
        elif op == "vad":
            self.out.send({"id": rid, "probs": self.models.vad(decode_pcm(msg.get("pcm")))})
        elif op == "vad_reset":
            self.models.vad_reset()
            self.out.send({"id": rid, "ok": True})
        elif op == "turn":
            raw = decode_pcm(msg.get("pcm"))[-2 * TURN_MAX_S * IN_RATE :]
            self.out.send({"id": rid, "prob": self.models.turn(raw)})
        elif op == "cancel":
            flag = self.tts_cancel.get(rid)
            if flag is not None:
                flag.set()
            else:
                log.info("cancel for a tts that is not running")
        elif op == "stt":
            raw = decode_pcm(msg.get("pcm"))
            prior = msg.get("prior", "")
            if prior not in (*LANGS, ""):
                raise BadRequest(f"prior must be empty or one of {list(LANGS)}")
            model = msg.get("model")
            if model is not None and not is_listening_model(model):
                raise BadRequest("unknown stt model")
            lang = msg.get("lang", "")
            if lang not in (*LANGS, ""):
                raise BadRequest(f"lang must be empty or one of {list(LANGS)}")
            caption = msg.get("caption", False)
            if not isinstance(caption, bool):
                raise BadRequest("caption must be true or false")
            offered = msg.get("offered", [])
            if not isinstance(offered, list) or any(o not in LANGS for o in offered):
                raise BadRequest(f"offered must be a list of languages (each one of {list(LANGS)})")
            self.spawn(rid, op, self.run_stt(rid, raw, prior, model, lang, caption, tuple(offered)))
        elif op == "voices":
            self.spawn(rid, op, self.run_voices(rid, decode_pcm(msg.get("pcm"))))
        elif op == "tts":
            text, lang = msg.get("text"), msg.get("lang")
            if not isinstance(text, str) or len(text) > MAX_TEXT:
                raise BadRequest(f"text must be a string of at most {MAX_TEXT} characters")
            if lang not in LANGS:
                raise BadRequest(f"lang must be one of {list(LANGS)}")
            voice_of = msg.get("voice_of")
            if voice_of is not None and voice_of not in LANGS:
                raise BadRequest(f"voice_of must be one of {list(LANGS)}")
            speed = msg.get("speed", "normal")
            if not isinstance(speed, str) or speed not in SPEEDS:
                raise BadRequest(f"speed must be one of {list(SPEEDS)}")
            if rid in self.tts_cancel:
                raise BadRequest("a tts with this id is already running")
            self.tts_cancel[rid] = threading.Event()
            self.spawn(rid, op, self.run_tts(rid, text, lang, SPEEDS[speed], voice_of))
        elif op == "load":
            self.spawn(rid, op, self.run_load(rid, parse_load(msg)))
        elif op == "download":
            model = msg.get("model")
            if not isinstance(model, str) or model not in CATALOG:
                raise BadRequest("unknown model id")
            self.spawn(rid, op, self.run_download(rid, model))
        else:
            raise BadRequest("unknown op")

    async def run_load(self, rid: str | int, cfg: LoadConfig) -> None:
        async with self.load_lock:
            degraded = await self.models.load(cfg, self.out)
        self.out.send({"id": rid, "ok": True, **({"degraded": True} if degraded else {})})

    async def run_stt(self, rid: str | int, raw: bytes, prior: str, model: str | None, asked: str, caption: bool = False, offered: tuple[str, ...] = ()) -> None:
        t0 = time.monotonic()
        if caption:
            heard = await asyncio.to_thread(self.models.stt, raw, prior, model, asked, lambda: self.phrases > 0)
        else:
            self.phrases += 1
            try:
                heard = await asyncio.to_thread(self.models.stt, raw, prior, model, asked, None, offered)
            finally:
                self.phrases -= 1
        log.info("stt %.1f s audio in %d ms", len(raw) / 2 / IN_RATE, (time.monotonic() - t0) * 1000)
        self.out.send({"id": rid, "text": heard.text, "lang": heard.lang, **({"foreign": heard.foreign} if heard.foreign else {})})

    async def run_voices(self, rid: str | int, raw: bytes) -> None:
        t0 = time.monotonic()
        voices = await asyncio.to_thread(self.models.voices, raw)
        log.info("voices %.1f s audio in %d ms", len(raw) / 2 / IN_RATE, (time.monotonic() - t0) * 1000)
        self.out.send({"id": rid, "voices": voices})

    async def run_tts(self, rid: str | int, text: str, lang: str, factor: float = 1.0, voice_of: str | None = None) -> None:
        flag = self.tts_cancel[rid]
        gen = self.models.tts(text, lang, self.out, **({"voice_of": voice_of} if voice_of else {}))
        if factor != 1.0:
            gen = self.models.at_speed(gen, factor)
        t0 = time.monotonic()
        chunks = 0
        try:
            while not flag.is_set():
                pcm = await asyncio.to_thread(next, gen, None)
                if pcm is None or flag.is_set():
                    break
                if not pcm:
                    continue
                self.out.send({"id": rid, "pcm": base64.b64encode(pcm).decode("ascii")})
                chunks += 1
        finally:
            del self.tts_cancel[rid]
            try:
                await asyncio.to_thread(gen.close)
            except ValueError:
                pass
        log.info(
            "tts %d chunks in %d ms%s", chunks, (time.monotonic() - t0) * 1000, " (cancelled)" if flag.is_set() else ""
        )
        self.out.send({"id": rid, "done": True, **({"cancelled": True} if flag.is_set() else {})})

    async def run_download(self, rid: str | int, model: str) -> None:
        if self.models.fake or CATALOG[model].repo is None:
            self.out.send({"id": rid, "ok": True})
            return
        self.out.event("download", model=model, state="started")
        t0 = time.monotonic()
        try:
            await asyncio.to_thread(self.models.download, model)
        except Exception as e:
            log.error("download %s failed: %s", model, type(e).__name__, exc_info=DEBUG)
            self.out.event("download", model=model, state="failed")
            raise BadRequest(f"download of {model} failed ({type(e).__name__})") from None
        log.info("downloaded %s in %.1f s", model, time.monotonic() - t0)
        self.out.event("download", model=model, state="done")
        self.out.send({"id": rid, "ok": True})

    async def run(self, stdin: BinaryIO) -> None:
        self.out.event("ready", fake=self.models.fake)
        while True:
            line = await asyncio.to_thread(stdin.readline, MAX_LINE + 1)
            if not line:
                break
            if len(line) > MAX_LINE:
                while line and not line.endswith(b"\n"):
                    line = await asyncio.to_thread(stdin.readline, MAX_LINE + 1)
                self.error(None, "request line too long")
                continue
            if line.strip():
                self.handle_line(line)
        for flag in self.tts_cancel.values():
            flag.set()
        for task in list(self.tasks):
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)


class WordlessFormatter(logging.Formatter):
    def formatException(self, ei: Any) -> str:
        parts = []
        for e in reversed(causes(ei[1])):
            parts.append("".join(traceback.format_tb(e.__traceback__)) + type(e).__name__)
        return "\n".join(parts)


def causes(e: BaseException | None) -> list[BaseException]:
    chain: list[BaseException] = []
    while e is not None and e not in chain:
        chain.append(e)
        e = e.__cause__ or (None if e.__suppress_context__ else e.__context__)
    return chain


def quiet_libraries() -> None:
    """The model libraries' chatter (download bars, one line per HTTP request, deprecation and
    max_length warnings on every transcript) was half of daemon.log and hid the real errors.
    Kept: this worker's own lines and any library line at ERROR."""
    for name in ("HF_HUB_DISABLE_PROGRESS_BARS", "TQDM_DISABLE"):
        os.environ.setdefault(name, "1")
    os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
    warnings.simplefilter("ignore")
    for handler in logging.getLogger().handlers:
        handler.addFilter(lambda r: r.name == log.name or r.levelno >= logging.ERROR)


def main() -> int:
    ap = argparse.ArgumentParser(description="Engine local voice worker (JSON lines on stdin/stdout)")
    ap.add_argument("--fake", action="store_true", help="deterministic stdlib-only models for tests")
    ap.add_argument("--prepare", nargs="*", metavar="VOICE", help="download the libraries and these voices' text data, then exit")
    ap.add_argument("--check", nargs="*", metavar="VOICE", help="exit 0 when --prepare has nothing left to download")
    args = ap.parse_args()

    proto_fd = os.dup(1)
    discard = os.open(os.devnull, os.O_WRONLY)
    os.dup2(discard, 1)
    os.close(discard)
    out = Out(proto_fd)
    stderr_log = logging.StreamHandler(sys.stderr)
    stderr_log.setFormatter(WordlessFormatter("voice-worker %(levelname)s %(message)s"))
    logging.basicConfig(level=logging.INFO, handlers=[stderr_log])
    quiet_libraries()

    if args.prepare is not None or args.check is not None:
        voices = args.check if args.prepare is None else args.prepare
        try:
            return 0 if text_data(voices, fetch=args.prepare is not None) else 1
        except Exception as e:
            log.error("the voices' text data is not ready: %s", type(e).__name__, exc_info=DEBUG)
            return 1

    try:
        models: Models = FakeModels() if args.fake else RealModels()
        asyncio.run(Worker(models, out).run(sys.stdin.buffer))
    except KeyboardInterrupt:
        return 130
    except Exception as e:
        log.error("fatal: %s", type(e).__name__, exc_info=DEBUG)
        out.event("fatal", message=f"voice worker crashed ({type(e).__name__})")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
