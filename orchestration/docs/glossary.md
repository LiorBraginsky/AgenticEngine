---
title: Glossary
status: living-document
last-major-update: 2026-12-08
---

# Glossary

The words we use in code, docs and conversation. If a term drifts, fix it here first.

## Product

- **Engine:** the portable core that holds all behavior: conversation, memory, tools, scheduler,
  policy, model router. Runs locally on the Mac today (the process is still called the *daemon*
  in code: `packages/daemon`).
- **Host:** a platform shell that connects to the Engine and owns the device: audio, rendering,
  OS signals, secure storage. Today: the Mac overlay (`apps/overlay`, Tauri). Replaces the older
  word "frontend".
- **Presence:** what the user sees of the agent: a preset **character**, the **orb**, or nothing
  (**voice-only**). A skin; never changes behavior.
- **Ritual:** a check-in the user defines: when (any time, scheduled or on an event such as
  opening a project) and how often (once or several times a day). Evening for some, morning for
  others.
- **Daily loop:** close → prep → return across the user's rituals, plus anytime errands.
- **Close:** the short spoken part of a ritual where the user lists what is open.
- **Prep:** background jobs between rituals that prepare drafts and reminders, never sending anything.
- **Return:** one short spoken line plus a card with prepared drafts, at the next ritual or when
  the user sits down, if allowed.
- **Errand:** any task the user hands over by voice during the day.
- **Commitment:** something the user owes someone (what, to whom, by when, status, source). The
  unit the daily loop is built on. Not built yet.
- **Draft card:** a widget holding a prepared action (an email, a message) with approve / edit /
  discard. The only way side effects leave the device.

## Conversation

- **Voice session / session:** one live conversation, voice or text, attached to a thread. Started
  by the user, the scheduler, or an external event. In code, `session_id` is minted by the Engine.
- **Thread:** the memory unit of a conversation; its messages live in the archive. `thread_id` is
  minted by the host and adopted by the Engine.
- **Barge-in:** the user interrupting the agent while it speaks; the agent stops immediately.
- **Captions:** the text of what was said, used for history and accessibility.
- **`ask_engine`:** the single tool the realtime voice model uses to hand work to the brain loop.

## Memory

- **Archive:** all messages, append-only.
- **Fact:** a distilled, durable piece of knowledge shared across threads, with provenance and
  authorship (`human` or `machine`).
- **Distiller:** the process that turns a finished conversation into fact changes.
- **Forget (fact / thread):** see [[adr/0015-intent-based-memory-forget]].
- **Memory window:** the in-app place to view, edit and forget memory.

## Models

- **Role:** a job a model does: `voice`, `brain`, `fast`, `memory`, `embeddings`. Config maps each
  role to a provider + model.
- **Provider:** a vendor or endpoint that serves models (Anthropic, OpenAI, Google, any
  OpenAI-compatible server, on-device).
- **Brain loop:** reasoning + tool use for one turn of a thread.

## Tools and widgets

- **Tool:** a function the agent can call. Built-in or from an MCP server.
- **MCP server:** a process or remote endpoint that exposes tools (Model Context Protocol). Every
  integration is one.
- **Widget / MCP App:** interactive UI a tool shows, delivered as a `ui://` HTML resource and
  rendered by the host in a sandboxed iframe.
- **Side effect:** an action that leaves the device or cannot be undone (send, post, pay, delete
  outside the Engine). Always needs approval.

## Policy

- **Permission ladder:** the user's separate permissions to remember, prepare and speak first.
- **Armed trigger:** an event the user allowed to start a conversation (reminder, a ritual,
  resuming a project with a pending handoff).
- **Hard block:** a state in which the Engine never speaks first (call, Focus, screen sharing,
  quiet hours, locked device...).

## Engineering

- **Guarded surface:** code or contract that needs an ADR to change; a breaking change or a
  weakened guard needs Lior's OK (see [[engineering-guardrails]] and `CLAUDE.md`).
- **Per-install token:** the random secret every local connection to the Engine must present.
