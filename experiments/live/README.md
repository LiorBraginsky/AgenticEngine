# Live conversation, an experiment

Not part of Engine and not meant for `main`. It runs beside Engine, saves nothing, needs no key and
sends nothing out. The only network use is the first download of the models.

```
bun install
bun experiments/live/main.ts            # English, Ukrainian, Polish, Russian
bun experiments/live/main.ts en,de      # any languages Engine has a voice for
```

It opens http://127.0.0.1:47791 in the browser. Use Chrome: it removes the assistant's own voice from
the microphone.

## What is different from Engine

- **The brain hears.** Gemma 4 E4B, the model Engine already offers, gets the sound of the phrase and
  not only Parakeet's text. In one pass it writes down what it heard and answers. A switch on the page
  chooses who listens: Gemma, Parakeet with Gemma restoring its text, or both.
- **It thinks before you finish.** The answer and its first sentence of speech are prepared at the
  first short pause and thrown away if you go on.
- **It can tell a nod from a stop.** When you make a sound over it, its voice goes down at once. A
  short "mhm" does not stop it, a "stop" does.
- **It remembers only what you heard.** After an interruption the unsaid sentences are not in the history.

- **One list of languages.** The model can only answer in a language from the list the experiment was
  started with. It names that language before each answer, and the voice follows the name.

Turn-taking, voice detection, Parakeet and the voices are Engine's own code.

## Settings

| Variable | Meaning |
| --- | --- |
| `LIVE_STT` | a speech-to-text id from `voice_worker.py`. Without it: `parakeet-engine-1` when its folder is in `~/.cache/engine-live`, otherwise `parakeet-tdt-0.6b-v3` |
| `LIVE_VOICE_UK`, `LIVE_VOICE_PL`, … | a voice id for that language |
| `LIVE_MODEL`, `LIVE_EARS` | paths to other Gemma files |
| `LIVE_LLAMA_SERVER` | another `llama-server` |
| `LIVE_DEBUG=1` | show the model server's log |

Downloads go to `~/.cache/engine-live`. Gemma's main file is taken from Engine's folder, read only,
when it is already there. Delete the cache folder and this checkout to remove the experiment.

## Checks

- `bun test experiments/live`: the conversation logic with stand-in models.
- `bun experiments/live/check.ts`: the real models on a Mac, without microphone or loudspeaker.
- `bun experiments/live/measure.ts`: what Gemma hears in a folder of recorded phrases.

## Limits

No tools, no memory, no screen. One phrase is at most 30 seconds.
