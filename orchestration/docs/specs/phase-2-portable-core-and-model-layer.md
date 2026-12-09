---
title: "Phase 2: portable core and model layer"
status: draft (awaiting Lior)
date: 2026-12-09
implements: [adr/0018-portable-engine-core, adr/0019-model-roles-and-provider-layer]
roadmap: "Phase 2"
---

# Phase 2: portable core and model layer

## Brief

- **Problem.** The brain is `claude-sonnet-4-6` hardcoded in `anthropic-api-provider.ts`; the
  memory distiller builds its own Anthropic client; memory tools switch on
  `activeProvider.id === "anthropic-api"` (`packages/daemon/src/index.ts`); the only secret is
  `ANTHROPIC_API_KEY`; `index.ts` mixes core behavior with Mac/Bun wiring; the memory store imports
  `bun:sqlite` directly. Nothing can run on another model or another host.
- **Goal (roadmap DoD).** All existing tests green on the new core; the same app works with an
  Anthropic and a non-Anthropic brain by config only; cost per conversation is logged.
- **Non-goals.** No streaming to the overlay (the wire protocol is frozen; streaming reaches the
  user with voice in Phase 4). No `voice` role implementation (Phase 1/4). No MCP host or MCP Apps
  (Phase 3). No settings screen (Phase 6): keys are set with a CLI script, as today. No hosted or
  mobile host. No change to the memory schema. No change to the mock reducer.
- **Demo that convinces Lior.** On his Mac, from a clean build and cold start: one conversation
  with the brain on Claude, then the same conversation after changing one config value to a
  non-Anthropic model (e.g. an OpenAI or a Chinese model through an OpenAI-compatible endpoint,
  or a local Ollama model). Memory recall and `memory_remember` work in both. A cost line per
  model call appears in the log.

## Slices (one PR each, in order)

