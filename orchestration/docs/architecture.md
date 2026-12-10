---
title: Architecture
status: living-document
last-major-update: 2026-12-08
---

# Architecture

How the [[vision]] becomes software. Each section says what **exists today** and what the
**target** is, so nobody mistakes a plan for shipped code. Per-decision reasoning lives in the ADRs
linked from each section.

---

## 1. Shape in one picture

```
                         ┌──────────────────────────── ENGINE CORE (portable TS) ───────────────────────────┐
  user speaks ──► ┌────────────┐   ask_engine   ┌──────────────┐   tools   ┌───────────────────────────┐ │
  user hears ◄─── │ Voice lane │ ─────────────► │  Brain loop  │ ────────► │ Tool host                 │ │
                  │ (realtime) │ ◄───────────── │ (reasoning)  │ ◄──────── │  • memory tools           │ │
                  └────────────┘   result/say   └──────┬───────┘           │  • task/commitment tools  │ │
                        │                              │                   │  • MCP servers + MCP Apps │ │
                        │                ┌─────────────┼──────────────┐    └───────────────────────────┘ │
                        │                ▼             ▼              ▼                                   │
                        │          ┌──────────┐ ┌────────────┐ ┌────────────┐  ┌─────────────────────┐   │
                        │          │  Memory  │ │ Scheduler  │ │  Policy    │  │ Model router        │   │
                        │          │ (shipped)│ │ (loops,    │ │ (permission│  │ roles → providers   │   │
                        │          │          │ │ reminders) │ │  ladder)   │  │ voice/brain/fast/…  │   │
                        │          └──────────┘ └────────────┘ └────────────┘  └─────────────────────┘   │
                        └──────────────────────────────────────────────────────────────────────────────────┘
                                         ▲ one protocol (sessions, audio state, widgets)
                    ┌────────────────────┼──────────────────────┬───────────────────────┐
             ┌──────┴───────┐     ┌──────┴───────┐       ┌──────┴───────┐        ┌──────┴───────┐
             │ Mac host     │     │ Mobile host  │       │ Home device  │        │ Hosted       │
             │ (Tauri, now) │     │ (later)      │       │ (later)      │        │ (later)      │
             └──────────────┘     └──────────────┘       └──────────────┘        └──────────────┘
             mic/speaker, presence (character/orb), widgets (MCP Apps iframes), tray, settings, keychain
```

The **Engine core** holds all behavior. A **host** owns only the device: audio I/O, rendering,
OS signals (Focus, calls, idle), secure storage, autostart. See [[adr/0018-portable-engine-core]].

---

## 2. Repository layout (today)

| Path | What it is | State |
|---|---|---|
| `packages/protocol` | Zod schemas for the host ↔ engine wire format | Exists. Turn-based envelopes; needs voice/session additions ([[adr/0020-realtime-voice-conversation]]). |
| `packages/daemon` | The Engine today: Bun process, WS on `127.0.0.1:7777`, providers, memory, secrets | Exists. Core and Mac wiring are mixed in `index.ts`; to be split into `createEngine(config)`. |
| `apps/overlay` | Mac host: Tauri 2 shell, text panel, widgets, Memory window, tray | Exists. No mic, no audio out, no presence, no settings screen yet. |

Tests: `bun test` (~850), `bun run lint:strict`, `bun run typecheck`. See [[dev-runbook]].

---

## 3. Components

### 3.1 Voice lane — [[adr/0020-realtime-voice-conversation]]
- **Target:** an open, interruptible voice session. A realtime speech-to-speech model handles
  listening, turn-taking, barge-in and speaking. It owns small talk and fast replies; for anything
  needing memory, tools or reasoning it calls one tool, `ask_engine`, which runs the brain loop.
- Two tiers: a **local** pipeline (VAD + STT + TTS on device) and **cloud** realtime voice
  (metered). Vendors, and which tier the free plan uses, are decided after the Phase 1 spike
  ([[roadmap]]).
- **Today:** nothing. Text input only.

### 3.2 Brain loop
- Reasoning + tool use over one conversation thread. Provider-agnostic through the model router.
- **Today:** `AgentProvider.advance()` in `packages/daemon/src/providers`, Anthropic only, no
  streaming. Replaced by the role-based layer in [[adr/0019-model-roles-and-provider-layer]].

### 3.3 Model router — [[adr/0019-model-roles-and-provider-layer]]
- Roles: `voice`, `brain`, `fast`, `memory`, `embeddings`. Each role maps to a provider + model in
  config. Any provider: Anthropic, OpenAI, Google, OpenAI-compatible endpoints (local servers,
  Chinese providers), on-device models.
