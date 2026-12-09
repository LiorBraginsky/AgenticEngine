# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "websockets>=13", "numpy>=2", "httpx>=0.27", "mlx-whisper>=0.4", "parakeet-mlx>=0.8",
#   "holos-tts-mlx>=0.1", "mlx-audio>=0.2", "misaki[en]", "transformers>=5", "torch",
#   "ukrainian-word-stress @ git+https://github.com/patriotyk/ukrainian-word-stress.git",
#   "ipa-uk @ git+https://github.com/patriotyk/ipa-uk.git",
# ]
# ///
"""Local voice pipeline for the voice spike (spike lane, never merges).

    mic PCM16@16k  ->  VAD  ->  STT  ->  brain  ->  TTS  ->  PCM16@24k

It speaks a small subset of the Gemini Live wire format, so the bench page drives it exactly like
Gemini (the Bun server relays /ws/local here). Every stage is a small class: swap in the models from
the research shortlist by adding a class and a --stt/--tts/--brain choice.

Run:  uv run spikes/voice/local/pipeline.py [--stt parakeet-v3|whisper-turbo] [--tts holos|say] [--brain claude|ollama:<model>]

Privacy: mic audio stays in memory and is never written to disk or logged. The `say` TTS writes the
*assistant's* synthesized speech to a temp file that is deleted right after it is read.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import re
import subprocess
import tempfile
import time
import wave

import httpx
import numpy as np
import websockets

IN_RATE = 16000
OUT_RATE = 24000
BARGE_MIN_S = 0.2  # sustained voice needed to interrupt the assistant
PAUSE_S = 0.2  # a short pause: start transcribing and thinking speculatively
TURN_DONE = float(os.environ.get("SPIKE_TURN_THRESHOLD", "0.9"))  # Smart Turn: end the turn at the pause
# When Smart Turn thinks the user is not done, wait longer in silence before ending the turn.
# Lior's live run (2026-12-09): turns ended by silence at turnProb 0.3-0.5 cut "Okay, і ще одне, ..."
# in half; turns at 0.84 cut "Hold on, I'm not finished yet". Complete phrases scored 0.93-0.99.
UNSURE_SILENCE_S = 0.8  # Smart Turn 0.5 .. TURN_DONE
DOUBT_SILENCE_S = 1.2  # Smart Turn under 0.5
CONTINUE_S = 2.5  # speech this soon after a turn ended, while we answer, continues that turn

# ---------------------------------------------------------------- VAD


class EnergyVAD:
    """Adaptive-noise-floor energy VAD. Crude but dependency-free; Silero can replace it."""

    def __init__(self, end_silence_ms: int = 450, min_speech_ms: int = 250):
        self.floor = 0.005
        self.end_silence = end_silence_ms / 1000
        self.min_speech = min_speech_ms / 1000
        self.in_speech = False
        self.speech_started = 0.0
        self.last_voice = 0.0

    def feed(self, frame: np.ndarray, now: float) -> str | None:
        rms = float(np.sqrt(np.mean(frame**2))) if frame.size else 0.0
        voiced = rms > max(self.floor * 3.0, 0.012)
        if not voiced:
            self.floor = 0.95 * self.floor + 0.05 * rms
        if voiced:
            self.last_voice = now
            if not self.in_speech:
                self.in_speech = True
                self.speech_started = now
                return "start"
        elif self.in_speech and now - self.last_voice > self.end_silence:
            self.in_speech = False
            if self.last_voice - self.speech_started >= self.min_speech:
                return "end"
            return "drop"
        return None


# ---------------------------------------------------------------- STT


_SILERO = None


class SileroVAD:
    """Silero VAD (neural, MLX). Same events as EnergyVAD, but a breath, a click or a keyboard is not speech.

    Hysteresis: speech starts above 0.5 probability and continues until it stays under 0.35.
    """

    CHUNK = 512  # 32 ms at 16 kHz, the model's frame

    def __init__(self, end_silence_ms: int = 450, min_speech_ms: int = 250):
        global _SILERO
        if _SILERO is None:
            from mlx_audio.vad.utils import load_model

            _SILERO = load_model("mlx-community/silero-vad")
        self.model = _SILERO
        self.state = None
        self.pending = np.zeros(0, dtype=np.float32)
        self.end_silence = end_silence_ms / 1000
        self.min_speech = min_speech_ms / 1000
        self.in_speech = False
        self.paused = False
        self.speech_started = 0.0
        self.last_voice = 0.0

    def feed(self, frame: np.ndarray, now: float) -> str | None:
        self.pending = np.concatenate([self.pending, frame])
        event = None
        while self.pending.size >= self.CHUNK:
            chunk, self.pending = self.pending[: self.CHUNK], self.pending[self.CHUNK :]
            prob, self.state = self.model.feed(chunk, self.state, sample_rate=IN_RATE)
            p = float(np.asarray(prob).reshape(-1)[0])
            voiced = p > (0.35 if self.in_speech else 0.5)
            if voiced:
                self.last_voice = now
                if not self.in_speech:
                    self.in_speech = True
                    self.speech_started = now
                    self.paused = False
                    event = "start"
                elif self.paused:
                    self.paused = False
                    event = "resume"
            elif self.in_speech and now - self.last_voice > self.end_silence:
                self.in_speech = False
                self.paused = False
                event = "end" if self.last_voice - self.speech_started >= self.min_speech else "drop"
            elif (
                self.in_speech
                and not self.paused
                and now - self.last_voice >= PAUSE_S
                and self.last_voice - self.speech_started >= self.min_speech
            ):
                self.paused = True
                event = "pause"
        return event

    def force_end(self) -> None:
        """The turn detector decided the user is done before the silence timeout."""
        self.in_speech = False
        self.paused = False


_SMART_TURN = None


def smart_turn():
    """Smart Turn v3 (MLX, ~10 ms): probability that the user has finished their turn, from the audio."""
    global _SMART_TURN
    if _SMART_TURN is None:
        from mlx_audio.vad.utils import load_model

        _SMART_TURN = load_model("mlx-community/smart-turn-v3")
    return _SMART_TURN


class WhisperMLX:
    """Whisper on MLX. One encoder pass: pick the language among uk/ru/en per utterance, then decode.

    Nothing is locked: each utterance is heard in whatever language it is in (surzhyk, Russian or
    English all come through). The reply language nudges a close call (prior x6), because
    Ukrainian with Russian words was often heard as Russian.
    """

    LANGS = ("uk", "ru", "en")

    def __init__(self, repo: str):
        import mlx.core as mx
        from mlx_whisper.transcribe import ModelHolder

        self.mx = mx
        self.model = ModelHolder.get_model(repo, mx.float16)
        self.transcribe(np.zeros(IN_RATE // 2, dtype=np.float32))

    def transcribe(self, audio: np.ndarray, prior: str = "") -> tuple[str, str]:
        from mlx_whisper.audio import N_FRAMES, log_mel_spectrogram, pad_or_trim
        from mlx_whisper.decoding import DecodingOptions, decode, detect_language

        if audio.size < 1600:
            return "", ""
        mel = pad_or_trim(log_mel_spectrogram(audio, n_mels=self.model.dims.n_mels), N_FRAMES, axis=-2)
        feats = self.model.encoder(mel.astype(self.mx.float16)[None])
        _, probs = detect_language(self.model, feats)
        # x6: Lior's Russian run (2026-12-09) heard "Когда у меня звонок с Даной?" as English nonsense
        # at x3. Clear English still wins (its probability is near 1), mixed or short phrases lean
        # to the session's language.
        p = {c: probs[0][c] * (6.0 if c == prior else 1.0) for c in self.LANGS}
        lang = max(p, key=p.get)
        out = decode(self.model, feats, DecodingOptions(language=lang, temperature=0.0, without_timestamps=True))[0]
        return out.text.strip(), lang


class ParakeetMLX:
    """NVIDIA Parakeet TDT v3 (25 European languages incl. uk/ru/en). No language id: see detect_lang."""

    def __init__(self, repo: str = "mlx-community/parakeet-tdt-0.6b-v3"):
        from parakeet_mlx import from_pretrained

        self.model = from_pretrained(repo)
        self.transcribe(np.zeros(IN_RATE // 2, dtype=np.float32))

    def transcribe(self, audio: np.ndarray, prior: str = "") -> tuple[str, str]:
        import mlx.core as mx
        from parakeet_mlx.audio import get_logmel

        if audio.size < 1600:
            return "", ""
        mel = get_logmel(mx.array(audio, dtype=mx.float32), self.model.preprocessor_config)
        text = self.model.generate(mel)[0].text.strip()
        return text, ""


class ParakeetUK:
    """Parakeet TDT v3 fine-tuned for Ukrainian, keeps English words in Ukrainian speech
    (ihnatov-yuri/parakeet-tdt-0.6b-v3-uk, CC-BY-4.0). transformers on the Mac GPU (MPS): ~0.06-0.15 s
    for uk, ru and en alike, so no second model is needed."""

    REPO = "ihnatov-yuri/parakeet-tdt-0.6b-v3-uk"

    def __init__(self):
        import torch
        from transformers import AutoProcessor, ParakeetForTDT

        self.torch = torch
        self.proc = AutoProcessor.from_pretrained(self.REPO)
        self.model = ParakeetForTDT.from_pretrained(self.REPO, dtype=torch.float16).to("mps").eval()
        self.transcribe(np.zeros(IN_RATE, dtype=np.float32))

    def transcribe(self, audio: np.ndarray, prior: str = "") -> tuple[str, str]:
        if audio.size < 1600:
            return "", ""
        inputs = self.proc(audio, sampling_rate=IN_RATE, return_tensors="pt").to("mps", self.torch.float16)
        with self.torch.no_grad():
            out = self.model.generate(**inputs)
        seq = getattr(out, "sequences", out)
        text = self.proc.batch_decode(seq, skip_special_tokens=True)[0].strip()
        return text, detect_lang(text)


class FastThenWhisper:
    """Parakeet first (~0.13 s). Latin text is English: done. Cyrillic goes to Whisper (~0.7 s), which
    tells Ukrainian from Russian and transcribes both far better than Parakeet."""

    def __init__(self):
        self.fast = ParakeetMLX()
        self.whisper = WhisperMLX("mlx-community/whisper-large-v3-turbo")

    def transcribe(self, audio: np.ndarray, prior: str = "") -> tuple[str, str]:
        text, _ = self.fast.transcribe(audio)
        low = text.lower()
        # Parakeet sometimes emits <unk> tokens for speech it cannot place: never take that as English.
        if "<unk>" not in low and not re.search("[а-яіїєґё]", low) and re.search("[a-z]", low):
            return text, "en"
        return self.whisper.transcribe(audio, prior)


class PerLanguage:
    """Speech-to-text chosen by the session's reply language: the language the user mostly speaks.

    The map is configuration, so a better model for one language is a one-line change. Lior's live
    run (2026-12-09): Parakeet UK gave plain WER 9% uk and 11% en, but 37% on Russian (it writes
    Russian with Ukrainian letters), so Russian sessions use Whisper."""

    MAP = {"uk": "parakeet-uk", "en": "parakeet-uk", "ru": "whisper-turbo"}

    def __init__(self):
        self.models = {name: STT[name]() for name in sorted(set(self.MAP.values()))}

    def transcribe(self, audio: np.ndarray, prior: str = "") -> tuple[str, str]:
        return self.models[self.MAP.get(prior, "parakeet-uk")].transcribe(audio, prior)


STT = {
    "per-language": lambda: PerLanguage(),
    "parakeet-uk": ParakeetUK,
    "fast-then-whisper": FastThenWhisper,
    "parakeet-v3": ParakeetMLX,
    "whisper-turbo": lambda: WhisperMLX("mlx-community/whisper-large-v3-turbo"),
    "whisper-small": lambda: WhisperMLX("mlx-community/whisper-small-mlx"),
}

# ---------------------------------------------------------------- TTS


class MacSay:
    """Baseline: macOS system voices (Lesya / Milena / Samantha). Zero download."""

    VOICES = {"uk": "Lesya", "ru": "Milena", "en": "Samantha"}

    def stream(self, text: str, lang: str):
        yield self.synth(text, lang)

    def synth(self, text: str, lang: str) -> np.ndarray:
        voice = self.VOICES.get(lang, "Samantha")
        fd, path = tempfile.mkstemp(suffix=".wav")
        os.close(fd)
        try:
            subprocess.run(
                ["say", "-v", voice, "--file-format=WAVE", f"--data-format=LEI16@{OUT_RATE}", "-o", path, text],
                check=True,
                capture_output=True,
            )
            with wave.open(path, "rb") as w:
                pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
        finally:
            os.unlink(path)
        return pcm


class Holos:
    """HolosTTS (Ukrainian) on MLX, streamed in ~0.5 s chunks. Text -> stress marks -> IPA -> audio."""

    def __init__(self, voice: str | None = None):
        from holos_mlx import HolosTTS
        from ipa_uk import ipa
        from ukrainian_word_stress import Stressifier

        self.model = HolosTTS()
        self.stressify = Stressifier()
        self.ipa = ipa
        self.voice = voice or os.environ.get("SPIKE_HOLOS_VOICE") or self.model.list_voices()[0]
        list(self.stream("Привіт.", "uk"))  # warm up

    def stream(self, text: str, lang: str):
        phonemes = self.ipa(self.stressify(text))
        for chunk in self.model.stream(phonemes, voice=self.voice, chunk_frames=20):
            yield (np.clip(np.asarray(chunk, dtype=np.float32), -1, 1) * 32767).astype(np.int16)


class Kokoro:
    """Kokoro-82M (English) on MLX via mlx-audio. ~150-300 ms per sentence on Apple silicon."""

    def __init__(self, voice: str | None = None):
        from mlx_audio.tts.utils import load

        self.model = load("mlx-community/Kokoro-82M-bf16")
        self.voice = voice or os.environ.get("SPIKE_KOKORO_VOICE") or "af_heart"
        list(self.stream("Warm up.", "en"))  # first call fetches the G2P data

    def stream(self, text: str, lang: str):
        for r in self.model.generate(text, voice=self.voice, lang_code="a"):
            yield (np.clip(np.asarray(r.audio, dtype=np.float32), -1, 1) * 32767).astype(np.int16)


class Qwen3Russian:
    """Qwen3-TTS 0.6B CustomVoice (Apache-2.0) for Russian, streamed: first audio ~0.25 s, faster than real time."""

    def __init__(self, speaker: str | None = None):
        from mlx_audio.tts.utils import load_model

        self.model = load_model("mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16")
        self.speaker = speaker or os.environ.get("SPIKE_QWEN_SPEAKER") or "serena"
        list(self.stream("Привет.", "ru"))  # warm up

    def stream(self, text: str, lang: str):
        for r in self.model.generate_custom_voice(
            text=text, speaker=self.speaker, language="Russian", stream=True, streaming_interval=0.32
        ):
            yield (np.clip(np.asarray(r.audio, dtype=np.float32), -1, 1) * 32767).astype(np.int16)


class Router:
    """Picks a voice per language: Holos for Ukrainian, Kokoro for English, Qwen3-TTS for Russian."""

    def __init__(self):
        self.say = MacSay()
        self.uk = Holos()
        self.en = Kokoro()
        self.ru = Qwen3Russian()

    def stream(self, text: str, lang: str):
        if lang == "uk":
            return self.uk.stream(text, lang)
        if lang == "en":
            return self.en.stream(text, lang)
        if lang == "ru":
            return self.ru.stream(text, lang)
        return self.say.stream(text, lang)


TTS = {"say": MacSay, "holos": Router}


def detect_lang(text: str, hint: str = "") -> str:
    """Parakeet gives no language id, so guess from the letters: і/ї/є/ґ -> uk, ы/э/ъ/ё -> ru."""
    if hint in ("uk", "ru", "en"):
        return hint
    low = text.lower()
    if re.search("[іїєґ]", low):
        return "uk"
    if re.search("[ыэъё]", low):
        return "ru"
    if re.search("[а-я]", low):
        return "uk"
    return "en"

# ---------------------------------------------------------------- brain


# A sentence end, or a clause break once the chunk is long (same rule as server.ts).
SENTENCE_END = re.compile(r"^(.+?[.!?…])\s+|^(.{60,}?[,;:])\s+", re.S)


class ClaudeViaBench:
    """Claude through the bench server's streaming ask_engine (synthetic memory): yields sentences."""

    def __init__(self, cfg: dict):
        self.url = cfg["brainUrl"]
        self.headers = {"origin": cfg["origin"], "x-spike-token": cfg["token"]}
        self.client = httpx.AsyncClient(timeout=30)

    async def sentences(self, text: str, history: list[dict]):
        async with self.client.stream("POST", self.url, headers=self.headers, json={"question": text, "history": history}) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line.strip():
                    continue
                msg = json.loads(line)
                if "error" in msg:
                    raise RuntimeError(msg["error"])
                if "sentence" in msg:
                    yield msg["sentence"]


