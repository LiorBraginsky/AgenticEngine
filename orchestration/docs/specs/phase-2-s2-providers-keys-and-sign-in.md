---
title: "Phase 2 S2: per-provider keys, non-Anthropic adapters, subscription sign-in"
status: draft (awaiting Lior)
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
| S2c | "Sign in with ChatGPT" plan usage: OAuth (PKCE, loopback redirect), tokens in Keychain, Responses API adapter | heavy | auth, tokens, a new loopback listener |
| S2d | Google (Gemini) adapter | light, once S2a/S2b are in | only config + adapter |

The order follows decision D4. S2a always comes first. S2c depends on an external step that is
Lior's alone (below).

## S2a: secrets per provider

- **Interface** (in `models/` so S3 can move it into the core):
  ```ts
  interface SecretStore {
    get(name: SecretName): SecretResult;              // never throws; no value in errors or logs
    set(name: SecretName, value: string): SetResult;  // CLI only; the daemon never writes keys
    has(name: SecretName): boolean;
  }
  type SecretName = "ANTHROPIC_API_KEY" | "OPENAI_API_KEY" | "GOOGLE_API_KEY"
    | `COMPAT_${Uppercase<string>}_API_KEY`          // one per named OpenAI-compatible endpoint
    | "CHATGPT_OAUTH";                                 // S2c: JSON {refresh, access, expiresAt, hostId}
  ```
- **Mac adapter.** Keychain service `agentic-engine`, one account per `SecretName`. Existing
  `ANTHROPIC_API_KEY` items keep working with no migration. The `/usr/bin/security` call keeps
  argument arrays. Values are never passed on the command line when writing: `security
  add-generic-password -w` reads from stdin in the CLI script, as `keychain-set` already does.
- `.env` stays dev-only (`AGENTIC_ENV=dev`), with the same names.
- `resolveAnthropicKey` becomes `resolveSecret(name)`. The memo is kept per name. A failure
  message names the account and the fix (`bun run keychain-set openai`), never the value.
- **Tests:** a fake Keychain getter per name; names that do not cross over; a key never appears
  in any log line (spy on `console.*`); existing Anthropic precedence tests unchanged.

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
  - A base URL is accepted only if it is `https://…` or loopback `http://127.0.0.1|localhost|[::1]`.
    Anything else is rejected with a named error and the default is used.
  - The endpoint name picks the secret `COMPAT_<NAME>_API_KEY`. Loopback endpoints need no key.
- **Capabilities per model.** A small table says whether a model supports tools. A model without
  tools runs the brain without memory actions; the capability switch from S1 already handles
  that. Unknown models default to `tools: true` and degrade on the first tool-call error to
  "no tools" for the session, with a log line.
- **Cost.** Prices are added for the chosen models. Local models record `estUsd: 0`. Unknown
  models record `null`, which is what happens today.
- **Fallback (ADR-0019 §6).** A role whose provider has no key fails like a missing Anthropic key
  does today. Brain: `session_end{error}` with a fix hint. Memory: the selector falls back to
  dumb-tail.
- **Tests:** contract tests run every adapter through the same scripted cases (text, tool round,
  forced final, errors, timeout) against a fake HTTP endpoint for each dialect. A daemon WS test
  covers a non-Anthropic brain with memory tools.

## S2c: Sign in with ChatGPT (plan usage)

Facts checked 2026-12-09 (OpenAI developer docs `developers.openai.com/siwc`, help article
20001542):
- It is an OAuth flow. The scopes include `chatgpt.tokens.use.direct` (spend plan allowance) and
  `offline_access`.
- Access tokens last 1 hour. Refresh tokens last 30 days and renew on use.
- Requests go to the **Responses API** with streaming. Some API features are not available
  ("preview limitations").
- Each environment needs a persistent **host ID**.
- Plan usage is documented for **open-source and locally hosted apps**. Paid or remotely hosted
  products go through an interest form. AgenticEngine today is a public repo running locally,
  which matches the documented case. A paid hosted tier later would need OpenAI's agreement.
- The user controls a per-app weekly cap and can disconnect at any time. Plus plans share a
  5-hour window across apps.

Design:
- **Client registration (Lior, outside code).** Register an OAuth client in the OpenAI Platform
  dashboard. It starts in review mode, then is published. The client ID is public and goes into
  config; there is no client secret in the app (PKCE).
- **Flow.** A CLI script `bun run chatgpt-sign-in` does the following:
  1. Opens the browser to the authorize URL (PKCE S256, `state`).
  2. Receives the code on a one-shot loopback listener `127.0.0.1:<random port>`. The listener
     checks `state`, serves one request, then closes, with a 5-minute deadline.
  3. Exchanges the code and stores `{refresh, access, expiresAt, hostId}` in the Keychain as
     `CHATGPT_OAUTH`.
  4. Refuses to store anything if the granted `scope` lacks `chatgpt.tokens.use.direct`, and says
     so ("signed in but plan usage not granted").

  The daemon never opens a listener for this.
- **Adapter.** `chatgpt` provider on `@ai-sdk/openai` (Responses API) with a custom `fetch` that
  adds the bearer token. It refreshes ahead of expiry, with a single refresh in flight at a time.
  The rotated refresh token is written back to the Keychain. `401` or `invalid_grant` becomes an
  `auth` error with the hint "run chatgpt-sign-in again".
- **Errors** map to our kinds: usage limit reached → `rate_limit` with a "plan limit" detail, and
  no automatic switch to a paid option (OpenAI's rule, and ours).
- **Gate.** Needs `/security-review` plus a second deep review (token storage, refresh race,
  loopback listener). Lior OKs the new listener and the egress.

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
| ChatGPT sign-in | contract tests + OAuth flow against a fake authorize/token server | sign-in + same probe |
| Google key | contract tests, fake endpoint | same probe |

A mode is offered as a default only after its real probe passes and the small tool-use eval
(exact `expected_text` on `memory_forget`) scores at or above the Anthropic baseline.

## Runtime state shared (gate 2)

- **Keychain items.** Written by the CLI scripts and read by the daemon. S2a keeps the existing
  `ANTHROPIC_API_KEY` item byte-compatible. A test covers the old item through the new resolver.
- **Role config.** Read once at daemon start (S1 behaviour), so a config change needs a restart.
  This is documented, not hot-reloaded.
- **MCP Apps thread.** Shares only the brain tool loop. S2 changes which model runs it, not the
  loop.

## Decisions for Lior

- **D4. First non-Anthropic provider — decided 2026-12-09 (Lior): local model via Ollama.**
  Order: S2a → S2b (demo on Ollama, loopback, no key) → S2c → S2d.
- **D5. Accept this spec** (heavy lane), including the S2c flow and its loopback listener.
- **D6. Register the ChatGPT OAuth client** (only when S2c starts). It needs your OpenAI
  Platform account; I cannot do it.

## Risks

- **Tool-call quality on small local models.** Memory tools need exact `expected_text`. Mitigation:
  the eval gate above, and the per-model `tools` capability.
- **Sign in with ChatGPT is a preview.** The API surface can change. Mitigation: it stays behind
  one adapter, and failures surface as `auth` / `unavailable`, never as silent fallbacks.
- **Terms for a paid product.** Plan usage covers open-source/local apps today. A paid or hosted
  version needs OpenAI's agreement. This is recorded here so monetization work sees it.
