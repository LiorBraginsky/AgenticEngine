---
title: Config-surface inventory
status: living-document
last-major-update: 2026-12-08
---

# Config-surface inventory

Every knob that exists in the code today, as input for the single typed config and the settings
screen ([[architecture]] §5, [[roadmap]] Phase 6). Found by scanning `process.env`, exported
constants, tray/hotkey registration and the DB schema; magic numbers buried in function bodies
may be missing. Update this file when you add a knob.

## 1. What exists today

### 1.1 Runtime / process

| Knob | Where | Now |
|---|---|---|
| `AGENTIC_DATA_DIR` | env | data root override |
| `AGENTIC_ENV` | env | environment selector |
| `DAEMON_HOST` | `packages/daemon/src/index.ts:28` | `127.0.0.1` — **security invariant** ([[adr/0018-portable-engine-core]]), not a preference |
| `DAEMON_PORT` | `packages/daemon/src/index.ts:29` | `7777`, hardcoded; the overlay hardcodes it again (`apps/overlay/src/memory.ts:22`) |

### 1.2 Auth & secrets

| Knob | Where | Now |
|---|---|---|
| provider API keys | Keychain service `agentic-engine`, one account per key: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `COMPAT_<NAME>_API_KEY`; env of the same name in dev only | written by `keychain-set [anthropic\|openai\|google\|compat:<name>]` (Phase 2 S2a) |
| ChatGPT sign-in | Keychain service `agentic-engine`, account `CHATGPT_OAUTH` (header `v1.<gen>.<bank>.<n>`) plus chunk accounts `CHATGPT_OAUTH_<a|b><i>` (base64url JSON: issued client id, account `sub`, scopes, access/refresh tokens; never read through the API-key resolver) and `CHATGPT_HOST_ID` (stable per Mac); lock `~/.agentic-engine/locks/<service>.chatgpt-oauth.lock` | written by `chatgpt-sign-in [--new-account]` and by the daemon's token refresh (Phase 2 S2c) |
| per-install auth token | `packages/daemon/src/memory/token-store.ts:19` (`auth-token`) | token-gated HTTP + WS subprotocol (ADR-0013 / ADR-0014) |
| Keychain | security-hardening pass | where secrets belong |

### 1.3 LLM

