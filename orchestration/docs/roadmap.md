---
title: Roadmap
status: living-document
last-major-update: 2026-12-08
---

# Roadmap

The order in which we build the [[vision]]. Each phase has a goal and a definition of done (DoD).
Phases are sequential unless marked parallel. A phase is decomposed into PR-sized chunks only when
it starts. Shipped history lives in git, not here.

## MVP: what "done" means

> **Lior runs the full daily loop on his Mac every working day for two weeks, in English and in
> Ukrainian, by voice: his own rituals (close → prep → return with a draft card he approves),
> plus anytime errands, and does not want to stop.**

Lior is the first and only tester for the MVP; there is no separate manual (Wizard-of-Oz) test.
After the MVP: a small outside beta (Phase 7).

## Where we start (December 2026)

| Area | State |
|---|---|
| Engine + Mac overlay (text in, text/widget out) | Works. Tauri overlay ↔ Bun daemon over an authenticated local WebSocket; real Claude replies. |
| Memory | Done and kept: threads, stable facts, hybrid local retrieval, agent memory tools, Memory window, forget. See [[memory]]. |
| Security baseline | Done: per-install token on WS and `/memory/*`, Origin allowlist, Keychain key, loopback only. |
| Voice | Nothing. |
| Model layer | Anthropic only; brain model hardcoded; no streaming. |
| Widgets | Two custom primitives (`text`, `color-picker`). |
| Install | Not installable by others: the `.app` does not bundle the Engine. |

---

## Phase 0: Clean foundation

**Goal:** agents and humans work from one true picture, behind real quality gates.
- Rewrite vision, architecture, roadmap, ADRs; delete outdated docs (this rewrite).
- CI on GitHub (tests, strict lint, typecheck, build, audit, secret scan) and branch protection
  (guardrails work, PR #125).
- Dependency upgrades that later phases need: Anthropic SDK 1.x, Zod 4 (touches the protocol),
  Vite major, TypeScript 7 check.

**DoD:** docs merged; CI required on `main`; no known-outdated doc in the tree.

## Phase 1: Voice spike (outside the product, parallel with Phase 2)

**Goal:** choose the voice stack with evidence, on Lior's Mac.
- Try at least two cloud realtime speech-to-speech fronts and one local pipeline (VAD + STT + TTS).
- Measure: time to first audio, barge-in, echo cancellation on laptop speakers, tool-call
  reliability with an `ask_engine` tool, Ukrainian and Russian quality, cost per active hour.
- Prove mic capture + playback + echo cancellation inside the Tauri shell.

**DoD:** a short report with numbers, a chosen default for each voice tier, which tier the free
plan uses, and an updated [[adr/0020-realtime-voice-conversation]] naming the vendors. Lior picks.

## Phase 2: Portable core and model layer

**Goal:** the Engine becomes `createEngine(config, platform)` with role-based, streaming models.
- Extract the core from `packages/daemon/src/index.ts`; `Platform` interface for the Mac host.
- Storage and secrets behind interfaces ([[adr/0018-portable-engine-core]]).
- Model roles (`voice`, `brain`, `fast`, `memory`, `embeddings`), streaming, adapters for
  Anthropic, OpenAI-compatible, Google; per-provider keys; no provider-id checks; cost telemetry
  per call ([[adr/0019-model-roles-and-provider-layer]]).
- Brain default moves to the current Sonnet; memory stays on Haiku 5.5 (golden eval before any
  model change).

**DoD:** all existing tests green on the new core; the same app works with an Anthropic and a
non-Anthropic brain by config only; cost per conversation is logged.

## Phase 3: MCP host and MCP Apps widgets

**Goal:** every capability is an MCP tool and every widget is an MCP App
([[adr/0021-widgets-are-mcp-apps]]).
- The Engine as MCP client (local stdio and remote HTTP servers), with per-server enable and
  permissions.
- First-party in-process MCP server with widgets: draft card (approve / edit / discard),
  commitment card, checklist, text card, confirmation.
- The overlay renders MCP Apps in sandboxed iframes; `text` and `color-picker` primitives removed.

**DoD:** a first-party draft card and one real third-party MCP App (e.g. a calendar) work end to
end in the overlay; the old primitive code is gone.

## Phase 4: Voice conversation in the product

**Goal:** talk to it naturally ([[adr/0020-realtime-voice-conversation]]).
- Open voice session, barge-in, `ask_engine` delegation, captions, voice states in the protocol,
  session resume, tray mute.
- Local tier and cloud tier behind the `voice` role; language auto-detect (EN, UK, RU).
- Spoken summary + card for every widget-producing answer.

**DoD:** Lior holds a 5-minute mixed EN/UK conversation that uses memory and shows a card,
interrupting it at will, with no audio written to disk.

## Phase 5: Closing the loop (the daily habit)

**Goal:** user-defined rituals (close → prep → return) and anytime errands
([[adr/0022-proactivity-permission-ladder]]).
- **Commitments** in memory: who, what, by when, status, source.
- **Rituals**: the user creates, edits and removes them by voice or in settings: any time, any
  number per day, scheduled or on an event (e.g. opening a project).
- Scheduler: reminders, ritual prompts, prep jobs between rituals within a per-user budget.
- Return: one sentence + draft card; approval gate for every external side effect.
- Permission ladder (remember / prepare / speak first) and hard blocks from Mac signals (calls,
  Focus, screen sharing, quiet hours, headphones, calendar).

**DoD:** the MVP definition above holds for Lior for two weeks.

## Phase 6: Presence, settings, onboarding

**Goal:** it feels like a product and is configurable without editing files.
- 3-4 preset characters + orb + voice-only, hideable ([[adr/0023-presence-layer]]).
- Settings screen over the single config: voice, language, presence, rituals, permissions, quiet hours,
  models per role, connected MCP servers, API keys.
- First-run onboarding: language, presence, microphone permission, "may I speak first?",
  set up a first ritual (when and how often) and rehearse one close.

**DoD:** a new user can go from first launch to a first ritual close with no docs.

## Phase 7: Install and use (outside beta)

**Goal:** other people can install it and keep using it.
- Engine bundled in the `.app` (sidecar), autostart, signing and notarization, auto-update.
- Opt-in crash reporting and cost/usage telemetry (no content).
- Pricing for the beta decided (bring-your-own-key vs hosted; see [[open-questions]]).

**DoD:** 10+ people outside Lior's circle install without help; retention at day 30 measured.

## Later (not scheduled)

- Mobile host; home-assistant hosts; hosted Engine mode.
- Hosted Pro tier with metered realtime voice.
- Curated integration catalog; community presence skins.
- More languages.

## Related
[[vision]] · [[architecture]] · [[open-questions]] · [ADR index](adr/README.md)