| # | Slice | Lane (proposed) | Why that lane |
|---|---|---|---|
| S0 | Merge Dependabot #133 (`@anthropic-ai/sdk` 0.100 → 1.17), already green | light | Dependency bump, CI green. Lior OKs the merge. |
| S1 | `ModelClient` interface + Anthropic adapter; brain and distiller run on it; capability flags replace the provider-id check; per-call cost record | light | No Keychain, protocol, memory schema or overlay change. Outbound envelopes stay byte-identical. |
| S2 | Per-provider keys (`SecretStore` interface, Keychain account per provider) + OpenAI-compatible and Google adapters + role config | **heavy** | Touches Keychain; adds new network egress (a network-facing capability). |
| S3 | `createEngine(config, platform)`: extract the core from `index.ts`; `Platform` and `Storage` interfaces; Bun/Mac host becomes a thin wrapper | **heavy** | Moves the token/Origin/loopback wiring and the storage layer the memory sits on. |
| S4 | Brain default to the current Sonnet; non-Anthropic demo; cost per conversation | light (+ Lior's demo) | Config change + eval + demo. |

S1 is useful on its own and unblocks the rest. S2 and S3 are independent and can run in either
order, but not in parallel (both edit `index.ts` and the provider wiring).

## S1 design: the model client

New folder `packages/daemon/src/models/` (moves into the core package in S3).

```ts
type Role = "brain" | "fast" | "memory";            // "voice" and "embeddings" have their own planes
interface ModelRef { provider: string; model: string }  // e.g. { provider: "anthropic", model: "claude-sonnet-4-6" }

interface ModelCapabilities { tools: boolean; streaming: boolean; promptCaching: boolean; jsonOutput: boolean }

interface ModelClient {
  readonly ref: ModelRef;
  readonly capabilities: ModelCapabilities;
  /** Streams events; never throws (errors arrive as a typed `error` event). */
  stream(req: ModelRequest, signal?: AbortSignal): AsyncIterable<ModelEvent>;
}

type ModelEvent =
  | { type: "text"; delta: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }   // input = raw JSON, schema-parsed by the caller
  | { type: "done"; stopReason: "end" | "tool_use" | "max_tokens"; usage: Usage }
  | { type: "error"; kind: "auth" | "rate_limit" | "unavailable" | "bad_request"; detail: string };
```

- `ModelRequest` carries system prompt, messages (user/assistant/tool-result), tool definitions as
  JSON Schema, `maxTokens`, and an optional cache hint. No vendor type crosses the interface
  (today `memory-action-tools.ts` exports `Anthropic.Tool[]`; that becomes neutral JSON Schema).
- `complete(req)` helper collects a stream into one result, for the distiller and the current
  whole-reply brain.
- A `ModelRouter` maps role → `ModelClient` from config. S1 config is env-only, dev-style:
  `AGENTIC_MODEL_BRAIN=anthropic:claude-sonnet-4-6`, `AGENTIC_MODEL_MEMORY=anthropic:claude-haiku-5-5`.
  Defaults equal today's values, so S1 changes no behavior.
- **Capabilities, not ids.** `index.ts` enables the memory-action slice when the brain client
  reports `tools: true` and a `MemoryActionPort` exists, instead of `id === "anthropic-api"`.
  The `AgentProvider` port (and the frozen mock) stay: the Anthropic provider becomes a generic
  `LlmAgentProvider` built on a `ModelClient`.
- **Cost record.** Every call emits one record: `{ ts, role, provider, model, inputTokens,
  outputTokens, cacheReadTokens, cacheWriteTokens, estUsd, latencyMs, ok }`. No prompt text, no
  user content. S1 writes it to the daemon log at info level and keeps a per-session sum in RAM;
  persistence (for per-day budgets) is a later slice. A price table lives in one file with the
  date it was checked.
- **Tests first.** A fake `ModelClient` drives the existing provider tests; the 1,655-line
  `anthropic-api-provider.test.ts` keeps passing against the Anthropic adapter (envelope order,
  tool loop bounds, error classification, empty-reply fallback). Contract tests run every adapter
  against the same scripted cases.

### Library inside adapters (decision D2, decided)

Use the Vercel AI SDK 7 (`ai` + `@ai-sdk/anthropic`, `@ai-sdk/openai-compatible`,
`@ai-sdk/google`; Apache-2.0) **inside** the adapters only, as ADR-0019 §2 allows. It already
normalizes streaming and tool calls across vendors, so S2 is mostly config. The alternative is our
own two adapters on the official `@anthropic-ai/sdk` and `openai` SDKs (OpenAI-compatible covers
Ollama, LM Studio, DeepSeek, Qwen, Kimi, and Gemini's compatible endpoint): fewer layers and
direct control of prompt caching, but more code to keep.

## S2 sketch (heavy; detailed spec before code)

- **Auth methods per provider** (ADR-0019 §7 as amended 2026-12-09): API key, local (no key), and
  official subscription sign-in where the vendor offers one (first: "Sign in with ChatGPT" plan
  usage; its terms for open-source vs paid apps are checked before we ship it). The adapter, not
  the core, knows how a provider authenticates.
- **Test matrix (Lior: "we test every option"):** every role mapping offered as a choice passes
  the same contract tests and a small tool-use eval, for each auth method: Anthropic key, OpenAI
  key, ChatGPT sign-in, a Chinese model via OpenAI-compatible, local Ollama, Google key.

- `SecretStore` interface (`get(name)`, `set(name, value)`, `has(name)`); Mac adapter = Keychain,
  service `agentic-engine`, one account per provider key (`ANTHROPIC_API_KEY` unchanged, plus
  `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `OPENAI_COMPAT_<NAME>_API_KEY`). `.env` stays dev-only.
- Role config gains a base URL for OpenAI-compatible providers. Only `https://` and loopback
  `http://` base URLs are accepted; config is schema-parsed.
- Distiller and brain fall back per ADR-0019 §6 when a role's provider has no key (memory →
  dumb-tail, as today).
- Needs `/security-review` + a second deep review; Lior OKs the new egress.

## S3 sketch (heavy; detailed spec before code)

- New package `packages/core` (`@agentic/core`): `createEngine(config, platform)` returns an
  engine with `handleConnection(conn)` and `stop()`. No `bun:*` / `node:*` imports (enforced by a
  lint rule).
- `Platform` today: `secrets: SecretStore`, `storage: Storage`, `clock`, `log`. Audio and OS
  signals are added by the phases that need them (no empty stubs now).
- `Storage` wraps the SQLite calls `MemoryStore` makes; the Bun adapter wraps `bun:sqlite`. The
  schema and migrations do not change.
- `packages/daemon` keeps `Bun.serve`, the token gate, Origin gate and Host check, and passes
  each authenticated socket to the core. A test runs the real overlay-facing path
  (connect → session_start → reply → close → distill) against the extracted core.

## Runtime state shared with other work (gate 2)

- **MCP Apps migration (Phase 3, other thread).** Shares the brain tool loop (tool declaration,
  dispatch, result serialization) and the outbound envelope sequence
  (`session_ack` → `tool_call show_text` → `session_end`). S1 changes only how the model is
  called, not which envelopes leave. Phase 3 should start its tool-host work on top of S1.
- **Voice spike (Phase 1).** Outside the product; no shared runtime state with S1–S3.

## Decisions for Lior

- **D1. Lanes — decided 2026-12-09 (Lior):** S1 and S4 light, S2 and S3 heavy, as in the table.
- **D1b. Connection methods — decided 2026-12-09 (Lior):** the user chooses between subscription,
  API key and local; we support every option a vendor officially allows and test all of them.
- **D2. Adapter library — decided 2026-12-09 (Lior):** Vercel AI SDK 7 inside the adapters only.
  Once S1 lands, `@anthropic-ai/sdk` is no longer needed by the daemon and is removed.
- **D3. Brain default model (S4):** current Sonnet (`claude-sonnet-5-5`), or a cheaper default
  with Sonnet as an option. Memory stays on `claude-haiku-5-5`.
- **D4. First non-Anthropic provider for the demo:** OpenAI, Google, a Chinese model via
  OpenAI-compatible, or local Ollama.

## Risks

- Tool-call quality differs by vendor; the memory tools rely on exact `expected_text`. Mitigation:
  a small tool-use eval per role mapping before it is offered as a default (ADR-0019).
- The adapter library leaking vendor types into the core. Mitigation: core types are ours; a lint
  rule forbids importing `ai`/`@ai-sdk/*` outside `models/adapters/`.
- Cost numbers drift with vendor prices. Mitigation: one dated price table; the record keeps raw
  token counts so cost can be recomputed.
