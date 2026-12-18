---
status: accepted
date: 2026-12-08
deciders: [owner]
supersedes: [0001, 0003, 0004]
tags: [adr, architecture, runtime, portability]
---

# ADR-0018: Portable Engine core with thin platform hosts

## Status

`accepted` (the owner, 2026-12-07/08: "the Engine is a portable heart: Mac now, mobile and home
assistants later"). Replaces ADR-0001 (session pattern), ADR-0003 (local daemon on
localhost:7777 as *the* architecture) and ADR-0004 (TS + Bun + npm plugins).

## Context

The Engine was designed as one Bun daemon on a Mac, talking WebSocket to a Tauri overlay. The
product is now a voice companion that should live on the Mac first and later on phones, home
devices, or as a hosted service. Today the daemon's `index.ts` wires everything by hand, memory
imports `bun:sqlite` directly, and secrets read only the macOS Keychain. None of that can move.

## Decision

1. **One Engine core in TypeScript**, created by `createEngine(config, platform)`. All behavior
   lives here: brain loop, memory, scheduler, policy, tool host, model router.
2. **Platform hosts are thin.** A host provides a `Platform` object with exactly the
   device-specific capabilities: audio in/out, secure secret storage, persistent storage,
   OS signals (call in progress, Focus/DND, screen sharing, idle, headphones), notifications,
   autostart. The core never imports a platform API directly.
3. **Runtime-neutral core.** Web-standard APIs, ESM, no `bun:*` or `node:*` imports outside
   adapters. Bun stays the runtime for the Mac host and for tests. SQLite access goes through a
   storage interface (the Bun adapter wraps `bun:sqlite`).
4. **Deployment modes, same core:**
   - **Local (now):** the Engine runs on the Mac as a sidecar bundled inside the `.app`,
     listening on loopback only, with the per-install token on every connection (shipped).
   - **Embedded (later):** the core runs inside a mobile app process.
   - **Hosted (later):** the core runs on a server per user; hosts connect over `wss://`.
   Which mode becomes the default for non-Mac users is an open question ([[../open-questions]]).
5. **Conversation unit.** A **session** is one live conversation (voice or text) attached to a
   memory **thread**. Sessions can be started by the user, by the scheduler, or by an external
   event; the source is recorded. A session survives a dropped connection and resumes
   (needed for mobile networks); it ends on an explicit close, a goodbye, or an idle timeout.
6. **Backend tools speak MCP.** The Engine is an MCP client. Built-in capabilities are in-process
   MCP servers; third-party services are external MCP servers (see [[0021-widgets-are-mcp-apps]]).

## Consequences

### Positive
- Mobile, home and hosted versions reuse the core instead of a rewrite.
- Tests can run the full core against fake platforms.
- The Mac app can finally ship the Engine inside the bundle ("install and use").

### Negative
- An extraction refactor of `packages/daemon/src/index.ts` and the storage/secrets layers before
  new features land.
- A storage interface over SQLite adds a layer the memory code does not need on the Mac today.

### Kept from the replaced ADRs
- Loopback-only binding, Origin check and per-install token for local mode
  ([[0013-daemon-memory-write-http-surface-caller-auth]] and the shipped hardening).
- Persistent connection per host with client-minted thread ids ([[0014-connection-model-persistent-ws-dismiss-thread-adoption]]).
- The scheduler/external triggers start sessions through the same path as the user.

## Alternatives considered

- **Keep the Mac daemon only, port later.** Cheaper now, but every new feature would deepen the
  Mac coupling (`index.ts`, Keychain, `bun:sqlite`), making the later port a rewrite.
- **Hosted-first.** Easiest for mobile, but memory would leave the device by default and the free
  tier would carry server costs. Kept as a later mode, not the base.
- **Native per platform (Swift/Kotlin).** Best device integration, but triples the code. The core
  stays TS; device-specific pieces can still be native inside a host.

## Related
[[../architecture]] · [[0019-model-roles-and-provider-layer]] · [[0020-realtime-voice-conversation]]
