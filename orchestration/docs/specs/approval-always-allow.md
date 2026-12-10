---
status: accepted-by-agent
date: 2026-12-10
lane: heavy (approval gate, ADR-0022 §5; card ↔ daemon contract)
amends: phase-3-mcp-connectors-and-apps.md D5
---
# "Always allow" on the approval card

## Brief
- **Problem.** The approval card (D5) offers Deny / Allow once. Lior wants a third button,
  "Always allow" (board R-WGT, approved 2026-12-10 13:34: "додавати"), so a tool he trusts stops
  asking. It must be revocable.
- **Non-goals.** No new policy kind, no new stored data, no change to the spoken "yes" path
  (a spoken yes stays allow-once), no "always allow" for a whole connector, no overlay change.
- **Demo.** A Notion tool asks; press Always allow: it runs; the next same call runs without a
  card; Settings → Connectors shows that tool as "auto"; set it back to "ask": the card returns.

## Design
- The card gets a third button. Its bridge `tools/call` is `approve_always {approval_id}` on
  connector `engine` (same route and pinning as `approve` / `deny`; the overlay forwards the
  tool name unchanged).
- `engineCall` for `approve_always`: take the approval (single use, as now), run it exactly like
  `approve` (all of `callChecked`'s re-checks: record, instance, enabled, ready, tool still
  there, never `off`). **Only if the call ran successfully** does the daemon save the choice, so
  every case that blocks the run (removed, re-added, disabled, not connected, tool gone, `off`,
  failed call) also blocks the save and the reply is the same as `approve`'s.
- The save writes the EXISTING per-tool override (`ConnectorRecord.tools[tool] = "auto"`, the
  same field `PATCH /connectors/:id {tools}` and the Settings policy select write) through a
  store method that sets an own key and rolls the in-memory record back if the file write fails.
  It re-checks right before writing (synchronously): same record instance, tool not set to
  `off` meanwhile. It never turns `off` into `auto` and never touches another tool or connector.
  The card's result text leads with what happened: "Always allowed. Change it in Settings →
  Connectors." or "Done once. Always allow could not be saved."
- **Revocable:** Settings → Connectors per-tool policy (auto / ask / off), unchanged.
- The model still can never approve: `approve_always` exists only on the reserved `engine`
  connector's route, reachable from the card's bridge, not as a model tool; a third-party app
  cannot call connector `engine` (bridge pins its own connector id).
- Button order Deny · Always allow · Allow once; **Allow once stays the primary** (rightmost, as
  macOS places the default) (the board
  showed Always allow as primary; the permanent choice should not be the default action).
  The result text names where to undo it.

## ADR-0022 §5 reconciliation
§5 asks for an explicit approval per item. A user-set `auto` is a standing approval the user
gives for one tool of one connector, with any arguments, until revoked; D5 already allows it from
Settings. "Always allow" is the same choice made from the card, so §5 holds for every tool the
user has not set to `auto`. A spoken "yes" stays allow-once.

## Terms
- "Always" = this tool on this connector id, any arguments, until revoked or the connector is
  removed. Not the whole connector.
- "Revocable" = Settings → Connectors policy select (Auto / Ask first / Off); takes effect from
  the next turn (a running turn keeps its policy snapshot, as for any Settings change).

## Shared runtime state (gate 2)
Pending approvals (in memory, single use); connectors.json `tools` overrides (read by
`effectivePolicy` on every list/call); the record instance nonce. Test: card HTML → bridge
`tools/call approve_always` → `/connectors/apps/call` → store override + the original call ran,
and the next call of that tool is `auto`.
