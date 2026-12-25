"""Slow and fast speech, listened to. Needs numpy: python3 -m unittest test_speed -v"""

from __future__ import annotations

import asyncio
import base64
import json
import sys
import unittest
from collections.abc import Generator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import voice_worker as vw

FACTORS = {"slow": 0.85, "fast": 1.2}
ENGINE_RATES = (24000, 44100)
VOICES = [(f, rate, pitch) for f in FACTORS.values() for rate in ENGINE_RATES for pitch in (85, 130, 240)]


def voiced(seconds: float, pitch: float, rate: int, glide: float = 1.0) -> np.ndarray:
    """A vowel: 12 harmonics of a pitch that moves to pitch * glide, with a syllable's swell."""
    t = np.arange(round(seconds * rate)) / rate
    phase = 2 * np.pi * pitch * (t + (glide - 1) * t**2 / (2 * seconds))
    tone = sum(np.sin(k * phase) / k for k in range(1, 13))
    return 0.25 * tone * (0.6 + 0.4 * np.sin(2 * np.pi * 3 * t))


def samples(pcm: bytes) -> np.ndarray:
    return np.frombuffer(pcm, dtype="<i2").astype(np.float64)


def cut(pcm: bytes, size: int) -> Generator[bytes, None, None]:
    yield from (pcm[i : i + 2 * size] for i in range(0, len(pcm), 2 * size))


def spoken(pcm: bytes, factor: float, size: int = vw.TTS_CHUNK) -> bytes:
    return b"".join(vw.RealModels().at_speed(cut(pcm, size), factor))


def pitch_at(x: np.ndarray, middle: int) -> float:
    part = x[middle - 1200 : middle + 1200]
    score = [np.dot(part[:-lag], part[lag:]) / np.linalg.norm(part[:-lag]) / np.linalg.norm(part[lag:]) for lag in range(60, 341)]
    peak = next(i for i in range(1, 280) if score[i] >= 0.98 * max(score) and score[i - 1] <= score[i] >= score[i + 1])
    a, b, c = score[peak - 1 : peak + 2]
    return vw.OUT_RATE / (60 + peak + (a - c) / (2 * (a - 2 * b + c)))


