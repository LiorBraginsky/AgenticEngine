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

- **First-run "How should Engine think?" card in Settings (Quick setup).** Light lane, but it
  adds one loopback-only probe: `GET /settings/local-models?endpoint=<name>` asks an endpoint
  from settings (names only, never a URL; loopback only; no key sent; reply schema-parsed and
  capped at 256 KB) which models it has. Choosing writes through the normal PUT /settings and
  POST /settings/key paths: local → every role `openai-compat:<model>@ollama`; Claude → the
  default roles; OpenAI → its first suggested model; `agent` becomes `llm`. Placement agreed
  with the UI thread: onboarding's last step opens Settings and emits `settings://focus`
  `{section:"quick-setup"}` (or `#quick-setup`), so the widget window never holds the token.
  Accepted limit: with the token, a caller can point an endpoint at any loopback port and tell
  open from closed ports by the reply; the token gate makes that acceptable. If the form has
  unsaved edits it does not reload after Quick setup (Save still merges onto the new copy).
  **Unproven live:** Lior should try all three paths with Ollama on and off.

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
