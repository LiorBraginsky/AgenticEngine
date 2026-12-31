"""Protocol tests for voice_worker.py --fake (stdlib only, no uv, no models).

Run: cd packages/voice-worker && python3 -m unittest test_protocol -v

The worker runs with a PYTHONPATH whose numpy/mlx/torch/transformers modules raise on import, so
a test passes only if --fake truly never touches the real-model stack.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import queue
import re
import struct
import subprocess
import sys
import tempfile
import threading
import time
import types
import unittest
import wave
from pathlib import Path
from typing import Any
from unittest import mock

HERE = Path(__file__).resolve().parent
WORKER = HERE / "voice_worker.py"
DEADLINE_S = 10.0
FRAME = 512


def pcm(samples: list[int]) -> str:
    return base64.b64encode(struct.pack(f"<{len(samples)}h", *samples)).decode("ascii")


def loud(n: int) -> list[int]:
    return [3000 if i % 2 else -3000 for i in range(n)]


def quiet(n: int) -> list[int]:
    return [10] * n


class Worker:
    """The worker as a subprocess, with a reader thread so a test can wait with a deadline."""

    def __init__(self, poison_dir: str) -> None:
        env = {**os.environ, "PYTHONPATH": poison_dir}
        self.proc = subprocess.Popen(
            [sys.executable, str(WORKER), "--fake"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        )
        self.lines: queue.Queue[Any] = queue.Queue()
        self.stderr = b""
        self._out = threading.Thread(target=self._read_out, daemon=True)
        self._err = threading.Thread(target=self._read_err, daemon=True)
        self._out.start()
        self._err.start()

    def _read_out(self) -> None:
        assert self.proc.stdout is not None
        for line in self.proc.stdout:
            self.lines.put(json.loads(line))
        self.lines.put(None)

    def _read_err(self) -> None:
        assert self.proc.stderr is not None
        self.stderr = self.proc.stderr.read()

    def send_raw(self, data: bytes) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(data)
        self.proc.stdin.flush()

    def send(self, obj: dict[str, Any]) -> None:
        self.send_raw(json.dumps(obj).encode() + b"\n")

    def next(self) -> Any:
        try:
            return self.lines.get(timeout=DEADLINE_S)
        except queue.Empty:
            raise AssertionError("no line from the worker before the deadline") from None

    def until(self, pred: Any) -> list[Any]:
        """Lines up to and including the first one that matches."""
        seen: list[Any] = []
        while True:
            msg = self.next()
            if msg is None:
                raise AssertionError(f"worker closed stdout; saw {seen[-5:]}")
            seen.append(msg)
            if pred(msg):
                return seen

    def reply(self, rid: str) -> Any:
        return self.until(lambda m: m.get("id") == rid)[-1]

    def close(self) -> int:
        if self.proc.stdin and not self.proc.stdin.closed:
            self.proc.stdin.close()
        try:
            return self.proc.wait(timeout=DEADLINE_S)
        finally:
            if self.proc.poll() is None:
                self.proc.kill()
                self.proc.wait()
            self._out.join(timeout=DEADLINE_S)
            self._err.join(timeout=DEADLINE_S)
            for f in (self.proc.stdout, self.proc.stderr):
                if f:
                    f.close()


class FakeWorkerProtocol(unittest.TestCase):
    poison: tempfile.TemporaryDirectory[str]

    @classmethod
    def setUpClass(cls) -> None:
        cls.poison = tempfile.TemporaryDirectory()
        for name in ("numpy", "mlx", "torch", "transformers", "mlx_audio", "holos_mlx", "huggingface_hub"):
            pkg = Path(cls.poison.name) / name
            pkg.mkdir()
            (pkg / "__init__.py").write_text(f"raise ImportError('--fake must not import {name}')\n")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.poison.cleanup()

    def setUp(self) -> None:
        self.w = Worker(self.poison.name)
        self.ready = self.w.next()

    def tearDown(self) -> None:
        if self.w.proc.poll() is None:
            self.w.close()

    def test_ready_and_ping(self) -> None:
        self.assertEqual(self.ready, {"ev": "ready", "fake": True})
        self.w.send({"op": "ping", "id": "p1"})
        self.assertEqual(self.w.next(), {"id": "p1", "ok": True})

    def test_vad_loud_and_silent_frames(self) -> None:
        self.w.send({"op": "vad", "id": "v1", "pcm": pcm(loud(FRAME) + quiet(FRAME))})
        self.assertEqual(self.w.next(), {"id": "v1", "probs": [0.9, 0.05]})

    def test_vad_keeps_leftover_between_calls(self) -> None:
        self.w.send({"op": "vad", "id": "a", "pcm": pcm(loud(700))})
        self.assertEqual(self.w.next(), {"id": "a", "probs": [0.9]})
        self.w.send({"op": "vad", "id": "b", "pcm": pcm(loud(324))})
        self.assertEqual(self.w.next(), {"id": "b", "probs": [0.9]})
        self.w.send({"op": "vad", "id": "c", "pcm": pcm(loud(100))})
        self.assertEqual(self.w.next(), {"id": "c", "probs": []})

    def test_vad_reset_drops_leftover(self) -> None:
        self.w.send({"op": "vad", "id": "a", "pcm": pcm(loud(500))})
        self.assertEqual(self.w.next(), {"id": "a", "probs": []})
        self.w.send({"op": "vad_reset", "id": "r"})
        self.assertEqual(self.w.next(), {"id": "r", "ok": True})
        self.w.send({"op": "vad", "id": "b", "pcm": pcm(loud(12))})
        self.assertEqual(self.w.next(), {"id": "b", "probs": []})
        self.w.send({"op": "vad", "id": "c", "pcm": pcm(quiet(500))})
        self.assertEqual(self.w.next(), {"id": "c", "probs": [0.05]})

    def test_turn(self) -> None:
        self.w.send({"op": "turn", "id": "t", "pcm": pcm(quiet(16000))})
        self.assertEqual(self.w.next(), {"id": "t", "prob": 0.95})

    def test_stt(self) -> None:
        self.w.send({"op": "stt", "id": "s", "pcm": pcm(quiet(1234)), "prior": "uk"})
        self.assertEqual(self.w.next(), {"id": "s", "text": "fake transcript 1234 samples", "lang": "en"})

    def test_stt_in_a_named_language(self) -> None:
        ask = {"op": "stt", "id": "s", "pcm": pcm(quiet(1234)), "prior": "en"}
        self.w.send({**ask, "lang": "uk"})
        self.assertEqual(self.w.next(), {"id": "s", "text": "fake transcript 1234 samples", "lang": "uk"})
        self.w.send({**ask, "lang": "xx"})
        self.assertIn("lang must be", self.w.next()["error"])

    def test_stt_takes_the_languages_already_offered(self) -> None:
        ask = {"op": "stt", "id": "s", "pcm": pcm(quiet(1234)), "prior": "uk"}
        self.w.send({**ask, "offered": ["ru", "pl"]})
        self.assertEqual(self.w.next(), {"id": "s", "text": "fake transcript 1234 samples", "lang": "en"})
        for wrong in ("ru", ["xx"], [["ru"]]):
            self.w.send({**ask, "offered": wrong})
            self.assertIn("offered must be", self.w.next()["error"])

    def test_stt_with_a_named_model_needs_that_model_loaded(self) -> None:
        ask = {"op": "stt", "pcm": pcm(quiet(1234)), "prior": "uk", "model": "whisper-large-v3-turbo"}
        self.w.send({**ask, "id": "early"})
        self.assertIn("not loaded", self.w.next()["error"])
        self.w.send({"op": "load", "id": "l", "stt": "parakeet-tdt-0.6b-v3", "tts": {}, "listen": ["whisper-large-v3-turbo"]})
        self.assertEqual(self.w.until(lambda m: m.get("id") == "l")[-1], {"id": "l", "ok": True})
        self.w.send({**ask, "id": "s"})
        self.assertEqual(self.w.next(), {"id": "s", "text": "whisper-large-v3-turbo heard 1234 samples", "lang": "uk"})
        self.w.send({**ask, "id": "bad", "model": "kokoro-en"})
        self.assertIn("unknown stt", self.w.next()["error"])

    def test_voices_tells_two_people_apart_window_by_window_once_prints_are_loaded(self) -> None:
        def voices(samples: list[int]) -> Any:
            self.w.send({"op": "voices", "id": "v", "pcm": pcm(samples)})
            return self.w.reply("v")

        second = 16000
        self.assertEqual(voices([3000] * 2 * second), {"id": "v", "voices": []})
        self.w.send({"op": "load", "id": "l", "tts": {}, "prints": True})
        seen = self.w.until(lambda m: m.get("id") == "l")
        self.assertEqual(seen[-1], {"id": "l", "ok": True})
        self.assertEqual({m["model"] for m in seen if "model" in m}, {"silero-vad", "smart-turn-v3"})
        one, other = [1.0, 0.0], [0.0, 1.0]
        self.assertEqual(voices([3000] * (second - 1))["voices"], [])
        self.assertEqual(voices([3000] * second)["voices"], [one])
        self.assertEqual(voices([-3000] * (second * 3 // 2))["voices"], [other])
        self.assertEqual(voices([3000] * 2 * second + [-3000] * 2 * second)["voices"], [one, one, other, other, other])
        self.w.send({"op": "load", "id": "l", "tts": {}, "prints": False})
        self.w.reply("l")
        self.assertEqual(voices([3000] * second)["voices"], [])
        self.w.send({"op": "load", "id": "l", "tts": {}, "prints": "yes"})
        self.assertIn("prints", self.w.reply("l")["error"])

    def test_tts_chunks_then_done(self) -> None:
        self.w.send({"op": "tts", "id": "x", "text": "a" * 25, "lang": "en"})
        lines = self.w.until(lambda m: m.get("done"))
        self.assertEqual(lines[-1], {"id": "x", "done": True})
        chunks = [base64.b64decode(m["pcm"]) for m in lines[:-1]]
        self.assertTrue(all(m["id"] == "x" for m in lines))
        self.assertEqual([len(c) // 2 for c in chunks], [2400] * 5)
        self.assertTrue(all(c == bytes(len(c)) for c in chunks))

    def test_tts_empty_text_is_just_done(self) -> None:
        self.w.send({"op": "tts", "id": "e", "text": "", "lang": "uk"})
        self.assertEqual(self.w.next(), {"id": "e", "done": True})

    def test_tts_speed_changes_the_length_and_an_unknown_one_is_refused(self) -> None:
        def spoken(**speed: Any) -> int:
            self.w.send({"op": "tts", "id": "s", "text": "a" * 25, "lang": "en", **speed})
            return sum(len(base64.b64decode(m["pcm"])) // 2 for m in self.w.until(lambda m: m.get("done"))[:-1])

        self.assertEqual([spoken(), spoken(speed="normal")], [12000, 12000])
        self.assertAlmostEqual(spoken(speed="slow") * 0.85, 12000, delta=10)
        self.assertAlmostEqual(spoken(speed="fast") * 1.2, 12000, delta=10)
        self.assertEqual(spoken(voice_of="uk"), 12000)
        self.w.send({"op": "tts", "id": "s", "text": "a", "lang": "en", "voice_of": "xx"})
        self.assertIn("voice_of must be one of", self.w.next()["error"])
        for bad in ("faster", "", None, 1.2, ["slow"]):
            self.w.send({"op": "tts", "id": "s", "text": "a", "lang": "en", "speed": bad})
            self.assertEqual(self.w.next(), {"id": "s", "error": "speed must be one of ['slow', 'normal', 'fast']"})

    def test_cancel_stops_tts(self) -> None:
        text = "a" * 5000
        self.w.send({"op": "tts", "id": "long", "text": text, "lang": "en"})
        self.w.send({"op": "cancel", "id": "long"})
        lines = self.w.until(lambda m: m.get("done"))
        self.assertEqual(lines[-1], {"id": "long", "done": True, "cancelled": True})
        self.assertLess(len(lines) - 1, 1000)
        self.w.send({"op": "ping", "id": "after"})
        self.assertEqual(self.w.next(), {"id": "after", "ok": True})

    def test_vad_answers_while_tts_streams(self) -> None:
        self.w.send({"op": "tts", "id": "long", "text": "a" * 5000, "lang": "en"})
        self.assertIn("pcm", self.w.reply("long"))
        self.w.send({"op": "vad", "id": "v", "pcm": pcm(loud(FRAME))})
        lines = self.w.until(lambda m: m.get("id") == "v")
        self.assertEqual(lines[-1], {"id": "v", "probs": [0.9]})
        self.assertFalse(any(m.get("done") for m in lines), "vad waited for the whole tts")
        self.assertLess(len(lines), 500, "vad waited for every chunk of the tts")
        self.w.send({"op": "cancel", "id": "long"})
        self.w.until(lambda m: m.get("done"))

    def test_bad_json_line(self) -> None:
        self.w.send_raw(b"{not json\n")
        self.assertEqual(self.w.next(), {"error": "bad JSON"})
        self.w.send({"op": "ping", "id": "still"})
        self.assertEqual(self.w.next(), {"id": "still", "ok": True})

    def test_unknown_op(self) -> None:
        self.w.send({"op": "fly", "id": "u"})
        reply = self.w.next()
        self.assertEqual(reply["id"], "u")
        self.assertIn("unknown op", reply["error"])

    def test_bad_base64_and_limits(self) -> None:
        self.w.send({"op": "vad", "id": "b", "pcm": "@@@not base64@@@"})
        self.assertIn("base64", self.w.next()["error"])
        self.w.send({"op": "tts", "id": "big", "text": "a" * 5001, "lang": "en"})
        self.assertEqual(self.w.next()["id"], "big")
        self.w.send({"op": "stt", "id": "long", "pcm": "A" * (4 * 640_001), "prior": ""})
        reply = self.w.next()
        self.assertEqual(reply["id"], "long")
        self.assertIn("60 s", reply["error"])

    def test_load_emits_events_and_repeat_is_noop(self) -> None:
        cfg = {
            "op": "load",
            "stt": "parakeet-tdt-0.6b-v3-uk",
            "tts": {"uk": "holos-uk", "en": "kokoro-en", "ru": "qwen3-tts-ru"},
        }
        self.w.send({**cfg, "id": "l1"})
        lines = self.w.until(lambda m: m.get("id") == "l1")
        self.assertEqual(lines[-1], {"id": "l1", "ok": True})
        loaded = [m["model"] for m in lines if m.get("ev") == "loaded"]
        self.assertEqual(
            sorted(loaded),
            sorted(["silero-vad", "smart-turn-v3", "parakeet-tdt-0.6b-v3-uk", "holos-uk", "kokoro-en", "qwen3-tts-ru"]),
        )
        self.w.send({**cfg, "id": "l2"})
        self.assertEqual(self.w.next(), {"id": "l2", "ok": True})

    def test_load_rejects_unknown_model(self) -> None:
        self.w.send({"op": "load", "id": "l", "stt": "nope", "tts": {}})
        self.assertIn("stt", self.w.next()["error"])
        self.w.send({"op": "load", "id": "l2", "stt": "whisper-large-v3-turbo", "tts": {"en": "holos-uk"}})
        self.assertIn("cannot speak", self.w.next()["error"])
        self.w.send({"op": "load", "id": "l3", "stt": "whisper-large-v3-turbo", "tts": {"pl": "qwen3-tts-ru"}})
        self.assertIn("cannot speak", self.w.next()["error"])
        self.w.send({"op": "load", "id": "l4", "stt": "whisper-large-v3-turbo", "tts": {}, "added": ["xx"]})
        self.assertIn("added", self.w.next()["error"])
        self.w.send({"op": "load", "id": "l6", "stt": "whisper-large-v3-turbo", "tts": {}, "listen": ["kokoro-en"]})
        self.assertIn("listen", self.w.next()["error"])
        self.w.send({"op": "load", "id": "l5", "stt": "whisper-large-v3-turbo", "tts": {"de": "qwen3-tts-ru", "ja": "macos-say"}, "added": ["de"]})
        self.assertEqual(self.w.until(lambda m: m.get("id") == "l5")[-1], {"id": "l5", "ok": True})

    def test_download_in_fake_mode(self) -> None:
        self.w.send({"op": "download", "id": "d", "model": "kokoro-en"})
        self.assertEqual(self.w.next(), {"id": "d", "ok": True})

    def test_clean_exit_on_stdin_close(self) -> None:
        start = time.monotonic()
        self.assertEqual(self.w.close(), 0)
        self.assertLess(time.monotonic() - start, DEADLINE_S)
        self.assertNotIn(b"Traceback", self.w.stderr)


class PrepareTest(unittest.TestCase):
    """`--prepare` and `--check` run in the worker's own environment, so uv installs the libraries."""

    def run_worker(self, *args: str) -> int:
        return subprocess.run([sys.executable, str(WORKER), *args], stdin=subprocess.DEVNULL, capture_output=True, timeout=DEADLINE_S).returncode

    def test_with_no_text_data_to_get_it_just_exits(self) -> None:
        self.assertEqual(self.run_worker("--prepare", "kokoro-en"), 0)
        self.assertEqual(self.run_worker("--check"), 0)

    def test_only_missing_text_data_is_fetched_and_check_never_fetches(self) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        got: list[str] = []
        with mock.patch.dict(vw.TEXT_DATA, {"a": (lambda: True, lambda: got.append("a")), "b": (lambda: False, lambda: got.append("b"))}):
            self.assertTrue(vw.text_data(["a"], fetch=False))
            self.assertFalse(vw.text_data(["a", "b"], fetch=False))
            self.assertEqual(got, [])
            self.assertTrue(vw.text_data(["a", "b", "macos-say"], fetch=True))
        self.assertEqual(got, ["b"])

    def test_kept_off_the_hub_the_worker_gets_missing_text_data_in_a_process_that_may_reach_it(self) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        fetched: list[str | None] = []

        def build() -> str:
            if not fetched:
                raise RuntimeError("not on this Mac")
            return "ready"

        def run(argv: list[str], env: dict[str, str], **_: object) -> None:
            self.assertEqual(argv[1:], [str(WORKER.resolve()), "--prepare", "holos-uk"])
            fetched.append(env.get("HF_HUB_OFFLINE"))

        with mock.patch.dict(os.environ, {"HF_HUB_OFFLINE": "1"}), mock.patch.object(vw.subprocess, "run", run):
            self.assertEqual(vw.with_text_data("holos-uk", build), "ready")
            self.assertEqual(vw.with_text_data("holos-uk", build), "ready")
        self.assertEqual(fetched, [None])


