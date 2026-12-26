---
status: accepted
date: 2026-12-16
deciders: [owner]
tags: [adr, architecture, kernel, domains, contracts]
---

# ADR-0024: Layered structure: apps, domains, kernel, contracts

## Status

`accepted` (the owner, 2026-12-18, together with merging the rebuild into main). The generated map is `ARCHITECTURE.md`. Exceptions to the checked rules (doors, domain order,
kernel door) are in `packages/e2e/src/arch/baseline.json`; a domain importing the app has no check yet.

## Decision

1. **The kernel is the only door to the platform.** Files, processes, the Keychain, env and the database
   are reached only through `@agentic/kernel`, itself exempt from the platform rule (R4; tests too); the
   direct uses left are in the baseline. A platform change touches one package. A task's commands
   start only through the kernel: its sandbox door, or in Bypass its process door
   ([[0027-commands-run-in-a-sandbox]]).
2. **Domains have a fixed order; lower may not import higher.** secrets < models < memory < connectors <
   settings < providers < screen < voice < bridge < proactivity < projects < tasks < rituals < evals (R11). A domain is
   imported only through its `index.ts` (R1); a new domain takes a place here.
3. **One route table, one router.** Every route of the daemon listener is in
   `packages/contracts/src/http-routes.ts` with an auth level. The kernel router owns the Host guard,
   Origin, preflight, token, CORS, method and path matching, when fallbacks answer and the WebSocket
   upgrade gates. Handlers keep body reading, size limits and id validation.
4. **Process-boundary contracts live in `packages/contracts` on zod 4.** `ROUTE_IO` gives every HTTP
   route its client-side request kind and reply schemas; `@agentic/protocol` and `@agentic/voice-wire`
   use zod 4. The daemon still validates request bodies with its own schemas.
5. **One daemon client for the overlay.** The overlay sends daemon HTTP requests through
   `packages/daemon-client`, which builds the URL, sets the token header and runs the timeout.
   `apps/overlay/src/memory.ts` builds one URL by hand (the request goes through the client); dev
   scripts under `apps/daemon/scripts` and `packages/e2e/src/live/run.ts` build requests by hand. The
   daemon address lives once in `packages/contracts`, bound to the Rust shell's constant.

## Consequences

Checks: rules 1 and 2 the architecture test, rule 3 the route-table tests, the address of rule 5 the
address test on each side, `ROUTE_IO` the route-io tests (one entry per HTTP route; the real daemon's
success replies on most routes the overlay calls pass its schemas). The single client has none yet.
