# voice-worker

The local voice worker: the Engine's ears and mouth on the Mac. It is one Python script that runs
the speech models (Silero VAD, Smart Turn v3, Parakeet or Whisper for speech-to-text, Holos / Kokoro
/ Qwen3-TTS / Pokka / macOS `say` for speech, WeSpeaker CAM++ for voice prints). It has no brain and does no turn-taking: the daemon decides
when a turn ends and what to say, and asks the worker for single model calls.

## How the daemon runs it

The daemon spawns it at start (prewarm) or on the first `voice_start` and keeps it, models loaded, until voice is turned off or the daemon stops (`AGENTIC_VOICE_IDLE_MS` sets an idle kill for tests and dev):

```
uv run --script packages/voice-worker/voice_worker.py          # real models (macOS, Apple silicon)
uv run --script packages/voice-worker/voice_worker.py --fake   # no models, for tests and CI
```

uv reads the dependency block at the top of the script and takes the exact versions from
`voice_worker.py.lock` next to it, so a new release of a library cannot change the worker by itself.
After a change to the block run `uv lock --script packages/voice-worker/voice_worker.py`; add
`--upgrade` to take newer versions, then run the smoke test below on a Mac. The `--fake` path needs only the standard
library, so `python3 packages/voice-worker/voice_worker.py --fake` works too.

They talk JSON lines over stdin/stdout. No port is opened. stdout carries only the protocol; every
log line goes to stderr (the worker's own lines and library errors; never the libraries'
progress bars, prints, request lines and warnings).

## Run it by hand on the Mac

```
uv run --script packages/voice-worker/voice_worker.py
```

Wait for `{"ev":"ready","fake":false}`, then type a line and press Enter:

```
{"op":"ping","id":"1"}
{"op":"load","id":"2","stt":"parakeet-tdt-0.6b-v3-uk","tts":{"uk":"holos-uk","en":"kokoro-en","ru":"qwen3-tts-ru"},"added":["uk","en","ru"]}
```

Close stdin (Ctrl-D) to exit.

## Protocol

Every request has an `id`; audio is base64 PCM16 LE mono (16 kHz in, 24 kHz out).

| Request | Reply |
| --- | --- |
| `load {stt, tts:{uk,en,ru}, added?:[lang], speakers?:{model:voice}, prints?}` | `loading`/`loaded` events per model, then `{id, ok}`. Silero and Smart Turn always load. Whisper hears only the `added` languages; without them, only English. A TTS voice that fails falls back to `say` with a `warning` event. `speakers` picks a ready voice of a model that has them (`kokoro-en`, `qwen3-tts-ru`, `pokka`); it never reloads the model. `prints` is true when the voice print model is on disk; a failure to load it is logged and changes nothing else. |
| `vad {pcm}` | `{id, probs}`: one probability per whole 512-sample frame; leftovers and Silero state carry over |
| `vad_reset` | `{id, ok}` |
| `turn {pcm}` | `{id, prob}` (Smart Turn v3 on the last 8 s at most) |
| `stt {pcm, prior, lang?, caption?, offered?:[lang]}` | `{id, text, lang, foreign?}`; `lang` is given only for a live caption. With `caption` it stops with an error as soon as an `stt` without it waits, so a phrase never queues behind the words on screen. `foreign` is the language the phrase is really in when the user has not added it; `text` and `lang` stay those of an added one. Only Whisper tells it, for a phrase asked without `lang` and `caption`, and never one of `offered`. To be sure it hears that phrase a second time; the log has how long that took |
| `voices {pcm}` | `{id, voices}`: a voice print (a unit vector of 512 numbers) for every 1.5 s of the sound, each 0.75 s, and for its end. A sound of 1 to 1.5 s gives one; a shorter one, or no model, gives `[]`. The product of two prints says how alike the voices are |
| `tts {text, lang, speed, voice_of?}` | `{id, pcm}` chunks of at most 0.5 s, then `{id, done}`. `speed` is `slow`, `normal` (also when it is left out) or `fast`; the pitch stays the same. `voice_of` names the language whose voice says the text, if that voice knows `lang` |
| `cancel` (with the tts id) | that stream stops and answers `{id, done, cancelled}` |
| `download {model}` | `download` events `started`/`done`/`failed`, then `{id, ok}` |
| `ping` | `{id, ok}` |

Errors are `{id, error}` (no `id` when the line was not valid JSON) and the worker keeps running.
Startup is `{"ev":"ready","fake":bool}`; a crash is `{"ev":"fatal","message"}` and a non-zero exit.
Audio over 60 s and text over 5000 characters are refused.

`vad` and `turn` answer on the main loop; `stt`, `tts` and `voices` run on threads, so VAD keeps answering
while a reply is being spoken (barge-in depends on that).

## Privacy

