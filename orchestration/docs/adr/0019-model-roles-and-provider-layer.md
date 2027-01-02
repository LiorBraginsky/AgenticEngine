---
status: accepted
date: 2026-12-08
deciders: [owner]
supersedes: [0010, 0011]
tags: [adr, llm, providers, cost, auth]
---

# ADR-0019: Model roles and a provider-agnostic model layer

## Status

`accepted` (the owner, 2026-12-07: "plug in any model: local, OpenAI, Anthropic, Chinese"; Haiku 4.5 →
5.5 approved). Replaces ADR-0010 (single `AgentProvider.advance()` port) and ADR-0011 (Anthropic
API key as the only auth). How the hosted tier is billed is still open (see §5).

## Context

Today the brain is `claude-sonnet-4-6` hardcoded in `anthropic-api-provider.ts`, the port returns
a whole reply at once (no streaming), memory tools are enabled only when the provider id is
`"anthropic-api"`, and the only secret the Engine knows is `ANTHROPIC_API_KEY`. A voice companion
needs streaming, several models with different cost/latency profiles, and freedom to switch
vendors as prices and quality move every few months.

## Decision

1. **Roles, not a single model.** The Engine asks for a role; config maps each role to a
   provider + model:

   | Role | Job | Default direction |
   |---|---|---|
   | `voice` | realtime listening/speaking, turn-taking | see [[0020-realtime-voice-conversation]] |
   | `brain` | reasoning, tool use, drafting | strong model (Claude Sonnet class) |
   | `fast` | routing, short replies, classification | cheap model (Haiku class or similar) |
   | `memory` | fact distillation, period records, commitment extraction | the `brain` model unless the person chose another; no built-in default |
   | `embeddings` | retrieval vectors | local WASM `bekko-embedding-v1-a8m` ([[0017-embedding-provider-plane-and-egress-posture]]) |

2. **One model-client interface** with streaming text, tool calls, and structured output.
   Adapters: Anthropic, OpenAI, Google, and **OpenAI-compatible** (covers local servers such as
   Ollama/LM Studio and most Chinese providers). Using an established multi-provider SDK inside
   the adapters is allowed; it must not leak into the core's types.
3. **Capabilities, not vendor checks.** Features ask "does this role support tools / streaming /
   prompt caching?" No code may branch on a provider id (removes `id === "anthropic-api"`).
4. **Keys per provider** in the host's secure store (Keychain on Mac), entered through the
   settings screen. Never in files, logs, config, or the repo. `.env` stays dev-only. A key is used only with the address it was saved for. The person can delete a service's key in Settings; Engine then confirms that it is gone.
5. **Who pays for inference** (open, the owner to decide): bring-your-own-key for the beta is the
   working assumption; a hosted proxy with Free and Pro tiers comes later. Whatever is chosen, the
   core does not care: a hosted proxy is just another provider endpoint.
6. **Cost guardrails are part of the design:**
   - The free plan has a small, hard-capped cloud cost per user: cheap or local models, prompt
     caching, and either local voice or a capped cloud-voice allowance (decided after the voice
     spike, [[0020-realtime-voice-conversation]]).
   - Every model call opens a row in a local ledger before it starts and closes it after:
     activity, task, provider, model, tokens, provider searches and estimated cost. An interrupted
     call or missing usage is stored as unknown, never as zero.
   - The app has no spending limits. Spending is shown per task, in a task's result and in
     Settings, as "about" or "unknown".
7. **Three ways to connect, the user chooses** (amended 2026-12-09, the owner: "the choice stays with
   the user; we test every option"):
   - **API key** of any provider, kept in the host's secure store.
   - **Local model** (Ollama, LM Studio, other OpenAI-compatible local servers), no key.
   - **Subscription sign-in**, only through a flow the vendor officially offers to third-party
     apps (for example OpenAI's "Sign in with ChatGPT" plan usage, launched 2026-09-29). The
     OAuth tokens live in the secure store like keys.
   We never reuse a consumer app's own session or OAuth token outside a vendor-approved flow:
   Anthropic forbids Claude Pro/Max credentials in third-party apps (Feb 2026), and doing it
   anyway would put the user's account at risk. When a vendor opens an official flow, it is
   added as one more auth method of that provider's adapter.
8. **Thinking strength belongs to the task, not to the model** (amended 2027-01-02, the owner): Quick,
   Balanced or Careful, for background tasks only. A request names one of the three and the adapter
   turns it into the nearest lower step the model offers, never below what the model does without a
   level. Quick is the same request as no level at all. Conversation and memory name none. There is
   no "max". A service that refuses the step is asked once more without it, and a model with no
   steps says so.

## Consequences

### Positive
- Switching or mixing vendors is a config change.
- Streaming makes spoken replies start fast.
- Cost is visible per role, which the pricing decision needs.

### Negative
- A rewrite of `apps/daemon/domains/providers` and the secrets module.
- Tool-calling quality differs across vendors; each role mapping needs a small eval before it is
  offered as a default.

## Alternatives considered
- **Keep Anthropic-only.** Simplest, but makes cost and voice options hostage to one vendor.
- **Route everything through one aggregator service.** Fast to start, but adds a third party to
  every request and to the privacy story. Allowed as one optional provider, not the base.

## Related
[[../architecture]] · [[0018-portable-engine-core]] · [[0020-realtime-voice-conversation]]
