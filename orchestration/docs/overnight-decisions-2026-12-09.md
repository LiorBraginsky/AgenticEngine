---
title: Overnight decisions 2026-12-09
status: log
---

# Overnight decisions, 2026-12-09

Lior (23:23 Kyiv): "decide yourselves while I sleep, write down what is critical, and if
something goes wrong we reflect together". Each entry: the decision, why, how to undo it.

## Settings screen

- **Key entry from the settings screen (amends spec S2a).** The daemon may now write provider
  API keys to the Keychain through token-gated `POST /settings/key`. Why: "install and use"
  needs keys without a terminal, and the write goes through the same reviewed
  `SecretStore.set` (stdin, read-back) the CLI uses. Undo: drop `setKey` from the daemon deps,
  so the route answers 404 and the screen shows the `keychain-set` command again.
- **Settings are a layer under the environment.** `settings.json` fills env names only where
  the environment leaves them unset (architecture §5). Why: no change to the model layer's
  readers, and a developer's env keeps winning. Undo: stop calling `applySettingsUnderEnv` at
  boot.
- **No input-language setting.** Only the reply language and voices are settings (Lior,
  2026-12-09: never lock the input language).

- **Voice model downloads from Settings (new network-facing capability: Hugging Face egress).**
  Agent-chosen heavy lane (a new loopback route plus a subprocess that reaches the network).
  `GET /settings/voice-models` reads the Hugging Face cache (the same files the voice worker
  loads); `POST /settings/voice-models/download {model}` queues one catalogue id. The daemon
  runs `uv run --with huggingface_hub python -c <fixed code> <repo> <patterns>` as an argv
  array with a whitelisted env (no API keys, no HF token), one download at a time, a 1 h cap,
  macOS only. `huggingface_hub` is pinned (2.6.0) and Python runs isolated (`-I`, cwd = tmp).
  "Installed" means every file pattern the worker loads is in the snapshot; a `*.incomplete`
  blob older than 10 min counts as a leftover, not a running download. Only catalogue ids are accepted, so a caller cannot name a repo. Why not the
  worker's `download` op: PR #151 is not merged and waits for Lior's demo; the voice thread
  agreed to drop its downloader and leave this route as the only one. Undo: drop `voiceModels`
  from the daemon deps (routes answer 404). **Unproven live:** Lior should open Settings →
  Voice models, press Download on Whisper and watch the bar fill, then reopen Settings and see
  "Installed".

## Model layer

- **PR #152 (early `session_ack`) merged without a live demo.** Behaviour shared by the daemon
  and overlay, so heavy lane. Lior approved the contract change ("Так, го"). Proof: a
  real-daemon → real-ConnectionManager test (`early-ack.realio.test.ts`). Still
  **unproven live**: Lior should run one long turn (over 30 s, e.g. a slow local model) and
  check that the overlay waits instead of timing out. Undo: revert #152; the overlay goes back to
  the 30 s wait.
- **PR #156 adds the `openai` vendor (new network-facing capability, new Keychain account
  `OPENAI_API_KEY`).** Agent-chosen heavy lane. Why: Lior decided to "support every
  vendor-official option". It is opt-in only: nothing calls OpenAI unless a role names an
  `openai:` model. `store: false` (no server-side retention). The base URL is pinned to
  `api.openai.com`, so an `OPENAI_BASE_URL` env var cannot redirect the key. Gates: separate
  review and `/security-review` on head a7b28db, both reporting 0 blockers (only minors; comment
  and import style fixed after). **Unproven live** (no OpenAI key): Lior
  should run `keychain-set openai`, set `AGENTIC_MODEL_BRAIN=openai:gpt-6-luna` and do one turn.
  The prices in `cost.ts` come from a third-party list and are not yet checked against OpenAI's
  page. Undo: revert #156.
