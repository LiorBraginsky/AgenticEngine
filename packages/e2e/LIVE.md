# Testing the Engine: what each layer proves, and the live suite

Written 2026-12-11 after Lior's live runs kept finding bugs that a green CI did not see. Each
layer below says what it really runs and what it cannot see. "Green" means only what the layer
covers.

## The layers

| Layer | Where | Real | Faked | Proves |
| --- | --- | --- | --- | --- |
| Unit + daemon tests (`bun test`) | CI, every PR | daemon logic, HTTP/WS routes | the model (fake servers), the voice worker (`--fake`), the overlay (hand-written clients) | each part keeps its contract |
| L1 overlay e2e (`packages/e2e/src/*.test.ts`) | CI, every PR | daemon process, overlay build in headless Chromium | Tauri shell (shim), model (mock or loopback fake) | typed turns, settings, onboarding work through the real UI |
| **L1 voice chain** (`voice-chain.test.ts`, new) | CI, every PR | daemon, overlay mic capture → `/voice` → worker protocol → brain → speech frames → pill states | mic device (mic-shim), worker models (`--fake`), model (loopback fake) | a spoken turn runs the whole chain, in order, and ends back in listening |
| Morning smoke (`scripts/morning-smoke.sh`) | Lior's Mac | the built `.app`, its bundled daemon | model (fake), no voice, no UI | the app builds, the daemon starts, settings/memory/connectors answer |
| **LIVE suite** (`scripts/live-test.sh`, new) | Lior's Mac | daemon, real STT/VAD/turn/TTS models, real brain (Keychain key), overlay in Chromium, macOS voices speaking the questions | the mic device only | see below |
| L2 macOS CI (PR 203) | GitHub macOS runner | WebKit, `cargo test` | as L1 | **has never run**: see "macOS CI" |

## Honest gap analysis (why Lior found what the tests did not)

| Bug Lior hit live (Dec 10) | Why no test caught it | Now |
| --- | --- | --- |
| The offline test agent answered instead of Claude | every test forced `LLM_PROVIDER=mock` or a fake model; nothing asserted *who* answered with real settings; nothing logged it | LIVE: config check "a real model answers" + `turns.log` "answered by" per turn (PR 214 writes it) |
| ZONOS3 (experimental) was the default voice and sounded bad | no test ever listened to a real voice | LIVE: every reply and a fixed sentence per language go back through speech recognition; a voice nobody can follow fails |
| Parakeet "Download" failed | the catalogue's file list was never checked against the real Hugging Face repo | PR 214 tests the real listing; LIVE checks the chosen models are on disk |
| Models downloaded only when voice opened | no test of the "chose a model → it is ready" flow | LIVE: "is on disk before voice opens" per chosen model; `--profile=fresh` shows a new install |
| Voice "loading" forever / nothing happened on a spoken turn | no automated test drove a spoken turn through the overlay at all | L1 voice chain (CI) + LIVE (real models) |
| Pill, orb and card overlapped | they are separate Tauri windows; Chromium pages cannot show where macOS puts windows | **still a gap**: needs a screenshot of the real app on macOS (lab Mac or computer use) |
| "Green" macOS CI | PR 203's macOS jobs never got a runner and were cancelled; only the Linux checks were green | see "macOS CI" |

What the live suite still cannot see: the physical microphone and macOS permission prompts,
WKWebView (it runs Chromium), global hotkeys, window placement and overlap, the packaged `.app`
(it runs the daemon from source), echo and barge-in with real speakers, a noisy room, and Lior's
own voice. Those stay in Lior's live checklist until a lab Mac exists.

## The live suite

```
scripts/live-test.sh                   # your settings (a copy), uk + en + ru
scripts/live-test.sh --profile=both    # plus a fresh install (no settings.json)
scripts/live-test.sh --langs=uk        # one language
scripts/live-test.sh --allow-downloads # let voice fetch a chosen model that is not on disk
```

Run it with the screen unlocked: on 2026-12-11 headless Chrome never started on the locked Mac at
night (Playwright launch timeout). If it hangs, `E2E_HEADED=1 scripts/live-test.sh` opens a visible
window instead.

Needs macOS, `bun`, `uv`, Google Chrome (or `E2E_CHROMIUM_PATH`), and macOS system voices for
the languages (System Settings → Accessibility → Spoken Content → System voice → Manage Voices:
Lesya for Ukrainian, Milena for Russian; English is built in). Runs next to a live Engine: its
own temp data dir and port; `~/.agentic-engine` is only read (settings.json is copied). It makes a
few real model calls. Without `--allow-downloads` the daemon does not prewarm and Hugging Face runs offline, so no
Hugging Face model is fetched (uv packages and a voice's small language data may still be fetched
once if this Mac never used voice). One side effect: if your brain signs in with ChatGPT, the daemon may refresh
that token in the Keychain, as the app does.

Per language it plays "what is the capital of France?" spoken by a macOS voice into the overlay's
mic path, records every frame on both sockets, and checks:

1. **heard**: the transcript matches what was said (≥ 60% words) and the language is right;
2. **who answered**: `turns.log` says a real model answered (not the mock), which voice spoke,
   and that no voice fell back to `say`;
3. **makes sense**: the reply mentions Paris;
4. **order**: brain strand `user_turn → session_start → session_ack → reply → session_end`
   and speech strand `user_turn → turn_link → speak_started → audio → speak_done`;
5. **language**: the reply is spoken in the language of the question;
6. **latency**: end of the question → first sound (reported);
7. **ending**: "ok, that's all, thanks" closes the pill (`voice_end`, then idle);
8. **voice quality** (after the Engine stops): each reply's audio is recognised again and must
   read back as the words that were meant (≥ 50%); same for one fixed sentence per language.

Report: `packages/e2e/artifacts/live/<time>/report.md` (+ `report.json`, the replies as WAV,
screenshots, the frame timeline without content, `daemon.log`). Git-ignored; it stays on the Mac.

## macOS CI

PR 203's macOS jobs (`runs-on: macos-latest`) were never picked up: GitHub annotated them "The job
was not acquired by Runner of type hosted even after multiple attempts" and "Due to capacity
constraints, jobs targeting macOS arm64 runners may experience longer queue times", and cancelled
them after 15 minutes, on every push. The same happened to the first CI PR (#125). Until a macOS
job really runs, nothing in CI proves macOS behaviour; the live suite on Lior's Mac is the macOS
gate.
