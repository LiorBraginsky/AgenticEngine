# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = [
#   "websockets>=13", "numpy>=2", "httpx>=0.27", "mlx-whisper>=0.4", "parakeet-mlx>=0.8",
#   "holos-tts-mlx>=0.1", "mlx-audio>=0.2", "misaki[en]",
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


class WhisperMLX:
    def __init__(self, repo: str):
        import mlx_whisper  # noqa: F401  (import here so --help works without the model)

        self.repo = repo
        self._warm()

    def _warm(self) -> None:
        self.transcribe(np.zeros(IN_RATE // 2, dtype=np.float32))

    def transcribe(self, audio: np.ndarray) -> tuple[str, str]:
        import mlx_whisper

        out = mlx_whisper.transcribe(audio, path_or_hf_repo=self.repo, temperature=0.0)
        return str(out.get("text", "")).strip(), str(out.get("language", ""))


class ParakeetMLX:
    """NVIDIA Parakeet TDT v3 (25 European languages incl. uk/ru/en). No language id: see detect_lang."""

    def __init__(self, repo: str = "mlx-community/parakeet-tdt-0.6b-v3"):
        from parakeet_mlx import from_pretrained

        self.model = from_pretrained(repo)
        self.transcribe(np.zeros(IN_RATE // 2, dtype=np.float32))

    def transcribe(self, audio: np.ndarray) -> tuple[str, str]:
        import mlx.core as mx
        from parakeet_mlx.audio import get_logmel

        if audio.size < 1600:
            return "", ""
        mel = get_logmel(mx.array(audio, dtype=mx.float32), self.model.preprocessor_config)
        text = self.model.generate(mel)[0].text.strip()
        return text, ""


STT = {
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


class Router:
    """Picks a voice per language: Holos for Ukrainian, Kokoro for English, macOS Milena for Russian."""

    def __init__(self):
        self.say = MacSay()
        self.uk = Holos()
        self.en = Kokoro()

    def stream(self, text: str, lang: str):
        if lang == "uk":
            return self.uk.stream(text, lang)
        if lang == "en":
            return self.en.stream(text, lang)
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


class Session:
    def __init__(self, ws, args, stt, tts):
        self.ws = ws
        self.args = args
        self.stt = stt
        self.tts = tts
        self.brain = None
        self.vad = EnergyVAD()
        self.buf: list[np.ndarray] = []
        self.pre: list[np.ndarray] = []  # ~300 ms before VAD start
        self.history: list[dict] = []
        self.reply_task: asyncio.Task | None = None
        self.speaking_until = 0.0
        self.barged = False

    async def send(self, obj: dict) -> None:
        await self.ws.send(json.dumps(obj))

    async def run(self) -> None:
        async for raw in self.ws:
            msg = json.loads(raw)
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
        # Barge-in: the user has talked for BARGE_MIN_S while we generate or speak. One noisy frame
        # (a cough, a click, our own echo) must not cut the answer off, so wait for sustained voice.
        busy = (self.reply_task and not self.reply_task.done()) or now < self.speaking_until
        if self.vad.in_speech and not self.barged and busy and now - self.vad.speech_started >= BARGE_MIN_S:
            self.barged = True
            if self.reply_task:
                self.reply_task.cancel()
            self.speaking_until = 0.0
            heard_ms = round((now - self.vad.speech_started) * 1000)
            await self.send({"serverContent": {"interrupted": True}, "spikeBarge": {"voiceMs": heard_ms}})
        if ev == "drop":
            self.buf = []
        elif ev == "end":
            audio = np.concatenate(self.buf) if self.buf else np.zeros(0, dtype=np.float32)
            self.buf = []
            self.reply_task = asyncio.create_task(self.reply(audio))

    async def reply(self, audio: np.ndarray) -> None:
        stages: dict = {}
        t0 = time.monotonic()
        text, lang = await asyncio.to_thread(self.stt.transcribe, audio)
        stages["sttMs"] = round((time.monotonic() - t0) * 1000)
        if not text:
            return
        await self.send({"serverContent": {"inputTranscription": {"text": text}}})
        self.history.append({"role": "user", "text": text})

        t1 = time.monotonic()
        lang = detect_lang(text, lang)
        answer_parts: list[str] = []
        first = True
        async for sentence in self.brain.sentences(text, self.history[:-1]):
            if not answer_parts:
                stages["llmFirstSentenceMs"] = round((time.monotonic() - t1) * 1000)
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
                    stages["totalToFirstAudioMs"] = round((time.monotonic() - t0) * 1000)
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
    ap.add_argument("--stt", choices=sorted(STT), default="parakeet-v3")
    ap.add_argument("--tts", choices=sorted(TTS), default="holos")
    ap.add_argument("--brain", default="claude", help="claude | ollama:<model>")
    args = ap.parse_args()

    print(f"loading STT {args.stt} …", flush=True)
    stt = STT[args.stt]()
    tts = TTS[args.tts]()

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
