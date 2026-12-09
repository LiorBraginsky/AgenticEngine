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
| ADR-0022 §5 approval gate replaces the Q2 refusal: an `ask` tool call runs **nothing** and becomes a pending approval (10 min, single use, one per thread, one per turn); the turn shows a **first-party approval card** (connector `engine`, reserved id; constant daemon-written HTML; names/args only in `tool_input`, rendered with `textContent`; no network). **Allow** on the card (`apps/call` engine `approve`) runs the original call after re-checking connector, tool and policy (never `off`); **Deny** drops it. A short **"yes"** as the very next reply of the same thread, within 2 min of a card a successful turn emitted (closed uk/ru/en/surzhyk list, ≤ 4 words, exactly one eligible), is run by the daemon before the model; a short "no" drops it; any other reply leaves it card-only (a later "yes" does not run it). A failed turn drops its approval; a re-created connector makes Allow 409. | ADR-0022 §5: side effects only after an explicit approval in the card or by voice confirmation of that exact item. The model has no approve tool; a third-party app still cannot call an `ask` tool. | Revert the approval-gate commits: `ConnectorTurn` falls back to `askRefusal` when the port has no `approvals`. |
| Unproven, needs Lior's demo: the card inside the real WKWebView widget (handshake, buttons, resize), and the voice path end to end ("так" via realtime voice transcription, not typed). Automated: the card's script in happy-dom, the overlay host mounting it, and the real daemon + stdio fixture over WS (card → Allow ran once; Deny; `off` blocks; "так" ran; a foreign thread's "так" did not; "ні" did not). | Gate 1: behaviour needs runtime proof on macOS. | Demo: enable a connector with a non-read-only tool, ask for it, press Allow; then again and say "так"; then say "ні". |

## Connector catalog and Engine examples (branch `claude/connector-catalog-1796858500`)

| Decision | Why | How to undo |
|---|---|---|
| Add a **curated catalog** (16 entries) although the 3a spec listed "no marketplace or curated list" as a non-goal. | Asked for in the overnight thread; it is a static, reviewed list in the daemon (`connectors/catalog.ts`), not a marketplace, and every add goes through the same `store.add` path as a manual add. | Drop the catalog section and the two `/connectors/catalog` routes. |
| New routes `GET /connectors/catalog` and `POST /connectors/catalog/:id/add`, with the same token, Origin, Host and CORS gates as every `/connectors` route. | A catalog add must build the connector daemon-side, so the overlay never handles command lines. Folder placeholders must be absolute, existing folders and fill a whole argument; no shell anywhere. | Remove the route block in `http-routes.ts`. |
| Catalog adds start **enabled** (Claude Desktop imports start disabled). | Each catalog add is one explicit click on one named server; a bulk import is not. | Pass `enabled = false` in the catalog route. |
| Catalog connectors are stored with `source: "manual"`. | A `"catalog"` source would change the on-disk `connectors.json` schema. | Add the source value with a schema change. |
| "Engine examples" ships in the repo and runs with the daemon's own bun. Its `save_checklist` tool is app-only and **not** read-only, so it defaults to `ask`. | Honest annotations: saving changes server state. Until the approval card lands, the user sets it to Auto in Settings → Connectors to make Save work. | Mark it `readOnlyHint: true` (not recommended). |

Unproven, needs a live demo: OAuth sign-in against each remote catalog server, the example
apps inside the real WKWebView sandbox, and npx/uvx entries on a Mac whose daemon PATH may not
include them.
