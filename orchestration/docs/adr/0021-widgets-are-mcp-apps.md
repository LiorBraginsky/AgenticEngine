---
status: accepted
date: 2026-12-08
deciders: [owner]
supersedes: [0005, 0008]
amends: [0002]
tags: [adr, widgets, mcp, integrations, protocol]
---

# ADR-0021: Widgets and integrations are MCP servers with MCP Apps

## Status

`accepted` (the owner, 2026-12-08: "migrate the widget protocol to MCP Apps now"; "any SaaS plugs in as
a widget"). Replaces ADR-0005 (our own closed set of UI primitives) and ADR-0008 (npm plugin
packages + custom manifest). Keeps the core idea of [[0002-ui-as-tool-calls]]: a widget is a
tool call.

## Context

The Engine has its own widget protocol with two primitives (`text`, `color-picker`) and a planned
npm plugin format with no users. Meanwhile **MCP Apps** became an official MCP extension
(spec 2026-01-26): a tool declares a `ui://` HTML resource, the host renders it in a sandboxed
iframe, and the iframe talks to the host over JSON-RPC via `postMessage`. Claude, ChatGPT, VS Code
and others host MCP Apps, so services increasingly ship them. Building our own format would mean
nobody's existing integration works with us.

## Decision

1. **Every integration is an MCP server.** Third-party services (calendar, mail, task tools, any
   SaaS) plug in as MCP servers, local (stdio) or remote (HTTP). The Engine is the MCP client.
2. **Every widget is an MCP App.** A tool that shows something declares a `ui://` resource. Hosts
   render it in a sandboxed iframe next to the conversation; user actions flow back as tool
   results or follow-up tool calls, exactly as [[0002-ui-as-tool-calls]] describes.
3. **First-party widgets are MCP Apps too.** The Engine ships an in-process MCP server with its own
   widgets: draft card (approve/edit/discard), commitment card, checklist, comparison, simple
   text/caption card, confirmation. Same mechanism as third parties, but trusted.
4. **Voice-aware widgets.** A tool result carries a short spoken summary for the voice lane in
   addition to the widget, so the Engine can say one line while the card holds the detail.
5. **Trust and permissions:**
   - Third-party apps run in a sandboxed iframe with a strict CSP; no access to the host, memory,
     or other widgets except through declared tools.
   - Each server is enabled explicitly by the user, with a visible list of its tools.
   - In the conversation, tools that cause side effects outside the device (send, post, pay,
     delete) always pass the approval gate ([[0022-proactivity-permission-ladder]]), whoever
     provides them. A task follows its mode ([[0026-tasks-saved-steps-policy-permissions]]).
   - A third-party server never gets memory contents unless the user grants that server access.
6. **Migration now.** The current `text` and `color-picker` primitives and the `tool_call` /
   `tool_result` envelopes move to the MCP Apps mechanism. The old primitive schemas are removed
   once the overlay renders MCP Apps.
7. **Distribution and money** for third-party integrations follow MCP: users connect servers by URL
   or from a curated list; the service bills its own users. The Engine takes no cut for now.

## Consequences

### Positive
- Thousands of existing MCP servers become usable; services do not need a custom plugin for us.
- Our first-party widgets could also run inside other MCP hosts later.
- One mechanism for first- and third-party UI.

### Negative
- HTML widgets in iframes are heavier than native primitives; the overlay must keep them fast.
- We depend on an external spec that is still evolving; pin a spec version and track changes.
- Untrusted HTML near the user's data raises the security bar (see [[../engineering-guardrails]]).

## Alternatives considered
- **Keep our closed primitive set** (old ADR-0005): fully native look, but zero ecosystem.
- **Decide now, migrate later** (council advice): rejected by the owner; waiting only grows the amount
  of code on the old format.

## Related
[[0002-ui-as-tool-calls]] · [[0018-portable-engine-core]] · [[../architecture]]