class SttLanguageTest(unittest.TestCase):
    """The language of a transcript is told once, by the daemon (identifyLang in text.ts): the
    worker passes on a language only when the model itself names one."""

    def stt(self, said: tuple[str, str]) -> tuple[str, str]:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        real = vw.to_float
        vw.to_float = lambda raw: raw
        self.addCleanup(setattr, vw, "to_float", real)

        class _Stt:
            def transcribe(self, audio: Any, prior: str = "") -> tuple[str, str]:
                return said

        m = vw.RealModels()
        m.stt_model = vw.Locked.build(_Stt)
        self.addCleanup(m.stt_model.pool.shutdown)
        heard = m.stt(b"\0\0", "uk")
        return heard.text, heard.lang

    def test_a_model_without_language_id_names_none(self) -> None:
        self.assertEqual(self.stt(("Привет как дела", "")), ("Привет как дела", ""))

    def test_a_models_own_language_id_is_passed_on(self) -> None:
        self.assertEqual(self.stt(("Привет как дела", "ru")), ("Привет как дела", "ru"))


class CaptionGivesWayTest(unittest.TestCase):
    """The final hearing of a phrase never queues behind the live words on screen."""

    def setUp(self) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        self.vw = vw
        real = vw.to_float
        vw.to_float = lambda raw: raw
        self.addCleanup(setattr, vw, "to_float", real)

    def hear(self, asks: list[tuple[str, bool]]) -> tuple[list[Any], list[str]]:
        """Asks one after another: the first is at work on the model, the others are in its queue, in order."""
        vw = self.vw
        queued = threading.Semaphore(0)
        at_work = threading.Event()
        asked = threading.Event()
        started: list[str] = []

        class Ear:
            def transcribe(self, audio: Any, prior: str, awaited: Any = None, offered: Any = None) -> tuple[str, str]:
                started.append(audio.decode())
                at_work.set()
                asked.wait(DEADLINE_S)
                vw.give_way(awaited)
                return audio.decode(), "uk"

        m = vw.RealModels()
        m.stt_model = vw.Locked(Ear())
        pool = m.stt_model.pool
        self.addCleanup(pool.shutdown)
        submit = pool.submit

        def into_queue(*args: Any) -> Any:
            job = submit(*args)
            queued.release()
            return job

        pool.submit = into_queue
        lines: list[Any] = []

        class Sink:
            def send(self, obj: Any) -> None:
                lines.append(obj)

        async def talk() -> None:
            w = vw.Worker(m, Sink())
            for i, (name, caption) in enumerate(asks):
                ask = {"op": "stt", "pcm": base64.b64encode(name.encode()).decode(), "prior": "uk"}
                w.dispatch(name, "stt", {**ask, **({"caption": True} if caption else {})})
                await asyncio.to_thread(queued.acquire, timeout=DEADLINE_S)
                if i == 0:
                    await asyncio.to_thread(at_work.wait, DEADLINE_S)
            asked.set()
            await asyncio.gather(*w.tasks)

        asyncio.run(talk())
        return lines, started

    def test_a_running_caption_stops_and_a_waiting_one_never_starts(self) -> None:
        lines, started = self.hear([("cap1", True), ("cap2", True), ("said", False)])
        self.assertEqual({m["id"]: m.get("text", "gave way") for m in lines}, {"cap1": "gave way", "cap2": "gave way", "said": "said"})
        self.assertEqual(started, ["cap1", "said"])

    def test_a_caption_with_no_phrase_waiting_is_heard(self) -> None:
        self.assertEqual(self.hear([("cap1", True)])[0], [{"id": "cap1", "text": "cap1", "lang": "uk"}])

    def test_a_phrase_never_gives_way(self) -> None:
        lines, _ = self.hear([("one1", False), ("two2", False)])
        self.assertEqual(sorted(m["text"] for m in lines), ["one1", "two2"])

    def test_the_encoder_stops_between_two_blocks_and_is_whole_again(self) -> None:
        vw = self.vw
        ran: list[int] = []

        def block(n: int) -> Any:
            return lambda x: (ran.append(n), (x, None, None))[1]

        class Encoder:
            blocks = [block(n) for n in range(4)]

        ear = object.__new__(vw.WhisperMLX)
        ear.mx = mock.Mock()
        ear.model = mock.Mock(encoder=Encoder())
        whole = ear.model.encoder.blocks
        with self.assertRaises(vw.GaveWay), ear.giving_way(lambda: len(ran) == 2):
            for b in ear.model.encoder.blocks:
                b("x")
        self.assertEqual(ran, [0, 1])
        self.assertIs(ear.model.encoder.blocks, whole)


