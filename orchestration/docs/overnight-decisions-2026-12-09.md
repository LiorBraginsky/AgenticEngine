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

## Overlay UI/UX

- **PR #149 (presence, characters, conversation view, onboarding) merged without a live demo.**
  Light lane, overlay only. Proof: unit/DOM tests for the presence state machine, renderer,
  onboarding and conversation view; screenshots from the dev gallery (`ui-gallery.html`).
  **Unproven live:** first-run onboarding centred on screen, "Still working · m:ss" on a long
  turn, ⌘. cycling the look. Undo: revert #149.
- **PR #154 (presence follows Engine settings) merged as heavy lane without spec, pre-mortem or
  demo** (overlay paints what `/settings` replies). Agent chose the lane while Lior was away.
  Rules: a local pick wins until the Engine confirms it; writes serialized, latest wins; the
  first pull pushes a pre-existing local choice if the Engine still has the default; unknown
  Engine values are ignored. Proof: `PresenceSync` tests through the real `settings/api.ts`.
  **Unproven live:** change the look in Settings and via ⌘., restart, the look is kept.
- **PR #157 (MCP App card names its connector; onboarding follows ⌘.).** Light lane. The
  "via <connector>" chip is provenance for third-party content (ADR-0021). **Unproven live:**
  open any MCP App and check the header.