- **Today:** brain = `claude-sonnet-4-6` hardcoded; memory distiller = `claude-haiku-5-5`;
  embeddings = local `multilingual-e5-small` via WASM ([[adr/0017-embedding-provider-plane-and-egress-posture]]).

### 3.4 Memory — [[memory]], ADRs 0012/0013/0015/0016/0017
- Threads + a persistent "super-chat"; distilled facts injected per turn; hybrid retrieval
  (BM25 + local embeddings); agent tools `memory_remember` / `memory_forget` / `memory_search`;
  Memory window to view, edit and forget. **Shipped and kept.**
- Next: commitments (what the user owes, to whom, by when) as a first-class memory type, because
  the daily loop is built on them.

### 3.5 Tool host and widgets — [[adr/0021-widgets-are-mcp-apps]], [[adr/0002-ui-as-tool-calls]]
- Every capability is a tool. A tool may render a widget. Widgets are **MCP Apps** (`ui://` HTML
  resources rendered in a sandboxed iframe by the host). First-party widgets (cards, drafts,
  checklists, comparison) are MCP Apps served by the Engine itself; third-party services plug in as
  MCP servers with their own MCP Apps.
- **Today:** a custom closed set of two primitives (`text`, `color-picker`) over the custom WS
  protocol. Migrating now.

### 3.6 Scheduler — part of [[adr/0022-proactivity-permission-ladder]]
- Runs the user's rituals (any time, any number per day, scheduled or event-based): close →
  prep jobs between rituals → return, plus reminders. Prep jobs use cheap models and never send
  anything externally without approval.
- **Today:** nothing.

### 3.7 Policy — [[adr/0022-proactivity-permission-ladder]]
- Decides whether the Engine may speak, show a card, or stay silent, from user permissions plus
  host signals (call in progress, Focus, screen sharing, quiet hours, headphones).
- Also the **approval gate** for side effects: sending, posting, paying, deleting.
- **Today:** speak first ([[specs/proactivity-speak-first]]): `packages/daemon/src/proactivity/`
  decides spoken sentence vs silent card from the level, quiet hours, mute/silenced triggers and
  host signals (fail closed; only screen lock is read on macOS so far). The approval gate for
  connector tools lives in `connectors/` (ADR-0022 §5).

### 3.8 Presence — [[adr/0023-presence-layer]]
- Character (3-4 presets), orb, or voice-only. Rendered by the host from engine state
  (listening / thinking / speaking / idle). Hideable at any time.
- **Today:** nothing.

### 3.9 Hosts
- **Mac (now):** Tauri 2. Owns mic + speaker with echo cancellation, presence window, widget
  iframes, tray, settings screen, Keychain, autostart. Must bundle the Engine as a sidecar so the
  `.app` is "install and use".
- **Later:** mobile (Tauri 2 mobile or native), home devices, hosted engine. Same core.

---

## 4. Protocol

- One protocol between host and Engine, transport-independent (WebSocket today).
- **Today:** six envelopes (`session_start`, `session_ack`, `tool_call`, `tool_result`,
  `tool_cancel`, `session_end`) for turn-based exchange.
- **Target additions** (via the ADRs above): voice session state (`listening/thinking/speaking`),
  partial transcript/captions, session resume after a dropped connection, engine-initiated
  sessions (scheduled/proactive), MCP Apps resource delivery.
- The protocol is a **guarded surface**: any change needs an ADR; additive changes may be
  accepted by an agent, breaking ones need Lior's OK (see `CLAUDE.md` "Frozen means frozen" and
  [[engineering-guardrails]] §Guarded surfaces).

---

## 5. Config

- One typed config object (`createEngine(config)`), layered: defaults → user settings file →
  environment (dev only). Every behavioral value is config, so the settings screen can expose it.
- Secrets never live in config: they come from the host's secure store (Keychain on Mac).
- The current inventory of knobs is in [[config-surface-inventory]].

---

## 6. Security and privacy (summary)

Full rules: [[engineering-guardrails]]. Key facts:
- Engine binds to loopback only; every WS/HTTP caller needs the per-install token (shipped).
- API keys live in the OS secure store, never in files, logs or the repo (shipped for Anthropic).
- Audio is never written to disk. Live mic audio leaves the device only when a cloud voice
  provider is selected, and the settings screen says so.
- Third-party MCP servers and MCP Apps are untrusted: sandboxed iframes, explicit per-server
  permission, no access to memory unless the user grants it.
- Side effects outside the device (send, post, pay, delete) always need explicit user approval.

## Related

[[vision]] · [[roadmap]] · [[memory]] · [[engineering-guardrails]] · [[glossary]] · [ADR index](adr/README.md)
