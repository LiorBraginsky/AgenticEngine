# Agent decisions, 2026-12-10: voice pill with captions (WP5, PRS-NEW variant B)

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

- **Lane: heavy (agent-chosen, per the redesign plan).** New daemon → overlay voice-wire frames
  change shared behaviour. Spec `specs/voice-pill-captions.md` is `accepted-by-agent`: Lior
  approved the board design and told agents to decide alone.
- **Additive voice-wire change** (`user_partial`, `speak_text`, `activity`). voice-wire is not the
  frozen protocol, but it is treated the same way: a test parses the new frames with the previous
  schema (ignored, no throw) and old frames with the new one, and a daemon test runs the real
  producer → consumer path (daemon + fake worker + streaming model → frames on the socket).
- **Interim transcripts on by default** (`AGENTIC_VOICE_INTERIM=0` turns them off). Why: Lior
  asked for his words to show while he speaks. Cost: one extra STT per second of speech; the
  worker runs STT one at a time, so the final transcript can wait for one interim (Parakeet on
  M1: roughly 100–300 ms; unmeasured). If replies feel slower, set the env var and tell us.
- **Captions timed to playback:** each spoken sentence appears when its audio starts (the player's
  queue), not when the text arrives (TTS runs faster than real time).
- **Activity label from tool names only** ("Searching memory…", "Using Notion…"); arguments never
  leave the daemon.
- **Size 380×106, corner radius 12** (the window's vibrancy radius in tauri.conf.json; the board
  shows 18, changing it needs a new Tauri capability for setEffects, not worth it now).
- **DOM test in `voice/dom/`**: the root tsconfig type-checks `voice/*.test.ts` without the DOM
  lib; editing tsconfig is Lior's call. bun runs it; no tsconfig type-checks it (same as WP1's
  `ui/*.test.ts`).
- **Unproven on macOS (gate 1).** From a cold start of the built app, voice on:
  1. ⌥⇧Space: the pill (wider and taller than before) appears top-right, "Listening…".
  2. Talk for 3–4 s: your words appear and grow while you talk; the wave moves with your voice.
  3. Stop: three dots; the sentence fades up; a tool question shows "Searching memory…" / "Using …".
  4. Each spoken sentence appears as you hear it; the previous one fades.
  5. Talk over it: speech stops and no more sentences appear.
  6. Switch macOS appearance light ↔ dark: the pill follows.
  7. Does the reply feel slower than before? If yes, try `AGENTIC_VOICE_INTERIM=0`.

## After the pre-mortem and the separate review (1 blocker, same in both; fixed)

- **Blocker fixed:** a retracted turn could still send `activity` (its brain reply kept running),
  which split the merged turn's words into two caption lines. The daemon now drops a retracted
  turn's reply link, and the overlay ignores `activity` / `speak_text` for retracted turns.
  Regression tests on both sides (each fails without its fix).
- **Also fixed:** a blip while the Engine speaks (state back to `speaking`, no `user_turn`) no
  longer leaves a stuck live line; older activity lines fade like other lines; comments.
- **Accepted, logged:** interim STT latency on the Mac is unmeasured (step 7 above). Spike if it
  feels slow: time last word → `user_turn` for 3, 8, 14 s phrases with AGENTIC_VOICE_INTERIM 0
  and 1. A sentence longer than two lines shows its end only. Caption timing assumes the
  AudioContext clock runs (a suspended context shows the caption early).