class Ollama:
    """A local model answers everything itself (no Claude), for the zero-cost comparison."""

    SYSTEM = (
        "You are Jarvis, a warm voice companion. Reply in the user's language (English, Ukrainian "
        "or Russian) in 1-2 short spoken sentences, no lists or markdown. Never mix languages."
    )

    def __init__(self, model: str, system: str | None = None):
        self.model = model
        # The bench sends Claude's system prompt (with the synthetic memory) so both brains know the same facts.
        self.system = system or self.SYSTEM
        self.client = httpx.AsyncClient(timeout=120)

    async def sentences(self, text: str, history: list[dict]):
        msgs = [{"role": "system", "content": self.system}]
        msgs += [{"role": t["role"], "content": t["text"]} for t in history[-10:]]
        msgs.append({"role": "user", "content": text})
        buf = ""
        async with self.client.stream(
            "POST",
            "http://127.0.0.1:11434/api/chat",
            json={"model": self.model, "messages": msgs, "stream": True, "think": False, "keep_alive": "30m"},
        ) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line.strip():
                    continue
                buf += json.loads(line).get("message", {}).get("content", "")
                while m := SENTENCE_END.match(buf):
                    yield (m.group(1) or m.group(2)).strip()
                    buf = buf[m.end() :]
        if buf.strip():
            yield buf.strip()


