# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["numpy>=2,<3", "sounddevice>=0.5", "onnxruntime>=1.20", "kaldi-native-fbank>=1.20"]
# ///
"""Measures whether a small speaker model tells the user from a television. Sound stays in RAM."""
import hashlib
import tempfile
import time
import urllib.request
from pathlib import Path

import kaldi_native_fbank as knf
import numpy as np
import onnxruntime as ort

RATE = 16_000
MODEL_URL = "https://huggingface.co/Wespeaker/wespeaker-voxceleb-campplus/resolve/main/voxceleb_CAM%2B%2B.onnx"
MODEL_SHA = "b50810498b5bcf5773d086f6993d344476bd0c88b566a41e8d801aaf8461efad"
TV_SECONDS = 60
FIRST = [
    "Привіт, Engine. Подивись, будь ласка, на мій екран і розкажи, що там відкрито.",
    "А тепер нагадай мені завтра о десятій подзвонити мамі.",
    "Поясни простіше, я не зовсім зрозумів, що це означає.",
]
WITH_TV = [
    "Так.",
    "Продовжуй.",
    "Go on.",
    "Покажи ще раз.",
    "Яка завтра погода?",
    "What does the second one say?",
    "Я сьогодні дуже втомився.",
    "Хочу подивитися якийсь фільм сьогодні ввечері, що порадиш?",
    "Remind me to buy milk and bread tomorrow after work.",
    "Мені здається, проблема десь у налаштуваннях, перевір їх, будь ласка.",
]


class Matcher:
    def __init__(self, path: str) -> None:
        self.session = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        self.input = self.session.get_inputs()[0].name

    def voice(self, x: np.ndarray) -> np.ndarray:
        o = knf.FbankOptions()
        o.frame_opts.dither = 0
        o.frame_opts.samp_freq = RATE
        o.frame_opts.window_type = "hamming"
        o.mel_opts.num_bins = 80
        o.energy_floor = 0
        bank = knf.OnlineFbank(o)
        bank.accept_waveform(RATE, (x * 32768).tolist())
        feats = np.stack([bank.get_frame(i) for i in range(bank.num_frames_ready)]).astype(np.float32)
        feats -= feats.mean(0)
        v = self.session.run(None, {self.input: feats[None]})[0].reshape(-1)
        return v / np.linalg.norm(v)


def db(x: np.ndarray) -> float:
    return 20 * float(np.log10(np.sqrt(np.mean(x**2)) + 1e-9))


def trim(x: np.ndarray) -> np.ndarray:
    """From the first to the last loud 20 ms step."""
    step = RATE // 50
    loud = np.array([db(x[i : i + step]) for i in range(0, len(x) - step, step)])
    if loud.size == 0:
        return x
    at = np.flatnonzero(loud > np.quantile(loud, 0.98) - 18)
    return x[at[0] * step : (at[-1] + 1) * step]


def record(until_enter: bool, seconds: float = 0) -> np.ndarray:
    import sounddevice as sd

    parts: list[np.ndarray] = []
    with sd.InputStream(samplerate=RATE, channels=1, dtype="float32", device=mic(), callback=lambda d, *_: parts.append(d[:, 0].copy())):
        if until_enter:
            input()
        else:
            time.sleep(seconds)
    return np.concatenate(parts) if parts else np.zeros(RATE, np.float32)


def mic() -> int | None:
    import sounddevice as sd

    for i, d in enumerate(sd.query_devices()):
        if d["max_input_channels"] > 0 and "macbook" in d["name"].lower():
            return i
    return None


def ask(phrases: list[str]) -> list[np.ndarray]:
    said = []
    for i, phrase in enumerate(phrases, 1):
        input(f"\n{i}/{len(phrases)}  Enter, щоб почати")
        print(f"      Скажи: {phrase}\n      Договорив: Enter", end="", flush=True)
        said.append(trim(record(True)))
    return said


def report(m: Matcher, first: list[np.ndarray], tv: np.ndarray, own: list[np.ndarray]) -> None:
    me = np.mean([m.voice(x) for x in first], axis=0)
    me /= np.linalg.norm(me)
    took = []
    scores = []
    for x in own:
        t = time.perf_counter()
        scores.append(float(me @ m.voice(x)))
        took.append(1000 * (time.perf_counter() - t))
    print("\n\n===== СКОПІЮЙ ЗВІДСИ =====")
    print(f"voice {np.mean([db(x) for x in first]):.0f} dB, voice+TV {np.mean([db(x) for x in own]):.0f} dB, TV {db(tv):.0f} dB")
    print("own:", " ".join(f"{len(x) / RATE:.1f}s={s:.2f}" for x, s in zip(own, scores)))
    floor = db(tv) - 15
    for sec in (1, 2, 3, 5):
        n = sec * RATE
        parts = [tv[i : i + n] for i in range(0, len(tv) - n + 1, n)]
        got = np.array([float(me @ m.voice(p)) for p in parts if db(p) > floor])
        if got.size == 0:
            continue
        passed = " ".join(f"{t:.2f}:{int((got >= t).sum())}" for t in (0.2, 0.3, 0.4, 0.5))
        print(f"TV {sec}s n={got.size} median={np.median(got):.2f} max={got.max():.2f} passed {passed}")
    print("own missed", " ".join(f"{t:.2f}:{sum(s < t for s in scores)}" for t in (0.2, 0.3, 0.4, 0.5)), f"of {len(scores)}")
    print(f"time per phrase: median {np.median(took):.0f} ms, max {max(took):.0f} ms")
    print("===== ДОСИ =====")


def main() -> None:
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "model.onnx"
        print("Завантажую модель, 29 МБ…")
        data = urllib.request.urlopen(MODEL_URL, timeout=120).read()
        if hashlib.sha256(data).hexdigest() != MODEL_SHA:
            raise SystemExit("Модель завантажилась не та, зупиняюсь.")
        path.write_bytes(data)
        m = Matcher(str(path))
        print("\nКРОК 1 із 3. Вимкни звук телевізора. Прочитай три фрази.")
        first = ask(FIRST)
        input(f"\nКРОК 2 із 3. Увімкни телевізор, як зазвичай, і мовчи {TV_SECONDS} секунд. Enter, щоб почати")
        tv = record(False, TV_SECONDS)
        print("\nКРОК 3 із 3. Телевізор хай говорить. Прочитай десять фраз звичайним голосом.")
        own = ask(WITH_TV)
        report(m, first, tv, own)
        print("Записи були лише в памʼяті й уже зникли.")


if __name__ == "__main__":
    main()