| Knob | Where | Now |
|---|---|---|
| `LLM_PROVIDER` | env | `mock` or `llm` (real brain on the brain role's model; `anthropic-api` is an alias, Phase 2 S2b) |
| `AGENTIC_MODEL_BRAIN` | env, `packages/daemon/src/models/config.ts` | `vendor:model[@endpoint]`, default `anthropic:claude-sonnet-4-6`; vendors `anthropic`, `openai` (Responses API, key `OPENAI_API_KEY`, e.g. `openai:gpt-6-luna`, `store: false`), `google` (Gemini, key `GOOGLE_API_KEY`, e.g. `google:gemini-3.8-flash`, Phase 2 S2d), `openai-compat` (needs `@endpoint`, e.g. `openai-compat:qwen3:8b@ollama`), `chatgpt` (the user's ChatGPT plan through `chatgpt-sign-in`, e.g. `chatgpt:gpt-6.2-sol`; cost lines say `billing: "plan"`, `estUsd: null`). An invalid value turns the role off with a named error; it never falls back to the default vendor |
| `AGENTIC_MODEL_MEMORY` | env, `packages/daemon/src/models/config.ts` | same format, for the smart distiller; default `anthropic:claude-haiku-5-5` |
| `AGENTIC_PROVIDER_<ENDPOINT>_BASE_URL` | env, `packages/daemon/src/models/config.ts` | base URL of a named OpenAI-compatible endpoint: `https://…`, or `http://` on `127.0.0.1` / `[::1]` only (no key needed there, cost 0). Other endpoints read Keychain `COMPAT_<ENDPOINT>_API_KEY` (Phase 2 S2b) |
| `AGENTIC_PROVIDER_<ENDPOINT>_PROFILE` | env, `packages/daemon/src/models/config.ts` | server quirks: `ollama` (forced final without tools, thinking off) or `generic`; default is the endpoint's name if it is a profile, else `generic` (Phase 2 S2b) |
| `AGENTIC_MODEL_TOOLS` | env, `packages/daemon/src/models/config.ts` | `1` declares tools to any openai-compat model; `0` keeps them off. Unset: a loopback Ollama model gets tools when Ollama reports the `tools` capability (`models/tool-support.ts`), other servers get none (Phase 2 S2b, amended 2026-12-11) |
| model request timeout | `packages/daemon/src/models/adapters/ai-sdk-client.ts` (`DEFAULT_REQUEST_TIMEOUT_MS`) | `120000` ms per call, retries included |
| `max_tokens` | `packages/daemon/src/providers/llm-agent-provider.ts` | `1024` with tools / `512` without, hardcoded |
| model prices | `packages/daemon/src/models/cost.ts` (`PRICE_TABLE`) | per-call `[model-cost]` log line: role, model, tokens, est. USD; no content |

### 1.4 Memory / distiller

| Knob | Where | Now |
|---|---|---|
| `MEMORY_PROVIDER` | env | provider selection |
| distiller model | `AGENTIC_MODEL_MEMORY` (see 1.3) | `claude-haiku-5-5` default; any vendor since S2b (the AI SDK adapts Anthropic `thinking` per model) |
| `SMART_MAX_TOKENS` | `smart-distiller-provider.ts` | `4096` |
| `SMART_DIGEST_MAX_MSGS_PER_THREAD` | `smart-distiller-provider.ts` | `50` |
| `RETRIEVE_SLICE_N` | `smart-distiller-provider.ts`, `dumb-tail-provider.ts:9` | `20` (injected slice size) |
| `FORGOTTEN_NUDGE_MAX` | `smart-distiller-provider.ts` | `10` |
| `TAIL_LIMIT` | `thread-lifecycle.ts:12` | `50` |
| `WHEN_IDLE_TIMEOUT_MS_DEFAULT` | `thread-lifecycle.ts:19` | `5000` (dismiss-idle → distill) |
| `CANDIDATE_TOP_K` | `store.ts:15` | `10` (hybrid candidate fetch) |
| `ALL_FACTS_CAP` | `store.ts:25` | `50` |
| `APPEND_LIST_CAP` | `store.ts:26` | `8` |
| `HATCH_VIEW_FACT_CAP` | `hatch.ts:27` | `1000` |

### 1.5 Memory action tools (ADR-0016)

| Knob | Where | Now |
|---|---|---|
| `MEMORY_ACTIONS_MAX_PER_TURN` | `memory-action-port.ts:9` | `3` (the 5d cap) |
| `MEMORY_SEARCH_MAX_PER_TURN` | `…:13` | `3` |
| `SEARCH_RESULT_CAP` | `…:14` | `8` |

### 1.6 Embeddings (ADR-0017)

| Knob | Where | Now |
|---|---|---|
| `EMBEDDING_PROVIDER` | env | provider selection |
| `AGENTIC_EMBED_AUTODOWNLOAD` | env | model auto-download gate |
| model id | `local-wasm-embedding-provider.ts:13` | `Xenova/multilingual-e5-small` |
| dims | `…:15` | `384` (**coupled to the model** — not independently settable) |
| batch / debounce | `embedding-drain.ts:12-13` | `32` / `50 ms` |
| egress posture | ADR-0017 | a **policy**, not a preference |

### 1.7 Overlay / UX

| Knob | Where | Now |
|---|---|---|
| main hotkey | `apps/overlay/src-tauri/src/lib.rs:81` | `CommandOrControl+Shift+Space`, **hardcoded in Rust**; no rebinding yet |
| widget width | `apps/overlay/src/main.ts:96` | `360` logical |
| widget y / right margin | `…:97-98` | `24` / `12` |
| liveness poll | `memory-liveness.ts:78` | `3000 ms` |
| daemon base URL | `memory.ts:22` | hardcoded, duplicates 1.1 |

### 1.8 Tray

Built: status glyph + tooltip, **Open Memory…**, **Quit** (`lib.rs:100-141`).
Not built yet: mic mute ([[adr/0020-realtime-voice-conversation]]).

### 1.9 Dev-only

`MEMORY_DEBUG=1` (`debug-log.ts:68`) — trace logging.

## 2. Classification for the settings design

**User-facing (settings screen):** language, voice tier and voice, presence (character / orb /
voice-only), rituals (times, frequency, events), permission ladder (remember / prepare / speak first), quiet hours, models per role,
connected MCP servers, API keys (entered here, stored in the Keychain), hotkey, tray mute.

**Advanced (hidden by default):** memory caps and timers (1.4, 1.5), embedding batch/debounce,
liveness poll, port, `MEMORY_DEBUG`.

**Never a setting:** secret values in files (Keychain only), the `127.0.0.1` binding, the egress
rule of [[adr/0017-embedding-provider-plane-and-egress-posture]], embedding `dims` (derived from the
model), the per-install token, the hard blocks of [[adr/0022-proactivity-permission-ladder]].

### 1.10 Settings file (settings screen)

`<dataDir>/settings.json` (`packages/daemon/src/settings/`), edited by the overlay's Settings
window (tray → **Settings…**) over token-gated `GET/PUT /settings`. At daemon boot it fills
`LLM_PROVIDER`, `AGENTIC_MODEL_*` and `AGENTIC_PROVIDER_<EP>_BASE_URL/_PROFILE` only where the
environment leaves them unset (env wins). Model, endpoint and agent changes need a restart;
voice, presence and proactivity are live (`SettingsStore.subscribe`). Fields: `agent`,
`models.{brain,fast,memory}`, `endpoints`, `voice.{stt,tts.{uk,en,ru},replyLanguage}` (no input
language, by design), `presence.{mode,character}`, `proactivity.{remember,prepare,speakFirst,quietHours}`.
Keys are never in it: the screen shows Keychain status and the `keychain-set` command.

## 3. Known debts

- Settings cover models, endpoints, voice, presence and proactivity; the other knobs above are
  still env vars or constants.
- Port and base URL are declared twice (1.1 and 1.7).
- Brain model and `max_tokens` are hardcoded (1.3).
- Hotkey is hardcoded in Rust (1.7).
