---
title: "Phase 2 S2: per-provider keys, non-Anthropic adapters, subscription sign-in"
status: draft v2 (pre-mortem addressed; awaiting Lior)
date: 2026-12-09
lane: heavy
parent: specs/phase-2-portable-core-and-model-layer.md
implements: [adr/0019-model-roles-and-provider-layer]
---

# Phase 2 S2: providers, keys and sign-in

## Brief

- **Problem.** After S1 (#137, #138), every role runs on a `ModelClient`, but only one provider
  exists (Anthropic). `config.ts` rejects any other provider. The only secret is the Keychain
  account `ANTHROPIC_API_KEY`. A user cannot pick a local model, another vendor's key, or a
  subscription.
- **Goal.** The user picks, per role, between three ways to connect (ADR-0019 §7): **API key**,
  **local model**, **official subscription sign-in**. Each one is a config change plus a CLI step.
  Each is covered by the same contract tests and a small tool-use eval.
- **Non-goals.** No settings screen: keys and sign-in run from CLI scripts, and a UI comes in
  Phase 6. No routing or fallback chains between providers in one turn. No `voice` or `embeddings`
  role. No change to the wire protocol, the mock reducer or the memory schema. No unofficial token
  reuse, ever (ADR-0019 §7): no Claude Pro/Max credentials, no scraped web sessions.
- **Demo that convinces Lior.** On his Mac, from a clean build and cold start:
  1. One conversation with the brain on Claude (API key).
  2. The same conversation after `AGENTIC_MODEL_BRAIN` is pointed at a local Ollama model
     (decision D4).
  3. Then his ChatGPT plan through sign-in, if S2c is ready.

  Memory recall and `memory_remember` work in every mode. A `[model-cost]` line appears for each
  call (`estUsd: null` where no price is known, `0` for local).

## Sub-slices (one PR each)

| # | Slice | Lane | Gate that makes it heavy |
|---|---|---|---|
| S2a | `SecretStore` + one Keychain account per provider; generalized key resolver; `keychain-set <provider>` | heavy | Keychain |
| S2b | OpenAI-compatible adapter (OpenAI, DeepSeek, Qwen, Kimi, Ollama, LM Studio) + role config with `baseUrl` | heavy | new network egress |
| S2c | "Sign in with ChatGPT" plan usage: OpenAI's open-source OAuth flow (dynamic registration), tokens in Keychain, plan-usage Responses adapter | heavy | auth, tokens, a new loopback listener |
| S2d | Google (Gemini) adapter | light, once S2a/S2b are in | only config + adapter |

Order (D4): S2a → S2b → S2c → S2d. S2c starts only after its spikes (below) and Lior's answers
to Q-a and Q-b.

## Terms (one meaning each)

- **vendor**: the `provider` part of a model ref (`anthropic`, `openai-compat`, `chatgpt`,
  `google`). **AgentProvider** stays the `LLM_PROVIDER` id (`mock`, `anthropic-api`). S2 renames
  the `anthropic-api` AgentProvider to `llm` with `anthropic-api` kept as an alias, so the demo
  does not need `LLM_PROVIDER=anthropic-api` while the brain runs on Ollama.
- **model ref**: `vendor:model[@endpoint]`. Parsing: split at the **first** `:` and the **last**
  `@`; the endpoint name matches `[a-z0-9-]+`. Model ids may contain `:` (`qwen3:8b`); a model id
  containing `@` must be written with an explicit endpoint.
- **loopback**: the IP literals `127.0.0.1` and `[::1]` only, everywhere (base URLs and the OAuth
  redirect). `localhost` is rejected, as OpenAI also requires for the redirect.
- **session** (for limits or flags): one WS connection.
- **plan usage cost**: `estUsd: null` plus `billing: "plan"` in the cost record; `0` is only for
  local models.

## S2a: secrets per provider

- **Interface** (in `models/` so S3 can move it into the core):
  ```ts
  interface SecretStore {
    get(name: SecretName): SecretResult;              // never throws; no value in errors or logs
    set(name: SecretName, value: string): SetResult;  // writers: CLI scripts; the daemon for CHATGPT_OAUTH refresh (S2c) and POST /settings/key (amendment below)
    has(name: SecretName): boolean;
  }
  type SecretName = "ANTHROPIC_API_KEY" | "OPENAI_API_KEY" | "GOOGLE_API_KEY"
    | `COMPAT_${Uppercase<string>}_API_KEY`          // one per named OpenAI-compatible endpoint
    | "CHATGPT_OAUTH"                                  // S2c: JSON, see S2c
    | "CHATGPT_HOST_ID";                               // S2c: stable per host, survives sign-out
  ```
- **Mac adapter.** Keychain service `agentic-engine`, one account per `SecretName`. Existing
  `ANTHROPIC_API_KEY` items keep working with no migration. The `/usr/bin/security` call keeps
  argument arrays. Values are never passed on the command line when writing: `security
  add-generic-password -w` reads from stdin in the CLI script, as `keychain-set` already does.
- `.env` stays dev-only (`AGENTIC_ENV=dev`), with the same names.
- `resolveAnthropicKey` becomes `resolveSecret(name)`. The success memo is kept per name for API
  keys only; `CHATGPT_OAUTH` is never memoized (it rotates), and `set()` clears that name's memo.
  A failure message names the account and the fix (`bun run keychain-set openai`), never the value.
- **Memory selector** (`memory/memory-provider-selector.ts:60`) stops checking
  `ANTHROPIC_API_KEY`. It asks whether the **memory role's vendor** can run: a resolvable secret
  for that vendor, or a loopback endpoint that needs none. Otherwise dumb-tail, as today.
- **Tests:** a fake Keychain getter per name; names that do not cross over; a key never appears
  in any log line (spy on `console.*`); existing Anthropic precedence tests unchanged.

### Amendment 2026-12-09: key entry from the settings screen

Decided overnight under Lior's standing instruction to decide alone and log it
([[../overnight-decisions-2026-12-09]]). The daemon is a second writer of API keys:
`POST /settings/key {provider, value}` calls `SecretStore.set` (value through `security -i`
stdin, never argv; confirmed by read-back). Gates: Host guard, Origin allowlist, per-install
Bearer token, 64 KB body cap. macOS only (no writer elsewhere, so the route answers 404 and the
screen falls back to the `keychain-set` command). The value is never logged, echoed or put in
an error; tests spy on every `console` method. The CLI scripts stay as they are.

## S2b: OpenAI-compatible adapter + role config

- **Library.** `@ai-sdk/openai-compatible` inside `models/adapters/` only (D2; the ESLint rule
  already enforces it). It serves Ollama (`http://127.0.0.1:11434/v1`), LM Studio, DeepSeek,
  Qwen (DashScope), Kimi and OpenAI itself. Tool calls go through Chat Completions function
  calling.
- **Role config.** It stays env-only in S2, parsed with zod:
  ```
  AGENTIC_MODEL_BRAIN=openai-compat:qwen3:8b@ollama
  AGENTIC_PROVIDER_OLLAMA_BASE_URL=http://127.0.0.1:11434/v1
  ```
  Format `provider:model[@endpointName]`.
  - A base URL is accepted only if it is `https://…` or loopback `http://127.0.0.1|[::1]`
    (`localhost` is rejected, per Terms; Lior decided 2026-12-09).
    Anything else is rejected with a named error and the role is off (brain: `session_end{error}`;
    memory: dumb-tail). It never falls back to another vendor, so a broken local setup cannot send
    prompts to the cloud (Lior decided 2026-12-09).
  - The endpoint name picks the secret `COMPAT_<NAME>_API_KEY`. Loopback endpoints need no key.
- **Capabilities per model are static.** A table says whether a model supports tools; it is read
  once when the client is built, like today's `supportsMemoryActions` (`llm-agent-provider.ts`)
  and `memoryActionsActive` (`index.ts:128`). There is **no runtime degradation**: switching tools
  off mid-run would leave ordinal prefixes in the prompt that the model can no longer act on.
  Unknown models default to `tools: false`; `AGENTIC_MODEL_TOOLS=1` opts in. A model enters the
  table with `tools: true` only after the probe and eval below pass.
  - **Amendment 2026-12-11 (`accepted-by-agent`, Lior away; decision log
    `overnight-decisions-2026-12-11-local-tools.md`).** A model on a loopback endpoint with the
    `ollama` profile also gets `tools: true` when Ollama itself reports the `tools` capability
    for it (`POST /api/show`). Why: the built app cannot set `AGENTIC_MODEL_TOOLS`, so every
    local brain ran with no memory, connector or Engine tools; and a hand-kept model table
    goes against "no per-model arrays, the user picks the model" (Lior, 2026-12-10). The eval
    (2026-12-10: gemma4:e4b and qwen3:8b 15/15) showed small local models handle the memory
    tools. Still static per client: the answer is read when the client is built, and a new
    answer builds a new client; a running turn keeps the client it started with.
    `AGENTIC_MODEL_TOOLS=0` keeps tools off. Other servers (LM Studio, remote endpoints) are
    unchanged: unknown models default to `tools: false`.
- **Cost.** Prices are added for the chosen models. Local models record `estUsd: 0`. Unknown
  models record `null`, which is what happens today.
- **Fallback (ADR-0019 §6).** A role whose provider has no key fails like a missing Anthropic key
  does today. Brain: `session_end{error}` with a fix hint. Memory: the selector falls back to
  dumb-tail.
- **Tests:** contract tests run every adapter through the same scripted cases (text, tool round,
  forced final, errors, timeout) against a fake HTTP endpoint for each dialect. A daemon WS test
  covers a non-Anthropic brain with memory tools.
- **Spike before code (Lior's Mac, free):** `memory-action-tool-probe` against Ollama `qwen3:8b`,
  both scenarios. The forced final (tool history + `tool_choice: none`) is proven only on
  Anthropic so far, and Ollama may ignore `tool_choice`. If it does, the adapter drops `tools` on
  the forced round for that vendor and a test pins it.

## S2c: Sign in with ChatGPT (plan usage)

Contract, from OpenAI's open-source docs, checked 2026-12-09 by the pre-mortem
([sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in),
[inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference),
[preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)):

- **Dynamic registration, no dashboard client.**
  - The first authorize uses `client_id=dynamic_agent_client` with `agent_name_hint` and
    `ext_agent_host_id`.
  - The callback returns a **per-account issued `client_id`** (`oaiapp_…`). It is stored and used
    for the token exchange and for reauth.
- **Required parameters.**
  - `resource=https://api.openai.com/v1`, on both authorize and exchange.
  - PKCE S256 and `state`.
  - An OIDC `nonce`, and ID-token validation against JWKS: issuer, audience = issued client_id,
    exp, nonce.
  - Redirect exactly `http://127.0.0.1:<port>/auth/callback`. Only the port may vary.
- **Scopes.**
  - `openid profile email offline_access` plus `chatgpt.tokens.use.direct`.
  - Without that last scope, nothing is stored ("signed in, plan usage not granted").
- **Tokens.** Access tokens last 1 hour. Refresh tokens last 30 days and are **replaced on every
  refresh**.
- **Requests.**
  - Responses API with `stream: true` and `store: false`.
  - `max_output_tokens`, `temperature` and `system` messages are rejected. Use `instructions`
    instead.
  - Function tools go in a namespace, or through `additional_tools`.
  - A usage limit can arrive as `response.failed` (`subscription_sharing_usage_limit_exceeded`)
    **after** streaming has started.
- **Eligibility.**
  - Plan usage needs ChatGPT Go, Plus, Pro or Business.
  - It is documented for open-source and locally hosted apps. A paid or hosted product needs
    OpenAI's agreement.

Design:
- **Secrets.**
  - `CHATGPT_HOST_ID` is generated once per Mac and survives sign-out.
  - `CHATGPT_OAUTH` holds `{issuedClientId, sub, scopes, idToken, access, accessExpiresAt,
    refresh}`.
- **Sign-in CLI** (`bun run chatgpt-sign-in`).
  - It runs the flow above with a one-shot listener on `127.0.0.1:<random>/auth/callback`, a
    5-minute deadline, one request served, then closed.
  - It validates the ID token and writes `CHATGPT_OAUTH`.
  - The daemon opens no listener.
  - JWKS validation likely needs a JOSE dependency (`jose`, MIT, zero deps), justified in the PR.
- **Adapter.**
  - A `chatgpt` vendor. If spike 1 shows `@ai-sdk/openai` cannot produce the required request
    body, the adapter is written on `fetch` directly, still inside `models/adapters/`.
  - `ModelRequest.maxTokens` becomes advisory: an adapter whose route rejects it omits it, and the
    contract test records that.
  - A `response.failed` mid-stream becomes an `error` event, so the partial text is discarded and
    the user sees the error, not a truncated reply.
- **Refresh: one writer, write before use (B2).**
  - Only the daemon refreshes. CLI probes that need ChatGPT go through the daemon's WS path (as
    the e2e probe already does), never refreshing on their own.
  - A refresh takes an exclusive lock file (`~/Library/Application Support/agentic-engine/
    chatgpt-oauth.lock`). It re-reads `CHATGPT_OAUTH` under the lock, because another process may
    have rotated it.
  - It refreshes, **writes the new record to the Keychain**, and only then uses the new access
    token.
  - If the Keychain write fails, the turn ends with an `auth` error. The old refresh token is
    then already spent, so the user signs in again.
  - Tests cover: refresh ok + write fails; two concurrent refreshes; a stale record re-read under
    the lock.
- **Errors.**
  - `401` or `invalid_grant` → `auth` ("run chatgpt-sign-in again").
  - Usage limit → `rate_limit` "plan limit reached". There is no automatic switch to a paid
    option.
  - A WS test pins how the overlay shows each new kind, so none becomes a dead path.
- **Gate.** `/security-review` plus a second deep review (token storage, refresh lock, loopback
  listener, ID-token validation). Lior OKs the new listener and the egress.

Spikes before S2c code:
1. **Request shape (free, no account).** A fake HTTP server records the body `@ai-sdk/openai`
   sends for our `ModelRequest` with tools and a forced final. It is compared with the preview
   limitations. That decides SDK vs `fetch`.
2. **Daemon Keychain write without a TTY (Lior's Mac, about 10 minutes).** Write and read back a
   compact JSON with `security add-generic-password` from a process with no terminal, as the
   daemon sidecar will run.
3. **OAuth flow** against a fake authorize/token/JWKS server with dynamic registration (the issued
   `client_id` in the callback) and a mid-stream `response.failed`.

## S2d: Google adapter

`@ai-sdk/google`, `GOOGLE_API_KEY`, prices for the chosen Gemini models, and the same contract
tests. Light lane once S2a and S2b have landed, because it adds only config and an adapter on
patterns that are already reviewed.

## Test matrix (Lior: "we test every option")

| Mode | Automated (CI) | Real (Lior's Mac, a probe) |
|---|---|---|
| Anthropic key | contract tests, fake endpoint | `memory-action-tool-probe` |
| OpenAI-compatible key (DeepSeek or Qwen) | contract tests, fake endpoint | same probe, `AGENTIC_MODEL_BRAIN` switched |
| Local Ollama | contract tests, fake endpoint | same probe against `127.0.0.1:11434` |
| ChatGPT sign-in | contract tests + OAuth flow against a fake authorize/token/JWKS server (dynamic registration, mid-stream `response.failed`) | sign-in + same probe through the daemon |
| Google key | contract tests, fake endpoint | same probe |

A mode is offered as a default only after its real probe passes and the small tool-use eval
(exact `expected_text` on `memory_forget`) scores at or above the Anthropic baseline.

## Runtime state shared (gate 2)

- **Keychain items.**
  - API keys are written by the CLI scripts and read by the daemon.
  - `CHATGPT_OAUTH` is written by the sign-in CLI and, on refresh, by the daemon under the lock
    file. It is never memoized.
  - `CHATGPT_HOST_ID` is written once.
  - S2a keeps the existing `ANTHROPIC_API_KEY` item byte-compatible. A test covers the old item
    through the new resolver.
- **Per-process secret memo** (`cloud-secrets.ts`): API keys only, cleared on `set()`.
- **Capabilities** (`supportsMemoryActions`, `memoryActionsActive`): fixed at boot from the static
  table. There is no runtime change.
- **Memory provider choice at boot**: it follows the memory role's vendor, not the Anthropic key.
- **New `session_end{error}` texts** (plan limit, sign in again) travel inside the frozen
  envelope. A WS test runs the real producer → overlay path for them.
- **Role config.** Read once at daemon start (S1 behaviour), so a config change needs a restart.
  This is documented, not hot-reloaded.
- **MCP Apps thread.** Shares only the brain tool loop. S2 changes which model runs it, not the
  loop.

## Decisions for Lior

- **D4. First non-Anthropic provider — decided 2026-12-09 (Lior): local model via Ollama.**
  Order: S2a → S2b (demo on Ollama, loopback, no key) → S2c → S2d.
- **D5. Accept this spec** (heavy lane), including the S2c flow and its loopback listener.
- **Q-a (before S2c).** Lior has no ChatGPT plan today and can get one for testing (2026-12-09);
  ask again when S2c starts.
- **Q-b — decided 2026-12-09 (Lior): open source under Apache-2.0** (`LICENSE`, `NOTICE`).
- (D6 "register a client in the dashboard" is dropped: the open-source flow registers itself
  dynamically per account.)

## Risks

- **Tool-call quality on small local models.** Memory tools need exact `expected_text`. Mitigation:
  the eval gate above, and the per-model `tools` capability.
- **Sign in with ChatGPT is a preview.** The API surface can change. Mitigation: it stays behind
  one adapter, and failures surface as `auth` / `unavailable`, never as silent fallbacks.
- **Terms for a paid product.** Plan usage covers open-source/local apps today. A paid or hosted
  version needs OpenAI's agreement. This is recorded here so monetization work sees it.
