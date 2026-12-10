# Overnight decisions 2026-12-11: rituals, commitments, background prep

Lior (2026-12-10, before sleep): build the follow-through loop (user-defined rituals → voice close →
prep in background → return), with a separate store for routines and promises. Agents decide alone
overnight.

| Decision | Why | What Lior should check |
|---|---|---|
| **Heavy lane**, own spec `specs/rituals-and-commitments.md` marked `accepted-by-agent` after a fresh pre-mortem (3 blockers, all answered in the spec) | new on-disk store, new endpoints, daemon ↔ overlay behaviour | skim the spec's Design and Pre-mortem sections |
| Separate `rituals.sqlite` beside `memory.sqlite`, behind a `RitualStore` interface | Lior asked for a separate storage; memory schema untouched; portable core (ADR-0018) | — |
| **New kind of stored user data**: commitments and drafts | the loop needs them | visible, closable, deletable in the palette's "Rituals & commitments"; removed by Reset Engine with the data dir |
| Agent tools `commitments_save`, `commitments_update`, `rituals_set` refuse after untrusted text in the turn; caps (8 times/ritual, 20 rituals, 200 open, 300 chars) | only the user's own words may create a trigger or a promise (ADR-0022 §2) | — |
| Prep = brain model, **no tools, no memory facts**, gated by `proactivity.prepare` | nothing can act or leave the device; no copy of memory survives a forget | a draft is useful, never claims something was done |
| Delivery only through the speak-first thread's `ProactivityPort` (no-op until it is wired) | one owner for "spoken or card" | after both PRs: a due ritual shows as a card |
| Engine round backstop 2 → 4 | Claude Code + rituals tools in one turn | — |

## Unproven (needs Lior's demo on the Mac)
1. Say "every day at <now + 2 min> let's close the day". Palette → "Rituals & commitments" shows
   the ritual. Two minutes later it shows under **Due now**.
2. Press **Start**: a new conversation opens with "▶ <name>"; Engine asks what to close. Name two
   things, one like "write to Dana about Friday".
3. Back in "Rituals & commitments": both are **Open**; within a minute the Dana one moves to
   **Drafts ready** with a draft; **Copy** works; **Done** moves it to "Closed today".
4. In any later conversation ask "what did I promise?" → Engine lists them.

## Review fixes (separate review, 3 blockers → fixed)
- Prep never stays "running": closed mid-prep → no draft; a cut-off prep is re-queued at start.
- Commitments and drafts have Delete in every row of the view.
- Test DBs closed; the daemon awaits the prep in flight, then closes rituals.sqlite on stop.
- Also: start is idempotent for the same thread, skip only for due/missed runs, duplicate ritual
  names refused, a date-only due is local 09:00, the view refreshes every 15 s while shown, Start
  binds the run before it resets the conversation.
- Known, not fixed: every brain turn now declares the rituals tools (more tokens per turn, tool
  rounds only when the model calls them). Watch voice latency in the live test.
