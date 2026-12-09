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
- **Follow-up, not done:** `anthropic.ts` likewise lets `ANTHROPIC_BASE_URL` from the
  environment redirect its key. It should be pinned the same way in a small PR.

## Voice in the app (PR #151)

- **Heavy lane, not merged overnight.** The voice work touches the microphone, a new loopback
  endpoint and daemon↔overlay behaviour (CLAUDE.md heavy-lane triggers). It stays a draft until
  Lior accepts `orchestration/docs/specs/voice-in-app-v1.md` and runs the demo in
  `dev-runbook.md` → "Voice in the app". Nothing about it has run on a Mac yet.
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
