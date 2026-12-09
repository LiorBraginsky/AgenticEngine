# /// script
# requires-python = ">=3.11"
# dependencies = ["websockets>=13", "numpy>=2", "httpx>=0.27", "mlx-whisper>=0.4"]
# ///
"""Local voice pipeline for the voice spike (spike lane, never merges).

    mic PCM16@16k  ->  VAD  ->  STT  ->  brain  ->  TTS  ->  PCM16@24k

It speaks a small subset of the Gemini Live wire format, so the bench page drives it exactly like
Gemini (the Bun server relays /ws/local here). Every stage is a small class: swap in the models from
the research shortlist by adding a class and a --stt/--tts/--brain choice.

Run:  uv run spikes/voice/local/pipeline.py [--stt whisper-turbo] [--tts say] [--brain claude|ollama:<model>]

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


STT = {
    "whisper-turbo": lambda: WhisperMLX("mlx-community/whisper-large-v3-turbo"),
    "whisper-small": lambda: WhisperMLX("mlx-community/whisper-small-mlx"),
}

# ---------------------------------------------------------------- TTS


class MacSay:
    """Baseline: macOS system voices (Lesya / Milena / Samantha). Zero download."""

    VOICES = {"uk": "Lesya", "ru": "Milena", "en": "Samantha"}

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


TTS = {"say": MacSay}

# ---------------------------------------------------------------- brain


class ClaudeViaBench:
    """Claude through the bench server's ask_engine (synthetic memory)."""

    def __init__(self, cfg: dict):
        self.url = cfg["brainUrl"]
        self.headers = {"origin": cfg["origin"], "x-spike-token": cfg["token"]}
        self.client = httpx.AsyncClient(timeout=30)

    async def answer(self, text: str, history: list[dict]) -> tuple[str, dict]:
        r = await self.client.post(self.url, headers=self.headers, json={"question": text, "history": history})
        r.raise_for_status()
        body = r.json()
        return body["answer"], {"brainMs": body.get("ms")}


class Ollama:
    """A local model answers everything itself (no Claude), for the zero-cost comparison."""

    SYSTEM = (
        "You are Jarvis, a warm voice companion. Reply in the user's language (English, Ukrainian "
        "or Russian) in 1-2 short spoken sentences, no lists or markdown."
    )

    def __init__(self, model: str):
        self.model = model
        self.client = httpx.AsyncClient(timeout=60)

    async def answer(self, text: str, history: list[dict]) -> tuple[str, dict]:
        msgs = [{"role": "system", "content": self.SYSTEM}]
        msgs += [{"role": t["role"], "content": t["text"]} for t in history[-10:]]
        msgs.append({"role": "user", "content": text})
        r = await self.client.post(
            "http://127.0.0.1:11434/api/chat",
            json={"model": self.model, "messages": msgs, "stream": False, "think": False},
        )
        r.raise_for_status()
        return r.json()["message"]["content"].strip(), {}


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

    async def send(self, obj: dict) -> None:
        await self.ws.send(json.dumps(obj))

    async def run(self) -> None:
        async for raw in self.ws:
            msg = json.loads(raw)
            if "spikeConfig" in msg:
                cfg = msg["spikeConfig"]
                b = self.args.brain
                self.brain = Ollama(b.split(":", 1)[1]) if b.startswith("ollama:") else ClaudeViaBench(cfg)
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
            # barge-in: user talks while we are generating or speaking
            if (self.reply_task and not self.reply_task.done()) or now < self.speaking_until:
                if self.reply_task:
                    self.reply_task.cancel()
                self.speaking_until = 0.0
                await self.send({"serverContent": {"interrupted": True}})
        elif ev == "drop":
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
        answer, extra = await self.brain.answer(text, self.history[:-1])
        stages["llmMs"] = round((time.monotonic() - t1) * 1000)
        stages.update(extra)
        await self.send({"spikeTool": {"name": self.args.brain, "question": text, "answer": answer, "brainMs": stages["llmMs"]}})
        self.history.append({"role": "assistant", "text": answer})

        lang = lang if lang in ("uk", "ru", "en") else "en"
        first = True
        for s in sentences(answer):
            t2 = time.monotonic()
            pcm = await asyncio.to_thread(self.tts.synth, s, lang)
            if first:
                stages["ttsFirstMs"] = round((time.monotonic() - t2) * 1000)
                stages["totalToFirstAudioMs"] = round((time.monotonic() - t0) * 1000)
                await self.send({"spikeStages": stages})
                first = False
            await self.send({"serverContent": {"outputTranscription": {"text": s + " "}}})
            for i in range(0, len(pcm), OUT_RATE // 2):  # 0.5 s chunks
                chunk = pcm[i : i + OUT_RATE // 2].tobytes()
                await self.send(
                    {"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": f"audio/pcm;rate={OUT_RATE}", "data": base64.b64encode(chunk).decode()}}]}}}
                )
            self.speaking_until = max(self.speaking_until, time.monotonic()) + len(pcm) / OUT_RATE
        await self.send({"serverContent": {"turnComplete": True}})


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=4321)
    ap.add_argument("--stt", choices=sorted(STT), default="whisper-turbo")
    ap.add_argument("--tts", choices=sorted(TTS), default="say")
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