- Mic audio, transcripts and voice prints stay in memory: never on disk, never in a log.
- Logs (stderr) hold model names, timings, sizes and error types only. Set
  `AGENTIC_VOICE_DEBUG=1` for tracebacks without the exceptions' messages, which can quote speech.
- The `say` fallback writes the assistant's synthesized speech to a temp file and deletes it right
  after reading it. Nothing else is written except the Hugging Face model cache.

## Models and first-run download

| Id | Source | Rough size |
| --- | --- | --- |
| `parakeet-tdt-0.6b-v3-uk` (tuned for Ukrainian) | `ihnatov-yuri/parakeet-tdt-0.6b-v3-uk` (transformers on MPS) | ~2.5 GB |
| `parakeet-tdt-0.6b-v3` (multilingual, 25 languages) | `nvidia/parakeet-tdt-0.6b-v3` (transformers files only) | ~2.5 GB |
| `engine-parakeet` (Engine's own, 9 languages) | `libradev/engine-parakeet` | ~1.3 GB |
| `whisper-large-v3-turbo` (default STT, every offered language) | `mlx-community/whisper-large-v3-turbo` | ~1.6 GB |
| `holos-uk` | `patriotyk/HolosTTS` (`mlx/` folder) + Ukrainian stress model | ~0.5 GB |
| `kokoro-en` | `mlx-community/Kokoro-82M-bf16` | ~0.3 GB |
| `qwen3-tts-ru` | `mlx-community/Qwen3-TTS-12Hz-0.6B-CustomVoice-bf16` | ~1.8 GB |
| `zonos3-mini` (experimental, one voice for uk/en/ru) | `mlx-community/ZONOS3-Mini` | ~1.4 GB |
| `pokka` (one voice for 21 languages) | `bgub/pokka` (`pokka-q8/` folder, its own Rust runtime on Metal) | ~0.5 GB |
| `macos-say` | built into macOS | 0 |
| `silero-vad`, `smart-turn-v3`; `campplus-voxceleb` (optional, voice prints on the CPU) | `mlx-community/…`; `Wespeaker/wespeaker-voxceleb-campplus` (Apache 2.0) | < 50 MB; 29 MB |

The default set (Whisper + Pokka) is roughly **2 GB of models**, plus about
1-2 GB of Python packages (torch, MLX) that uv caches on the first run. These sizes are estimates;
the first `load` on a clean Mac takes several minutes. `download` fetches a model ahead of time
without loading it.

`kokoro-en`, `qwen3-tts-ru` and `pokka` have ready voices, chosen with `speakers` in `load`. The Holos
voice can be set with `AGENTIC_HOLOS_VOICE`. `zonos3-mini` clones `AGENTIC_ZONOS_REF_AUDIO` (a few
seconds of a speaker who agreed, no transcript needed) or else uses the English preset
`AGENTIC_ZONOS_VOICE` (default `jett`; for tests only, its rights for shipping are unclear).

Pokka sometimes adds words of its own to a text of a few words ("Yes."). So a short text is made
whole, its length is checked against the text, and it is tried again with other seeds; when no try
fits, `say` speaks that one text. Longer texts are streamed with a limit on their length.
Its ready voices and their licences are in `packages/contracts/src/voice-catalog.ts` and `NOTICE`.

## Smoke test (real models, on the Mac)

`smoke.py` drives the worker like the daemon does and prints one table: TTS time to first audio
per phrase (target ≤ 1.2 s), an STT round trip (character error rate and detected language) and
Silero's speech probability, over 8 fixed phrases (uk, one mixed uk+en, ru, en). Each phrase's
audio is saved as a WAV in `~/agentic-voice-smoke` for listening.

```
python3 packages/voice-worker/smoke.py                                    # default models
python3 packages/voice-worker/smoke.py --stt parakeet-tdt-0.6b-v3-uk,parakeet-tdt-0.6b-v3
python3 packages/voice-worker/smoke.py --tts-all zonos3-mini --out ~/agentic-voice-smoke-zonos
python3 packages/voice-worker/smoke.py --wav ~/me-ru.wav=ru="Привет, как дела"   # a real recording
```

Synthetic speech is easier than a real voice: the round trip ranks STT models, but only `--wav` with your
own voice shows the real error rate. Record it with QuickTime or `sox -d -r 16000 -c 1 -b 16 me-ru.wav`.

## Tests

```
cd packages/voice-worker && python3 -m unittest test_protocol test_speed -v
```

The tests run the worker with `--fake` and fail if it imports numpy, MLX, torch or transformers. `bun test` runs them too (`apps/daemon/domains/voice/worker-python.test.ts`), so CI
covers them. `test_speed` listens to the slower and faster speech itself and needs numpy; `bun test` runs it where `python3` has numpy.
