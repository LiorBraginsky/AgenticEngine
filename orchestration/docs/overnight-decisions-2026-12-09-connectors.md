# Overnight decisions, 2026-12-09: MCP connectors and widgets (PR #147)

Lior, 2026-12-09 23:23 Kyiv: decide without him overnight and write the critical decisions down,
so we can review them together if something goes wrong.

| Decision | Why | How to undo |
|---|---|---|
| Spec `specs/phase-3-mcp-connectors-and-apps.md` is accepted as written. | ADR-0021 (accepted) already says "migrate widgets to MCP Apps now"; the spec only puts that into practice. | Change the spec and follow up with a PR. |
| Q1: connectors imported from Claude Desktop start **disabled**. | A stdio server is a program that runs on the Mac; turning one on should be the user's click. | Change `importClaudeDesktop` in the store to `enabled: true`. |
| Q2: `ask` tools are **refused** until the ADR-0022 approval card exists. | No side effect outside the device without an explicit allow (ADR-0022 §5). The user can set any tool to `auto` in the panel. | Switch to approval by voice or text once the approval card exists. |
| Frozen `@agentic/protocol` grows by **one additive display-only tool, `show_app`** (plus exported regexes). | This is the smallest wire change that can carry an MCP App. No existing envelope or tool changes. | Remove the variant; the overlay ignores tools it doesn't know. |
| PR #147 merges once **all required checks are green**, with no live demo first. | Lior: "merge without me". The demo moves to the morning (`connectors/morning-check.md` in project files). | Revert the merge commit. |
