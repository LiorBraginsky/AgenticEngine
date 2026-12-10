---
title: Rituals, commitments and background prep (the follow-through loop, v1)
status: accepted-by-agent
date: 2026-12-11
lane: heavy (new on-disk store, daemon ↔ overlay behaviour, new endpoints)
related: [adr/0022-proactivity-permission-ladder, adr/0018-portable-engine-core, memory.md §5]
---

# Rituals, commitments and background prep (v1)

## Brief
- **Problem.** Engine remembers facts but not promises. The daily loop Lior wants is: at a time
  the user chose, a short voice "what do we close?" → Engine records what was promised → prepares
  what it can in the background → on return, a card with the drafts. Nothing of this exists.
- **Non-goals (v1).** Engine sending, posting or booking anything (ADR-0022 §5: drafts only);
  event-based rituals (calendar, unlock); calendar sync; per-ritual voice; mobile storage backend.
- **Demo.** Say "every weekday at 21:30 let's close the day" → the ritual exists. At 21:30 the
  ritual shows as due (a card once the proactivity card lands; today in the palette's "Rituals &
  commitments" view; speech is blocked by default quiet hours) and offers the ritual → Start → Engine asks what to
  close, the user names three things, one is "write to Dana about Friday" → Engine saves three
  commitments and prepares a draft for the Dana one → a "ready" card shows the draft; the
  commitments list shows all three, with done / drop.
- **Lane: heavy** (new store on disk, new endpoints, daemon ↔ overlay shared behaviour).

## Design

### 1. Store (`packages/daemon/src/rituals/`)
Separate SQLite file `<dataDir>/rituals.db` (Lior: "a separate storage that knows routines"),
behind a `RitualStore` interface so a later backend can replace bun:sqlite (ADR-0018). The memory
DB and its schema are untouched. Tables:
- `rituals(id, name, purpose, times JSON ["HH:MM"], days JSON [0..6] (0 = Sunday, empty = every
  day), enabled, created_at, updated_at)` — any number per day, any time (ADR-0022 §6).
- `ritual_runs(id, ritual_id, scheduled_for, status due|started|done|missed|skipped, started_at,
  thread_id, handoff_sent, UNIQUE(ritual_id, scheduled_for))`. A started run is bound to ONE
  thread (the overlay mints a fresh thread id and passes it to POST start). It becomes `done` when
  another run starts or 30 min after it started (read-time rule, no timer).
- `commitments(id, text, due_at NULL, status open|done|dropped, run_id NULL, prepare, prep_status
  none|queued|running|ready|failed, prep_result NULL, prep_seen, reminded, created_at, updated_at)`.
- `meta(key, value)` holds the scheduler's last tick.
Times are the Mac's local wall clock. Text fields are user content: length-capped, stored as is,
never logged at info level.

### 2. Scheduler
One timer, every 30 s (clock injectable). Each tick looks at (lastTick, now]:
- every ritual occurrence in that window → one `ritual_runs` row (unique, so restarts never
  duplicate). Within the 2 h grace window it is `due` and offered to proactivity; older (the Mac
  slept through it) it is recorded `missed` silently. On the very first tick lastTick = now: no
  backfill.
- every open commitment whose `due_at` passed and is not yet reminded → offered as a reminder.
lastTick is saved after each tick. Delivery is NOT the scheduler's call: it calls
`ProactivityPort.offer` (speak-first thread, `proactivity/types.ts`) with trigger kind `ritual`
(id = run id, muteKey = ritual id, action `start_ritual`), `reminder` (id = commitment id) or
`handoff` (id = run id, muteKey = ritual id, action `open_commitments`). Until that port is wired
the daemon uses a no-op port; due runs still show in the overlay (GET /rituals).

### 3. Ritual flow
- `POST /rituals/runs/:id/start {threadId}` marks the run `started`, binds it to that thread and
  returns `{ opening }`: `"▶ <ritual name>"`, which the overlay submits as the user's first turn in a
  fresh conversation (the user pressed Start; the name came from the user, see §4 taint rule).
  While the run is started (≤ 30 min) and the turn is on ITS thread, the brain turn gets a
  **ritual section** in the system prompt: the ritual's name and
  purpose and how to run it (ask briefly what to close, one question at a time; save each promise
  with `commitments_save`; mark one prepare=true only when Engine can draft it alone; end with a
  one-line summary). The section also lists open commitments (≤ 12) as quoted data.
- Outside a ritual the section lists only open commitments, so "what did I promise?" works any time.

### 4. Agent tools (Engine tool plane, `EngineToolPort`)
- `commitments_save {items:[{text, due?, prepare?}]}` — ≤ 10 per call.
- `commitments_update {id, status: done|dropped|open, due?}`.
- `rituals_set {name, purpose?, times, days?, enabled?}` — creates or updates by name.
Reversible only (no delete tool: disabling is the agent's off switch; delete is the user's, in
the overlay). **Taint rule:** all three refuse when untrusted text (connector result, memory
search, tool report) already reached the model this turn (`EngineToolTurn.untrustedSeen`), so
only the user's own words can create a ritual, a promise or a prep job (ADR-0022 §2 "user
defined"). **Caps:** ≤ 8 times per ritual, ≤ 20 rituals, ≤ 200 open commitments, text ≤ 300
chars; each rituals tool may act once per turn (counted in `EngineToolTurn.used`). The engine
round backstop rises from 2 to 4. `commitments_save` called on a ritual's thread stores the run id.

### 5. Background prep
`prepare: true` queues a commitment. A single worker runs one at a time with the `brain` role,
text only, NO tools (nothing can leave the device or act), prompt = the commitment text and the
ritual's purpose only. **No memory facts are read or copied** in v1, so forgetting a memory never
leaves a copy behind in rituals.db. Output = a draft the user can copy. Gated by settings
`proactivity.prepare`: `never` → no prep; `once` / `armed` → prep runs for commitments the
agent flagged during the user's own conversation (the flag is the arming). When a run's queue
empties, one `handoff` offer goes out (`handoff_sent`). Failures are recorded (`failed`), never
retried in a loop. New stored user data (commitments, drafts): visible, closable and deletable in
the overlay; removed by Reset Engine with the data dir.

### 6. HTTP (`/rituals*`, `/commitments*`) — Host guard + Origin allowlist + bearer token on every
route, JSON bodies ≤ 16 KB, zod-parsed.
GET and POST only (the CORS preflight allows nothing else).
`GET /rituals` (rituals, due runs, open commitments + those closed in the last 24 h, drafts) ·
`POST /rituals` (create) · `POST /rituals/:id` (update) · `POST /rituals/:id/delete` ·
`POST /rituals/runs/:id/start` · `POST /rituals/runs/:id/skip` · `POST /commitments/:id`
({status} or {seen}) · `POST /commitments/:id/delete`.

### 7. Overlay
- `proactive/actions.ts` (created here; the speak-first thread's card will call it): `start_ritual` → POST start → open
  the palette and submit `opening`; `open_commitments` → palette view.
- Palette command "Rituals & commitments": due rituals (Start / Skip), open commitments (Done /
  Drop), ready drafts (Copy), rituals (on/off, delete). Polls GET /rituals when shown.

## Runtime state shared by daemon and overlay (gate 2)
- `ritual_runs.status` (`due` → `started` by the overlay's POST; the prompt section reads it).
- `commitments.prep_status/prep_seen` (worker writes, overlay reads and marks seen).
- The `opening` text: produced by the daemon, submitted by the overlay as a normal session_start;
  the frozen WS protocol is untouched.
Test: a real-daemon test runs start → turn with the ritual section → tool call saves commitments
→ prep → GET /rituals shows the draft.

## Pre-mortem (fresh reviewer, 2026-12-11) and how the spec answers it
1. Injection could create rituals/commitments → taint rule + caps (§4). 2. Prep copying memory
past forget → prep reads no memory (§5). 3. Run ↔ thread binding undefined → run bound to the
thread from POST start; done rule (§1, §3). Non-blocking: no PATCH/DELETE (§6); demo is
card/palette only (Brief); overlay actions built here (§7).

## Risks / open
- Clock changes and DST: wall-clock occurrences; a time in a skipped hour fires at the first valid
  minute after it (JS Date rolls forward); a repeated hour fires once (unique key on the timestamp).
- Reminders are marked sent when offered; while no proactivity port is wired the offer is dropped,
  so an overdue commitment shows only in the palette view (its due time is visible there).
- A prep cut off by a quit is queued again when the store opens; a commitment closed mid-prep gets
  no draft.
- Proactivity port is another thread's work; until it lands, rituals show only when the user opens
  the palette.
