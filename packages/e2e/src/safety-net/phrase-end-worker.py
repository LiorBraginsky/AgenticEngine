"""Safety net S2: the voice worker in --fake mode, with a turn detector that hears where a phrase ends.

The committed fake's turn detector (packages/voice-worker/voice_worker.py, FakeModels.turn) says
"finished" (0.95) at every pause. A person who pauses in the middle of a phrase has not finished,
and a real turn detector hears that. This one answers "not finished" (0.1) while the audio of the
turn so far holds less speech than the whole phrase, and "finished" (0.95) once it holds all of it.
Everything else is voice_worker.py --fake, imported and run as is; that file is not changed.

Usage (the daemon's AGENTIC_VOICE_WORKER_CMD):
    python3 -B phrase-end-worker.py <samples of speech in the whole phrase>
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # leave no __pycache__ next to voice_worker.py

WORKER = Path(__file__).resolve().parents[3] / "voice-worker" / "voice_worker.py"
LOUD = 1000  # the fake VAD's threshold: a frame louder than this on average is speech
FINISHED = 0.95  # the committed fake's answer
NOT_FINISHED = 0.1


def load_worker():
    spec = importlib.util.spec_from_file_location("voice_worker", WORKER)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {WORKER}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["voice_worker"] = module  # dataclasses look their module up here
    spec.loader.exec_module(module)
    return module


def main() -> int:
    phrase_samples = int(sys.argv[1])
    vw = load_worker()

    class PhraseEndModels(vw.FakeModels):
        def turn(self, raw: bytes) -> float:
            spoken = sum(1 for s in vw._samples(raw) if abs(s) > LOUD)
            return FINISHED if spoken >= phrase_samples else NOT_FINISHED

    vw.FakeModels = PhraseEndModels  # main() builds FakeModels() for --fake
    sys.argv = [sys.argv[0], "--fake"]
    return vw.main()


if __name__ == "__main__":
    sys.exit(main())