class FixedVersionTest(unittest.TestCase):
    def test_a_model_fixed_to_one_version_loads_exactly_the_files_that_were_downloaded(self) -> None:
        import voice_worker as vw

        hub, transformers = mock.MagicMock(), mock.MagicMock()
        hub.snapshot_download.return_value = "/cache/fixed"
        with (
            mock.patch.dict(sys.modules, {"huggingface_hub": hub, "transformers": transformers, "torch": mock.MagicMock(), "numpy": mock.MagicMock()}),
            mock.patch.object(vw.Parakeet, "transcribe"),
        ):
            vw.RealModels.download(mock.MagicMock(), "engine-parakeet")
            vw.STT_MODELS["engine-parakeet"]()
            vw.STT_MODELS["parakeet-tdt-0.6b-v3"]()
        fetched, loaded = hub.snapshot_download.call_args_list
        spec = vw.CATALOG["engine-parakeet"]
        self.assertEqual(fetched.kwargs, {"revision": spec.revision, "allow_patterns": list(spec.allow_patterns)})
        self.assertEqual((loaded.args, loaded.kwargs), (fetched.args, {**fetched.kwargs, "local_files_only": True}))
        for part in (transformers.AutoProcessor, transformers.ParakeetForTDT):
            self.assertEqual([c.args[0] for c in part.from_pretrained.call_args_list], ["/cache/fixed", "nvidia/parakeet-tdt-0.6b-v3"])


class _Events:
    def __init__(self) -> None:
        self.seen: list[dict[str, Any]] = []

    def event(self, name: str, **kw: Any) -> None:
        self.seen.append({"ev": name, **kw})


class _Voice:
    """A streaming voice like the MLX ones: it remembers which threads built and drove it."""

    rate = 24000

    def __init__(self, fail_after: int | None = None) -> None:
        self.threads = {threading.get_ident()}
        self.fail_after = fail_after
        self.closed_on: int | None = None

    def stream(self, text: str, lang: str) -> Any:
        try:
            for i in range(4):
                self.threads.add(threading.get_ident())
                if self.fail_after is not None and i >= self.fail_after:
                    raise RuntimeError(f"There is no Stream(gpu, 0) in current thread. {text}")
                yield [0.0] * 240
        finally:
            self.closed_on = threading.get_ident()


class TtsStreamTest(unittest.TestCase):
    """A voice is loaded and driven on one thread only, whichever threads ask for its chunks
    (MLX fails with "There is no Stream(gpu, 0) in current thread" otherwise), and a voice that
    breaks while speaking is replaced by `say` instead of leaving the reply silent."""

    @classmethod
    def setUpClass(cls) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker

        cls.vw = voice_worker

    def models(self, voice_ctor: Any, say: Any = None) -> Any:
        vw = self.vw
        real = vw.to_pcm24k
        vw.to_pcm24k = lambda audio, rate: bytes(2 * len(audio))
        self.addCleanup(setattr, vw, "to_pcm24k", real)
        m = vw.RealModels()
        engine = vw.Locked.build(voice_ctor)
        m.tts_by_model["some-voice"] = engine
        m.tts_by_lang = {"ru": engine, "en": engine}
        m.tts_ids = {"ru": "some-voice", "en": "some-voice"}
        if say is not None:
            m.tts_by_model["macos-say"] = vw.Locked.build(say)
        self.addCleanup(lambda: [e.pool.shutdown() for e in m.tts_by_model.values()])
        return m

    def test_every_chunk_of_a_stream_runs_on_the_models_thread(self) -> None:
        m = self.models(_Voice)
        voice = m.tts_by_lang["ru"].model
        gen = m.tts("Привет.", "ru", _Events())
        callers = []
        for _ in range(3):
            t = threading.Thread(target=lambda: callers.append((threading.get_ident(), next(gen))))
            t.start()
            t.join(DEADLINE_S)
        closer = threading.Thread(target=gen.close)
        closer.start()
        closer.join(DEADLINE_S)
        self.assertEqual(len(callers), 3)
        self.assertEqual(len(voice.threads), 1)
        self.assertNotIn(next(iter(voice.threads)), [c[0] for c in callers] + [threading.get_ident()])
        self.assertEqual(voice.closed_on, next(iter(voice.threads)))

    def test_a_language_without_a_voice_of_its_own_borrows_one_that_can_speak_it(self) -> None:
        m = self.models(_Voice, say=_Voice)
        voice, say = m.tts_by_model["some-voice"], m.tts_by_model["macos-say"]
        m.tts_by_lang = {"uk": voice, "pl": say, "bg": say}
        m.tts_ids = {"uk": "pokka", "pl": "macos-say", "bg": "macos-say"}

        def speaker(lang: str, voice_of: str | None) -> Any:
            before = voice.model.threads.copy(), say.model.threads.copy()
            voice.model.threads.clear(), say.model.threads.clear()
            list(m.tts("Gotowe.", lang, _Events(), voice_of))
            used = [e for e in (voice, say) if e.model.threads]
            voice.model.threads |= before[0]
            say.model.threads |= before[1]
            return used

        self.assertEqual(speaker("pl", "uk"), [voice])
        self.assertEqual(speaker("pl", None), [say])
        self.assertEqual(speaker("bg", "uk"), [say])
        self.assertEqual(speaker("pl", "de"), [say])

    def test_a_voice_that_breaks_mid_stream_is_replaced_by_say(self) -> None:
        m = self.models(lambda: _Voice(fail_after=1), say=_Voice)
        out = _Events()
        with self.assertLogs("voice-worker", level="ERROR") as logs:
            chunks = list(m.tts("секретный текст", "ru", out))
        self.assertEqual(len(chunks), 1 + 4)
        say = m.tts_by_model["macos-say"]
        self.assertIs(m.tts_by_lang["ru"], say)
        self.assertIs(m.tts_by_lang["en"], say)
        self.assertEqual(
            [(e["ev"], e["model"], e["lang"], e["fallback"]) for e in out.seen],
            [("warning", "some-voice", "ru", "macos-say"), ("warning", "some-voice", "en", "macos-say")],
        )
        self.assertNotIn("секретный", "".join(logs.output) + json.dumps(out.seen, ensure_ascii=False))
        self.assertEqual(len(list(m.tts("Ещё раз.", "ru", _Events()))), 4)

    def test_without_say_the_failure_is_reported(self) -> None:
        m = self.models(lambda: _Voice(fail_after=0))
        saved = self.vw.TTS_MODELS["macos-say"]

        def no_say() -> Any:
            raise RuntimeError("macOS `say` is not available")

        self.vw.TTS_MODELS["macos-say"] = no_say
        try:
            with self.assertLogs("voice-worker", level="ERROR"), self.assertRaises(RuntimeError):
                list(m.tts("Привет.", "ru", _Events()))
        finally:
            self.vw.TTS_MODELS["macos-say"] = saved