- **Anthropic base URL pinned (follow-up to #156).** `anthropic.ts` now passes
  `baseURL: https://api.anthropic.com/v1`, so an `ANTHROPIC_BASE_URL` env var no longer
  redirects the Keychain key (nothing in the repo used it). Proven by a unit test on the wire URL.
  Undo: drop the `baseURL` option.
- **S2c part 1: ChatGPT plan-usage adapter (heavy lane per spec #139, which Lior accepted).**
  The adapter is library code only and nothing calls it yet. Sign-in, token storage, refresh and
  config wiring come in part 2. Decision: it is built on `@ai-sdk/openai` with a fetch layer that
  rewrites the body (no own Responses client). The plan route needs function tools inside a
  namespace, no `max_output_tokens`/`temperature`, and no `system` items. Docs used:
  developers.openai.com/siwc/token-sharing-open-source (checked 2026-12-09). Proof: tests against
  a fake Responses server. **Unproven live**: this needs a ChatGPT Go/Plus/Pro plan and part 2.
  Undo: delete `adapters/chatgpt.ts`.

## Voice in the app (PR #151)

- **Heavy lane, merged behind a default-off flag.** The voice work touches the microphone, a new
  loopback endpoint and daemon↔overlay behaviour (CLAUDE.md heavy-lane triggers). Under the
  2026-12-09 rules the agent marked `specs/voice-in-app-v1.md` `accepted-by-agent` and merges once
  CI is green and a separate review has 0 blockers. Voice stays OFF unless the daemon runs with
  `AGENTIC_VOICE=1` (else `voice_disabled`, no worker spawned), so nothing changes for anyone
  until Lior's live demo (`dev-runbook.md` → "Voice in the app"). **Unproven on a Mac:** mic
  permission, WKWebView capture/playback, real models, echo. Undo: revert the merge commit.
- **Echo guard (unproven).** While the Engine is audibly speaking, barge-in needs 0.45 s of steady
  speech instead of 0.2 s, so a leak of its own voice into the mic does not cut it off. Costs
  ~0.25 s of extra reaction when the user really interrupts. Lior should check: talk over a reply
  with speakers (not headphones); it must stop for real speech and not stop on its own.
- **Mixed-language cutoff (unproven).** Smart Turn v3 ends code-switched phrases ("Окей, open …")
  too early. When Smart Turn says ≥ 0.9 but the speculative transcript mixes ≥2 Latin and ≥2
  Cyrillic letters, the turn waits 0.8 s of silence instead (same as a 0.5-0.9 answer). A high
  Smart Turn answer now waits for the speculative STT before ending; that STT is needed for the
  user turn anyway, so the brain gets the text no later. Lior should check the mixed phrase in
  the runbook.
  Trade-off: a Ukrainian command with one Latin brand name ("Відкрий Slack") also counts as
  mixed and waits 0.8 s instead of ending at the pause. Tune with real usage.
- **Multilingual STT option (voice quality PR, stacked on #151).** Default STT unchanged.
  (a) A per-language word-list fix for Russian language id was built, then REMOVED on Lior's
  ruling (2026-12-10 00:27 UTC): no per-language workarounds; every language is treated the same,
  and a user a model serves badly picks another model in settings. (b) `parakeet-tdt-0.6b-v3` (NVIDIA's
  multilingual base, FLEURS WER ru 5.5 %, uk 6.8 %) is added as a downloadable STT; the default
  Ukrainian fine-tune (uk 6.2 %) has no Russian in its training data and reports no Russian WER.
  (c) `smoke.py` compares both on the same audio. Why not switch the default tonight: Ukrainian
  matters most and nothing was measured on Lior's voice; the swap is one settings value. Lior
  should run the STT comparison plus one `--wav` Russian recording; if the base is not worse on
  Ukrainian, make it the default.
- **One multilingual voice: ZONOS3-Mini added as an experimental TTS (unproven).** Research
  (2026-12-09): it is the only candidate found that speaks uk/en/ru with Apache-2.0 weights and an
  MLX port (mlx-audio ≥ 0.6.6, so the worker's pin moved from 0.2). Qwen3-TTS, Chatterbox v3,
  VoxCPM2 and MOSS-TTS have no Ukrainian; Higgs v3 is non-commercial; Fish Drama-3's licence caps
  revenue; KugelAudio is 9 B. Its Ukrainian quality and M1 Pro latency are unverified; no uk/ru
  preset voice exists, so it clones a reference clip (`AGENTIC_ZONOS_REF_AUDIO`) from a speaker
  who agreed. Lior should listen to `smoke.py --tts-all zonos3-mini` against the default set.
  Runner-up for Ukrainian only: `Mikhailo/mova-tts` (Apache-2.0, GGUF, no MLX).
- **Worker Python tests now run in `bun test`** (`worker-python.test.ts`), so CI covers the
  worker protocol, language-id parity and the smoke script without a new workflow.
- **Model downloader is not in this PR.** The settings thread builds `GET /voice/models` and
  `POST /voice/models/download` (HF cache, `hf download` argv) independently; this PR adds no
  download endpoint, to avoid two parallel ones.
- **Frozen protocol untouched.** Voice rides a separate `/voice` socket with its own contract
  (`@agentic/voice-wire`); a spoken turn reaches the brain as an ordinary `session_start`.
- **gitleaks false positive.** A daemon test had the RFC 6455 sample `Sec-WebSocket-Key` as a
  literal; gitleaks flagged it and, because CI fetches all branches, every PR went red. The key is
  now built at runtime, the work was squashed onto a fresh branch (PR #151) and PR #150 was
  closed. No `.gitleaksignore` was added (coordinator's call). The old branch
  `claude/project-thread-2wjmna` had to go too; the cloud proxy and the permission mode on
  Lior's Mac both refuse branch deletes, so Lior deleted it (21:43 UTC) and gitleaks is green
  again. Its tip 1dff9e0 stays reachable as refs/pull/150/head. Undo: none needed.
  Lesson: never put key-shaped literals in tests, even public sample values.
- **Worker lifetime.** The Python voice worker stays warm for 10 minutes after the last voice
  session (model load is slow); `AGENTIC_VOICE_IDLE_MS` changes it.
- **Echo fallback.** If WKWebView echo cancellation fails and the Engine interrupts itself, run the
  daemon with `AGENTIC_VOICE_BARGE_IN=0`.

### Voice latency and push-to-mute (PR stacked on #164, heavy lane, agent-chosen)

- **First sentence speaks while the brain still writes.** The LLM provider publishes reply text
  deltas to an in-process `ReplyTap` (bounded: 16 replies, 8000 chars, 30 s), keyed by the
  overlay's `client_session_id`. The overlay sends a new voice-wire message `turn_link` once its
  `session_start` is out, and the voice session speaks each finished sentence as it arrives (same
  3-sentence / 400-char budget as before; the final `speak` is deduped against what was said).
  The frozen protocol is untouched: nothing new on the main socket. Proven by
  `voice-stream.daemon.test.ts` (real daemon, fake streaming model: audio starts before the
  reply ends). Real time-to-first-audio on the Mac is **unproven**: Lior should time it live.
- **Models load at daemon start** when `AGENTIC_VOICE=1` (`AGENTIC_VOICE_PREWARM=0` turns it off),
  so the first voice turn does not pay the model load.
- **Push-to-mute `Control+Alt+M`** (global shortcut) and the tray item share one Rust
  `set_voice_mute`, so the check mark follows. A failed shortcut registration is only logged.
- **Mic-state seam for the UI thread:** `<html data-voice-mic="off|live|muted">` and a
  `voice-mic` Tauri event to the widget. Styling belongs to the UI thread.
- **Known gap (follow-up):** in the packaged `.app` (sidecar, #162) the worker path resolves from
  `import.meta.dir`, so a compiled daemon will not find `voice_worker.py`. Voice is off by default
  and dev runs work; bundling the worker is a follow-up.
