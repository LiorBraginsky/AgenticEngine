# voice-worker

The local voice worker: the Engine's ears and mouth on the Mac. It is one Python script that runs
the speech models (Silero VAD, Smart Turn v3, Parakeet or Whisper for speech-to-text, Holos / Kokoro
/ Qwen3-TTS / macOS `say` for speech). It has no brain and does no turn-taking: the daemon decides
when a turn ends and what to say, and asks the worker for single model calls.

## How the daemon runs it

The daemon spawns it on the first `voice_start` and kills it 10 minutes after the last voice socket closes (`AGENTIC_VOICE_IDLE_MS`) and on daemon stop:

```
uv run --script packages/voice-worker/voice_worker.py          # real models (macOS, Apple silicon)
uv run --script packages/voice-worker/voice_worker.py --fake   # no models, for tests and CI
```

uv reads the dependency block at the top of the script. The `--fake` path needs only the standard
library, so `python3 packages/voice-worker/voice_worker.py --fake` works too.

They talk JSON lines over stdin/stdout. No port is opened. stdout carries only the protocol; every
log line and library progress bar goes to stderr.

## Run it by hand on the Mac

```
uv run --script packages/voice-worker/voice_worker.py
```

Wait for `{"ev":"ready","fake":false}`, then type a line and press Enter:

```
{"op":"ping","id":"1"}
{"op":"load","id":"2","stt":"parakeet-tdt-0.6b-v3-uk","tts":{"uk":"holos-uk","en":"kokoro-en","ru":"qwen3-tts-ru"}}
```

Close stdin (Ctrl-D) to exit.

## Protocol

The contract is in `orchestration/docs/specs/voice-in-app-v1.md` ("Wire: daemon ↔ worker").
In short, every request has an `id`; audio is base64 PCM16 LE mono (16 kHz in, 24 kHz out).

| Request | Reply |
| --- | --- |
| `load {stt, tts:{uk,en,ru}}` | `loading`/`loaded` events per model, then `{id, ok}`. Silero and Smart Turn always load. A TTS voice that fails falls back to `say` with a `warning` event. |
| `vad {pcm}` | `{id, probs}`: one probability per whole 512-sample frame; leftovers and Silero state carry over |
| `vad_reset` | `{id, ok}` |
| `turn {pcm}` | `{id, prob}` (Smart Turn v3 on the last 8 s at most) |
| `stt {pcm, prior}` | `{id, text, lang}` |
| `tts {text, lang}` | `{id, pcm}` chunks of at most 0.5 s, then `{id, done}` |
| `cancel` (with the tts id) | that stream stops and answers `{id, done, cancelled}` |
| `download {model}` | `download` events `started`/`done`/`failed`, then `{id, ok}` |
| `ping` | `{id, ok}` |

Errors are `{id, error}` (no `id` when the line was not valid JSON) and the worker keeps running.
Startup is `{"ev":"ready","fake":bool}`; a crash is `{"ev":"fatal","message"}` and a non-zero exit.
Audio over 60 s and text over 5000 characters are refused.

`vad` and `turn` answer on the main loop; `stt` and `tts` run on threads, so VAD keeps answering
while a reply is being spoken (barge-in depends on that).

## Privacy

- Mic audio and transcripts stay in memory. They are never written to disk and never logged.
- Logs (stderr) hold model names, timings, sizes and error types only. Set
  `AGENTIC_VOICE_DEBUG=1` for tracebacks when debugging a model.
- The `say` fallback writes the assistant's synthesized speech to a temp file and deletes it right
  after reading it. Nothing else is written except the Hugging Face model cache.

## Models and first-run download

| Id | Source | Rough size |
| --- | --- | --- |
| `parakeet-tdt-0.6b-v3-uk` (default STT) | `ihnatov-yuri/parakeet-tdt-0.6b-v3-uk` (transformers on MPS) | ~2.5 GB |
| `whisper-large-v3-turbo` | `mlx-community/whisper-large-v3-turbo` | ~1.6 GB |
| `holos-uk` | `patriotyk/HolosTTS` (`mlx/` folder) + Ukrainian stress model | ~0.5 GB |
| `kokoro-en` | `mlx-community/Kokoro-82M-bf16` | ~0.3 GB |
| `qwen3-tts-ru` | `mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16` | ~1.8 GB |
| `macos-say` | built into macOS | 0 |
| `silero-vad`, `smart-turn-v3` | `mlx-community/…` | < 50 MB |

The default set (Parakeet + Holos + Kokoro + Qwen3-TTS) is roughly **5 GB of models**, plus about
1-2 GB of Python packages (torch, MLX) that uv caches on the first run. These sizes are estimates;
the first `load` on a clean Mac takes several minutes. `download` fetches a model ahead of time
without loading it.

Voices can be chosen with `AGENTIC_HOLOS_VOICE`, `AGENTIC_KOKORO_VOICE` (default `af_heart`) and
`AGENTIC_QWEN_SPEAKER` (default `serena`).

## Tests

```
cd packages/voice-worker && python3 -m unittest test_protocol -v
```

The tests run the worker with `--fake` and fail if it imports numpy, MLX, torch or transformers.