class SpeedTest(unittest.TestCase):
    def test_the_length_follows_the_speed_and_the_pitch_stays(self) -> None:
        for factor, rate, pitch in VOICES:
            pcm = vw.to_pcm24k(voiced(2.0, pitch, rate), rate)
            out = spoken(pcm, factor)
            self.assertAlmostEqual(len(out) / (len(pcm) / factor), 1, delta=0.03)
            for share in (0.25, 0.5, 0.75):
                heard = pitch_at(samples(out), round(share * len(out) / 2))
                self.assertAlmostEqual(heard / pitch, 1, delta=0.01)

    def test_a_gliding_voice_glides_the_same_way_at_every_speed(self) -> None:
        for factor, rate, pitch in VOICES:
            before = samples(vw.to_pcm24k(voiced(2.0, pitch, rate, glide=1.3), rate))
            after = samples(spoken(before.astype("<i2").tobytes(), factor))
            for share in (0.25, 0.5, 0.75):
                same = pitch_at(before, round(share * before.size)), pitch_at(after, round(share * after.size))
                self.assertAlmostEqual(same[1] / same[0], 1, delta=0.01)

    def test_there_are_no_clicks_and_the_loudness_stays(self) -> None:
        for factor, rate, pitch in VOICES:
            before = samples(vw.to_pcm24k(voiced(2.0, pitch, rate, glide=1.3), rate))
            after = samples(spoken(before.astype("<i2").tobytes(), factor))
            self.assertLessEqual(np.abs(np.diff(after)).max(), 1.05 * np.abs(np.diff(before)).max())
            self.assertAlmostEqual(after.std() / before.std(), 1, delta=0.05)

    def test_a_sound_without_a_pitch_has_no_clicks_either(self) -> None:
        noise = np.random.default_rng(1).normal(0, 1, 48000)
        smooth = np.convolve(noise, np.hanning(120), "same")
        before = samples(vw.to_pcm24k(0.5 * smooth / np.abs(smooth).max(), 24000))
        for factor in FACTORS.values():
            after = samples(spoken(before.astype("<i2").tobytes(), factor))
            self.assertLessEqual(np.abs(np.diff(after)).max(), 1.05 * np.abs(np.diff(before)).max())

    def test_the_cuts_between_chunks_change_nothing(self) -> None:
        noise = np.random.default_rng(1).normal(0, 0.05, 48000)
        pcm = vw.to_pcm24k(voiced(2.0, 130, 24000, glide=1.3) + noise, 24000)
        for factor in FACTORS.values():
            whole = spoken(pcm, factor, len(pcm))
            for size in (1, 97, 600, 7680, 12000):
                self.assertTrue(spoken(pcm, factor, size) == whole, f"chunks of {size}")

    def test_the_first_chunk_is_heard_at_once(self) -> None:
        for factor in FACTORS.values():
            stretch = vw.TimeStretch(factor)
            heard = len(stretch.feed(vw.to_pcm24k(voiced(0.24, 130, 24000), 24000))) / 2 / vw.OUT_RATE
            self.assertGreater(heard, 0.24 / factor - 0.06)

    def test_nothing_and_almost_nothing(self) -> None:
        for factor in FACTORS.values():
            self.assertEqual(spoken(b"", factor), b"")
            for n in (1, 100, 500):
                short = vw.to_pcm24k(voiced(n / 24000, 130, 24000), 24000)
                self.assertEqual(spoken(short, factor), short)

    def test_silence_stays_silent(self) -> None:
        for factor in FACTORS.values():
            out = spoken(bytes(2 * 24000), factor)
            self.assertEqual(out, bytes(len(out)))
            self.assertAlmostEqual(len(out) / 48000 * factor, 1, delta=0.03)

    def test_no_chunk_is_longer_than_half_a_second(self) -> None:
        slow = vw.RealModels().at_speed(cut(bytes(2 * 48000), vw.TTS_CHUNK), 0.85)
        self.assertLessEqual(max(map(len, slow)), 2 * vw.TTS_CHUNK)

    def test_a_request_is_spoken_at_its_speed_and_at_normal_not_one_byte_changes(self) -> None:
        voice = voiced(1.0, 130, vw.OUT_RATE)

        class _Voice:
            def stream(self, text: str, lang: str) -> Generator[np.ndarray, None, None]:
                yield from (voice[i : i + 7680] for i in range(0, voice.size, 7680))

        def said(**speed: str) -> bytes:
            sent: list[dict[str, Any]] = []
            out = SimpleNamespace(send=sent.append)

            async def ask() -> None:
                worker = vw.Worker(models, out)
                worker.handle_line(json.dumps({"id": "1", "op": "tts", "text": "Hello.", "lang": "en", **speed}).encode())
                await asyncio.wait_for(asyncio.gather(*worker.tasks), 10)

            asyncio.run(ask())
            self.assertEqual(sent[-1], {"id": "1", "done": True})
            return b"".join(base64.b64decode(m["pcm"]) for m in sent[:-1])

        models = vw.RealModels()
        engine = vw.Locked.build(_Voice)
        self.addCleanup(engine.pool.shutdown)
        models.tts_by_lang = {"en": engine}
        pcm = vw.to_pcm24k(voice, vw.OUT_RATE)
        self.assertEqual(said(), pcm)
        self.assertEqual(said(speed="normal"), pcm)
        for word, factor in FACTORS.items():
            self.assertEqual(said(speed=word), spoken(pcm, factor))

    def test_a_cancelled_sentence_stops_the_voice(self) -> None:
        asked, closed = [], []

        def voice() -> Generator[bytes, None, None]:
            try:
                while True:
                    asked.append(1)
                    yield bytes(2 * 7200)
            finally:
                closed.append(True)

        speech = vw.RealModels().at_speed(voice(), 1.2)
        next(speech)
        speech.close()
        self.assertEqual((len(asked), closed), (1, [True]))

    def test_a_voice_that_is_still_thinking_can_be_cancelled(self) -> None:
        def voice() -> Generator[bytes, None, None]:
            while True:
                yield b""

        speech = vw.RealModels().at_speed(voice(), 1.2)
        self.assertEqual(next(speech), b"")
        speech.close()


if __name__ == "__main__":
    unittest.main()