# ---------------------------------------------------------------- session


def sentences(text: str) -> list[str]:
    parts = re.split(r"(?<=[.!?…])\s+", text.strip())
    return [p for p in parts if p]


class Turn:
    """One user turn whose reply may start before the user has finished (speculation)."""

    def __init__(self):
        self.gate = asyncio.Event()
        self.task: asyncio.Task | None = None
        self.end_at = 0.0
        self.ended_by = ""
        self.turn_prob: float | None = None
        self.audio: np.ndarray | None = None
        self.history_at: int | None = None  # len(history) before this turn added to it


class Session:
    def __init__(self, ws, args, stt, tts):
        self.ws = ws
        self.args = args
        self.stt = stt
        self.tts = tts
        self.brain = None
        self.vad = SileroVAD() if args.vad == "silero" else EnergyVAD()
        self.vad_end_default = self.vad.end_silence
        self.buf: list[np.ndarray] = []
        self.pre: list[np.ndarray] = []  # ~300 ms before VAD start
        self.history: list[dict] = []
        self.reply_task: asyncio.Task | None = None
        self.spec: Turn | None = None  # a reply started at a pause, waiting for the turn to end
        self.speaking_until = 0.0
        self.barged = False
        self.last_turn: Turn | None = None
        self.carry: np.ndarray | None = None  # audio of a turn the user is still continuing
        # The reply language (the page's language select): the voice and the answer stay in it for
        # the whole session, whatever mix of languages the user speaks.
        self.reply_lang = "uk"

    async def send(self, obj: dict) -> None:
        await self.ws.send(json.dumps(obj))

    async def run(self) -> None:
        async for raw in self.ws:
            msg = json.loads(raw)
            if "spikeSession" in msg:
                lang = msg["spikeSession"].get("lang")
                if lang in ("uk", "ru", "en"):
                    self.reply_lang = lang
                continue
            if "spikeConfig" in msg:
                cfg = msg["spikeConfig"]
                b = self.args.brain
                self.brain = Ollama(b.split(":", 1)[1], cfg.get("system")) if b.startswith("ollama:") else ClaudeViaBench(cfg)
                await self.send({"setupComplete": {}})
                continue
            audio = msg.get("realtimeInput", {}).get("audio")
            if audio:
                await self.on_audio(audio["data"])

    async def on_audio(self, b64: str) -> None:
        pcm = np.frombuffer(base64.b64decode(b64), dtype=np.int16).astype(np.float32) / 32768.0
        now = time.monotonic()
        ev = self.vad.feed(pcm, now)
        if self.vad.in_speech or ev == "end":
            self.buf.append(pcm)
        else:
            self.pre = (self.pre + [pcm])[-8:]
        if ev == "start":
            self.buf = self.pre + self.buf
            self.pre = []
            self.barged = False
            self.vad.end_silence = self.vad_end_default
        # Barge-in: the user has talked for BARGE_MIN_S while we generate or speak. One noisy frame
        # (a cough, a click, our own echo) must not cut the answer off, so wait for sustained voice.
        busy = (self.reply_task and not self.reply_task.done()) or now < self.speaking_until
        if self.vad.in_speech and not self.barged and busy and now - self.vad.speech_started >= BARGE_MIN_S:
            self.barged = True
            if self.reply_task:
                self.reply_task.cancel()
            self.speaking_until = 0.0
            heard_ms = round((now - self.vad.speech_started) * 1000)
            barge = {"voiceMs": heard_ms}
            last = self.last_turn
            if last is not None and last.audio is not None and self.vad.speech_started - last.end_at < CONTINUE_S:
                # We ended their turn too early: they are still talking. Take that turn back and
                # answer the whole thing once they finish.
                self.carry = last.audio
                if last.history_at is not None:
                    del self.history[last.history_at :]
                self.last_turn = None
                barge["continued"] = True
            await self.send({"serverContent": {"interrupted": True}, "spikeBarge": barge})
        if ev == "pause":
            # Start transcribing and thinking now; nothing is said until the turn is confirmed.
            audio = self.with_carry(np.concatenate(self.buf))
            self.spec = Turn()
            self.spec.audio = audio
            self.spec.task = asyncio.create_task(self.reply(audio, self.spec))
            if self.args.turn == "smart":
                p = smart_turn().predict_endpoint(audio, sample_rate=IN_RATE).probability
                self.spec.turn_prob = round(p, 2)
                if p >= TURN_DONE:
                    self.vad.force_end()
                    self.buf = []
                    self.confirm(now, "smartTurn")
                else:
                    self.vad.end_silence = UNSURE_SILENCE_S if p >= 0.5 else DOUBT_SILENCE_S
        elif ev == "resume" and self.spec:
            self.spec.task.cancel()  # they kept talking: throw the guess away
            self.spec = None
        elif ev == "drop":
            self.buf = []
            self.carry = None
        elif ev == "end":
            audio = np.concatenate(self.buf) if self.buf else np.zeros(0, dtype=np.float32)
            audio = self.with_carry(audio)
            self.buf = []
            if self.spec and self.spec.audio is not None and audio.size > self.spec.audio.size:
                self.spec.audio = audio
            if not self.spec:  # no pause was seen (energy VAD): start the reply now
                self.spec = Turn()
                self.spec.audio = audio
                self.spec.task = asyncio.create_task(self.reply(audio, self.spec))
            self.confirm(now, "silence")

    def with_carry(self, audio: np.ndarray) -> np.ndarray:
        """Prepend the turn the user is continuing, with a short gap, so STT hears one utterance."""
        if self.carry is None:
            return audio
        return np.concatenate([self.carry, np.zeros(IN_RATE // 5, dtype=np.float32), audio])

    def confirm(self, now: float, by: str) -> None:
        turn, self.spec = self.spec, None
        self.vad.end_silence = self.vad_end_default
        self.carry = None
        self.last_turn = turn
        turn.end_at = now
        turn.ended_by = by
        turn.gate.set()
        self.reply_task = turn.task

    async def reply(self, audio: np.ndarray, turn: "Turn") -> None:
        """Transcribe and ask the brain right away; speak only after turn.gate opens (the turn ended)."""
        stages: dict = {}
        t0 = time.monotonic()
        text, heard = await asyncio.to_thread(self.stt.transcribe, audio, self.reply_lang)
        stages["sttMs"] = round((time.monotonic() - t0) * 1000)
        if not text:
            return
        lang = self.reply_lang
        stages["heardLang"] = heard or detect_lang(text)
        names = {"uk": "Ukrainian", "ru": "Russian", "en": "English"}
        ask = f"{text}\n\n(Reply language: {names[lang]}.)"
        sentences: asyncio.Queue = asyncio.Queue()
        t1 = time.monotonic()

        async def think() -> None:
            try:
                async for sentence in self.brain.sentences(ask, list(self.history)):
                    if "llmFirstSentenceMs" not in stages:
                        stages["llmFirstSentenceMs"] = round((time.monotonic() - t1) * 1000)
                    await sentences.put(sentence)
            finally:
                await sentences.put(None)

        thinker = asyncio.create_task(think())
        try:
            await turn.gate.wait()
            await self.speak(text, lang, stages, turn, sentences, t1)
        finally:
            thinker.cancel()

    async def speak(self, text, lang, stages, turn, sentences, t1) -> None:
        await self.send({"serverContent": {"inputTranscription": {"text": text}}})
        turn.history_at = len(self.history)
        self.history.append({"role": "user", "text": text})
        stages["endedBy"] = turn.ended_by
        if turn.turn_prob is not None:
            stages["turnProb"] = turn.turn_prob
        answer_parts: list[str] = []
        first = True
        while (sentence := await sentences.get()) is not None:
            answer_parts.append(sentence)
            await self.send({"serverContent": {"outputTranscription": {"text": sentence + " "}}})
            t2 = time.monotonic()
            gen = self.tts.stream(sentence, lang)
            while True:
                pcm = await asyncio.to_thread(next, gen, None)
                if pcm is None:
                    break
                if first:
                    stages["ttsFirstMs"] = round((time.monotonic() - t2) * 1000)
                    # From the moment the turn ended (what the user waits), not from when work began.
                    stages["totalToFirstAudioMs"] = round((time.monotonic() - turn.end_at) * 1000)
                    stages["lang"] = lang
                    await self.send({"spikeStages": stages})
                    first = False
                for i in range(0, len(pcm), OUT_RATE // 2):  # 0.5 s chunks
                    chunk = pcm[i : i + OUT_RATE // 2].tobytes()
                    await self.send(
                        {"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": f"audio/pcm;rate={OUT_RATE}", "data": base64.b64encode(chunk).decode()}}]}}}
                    )
                self.speaking_until = max(self.speaking_until, time.monotonic()) + len(pcm) / OUT_RATE
        answer = " ".join(answer_parts)
        stages["llmMs"] = round((time.monotonic() - t1) * 1000)
        await self.send({"spikeTool": {"name": self.args.brain, "question": text, "answer": answer, "brainMs": stages.get("llmFirstSentenceMs")}})
        self.history.append({"role": "assistant", "text": answer})
        await self.send({"serverContent": {"turnComplete": True}})


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=4321)
    ap.add_argument("--stt", choices=sorted(STT), default="per-language")
    ap.add_argument("--vad", choices=["silero", "energy"], default="silero")
    ap.add_argument("--turn", choices=["smart", "silence"], default="smart", help="end a turn early with Smart Turn")
    ap.add_argument("--tts", choices=sorted(TTS), default="holos")
    ap.add_argument("--brain", default="claude", help="claude | ollama:<model>")
    args = ap.parse_args()

    print(f"loading STT {args.stt} …", flush=True)
    stt = STT[args.stt]()
    tts = TTS[args.tts]()
    if args.vad == "silero":
        SileroVAD()  # load the model before the first session
    if args.turn == "smart":
        smart_turn()

    async def handler(ws):
        # Only the bench server (a non-browser client) may connect: browsers always send Origin.
        if ws.request.headers.get("Origin"):
            await ws.close(code=1008, reason="browser clients not allowed")
            return
        await Session(ws, args, stt, tts).run()

    async with websockets.serve(handler, "127.0.0.1", args.port, max_size=2**20):
        print(f"local pipeline ready on ws://127.0.0.1:{args.port} (stt={args.stt} tts={args.tts} brain={args.brain})", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
