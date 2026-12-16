---
status: accepted
date: 2026-12-16
deciders: [owner]
tags: [adr, architecture, kernel, domains, contracts]
---

# ADR-0024: Layered structure: apps, domains, kernel, contracts

## Status

`accepted`. The generated map in `ARCHITECTURE.md` shows the structure as built; the architecture
test in `packages/e2e/src/arch/` enforces it.

## Decision

1. **The kernel is the only door to the platform.** Files, processes, the Keychain, env and the
   database are reached through `@agentic/kernel`, the one package exempt from the platform rule
   (R4; test files are exempt too). New code reaches the platform only through it; the direct uses
   left are listed in the shrink-only baseline. A platform change then touches one package.
2. **Domains have a fixed order; lower may not import higher.** secrets < models < memory <
   connectors < settings < providers < voice < bridge < proactivity < projects < rituals < evals
   (R11). A domain is imported only through its `index.ts` (R1); a new domain takes a place here.
3. **One route table, one router.** Every route is in `packages/contracts/src/http-routes.ts` with
   an auth level. The kernel router owns the Host guard, Origin, preflight, token, CORS, method and
   path matching, when fallbacks answer and the WebSocket upgrade gates. Handlers keep body
   reading, size limits and id validation.
4. **Process-boundary contracts live in `packages/contracts` on zod 4.** `ROUTE_IO` gives every
   HTTP route its client-side request kind and reply schemas; `@agentic/protocol` and
   `@agentic/voice-wire` are parsed with zod 4. The daemon still validates request bodies with its
   own schemas.
5. **One daemon client.** `packages/daemon-client` is the only place that builds a daemon HTTP
   request URL, sets the token header and runs the request timeout. The daemon address lives once
   in `packages/contracts` and is bound to the Rust shell's constant by a test on each side.

## Consequences

Each rule above is checked by the architecture test or a contract test, so breaking one is a red
check. Reversing any of them means moving code across packages, which is why they are recorded here.