class PokkaTest(unittest.TestCase):
    """Pokka may add words of its own to a short text. What it made is checked before anyone hears it."""

    @classmethod
    def setUpClass(cls) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker

        cls.vw = voice_worker

    def pokka(self, seconds_by_seed: dict[int, float]) -> Any:
        made: list[tuple[str, dict[str, Any]]] = []

        class Model:
            class frontend:
                @staticmethod
                def encode(lang: str, text: str) -> list[int]:
                    return [0] * (len(text) // 2 + 1)

            @staticmethod
            def generate(text: str, **kw: Any) -> tuple[list[float], dict[str, Any]]:
                made.append((text, kw))
                return [0.0] * int(24000 * seconds_by_seed.get(kw["seed"], 9.0)), {}

            @staticmethod
            def stream(text: str, **kw: Any) -> Any:
                made.append((text, kw))
                yield from ([0.0] * 240, [0.0] * 240)

        p = object.__new__(self.vw.Pokka)
        p.model, p.rate, p.voices, p.voice, p.made = Model, 24000, frozenset({"uk", "en-us-m"}), "uk", made
        return p

    def test_a_short_text_that_ran_too_long_is_made_again_and_only_the_good_one_is_heard(self) -> None:
        first, second = self.vw.Pokka.SEEDS[:2]
        p = self.pokka({first: 4.0, second: 0.5})
        self.assertEqual([len(a) for a in p.stream("Да.", "ru") if len(a)], [12000])
        self.assertEqual([kw["seed"] for _, kw in p.made], [first, second])

    def test_a_short_text_that_never_comes_out_right_is_not_heard_at_all(self) -> None:
        p = self.pokka({})
        with self.assertRaises(self.vw.Garbled):
            list(p.stream("Ja.", "de"))
        self.assertEqual(len(p.made), len(self.vw.Pokka.SEEDS))

    def test_silence_instead_of_a_short_text_counts_as_a_miss(self) -> None:
        with self.assertRaises(self.vw.Garbled):
            list(self.pokka(dict.fromkeys(self.vw.Pokka.SEEDS, 0.0)).stream("Ja.", "de"))

    def test_a_long_text_is_streamed_whole_with_a_limit_that_grows_with_it(self) -> None:
        p = self.pokka({})
        mixed = "Я задеплоїв новий build на staging, але pull request ще чекає на review."
        self.assertEqual(len(list(p.stream(mixed, "uk"))), 2)
        list(p.stream(mixed * 9, "uk"))
        self.assertEqual([text for text, _ in p.made], [mixed, mixed * 9])
        short, long = (kw["max_steps"] for _, kw in p.made)
        self.assertLess(short, 200)
        self.assertEqual(long, 300)

    def test_a_long_text_full_of_signs_is_not_cut_before_its_last_word(self) -> None:
        p = self.pokka({})
        address = "Write to me at www.example.com/a/b or a.b@x.io, please."
        list(p.stream(address, "en"))
        self.assertGreaterEqual(p.made[0][1]["max_steps"], 133)

    def test_numbers_get_the_time_they_need_aloud(self) -> None:
        seconds = self.vw.spoken_seconds
        self.assertGreater(seconds("1998"), 1.6)
        self.assertGreater(seconds("Зустріч о 14:30, це коштує 1250 грн і 15%."), 5.8)
        self.assertLess(seconds("Да."), 1.5)

    def test_a_normal_phrase_fits_the_same_rule_in_every_language(self) -> None:
        measured = {
            "Зупинився, більше нічого не натискаю.": 3.17,
            "Наприклад: молоко, хліб, яйця.": 3.1,
            "Коли будете готові, скажіть, що додати.": 3.01,
            "Ich habe angehalten und drücke nichts mehr.": 2.84,
            "Saya berhenti dan tidak menekan apa pun lagi.": 3.68,
            "Jag har stannat och trycker inte på något mer.": 3.08,
            "Zatrzymałem się, nic więcej nie naciskam.": 3.14,
            "فتحت الآلة الحاسبة، ماذا بعد؟": 2.92,
            "笔记已经保存，窗口也关了。": 4.01,
        }
        for text, took in measured.items():
            self.assertGreater(self.vw.spoken_seconds(text), took, text)

    def test_words_that_were_added_do_not_fit(self) -> None:
        measured = {"Да.": 1.99, "Слушаю.": 2.04, "Danke!": 3.79, "Merci !": 2.49, "谢谢！": 2.95, "감사합니다!": 3.04}
        for text, took in measured.items():
            self.assertLess(self.vw.spoken_seconds(text), took, text)

    def test_the_log_says_by_how_much_the_tries_missed_and_not_the_text(self) -> None:
        with self.assertRaises(self.vw.Garbled) as miss:
            list(self.pokka(dict.fromkeys(self.vw.Pokka.SEEDS, 3.0)).stream("Ja.", "de"))
        self.assertEqual(str(miss.exception), "de, 2 tokens, limit 0.90 s, tries 3.00 3.00 3.00 3.00 3.00 3.00 s")

    def test_an_acronym_gets_the_time_to_be_spelled(self) -> None:
        seconds = self.vw.spoken_seconds
        self.assertGreater(seconds("ДСНС, МВС, СБУ."), 2.6)
        self.assertGreater(seconds("HTTPS, SSL, TLS."), 3.4)
        self.assertLess(seconds("Oui, d'accord."), 2.5)

    def test_each_kind_of_number_is_read_by_its_shape(self) -> None:
        shapes = {
            "+380 67 123 45 67.": "+{3} {8} {0}, {6} {7}, {1} {2} {3}, {4} {5}, {6} {7}.",
            "0671234567": "{0} {6} {7} {1} {2} {3} {4} {5} {6} {7}",
            "(044) 123-45-67": "{0} {4} {4}, {1} {2} {3}, {4} {5}, {6} {7}",
            "501 234 567": "{5} {0} {1}, {2} {3} {4}, {5} {6} {7}",
            "4111 1111 1111 1111": ", ".join(["{4} {1} {1} {1}"] + ["{1} {1} {1} {1}"] * 3),
            "1 250 000 | 1,250,000 | 1.250.000 | 12,50,000": "{1250000} | {1250000} | {1250000} | {1250000}",
            "1 250,50 | 1,250.50 | 3.14 | 0,125 | 1,085 | 1.085": "{1250.50} | {1250.50} | {3.14} | {0.125} | {1.085} | {1085}",
            "100 000-200 000, 5-10, 1998-2003": "{100000}, {200000}, {5}, {10}, {1998}, {2003}",
            "150 000 000 | +1 250 000 | 2024 1.500 | 2024 150 000": "{150000000} | +{1250000} | {2024} {1500} | {2024} {150000}",
            "-10...-5, x=-3, \u20135": "{-10}...{-5}, x={-3}, {-5}",
            "-0.50, 3.1415926535": "{-0.50}, {3.141592653}",
            "S24 256 | COVID-19 100 000 | 14:30 150": "S {24} {256} | COVID-{19} {100000} | {14} {30} {150}",
            "Rp1.250.000 | 약1.250원 | топ-10 000": "Rp {1250000} | 약 {1250} 원 | топ-{10000}",
            "Rs.1.250 | ...3,5 | 24/7 100": "Rs.{1250} | ...{3.5} | {24}, {7} {100}",
            "1 250/1 500 | 1:50 000 | 1/2 100 000": "{1250}, {1500} | {1} {50000} | {1}, {2} {100000}",
            "1) 150 000 000 | 2024 (1 250 000)": "{1}) {150000000} | {2024} ({1250000})",
            "40000-50000 | 8 (800) 555-35-35": "{40000}, {50000} | {8}, {8} {0} {0}, {5} {5} {5}, {3} {5}, {3} {5}",
            "+491511234000": "+{4} {9} {1} {5} {1} {1} {2} {3} {4} {0} {0} {0}",
            "\u0661\u066c\u0662\u0665\u0660 | \u0663\u066b\u0665": "{1250} | {3.5}",
            "3.10 | 2.0": "{3}, {10} | {2}, {0}",
            "14:30, 09:05": "{14} {30}, {0} {9} {0} {5}",
            "26.12.2026 | 2026-12-26 | 26/12": "{26}, {12}, {2026} | {2026}, {12}, {26} | {26}, {12}",
            "v1.4.5, 192.168.1.1": "v {1}, {4}, {5}, {192}, {168}, {1}, {1}",
            "-5°C, 15%, $20": "{-5}°C, {15}%, ${20}",
            "COVID-19, 3D, 1, 2.": "COVID-{19}, {3} D, {1}, {2}.",
            "2026 | 911 | \u0663": "{2026} | {911} | {3}",
        }
        for text, words in shapes.items():
            named = dict(zip("0123456789", "abcdefghij", strict=True))

            def say(n: str, named: dict[str, str] = named) -> str:
                return "{" + "".join(named.get(c, c) for c in n) + "}"

            want = re.sub(r"\{(.*?)\}", lambda m: say(m[1]), words)
            self.assertEqual(self.vw.numbers_aloud(text, say, ","), want, text)
        self.assertEqual(self.vw.numbers_aloud("1,085 | 1.085", str, "."), "1085 | 1.085")
        self.assertEqual(self.vw.numbers_aloud("A" + "1" * 400, str, ","), "A " + " ".join("1" * 400))

    def test_digits_that_the_model_leaves_are_said_as_words_in_every_language_that_has_them(self) -> None:
        class Rbnf:
            @staticmethod
            def for_language(lang: str) -> Any:
                if lang == "bn":
                    raise ValueError
                return types.SimpleNamespace(format_number=lambda n: types.SimpleNamespace(text=f"{lang}\u00ad\u200b-five"))

        fakes = {
            "babel": types.ModuleType("babel"),
            "babel.numbers": types.SimpleNamespace(get_decimal_symbol=lambda lang: ","),
            "pokka": types.ModuleType("pokka"),
            "pokka.frontend": types.SimpleNamespace(normalize_text=lambda t, lang: t.replace("5", "five") if lang == "en" else t),
            "unicode_rbnf": types.SimpleNamespace(RbnfEngine=Rbnf),
        }
        p = self.pokka(dict.fromkeys(self.vw.Pokka.SEEDS, 0.5))
        with mock.patch.dict(sys.modules, fakes):
            for lang in ("uk", "ko", "en", "bn"):
                list(p.stream("5.", lang))
        self.assertEqual([text for text, _ in p.made], ["uk-five.", "ko-five.", "5.", "5."])

    def test_a_cancel_ends_the_tries_and_nobody_else_says_the_text(self) -> None:
        vw = self.vw
        p = self.pokka({})
        said: list[str] = []
        sent: list[dict[str, Any]] = []

        class Say:
            rate = 24000

            def stream(self, text: str, lang: str) -> Any:
                said.append(text)
                yield [0.0]

        class Out(_Events):
            def send(self, obj: dict[str, Any]) -> None:
                sent.append(obj)

        m = vw.RealModels()
        m.tts_by_model = {"pokka": vw.Locked.build(lambda: p), "macos-say": vw.Locked.build(Say)}
        self.addCleanup(lambda: [e.pool.shutdown() for e in m.tts_by_model.values()])
        m.tts_by_lang = {"de": m.tts_by_model["pokka"]}

        async def speak() -> None:
            worker = vw.Worker(m, Out())
            worker.tts_cancel["r"] = flag = threading.Event()
            real = p.model.generate

            def generate(text: str, **kw: Any) -> Any:
                if len(p.made) == 1:
                    flag.set()
                return real(text, **kw)

            with mock.patch.object(p.model, "generate", generate):
                await worker.run_tts("r", "Ja.", "de")

        with mock.patch.object(vw, "to_pcm24k", lambda audio, rate: bytes(2 * len(audio))):
            asyncio.run(speak())
        self.assertEqual(len(p.made), 2)
        self.assertEqual(said, [])
        self.assertEqual(sent, [{"id": "r", "done": True, "cancelled": True}])

    def test_a_text_without_words_is_silent(self) -> None:
        p = self.pokka({})
        self.assertEqual(list(p.stream("…", "uk")), [])
        self.assertEqual(p.made, [])

    def test_an_unknown_voice_is_replaced_by_the_usual_one(self) -> None:
        p = self.pokka({})
        p.use_voice("en-us-m")
        self.assertEqual(p.voice, "en-us-m")
        with self.assertLogs("voice-worker", level="WARNING"):
            p.use_voice("nobody")
        self.assertEqual(p.voice, "uk")
        p.use_voice("en-us-m")
        p.use_voice(None)
        self.assertEqual(p.voice, "uk")

    def test_say_speaks_one_garbled_text_and_the_voice_stays(self) -> None:
        vw = self.vw

        class Voice:
            rate = 24000

            def stream(self, text: str, lang: str) -> Any:
                if text == "Ja.":
                    raise vw.Garbled("de, 2 tokens")
                yield [0.0] * 10

        class Say(Voice):
            def stream(self, text: str, lang: str) -> Any:
                yield [0.0] * 77

        m = vw.RealModels()
        m.tts_by_model = {"pokka": vw.Locked.build(Voice), "macos-say": vw.Locked.build(Say)}
        self.addCleanup(lambda: [e.pool.shutdown() for e in m.tts_by_model.values()])
        m.tts_by_lang, m.tts_ids = {"de": m.tts_by_model["pokka"]}, {"de": "pokka"}
        out = _Events()
        with mock.patch.object(vw, "to_pcm24k", lambda audio, rate: bytes(2 * len(audio))), self.assertLogs("voice-worker", level="WARNING") as logs:
            heard = [len(b"".join(m.tts(text, "de", out))) // 2 for text in ("Ja.", "Alles ist fertig.")]
        self.assertEqual(heard, [77, 10])
        self.assertEqual(out.seen, [])
        self.assertIn("de, 2 tokens", "".join(logs.output))
        self.assertNotIn("Ja.", "".join(logs.output))

    def test_a_new_voice_is_used_without_loading_the_model_again(self) -> None:
        vw = self.vw
        built: list[Any] = []

        class Voice:
            voice: str | None = "unset"

            def __init__(self) -> None:
                built.append(self)

            def use_voice(self, voice: str | None) -> None:
                self.voice = voice

        m = vw.RealModels()
        m.vad_model, m.turn_model, m.stt_id, m.stt_model = object(), object(), "whisper-large-v3-turbo", object()
        self.addCleanup(lambda: [e.pool.shutdown() for e in m.tts_by_model.values()])
        ask = {"stt": "whisper-large-v3-turbo", "tts": {"uk": "pokka", "en": "pokka"}}
        with mock.patch.dict(vw.TTS_MODELS, {"pokka": Voice}):
            seen = []
            for speakers in ({"pokka": "uk"}, {"pokka": "en-us-m"}, None):
                cfg = vw.parse_load(ask if speakers is None else {**ask, "speakers": speakers})
                asyncio.run(m.load(cfg, _Events()))
                seen.append(built[0].voice)
        self.assertEqual(seen, ["uk", "en-us-m", None])
        self.assertEqual(len(built), 1)

    def test_a_voice_choice_that_is_not_one_is_refused(self) -> None:
        for speakers in ([], {"nobody": "uk"}, {"whisper-large-v3-turbo": "uk"}, {"pokka": 1}, {"pokka": "../../etc/passwd"}, {"pokka": ""}):
            with self.subTest(speakers=speakers), self.assertRaises(self.vw.BadRequest):
                self.vw.parse_load({"stt": "whisper-large-v3-turbo", "tts": {}, "speakers": speakers})


class ReadyVoicesTest(unittest.TestCase):
    """A chosen voice is what the model is asked to speak with; one it does not have is its default."""

    @classmethod
    def setUpClass(cls) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker

        cls.vw = voice_worker

    def spoken(self, engine: str, method: str, choices: list[str | None], lang: str) -> list[dict[str, Any]]:
        asked: list[dict[str, Any]] = []

        def speak(*_: Any, **kw: Any) -> Any:
            asked.append(kw)
            return iter(())

        model = mock.Mock(**{method: speak, "get_supported_speakers.return_value": ["serena", "ryan"]})
        e = object.__new__(getattr(self.vw, engine))
        e.model, e.rate, e.voice = model, 24000, e.VOICE
        for choice in choices:
            e.use_voice(choice)
            list(e.stream("Hello.", lang))
        return asked

    def test_kokoro_reads_with_the_accent_of_the_voice_and_warms_up_a_new_one_before_it_is_needed(self) -> None:
        asked = self.spoken("Kokoro", "generate", [None, "am_puck", "bf_emma", "zf_xiaoyi"], "en")
        self.assertEqual([(a["voice"], a["lang_code"]) for a in asked], [("af_heart", "a"), ("am_puck", "a"), ("bf_emma", "b"), ("bf_emma", "b"), ("af_heart", "a"), ("af_heart", "a")])

    def test_a_voice_that_does_not_start_leaves_the_rest_of_the_load_working(self) -> None:
        vw = self.vw

        class Voice:
            def use_voice(self, voice: str | None) -> None:
                raise OSError("no such file")

        m = vw.RealModels()
        m.vad_model, m.turn_model, m.stt_id, m.stt_model = object(), object(), "whisper-large-v3-turbo", object()
        self.addCleanup(lambda: [e.pool.shutdown() for e in m.tts_by_model.values()])
        cfg = vw.parse_load({"stt": "whisper-large-v3-turbo", "tts": {"en": "kokoro-en"}, "speakers": {"kokoro-en": "bf_emma"}})
        with mock.patch.dict(vw.TTS_MODELS, {"kokoro-en": Voice}):
            self.assertFalse(asyncio.run(m.load(cfg, _Events())))
        self.assertIn("en", m.tts_by_lang)

    def test_qwen3_speaks_with_the_chosen_speaker_in_the_language_of_the_text(self) -> None:
        asked = self.spoken("Qwen3", "generate_custom_voice", [None, "ryan", "nobody"], "ru")
        self.assertEqual([a["speaker"] for a in asked], ["serena", "ryan", "serena"])
        self.assertEqual({a["language"] for a in asked}, {self.vw.QWEN_LANGS["ru"]})


class QuietLibrariesTest(unittest.TestCase):
    """Library chatter stays out of the log; the worker's own lines and library errors stay in."""

    def test_only_own_lines_and_errors_are_logged(self) -> None:
        script = "\n".join(
            [
                "import logging, os, sys, warnings",
                "import voice_worker as vw",
                "logging.basicConfig(stream=sys.stderr, level=logging.INFO, format='%(name)s %(levelname)s %(message)s')",
                "vw.quiet_libraries()",
                "logging.getLogger('httpx').info('HTTP Request: GET')",
                "noisy = logging.getLogger('transformers'); noisy.setLevel(logging.INFO); noisy.info('own level')",
                "logging.getLogger('phonemizer').warning('words count mismatch')",
                "warnings.warn('Using the model-agnostic default max_length', UserWarning)",
                "warnings.warn('torch.jit.script is deprecated', FutureWarning)",
                "logging.getLogger('somelib').error('real library error')",
                "vw.log.info('loaded a model')",
                "print(os.environ['HF_HUB_DISABLE_PROGRESS_BARS'], os.environ['TQDM_DISABLE'], os.environ['TRANSFORMERS_VERBOSITY'])",
            ]
        )
        env = {k: v for k, v in os.environ.items() if k not in ("HF_HUB_DISABLE_PROGRESS_BARS", "TQDM_DISABLE", "TRANSFORMERS_VERBOSITY", "PYTHONWARNINGS")}
        p = subprocess.run([sys.executable, "-c", script], cwd=HERE, env=env, capture_output=True, text=True, timeout=DEADLINE_S)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.split(), ["1", "1", "error"])
        self.assertEqual(p.stderr.splitlines(), ["somelib ERROR real library error", "voice-worker INFO loaded a model"])


class DebugLogTest(unittest.TestCase):
    """AGENTIC_VOICE_DEBUG=1 shows where an error happened, never the words that caused it."""

    def run_debug(self, script: list[str]) -> str:
        env = {**os.environ, "AGENTIC_VOICE_DEBUG": "1", "PYTHONIOENCODING": "utf-8"}
        requests = json.dumps({"op": "tts", "id": "1", "text": "секретний текст", "lang": "uk"}) + "\n"
        code = "\n".join(["import logging, sys, warnings", "import voice_worker as vw", *script, "sys.argv = ['vw', '--fake']", "sys.exit(vw.main())"])
        with tempfile.TemporaryFile() as stderr:
            p = subprocess.Popen([sys.executable, "-c", code], cwd=HERE, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr)
            kill = threading.Timer(DEADLINE_S, p.kill)
            kill.start()
            try:
                assert p.stdin is not None and p.stdout is not None
                p.stdin.write(requests.encode())
                p.stdin.flush()
                while not re.search(rb'"(done|error)"', p.stdout.readline()):
                    self.assertIsNone(p.poll())
                p.stdin.close()
                self.assertEqual(p.wait(), 0)
            finally:
                kill.cancel()
                p.kill()
                p.wait()
                p.stdout.close()
            stderr.seek(0)
            return stderr.read().decode()

    def test_a_traceback_names_the_place_and_type_but_not_the_message(self) -> None:
        err = self.run_debug(
            [
                "def broken_voice(self, text, lang, out):",
                "    try:",
                "        raise KeyError(text)",
                "    except KeyError as e:",
                "        raise RuntimeError(f'cannot say {text}') from e",
                "    yield b''",
                "vw.FakeModels.tts = broken_voice",
            ]
        )
        self.assertIn("in broken_voice", err)
        self.assertIn("RuntimeError", err)
        self.assertIn("KeyError", err)
        self.assertNotIn("секретний", err)

    def test_the_libraries_own_chatter_stays_out(self) -> None:
        err = self.run_debug(
            [
                "def chatty_voice(self, text, lang, out):",
                "    logging.getLogger('somelib').info('speaking %s', text)",
                "    warnings.warn(f'odd word in {text}')",
                "    print('unknown number', text, flush=True)",
                "    try:",
                "        raise ValueError(text)",
                "    except ValueError:",
                "        logging.getLogger('somelib').exception('phonemizer failed')",
                "    yield b'\\0\\0'",
                "vw.FakeModels.tts = chatty_voice",
            ]
        )
        self.assertIn("phonemizer failed", err)
        self.assertIn("in chatty_voice", err)
        self.assertNotIn("секретний", err)


SAY_LISTING = """\
Bad News            en_US    # Hello! My name is Bad News.
Samantha            en_US    # Hello! My name is Samantha.
Majed               ar_001   # مرحبًا! اسمي ماجد.
Eddy (German (Germany)) de_DE    # Hallo! Ich heiße Eddy.
Nora                nb_NO    # Hei! Jeg heter Nora.
Lesya               uk_UA    # Привіт! Мене звуть Леся.
"""


class SayVoicesTest(unittest.TestCase):
    def test_a_known_voice_else_any_of_that_language(self) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        voices = vw.say_voices(SAY_LISTING)
        self.assertEqual(
            {k: voices[k] for k in ("en", "ar", "de", "no", "uk")},
            {"en": "Samantha", "ar": "Majed", "de": "Eddy (German (Germany))", "no": "Nora", "uk": "Lesya"},
        )
        self.assertNotIn("kn", voices)
        self.assertEqual(set(vw.say_voices("")), set(vw.LANGS))


class PickLanguageTest(unittest.TestCase):
    def test_only_added_languages_are_heard_and_the_conversation_wins_a_close_call(self) -> None:
        sys.path.insert(0, str(HERE))
        from voice_worker import pick_language as pick

        near = {"uk": 0.3, "ru": 0.35, "bg": 0.2, "pl": 0.1}
        self.assertEqual(pick(near, "", ("en", "uk")), "uk")
        self.assertEqual(pick(near, "", ("en", "uk", "ru")), "ru")
        self.assertEqual(pick(near, "uk", ("en", "uk", "ru")), "uk")
        self.assertEqual(pick({"ru": 0.99, "uk": 0.005, "en": 0.001}, "uk", ("en", "uk")), "uk")
        self.assertEqual(pick({"pl": 0.6, "uk": 0.2}, "", ("en", "uk")), "uk")
        self.assertEqual(pick({"ru": 0.99, "uk": 0.005}, "uk", ("en", "uk", "ru")), "ru")
        self.assertEqual(pick({"ru": 0.9, "en": 0.05}, "ru", ("en", "uk")), "en")
        self.assertEqual(pick({}, "", ("en",)), "en")
        self.assertEqual(pick({"uk": 0.9}, "", ()), "en")

    def test_a_phrase_in_no_added_language_stays_in_the_language_of_the_conversation(self) -> None:
        sys.path.insert(0, str(HERE))
        from voice_worker import pick_language as pick

        leftovers = {"ru": 0.98, "en": 0.009, "uk": 0.001}
        self.assertEqual(pick(leftovers, "uk", ("en", "uk")), "uk")
        self.assertEqual(pick(leftovers, "", ("en", "uk")), "en")
        self.assertEqual(pick(leftovers, "de", ("en", "uk")), "en")
        self.assertEqual(pick({"en": 0.6, "uk": 0.01}, "uk", ("en", "uk")), "en")


class ForeignLanguageTest(unittest.TestCase):
    """A whole phrase in a language that is not added. Mixed speech and an accent are not one."""

    RUSSIAN = {"ru": 0.98, "uk": 0.01, "en": 0.001}

    def setUp(self) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        self.vw = vw

    def told(self, probs: dict[str, float], logprob: float, again: float, added: tuple[str, ...] = ("uk", "en"), offered: tuple[str, ...] = ()) -> tuple[str, list[str]]:
        heard_in: list[str] = []
        foreign = self.vw.foreign_language(probs, added, offered, logprob, lambda lang: (heard_in.append(lang), again)[1])
        return foreign, heard_in

    def test_the_model_must_be_sure_and_the_words_must_come_out_better(self) -> None:
        self.assertEqual(self.told(self.RUSSIAN, -0.4, -0.1), ("ru", ["ru"]))
        self.assertEqual(self.told({"pl": 0.9, "uk": 0.1}, -0.4, -0.1), ("pl", ["pl"]))
        self.assertEqual(self.told(self.RUSSIAN, -0.12, -0.08), ("", ["ru"]))
        self.assertEqual(self.told(self.RUSSIAN, -0.2, -0.5), ("", ["ru"]))
        self.assertEqual(self.told({"ru": 0.89, "uk": 0.1}, -0.4, -0.1), ("", []))

    def test_a_language_already_asked_about_is_named_without_hearing_it_again(self) -> None:
        self.assertEqual(self.told(self.RUSSIAN, -0.4, -0.1, offered=("pl", "ru")), ("ru", []))
        self.assertEqual(self.told({"ru": 0.89, "uk": 0.1}, -0.4, -0.1, offered=("ru",)), ("", []))

    def test_a_language_that_cannot_be_offered_is_not_heard_a_second_time(self) -> None:
        self.assertEqual(self.told(self.RUSSIAN, -0.4, -0.1, added=("uk", "ru")), ("", []))
        self.assertEqual(self.told({"cy": 0.99}, -0.4, -0.1), ("", []))
        self.assertEqual(self.told({}, -0.4, -0.1), ("", []))

    def test_words_heard_so_well_that_no_language_can_win_are_not_heard_a_second_time(self) -> None:
        self.assertEqual(self.told(self.RUSSIAN, -0.05, 0.0), ("", []))
        self.assertEqual(self.told(self.RUSSIAN, -0.06, 0.0), ("ru", ["ru"]))

    def hear(self, asks: list[dict[str, Any]], logprobs: dict[str, float], text: str = "Привіт як справи") -> tuple[list[Any], list[str], int, list[str]]:
        """Whisper itself with its library stood in for, driven by the daemon's own lines."""
        vw = self.vw
        decoded: list[str] = []
        decoding = types.SimpleNamespace(
            DecodingOptions=lambda **kw: kw["language"],
            detect_language=lambda model, feats: (None, [self.RUSSIAN]),
            decode=lambda model, feats, lang: (decoded.append(lang), [types.SimpleNamespace(text=f" {text}", avg_logprob=logprobs[lang])])[1],
        )
        ear = object.__new__(vw.WhisperMLX)
        ear.mx = mock.MagicMock()
        ear.model = mock.MagicMock()
        m = vw.RealModels()
        m.stt_id, m.stt_model, m.added = "w", vw.Locked(ear), ("en", "uk")
        self.addCleanup(m.stt_model.pool.shutdown)
        lines: list[Any] = []

        async def talk() -> None:
            w = vw.Worker(m, types.SimpleNamespace(send=lines.append))
            for i, ask in enumerate(asks):
                w.dispatch(str(i), "stt", {"op": "stt", "pcm": pcm(quiet(1600)), "prior": "uk", **ask})
                await asyncio.gather(*w.tasks)

        modules = {"mlx_whisper": mock.MagicMock(), "mlx_whisper.audio": mock.MagicMock(), "mlx_whisper.decoding": decoding}
        with (
            mock.patch.dict(sys.modules, modules),
            mock.patch.object(vw, "to_float", lambda raw: types.SimpleNamespace(size=len(raw) // 2)),
            self.assertLogs("voice-worker", "INFO") as logs,
        ):
            asyncio.run(talk())
        return lines, decoded, ear.model.encoder.call_count, logs.output

    def test_the_reply_names_the_language_and_keeps_the_words_of_the_added_one(self) -> None:
        lines, decoded, encoded, logs = self.hear([{}], {"uk": -0.4, "ru": -0.1})
        self.assertEqual(lines, [{"id": "0", "text": "Привіт як справи", "lang": "uk", "foreign": "ru"}])
        self.assertEqual((decoded, encoded), (["uk", "ru"], 1))
        self.assertTrue(any("second language" in line for line in logs))
        self.assertFalse(any("ru" in line.split() or "Привіт" in line for line in logs))

    def test_a_phrase_that_comes_out_worse_in_it_names_nothing(self) -> None:
        lines, decoded, _, _ = self.hear([{}], {"uk": -0.1, "ru": -0.4})
        self.assertEqual(lines, [{"id": "0", "text": "Привіт як справи", "lang": "uk"}])
        self.assertEqual(decoded, ["uk", "ru"])

    def test_a_caption_a_named_language_and_one_already_offered_are_heard_once(self) -> None:
        lines, decoded, _, _ = self.hear(
            [{"caption": True}, {"lang": "uk"}, {"lang": "ru"}, {"offered": ["ru"]}, {"offered": ["pl"]}], {"uk": -0.4, "ru": -0.1}
        )
        self.assertEqual([m.get("foreign") for m in lines], [None, None, None, "ru", "ru"])
        self.assertEqual(decoded, ["uk", "uk", "uk", "uk", "uk", "ru"])

    def test_a_sound_without_words_is_heard_once(self) -> None:
        lines, decoded, _, _ = self.hear([{}], {"uk": -0.4, "ru": -0.1}, text="")
        self.assertEqual((lines, decoded), ([{"id": "0", "text": "", "lang": "uk"}], ["uk"]))


class MacSayTest(unittest.TestCase):
    """The `say` program is always a stand-in here: no sound, no real speech."""

    def setUp(self) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker

        self.vw = voice_worker
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name)
        for patch in (
            mock.patch.object(tempfile, "tempdir", scratch.name),
            mock.patch.dict(sys.modules, {"numpy": mock.MagicMock()}),
            mock.patch.object(voice_worker.shutil, "which", return_value="/fake/say"),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def speak(self, text: str, fails: bool = False, drain: Any = list) -> list[str]:
        seen: list[list[str]] = []

        def fake_say(argv: list[str], **_: Any) -> Any:
            if argv == ["say", "-v", "?"]:
                return subprocess.CompletedProcess(argv, 0, stdout=SAY_LISTING.encode())
            seen.append(argv)
            self.assertEqual(argv[0], "say")
            path = argv[argv.index("-o") + 1]
            self.assertEqual([str(p) for p in self.scratch.iterdir()], [path])
            with wave.open(path, "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(24000)
                w.writeframes(b"\0\0")
            if fails:
                raise subprocess.CalledProcessError(1, "say")

        with mock.patch.object(self.vw.subprocess, "run", fake_say):
            drain(self.vw.MacSay().stream(text, "en"))
        self.assertEqual(len(seen), 1)
        return seen[0]

    def test_a_failed_voice_listing_leaves_the_usual_names(self) -> None:
        for error in (subprocess.TimeoutExpired("say", 10), subprocess.CalledProcessError(1, "say"), OSError("gone")):
            with mock.patch.object(self.vw.subprocess, "run", side_effect=error):
                self.assertEqual(set(self.vw.MacSay().voices), set(self.vw.LANGS))

    def test_a_language_without_a_system_voice_is_refused_not_read_in_english(self) -> None:
        listed = subprocess.CompletedProcess(["say"], 0, stdout=SAY_LISTING.encode())
        with mock.patch.object(self.vw.subprocess, "run", return_value=listed) as run:
            with self.assertRaisesRegex(self.vw.BadRequest, "no system voice for kn"):
                list(self.vw.MacSay().stream("Hello.", "kn"))
        self.assertEqual(run.call_count, 1)

    def test_a_reply_that_starts_with_a_dash_is_text_and_never_an_option(self) -> None:
        for text in ("-f/etc/hosts", "--output-file=/x", "- first point"):
            argv = self.speak(text)
            self.assertEqual(argv[argv.index("--") + 1 :] if "--" in argv else argv, [text])

    def test_the_spoken_audio_file_is_gone_after_say_works_and_after_it_fails(self) -> None:
        self.speak("Hello.")
        self.assertEqual(list(self.scratch.iterdir()), [])
        with self.assertRaises(subprocess.CalledProcessError):
            self.speak("Hello.", fails=True)
        self.assertEqual(list(self.scratch.iterdir()), [])

    def test_the_spoken_audio_file_is_gone_before_the_first_chunk_is_handed_out(self) -> None:
        left: list[list[Path]] = []

        def first_chunk(stream: Any) -> None:
            next(stream)
            left.append(list(self.scratch.iterdir()))
            stream.close()

        self.speak("Hello.", drain=first_chunk)
        self.assertEqual(left, [[]])


class ErrorTextTest(unittest.TestCase):
    """An error answer reaches the daemon log, and a library's message can quote what was said."""

    def answers(self, request: dict[str, Any]) -> list[dict[str, Any]]:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        sent: list[dict[str, Any]] = []

        class _Models:
            def tts(self, text: str, lang: str, out: Any) -> Any:
                raise RuntimeError(f"cannot say {text}")
                yield b""

            def vad(self, raw: bytes) -> list[float]:
                raise RuntimeError("cannot hear secret words")

        class _Out:
            def send(self, obj: dict[str, Any]) -> None:
                sent.append(obj)

        async def handle() -> None:
            worker = vw.Worker(_Models(), _Out())
            worker.handle_line(json.dumps(request).encode())
            await asyncio.wait_for(asyncio.gather(*worker.tasks), DEADLINE_S)

        with self.assertLogs("voice-worker", level="ERROR") as logs:
            asyncio.run(handle())
        self.assertNotIn("secret words", "".join(logs.output))
        return sent

    def test_a_failed_reply_names_the_error_type_and_not_the_text(self) -> None:
        sent = self.answers({"id": "1", "op": "tts", "text": "secret words", "lang": "en"})
        self.assertEqual(sent, [{"id": "1", "error": "tts failed (RuntimeError)"}])

    def test_a_failure_while_a_request_is_read_names_only_the_error_type_too(self) -> None:
        sent = self.answers({"id": "2", "op": "vad", "pcm": pcm(quiet(FRAME))})
        self.assertEqual(sent, [{"id": "2", "error": "vad failed (RuntimeError)"}])


class TtsCleanupTest(unittest.TestCase):
    def test_a_cancelled_streams_cleanup_leaves_the_event_loop_free(self) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker as vw

        cleaned_on: list[int] = []
        sent: list[dict[str, Any]] = []

        class _Models:
            def tts(self, text: str, lang: str, out: Any) -> Any:
                try:
                    while True:
                        yield b"\0\0"
                finally:
                    cleaned_on.append(threading.get_ident())

        class _Out:
            def send(self, obj: dict[str, Any]) -> None:
                sent.append(obj)
                if "pcm" in obj:
                    worker.tts_cancel["r"].set()

        async def speak() -> int:
            worker.tts_cancel["r"] = threading.Event()
            await asyncio.wait_for(worker.run_tts("r", "Hello.", "en"), DEADLINE_S)
            return threading.get_ident()

        worker = vw.Worker(_Models(), _Out())
        loop_thread = asyncio.run(speak())
        self.assertEqual(sent[-1], {"id": "r", "done": True, "cancelled": True})
        self.assertEqual(len(cleaned_on), 1)
        self.assertNotEqual(cleaned_on[0], loop_thread)


class VoicePrintsTest(unittest.TestCase):
    """Voice prints are optional: nothing that goes wrong with them may be felt anywhere else."""

    @classmethod
    def setUpClass(cls) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker

        cls.vw = voice_worker

    def answers(self, prints: Any, sends: list[dict[str, Any]], after: Any = None) -> list[dict[str, Any]]:
        """What the worker with the real models answers when `prints` stands in for the class."""
        vw = self.vw
        sent: list[dict[str, Any]] = []

        class Out:
            def send(self, obj: dict[str, Any]) -> None:
                sent.append(obj)
                if after is not None:
                    after(obj)

            def event(self, name: str, **kw: Any) -> None:
                sent.append({"ev": name, **kw})

        async def run() -> None:
            models = vw.RealModels()
            models.vad_model, models.turn_model = object(), object()
            worker = vw.Worker(models, Out())
            for request in sends:
                worker.handle_line(json.dumps(request).encode())
                if request["op"] == "load":
                    await asyncio.gather(*worker.tasks)
            await asyncio.wait_for(asyncio.gather(*worker.tasks), DEADLINE_S)

        with mock.patch.object(vw, "VoicePrints", prints), mock.patch.object(vw, "to_float", lambda raw: raw):
            asyncio.run(run())
        return sent

    LOAD = {"op": "load", "id": "l", "tts": {}, "prints": True}
    VOICES = {"op": "voices", "id": "v", "pcm": pcm([1] * 16000)}

    def test_a_model_that_cannot_load_is_logged_by_type_and_the_load_is_whole(self) -> None:
        for broken in (FileNotFoundError("/secret/place"), ModuleNotFoundError("onnxruntime"), SystemExit(1)):
            with self.assertLogs("voice-worker", "WARNING") as logged:
                sent = self.answers(mock.Mock(side_effect=broken), [self.LOAD, self.VOICES])
            self.assertEqual(sent, [{"id": "l", "ok": True}, {"id": "v", "voices": []}])
            self.assertEqual([r.getMessage() for r in logged.records], [f"no voice prints: {type(broken).__name__}"])

    def test_only_a_load_that_says_so_loads_the_model_and_only_once(self) -> None:
        built = mock.Mock(return_value=mock.Mock(of=lambda audio: [[1.0]]))
        quiet = {**self.LOAD, "prints": False}
        self.assertEqual(self.answers(built, [quiet, self.VOICES])[-1], {"id": "v", "voices": []})
        built.assert_not_called()
        self.assertEqual(self.answers(built, [self.LOAD, self.LOAD, self.VOICES])[-1], {"id": "v", "voices": [[1.0]]})
        built.assert_called_once()

    def test_a_slow_print_holds_up_neither_the_load_nor_another_answer(self) -> None:
        go_on = threading.Event()
        threads: list[str] = []

        class Slow:
            def __init__(self) -> None:
                go_on.wait(DEADLINE_S)

            def of(self, audio: Any) -> list[list[float]]:
                threads.append(threading.current_thread().name)
                return [[1.0]]

        sent = self.answers(Slow, [self.LOAD, self.VOICES, {"op": "ping", "id": "p"}], after=lambda m: m["id"] == "p" and go_on.set())
        self.assertEqual([m["id"] for m in sent], ["l", "p", "v"])
        self.assertEqual([name[:6] for name in threads], ["prints"])

    def test_prints_are_never_logged(self) -> None:
        with self.assertLogs("voice-worker", "INFO") as logged:
            self.answers(mock.Mock(return_value=mock.Mock(of=lambda audio: [[0.12345]])), [self.LOAD, self.VOICES])
        self.assertNotIn("12345", " ".join(r.getMessage() for r in logged.records))

    def test_the_library_that_runs_the_model_may_not_report_to_its_maker(self) -> None:
        for before in ({}, {"ORT_DISABLE_TELEMETRY": "0"}):
            env = {k: v for k, v in os.environ.items() if k != "ORT_DISABLE_TELEMETRY"} | before
            read = "import os, voice_worker; print(os.environ['ORT_DISABLE_TELEMETRY'])"
            done = subprocess.run([sys.executable, "-c", read], cwd=HERE, env=env, capture_output=True, text=True, check=True)
            self.assertEqual(done.stdout.strip(), "1")

    def test_the_file_is_the_one_that_was_downloaded_and_another_one_is_refused(self) -> None:
        vw = self.vw
        spec = vw.CATALOG["campplus-voxceleb"]
        hub, ort = mock.MagicMock(), mock.MagicMock()
        with tempfile.TemporaryDirectory() as folder:
            hub.snapshot_download.return_value = folder
            weights = Path(folder, spec.allow_patterns[0])
            weights.write_bytes(b"weights")
            with mock.patch.dict(sys.modules, {"huggingface_hub": hub, "onnxruntime": ort, "kaldi_native_fbank": mock.MagicMock()}):
                vw.RealModels.download(mock.MagicMock(), "campplus-voxceleb")
                with self.assertRaises(ValueError):
                    vw.VoicePrints()
                ort.InferenceSession.assert_not_called()
                with mock.patch.object(vw.VoicePrints, "SHA256", vw.hashlib.sha256(b"weights").hexdigest()):
                    vw.VoicePrints()
        fetched, *loaded = hub.snapshot_download.call_args_list
        for load in loaded:
            self.assertEqual((load.args, load.kwargs), (fetched.args, {**fetched.kwargs, "local_files_only": True}))
        self.assertEqual(ort.InferenceSession.call_args.args[0], b"weights")


class TtsFallbackRetryTest(unittest.TestCase):
    """A voice that fails to load speaks with `say` for now, but is tried again on the next load
    (e.g. once the user downloaded it), and is tried only once per load for all languages."""

    @classmethod
    def setUpClass(cls) -> None:
        sys.path.insert(0, str(HERE))
        import voice_worker

        cls.vw = voice_worker

    def test_a_voice_whose_library_exits_speaks_with_say(self) -> None:
        vw = self.vw
        reasons: list[tuple[str, str]] = []
        warned: list[str] = []

        class Events:
            def event(self, name: str, **kw: Any) -> None:
                if name == "warning":
                    warned.append(kw["fallback"])
                    reasons.append((kw["why"], kw["during"]))

        m = vw.RealModels()
        m.vad_model, m.turn_model, m.stt_id, m.stt_model = object(), object(), "s", object()
        say = vw.Locked("say-engine")
        m.tts_by_model["macos-say"] = say
        with mock.patch.dict(vw.TTS_MODELS, {"kokoro-en": lambda: sys.exit(1)}):
            self.assertTrue(asyncio.run(m.load(vw.LoadConfig(stt="s", tts={"en": "kokoro-en"}), Events())))
        self.assertIs(m.tts_by_lang["en"], say)
        self.assertEqual(warned, ["macos-say"])
        self.assertEqual(reasons, [("ModelLoadExit", "loading")])

    def test_a_voice_that_broke_while_speaking_is_built_again_by_the_next_load(self) -> None:
        vw = self.vw
        seen: list[dict[str, Any]] = []

        class Events:
            def event(self, name: str, **kw: Any) -> None:
                seen.append({"ev": name, **kw})

        class Engine:
            def __init__(self, broken: bool) -> None:
                self.broken = broken

            def stream(self, text: str, lang: str) -> Any:
                if self.broken:
                    raise MemoryError
                yield b"\0\0"

        built = [Engine(False)]
        m = vw.RealModels()
        m.vad_model, m.turn_model, m.stt_id, m.stt_model = object(), object(), "s", object()
        m.tts_by_model["macos-say"] = vw.Locked(Engine(False))
        m.tts_by_model["kokoro-en"] = m.tts_by_lang["en"] = vw.Locked(Engine(True))
        m.tts_ids["en"] = "kokoro-en"
        with mock.patch.object(vw, "to_pcm24k", lambda audio, rate: audio, create=True):
            list(m.tts("Hello.", "en", Events()))
        self.assertEqual([(e["ev"], e["why"], e["during"]) for e in seen], [("warning", "MemoryError", "speaking")])
        with mock.patch.dict(vw.TTS_MODELS, {"kokoro-en": built.pop}):
            self.assertFalse(asyncio.run(m.load(vw.LoadConfig(stt="s", tts={"en": "kokoro-en"}), Events())))
        self.assertFalse(m.tts_by_lang["en"].model.broken)

    def test_a_second_listening_model_loads_answers_and_is_let_go(self) -> None:
        vw = self.vw
        seen: list[str] = []

        class Events:
            def event(self, name: str, **kw: Any) -> None:
                seen.append(name)

        class Ear:
            added: tuple[str, ...] = ()

            def __init__(self, name: str) -> None:
                self.name = name

            def transcribe(self, audio: Any, prior: str) -> tuple[str, str]:
                return self.name, "uk"

        def broken() -> Any:
            raise OSError("not downloaded")

        saved, to_float = dict(vw.STT_MODELS), vw.to_float
        vw.to_float = lambda raw: raw
        m = vw.RealModels()
        m.vad_model, m.turn_model, m.stt_id, m.stt_model = object(), object(), "s", vw.Locked(Ear("first"))
        try:
            threads: list[str] = []
            vw.STT_MODELS["whisper-large-v3-turbo"] = lambda: (threads.append(vw.threading.current_thread().name), Ear("second"))[1]
            both = vw.LoadConfig(stt="s", tts={}, listen=("whisper-large-v3-turbo",))
            self.assertFalse(asyncio.run(m.load(both, Events())))
            self.assertEqual([name[:4] for name in threads], ["ears"])
            self.assertEqual(m.stt(b"", "uk"), vw.Heard("first", "uk"))
            self.assertEqual(m.stt(b"", "uk", "whisper-large-v3-turbo"), vw.Heard("second", "uk"))
            self.assertEqual(m.stt(b"", "uk", "s"), vw.Heard("first", "uk"))
            second = m.more_ears["whisper-large-v3-turbo"]
            swapped = vw.LoadConfig(stt="whisper-large-v3-turbo", tts={}, listen=("s",))
            seen.clear()
            self.assertFalse(asyncio.run(m.load(swapped, Events())))
            self.assertEqual((m.stt_model, m.stt(b"", "uk", "s"), seen), (second, vw.Heard("first", "uk"), []))
            self.assertFalse(asyncio.run(m.load(both, Events())))
            self.assertEqual(seen, [])
            self.assertFalse(asyncio.run(m.load(vw.LoadConfig(stt="s", tts={}), Events())))
            self.assertEqual(m.more_ears, {})
            with self.assertRaises(vw.BadRequest):
                m.stt(b"", "uk", "whisper-large-v3-turbo")
            vw.STT_MODELS["whisper-large-v3-turbo"] = broken
            seen.clear()
            self.assertTrue(asyncio.run(m.load(both, Events())))
            self.assertIn("warning", seen)
            self.assertEqual(m.stt(b"", "uk"), vw.Heard("first", "uk"))
            self.assertFalse(asyncio.run(m.load(vw.LoadConfig(stt=None, tts={}), Events())))
            self.assertIsNone(m.stt_model)
        finally:
            vw.to_float = to_float
            vw.STT_MODELS.clear()
            vw.STT_MODELS.update(saved)

    def test_a_load_tells_the_ear_its_languages_and_a_caption_cannot_name_another(self) -> None:
        vw = self.vw
        asked: list[tuple[tuple[str, ...], str]] = []

        class Ear:
            added: tuple[str, ...] = ()

            def transcribe(self, audio: Any, prior: str, lang: str = "") -> tuple[str, str]:
                asked.append((self.added, lang))
                return "words", "uk"

        m = vw.RealModels()
        m.vad_model, m.turn_model, m.stt_id, m.stt_model = object(), object(), "s", vw.Locked(Ear())
        with mock.patch.object(vw, "to_float", lambda raw: raw):
            asyncio.run(m.load(vw.LoadConfig(stt="s", tts={}, added=("en", "uk")), object()))
            m.stt(b"", "uk")
            m.stt(b"", "pl", lang="uk")
            m.stt(b"", "pl", lang="pl")
            asyncio.run(m.load(vw.LoadConfig(stt="s", tts={}, added=("en", "uk", "pl")), object()))
            m.stt(b"", "pl", lang="pl")
        self.assertEqual(asked, [(("en", "uk"), ""), (("en", "uk"), "uk"), (("en", "uk"), ""), (("en", "uk", "pl"), "pl")])

    def test_failed_voice_is_retried_next_load(self) -> None:
        vw = self.vw
        tries: list[str] = []
        ok = {"zonos": False}

        def zonos() -> Any:
            tries.append("zonos")
            if not ok["zonos"]:
                raise OSError("not downloaded")
            return "zonos-engine"

        class Events:
            def __init__(self) -> None:
                self.seen: list[dict[str, Any]] = []

            def event(self, name: str, **kw: Any) -> None:
                self.seen.append({"ev": name, **kw})

        saved = dict(vw.TTS_MODELS)
        vw.TTS_MODELS["zonos3-mini"] = zonos
        m = vw.RealModels()
        m.vad_model, m.turn_model, m.stt_id, m.stt_model = object(), object(), "s", object()
        say = vw.Locked("say-engine")
        m.tts_by_model["macos-say"] = say
        cfg = vw.LoadConfig(stt="s", tts={"uk": "zonos3-mini", "en": "zonos3-mini", "ru": "zonos3-mini"})
        try:
            out = Events()
            self.assertTrue(asyncio.run(m.load(cfg, out)))
            self.assertEqual(tries, ["zonos"])
            self.assertIs(m.tts_by_lang["uk"], say)
            self.assertNotIn("zonos3-mini", m.tts_by_model)
            ok["zonos"] = True
            self.assertFalse(asyncio.run(m.load(cfg, Events())))
            self.assertEqual(tries, ["zonos", "zonos"])
            self.assertEqual(m.tts_by_lang["ru"].model, "zonos-engine")
            vw.TTS_MODELS["kokoro-en"] = lambda: (_ for _ in ()).throw(OSError("not downloaded"))
            self.assertTrue(asyncio.run(m.load(vw.LoadConfig(stt="s", tts={**cfg.tts, "en": "kokoro-en"}), Events())))
            self.assertIs(m.tts_by_lang["en"], say)
            self.assertFalse(asyncio.run(m.load(cfg, Events())))
            self.assertEqual(m.tts_by_lang["en"].model, "zonos-engine")
        finally:
            vw.TTS_MODELS.clear()
            vw.TTS_MODELS.update(saved)


class SmokeScriptTest(unittest.TestCase):
    """smoke.py (Lior's morning check) end to end against the --fake worker."""

    def test_fake_run_writes_samples_and_a_table(self) -> None:
        import wave

        with tempfile.TemporaryDirectory() as out:
            rec = Path(out) / "rec.wav"
            with wave.open(str(rec), "wb") as w:
                w.setnchannels(2)
                w.setsampwidth(2)
                w.setframerate(48000)
                w.writeframes(struct.pack("<48000h", *loud(48000)))
            r = subprocess.run(
                [sys.executable, str(HERE / "smoke.py"), "--fake", "--out", out,
                 "--stt", "parakeet-tdt-0.6b-v3-uk,parakeet-tdt-0.6b-v3", "--wav", f"{rec}=ru=Привет"],
                capture_output=True, text=True, timeout=60,
            )
            self.assertEqual(r.returncode, 0, r.stderr[-2000:])
            wavs = sorted(p.name for p in Path(out).glob("*-*.wav"))
            self.assertEqual(len(wavs), 8)
            self.assertIn("summary", r.stdout)
            self.assertIn("parakeet-tdt-0.6b-v3 ", r.stdout)
            self.assertEqual(r.stdout.count(" wav "), 2)

    def test_unknown_model_fails(self) -> None:
        with tempfile.TemporaryDirectory() as out:
            r = subprocess.run(
                [sys.executable, str(HERE / "smoke.py"), "--fake", "--out", out, "--stt", "nope"],
                capture_output=True, text=True, timeout=60,
            )
        self.assertEqual(r.returncode, 1)
        self.assertIn("unknown stt model", r.stderr)

    def test_cer(self) -> None:
        sys.path.insert(0, str(HERE))
        import smoke

        self.assertEqual(smoke.cer("Привіт, світ!", "привіт світ"), 0.0)
        self.assertAlmostEqual(smoke.cer("abcd", "abed"), 0.25)
        self.assertEqual(smoke.cer("дев'ятій", "девʼятій"), 0.0)

if __name__ == "__main__":
    unittest.main()
