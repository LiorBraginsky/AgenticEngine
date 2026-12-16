---
status: proposed
date: 2026-12-16
deciders: [owner]
tags: [adr, architecture, kernel, domains, contracts]
---

# ADR-0024: Layered structure: apps, domains, kernel, contracts

## Status

`proposed`. The generated map in `ARCHITECTURE.md` shows the structure as built; the open
exceptions are listed in `packages/e2e/src/arch/baseline.json`.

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
5. **One daemon client for the overlay.** The overlay sends daemon HTTP requests through
   `packages/daemon-client`, which builds the URL, sets the token header and runs the timeout.
   Dev scripts under `apps/daemon/scripts` and `apps/overlay/src/memory.ts` still build requests by
   hand. The daemon address lives once in `packages/contracts`, bound to the Rust shell's constant.

## Consequences

Rules 1 and 2 are checked by the architecture test, rule 3 by the route-table tests and the address
part of rule 5 by the address test on each side. The single-client rule has no check yet.
