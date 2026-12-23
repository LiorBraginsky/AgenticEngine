---
status: accepted
date: 2026-06-06
last-revised: 2026-12-15
deciders: [owner]
tags: [adr, security, transport, memory, http, auth]
---

# ADR-0013: Memory HTTP surface and caller authentication

## Status

`accepted` (the owner, 2026-06-10). The staged plan (writes gated first, reads later) is complete:
since the security-hardening pass, **reads and writes both require the per-install token**.
Revised 2026-12-08 to describe the current state only.

## Context

The memory transparency hatch ([[0012-conversation-and-memory-model]] 4a) needs a way for the
host to list threads, read them, edit facts and forget. The Engine listens on loopback, but any
local process (or a browser page via cross-site WebSocket hijacking) can reach loopback. The
`Origin` header is forgeable by non-browser clients, so it cannot be the gate for memory.

## Decision

1. Memory routes live on the Engine's HTTP server on `127.0.0.1` (same port as the WebSocket):
   `GET /memory/threads`, `GET /memory/thread/:id`, `POST /memory/edit`, `POST /memory/forget`.
2. Every `/memory/*` request must present the **per-install token** as an HTTP bearer header. The
   token is a random per-install secret held by the host; it is never logged.
3. The WebSocket upgrade requires the same token (as a subprotocol) **and** an allowlisted
   `Origin` (defense in depth against browser pages).
4. CORS reflects only the allowlisted host origin; non-browser clients still need the token.
5. **Rule of three for HTTP routes:** every new Engine HTTP route must cite this ADR and say why it
   is not part of the WebSocket protocol. A third *mutating* route family means stop and design
   the HTTP surface deliberately. The `tasks` surface is that design
   ([[0026-tasks-saved-steps-policy-permissions]]): a person must be able to answer and
   stop a task with no conversation open, so these are token-gated HTTP routes.

## Consequences
- The poisoning chain (a local client plants a fact that is injected forever) needs the token.
- For hosted or mobile modes ([[0018-portable-engine-core]]) the token becomes a real user
  session credential; this ADR covers local mode.

## Alternatives considered
- **Reads open on loopback, writes gated** (the staged interim): accepted only for the
  single-user dev phase; done.
- **Origin allowlist only:** forgeable by any local process; rejected for memory.

## Related
[[0012-conversation-and-memory-model]] · [[0015-intent-based-memory-forget]] · [[../engineering-guardrails]]
