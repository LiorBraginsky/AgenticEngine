---
status: accepted-by-agent (2026-12-11; Lior away, standing "decide yourself"; see overnight-decisions-2026-12-11-settings-version.md)
date: 2026-12-11
lane: heavy (behaviour shared by the daemon and the overlay: a new reply to PUT /settings that the overlay must handle)
---

# Spec: revision check on PUT /settings

## Problem

Every writer of settings does a whole-object read-modify-write: GET /settings, change its own
fields, PUT the whole object back. Writers today: the Settings window (autosave with a three-way
merge), the quick provider setup, the presence shortcut, the pill position, onboarding. They run
in different windows (different webviews), so the in-process queue (`createSerial`) does not
order them. A write that lands between another writer's GET and its PUT is silently undone by
that PUT, because the daemon accepts any valid object.

## Demo that convinces Lior

Automated, against the real daemon (no UI needed): two writers read the same settings; the first
saves a pill position; the second saves a presence from its now stale copy. Before: the pill
position is gone. After: the second writer is told its copy is stale, re-reads, re-applies only
its own change, and both changes are in settings.json.

## Non-goals

- No change to the settings schema or to settings.json on disk.
- No locking, no sessions, no server-side merge. The daemon only refuses a stale write.
- No change to `packages/protocol` (this is the HTTP settings surface, not the WS protocol).
- POST /settings/key and the voice-model routes do not write settings.json and are unchanged.

## Design

**Revision.** The daemon names the settings it holds in memory with a revision: the first 16 hex
characters of the SHA-256 of `JSON.stringify(current)`. It is called `revision`, not `version`,
because `settings.version` is already the schema version. It is always computed from the store's
in-memory copy (what GET returns), never from the file or from a client's body, so key order in
a request does not matter. It depends only on the content, so it survives a restart, and a
history A → B → A ends with A's revision again.

**Daemon replies.**

- Every reply that carries the settings view (GET /settings, PUT /settings, POST /settings/key)
  has a new top-level field `revision`. GET and PUT /settings also send it as the `ETag` header
  (the webview cannot read that header; the body field is what the overlay uses).
- `PUT /settings` reads an optional `If-Match` header: one revision or a comma list, quoted or
  not, with or without `W/`; `*` matches anything. If it is present and none matches the current
  revision (also when it holds no usable tag at all), nothing is written, no subscriber is notified, and the reply is `412` with body
  `{ "error": "conflict", ...the current view }`. The check lives inside `SettingsStore.save`,
  in one synchronous step with the write, so no other request can get between them.
- A PUT **without** `If-Match` is accepted as today. An older overlay build (and any script)
  keeps working; it just has no protection.
- GET and PUT /settings replies carry `cache-control: no-store`, so a webview never starts from a cached copy.
- CORS preflight allows the `if-match` request header (without it a webview refuses the PUT).
- The revision check comes before validation: a stale and invalid body gets 412, not 400.

**Overlay.**

- `saveSettings(api, settings, ifRevision?)` sends `If-Match` when a revision is given and
  returns a new result kind `conflict` carrying the daemon's current view.
- A new helper `updateSettings(api, change)` does the read-modify-write for the simple writers:
  load, call `change(view)`, save with that view's revision; on `conflict` call `change` again
  with the view the daemon sent back. `change` gets the whole view (the quick setup needs the
  catalogue) and returns the settings to write, or `null` for "nothing to write" (each writer
  decides that itself, by comparing values). At most 3 PUTs per call; after that the caller gets
  the last `conflict`. Presence, pill position, onboarding and the quick provider setup use it.
  An exhausted conflict is: presence stays unsynced and is retried on the next pull; the pill
  write returns nothing stored; onboarding treats it as "try again" (its existing retry loop);
  the quick setup shows "Settings kept changing elsewhere. Try again."
- The Settings window keeps its autosave and three-way merge. On `conflict` it merges the user's
  edits onto the view from the 412 reply and saves again (at most 3 PUTs per save), so the
  user's edit and the other writer's change both survive, and Undo takes back only the user's
  edit. If it still conflicts, the edit stays in the draft, the toast says it is not saved yet,
  and it goes out with the next edit or when the window regains focus.
- A `revision` that is not a plain token is dropped on arrival (it goes back out in a header);
  the write is then unconditional, as with an older engine. The daemon always sends 16 hex.
- An engine without revisions (older build): the view has no `revision`, the overlay sends no
  `If-Match`, behaviour is as today.

## Runtime state shared by the daemon and the overlay (gate 2)

- The daemon's in-memory settings and their revision; the overlay's copy of both between its GET
  and its PUT.
- Store subscribers (model rebuild, voice downloads): they fire once per accepted save and never
  on a refused one.
- Per-window ordering stays as it is (`createSerial`, PresenceSync, the controller's save chain);
  a retry only makes one queued task longer. The shell re-reads settings.json on `apply_hotkeys`,
  which onboarding calls only after its write reported "ok".
- `status` (keys, running roles) changes without the revision changing: the revision names the
  settings only.
- After a boot with an unreadable settings.json the daemon holds defaults (as before this change);
  the revision is of those defaults, and the first accepted save replaces the file (unchanged).
- New reply the overlay must handle: 412 with a view in the body. An overlay that does not know
  it never sends `If-Match`, so it never receives 412.
- Tested on the real producer → consumer path: the overlay's writers and the Settings
  controller against a real `startDaemon` over HTTP, with a second writer in between
  (`apps/overlay/src/settings/revision.realio.test.ts`).
- Unproven until Lior's live run: the same path inside the real WKWebView (CORS preflight with
  `if-match`). The automated tests use Bun's fetch, which does not enforce CORS; the preflight
  reply itself is asserted.

## Acceptance

1. PUT with a matching `If-Match` saves; with a stale one returns 412, the file is unchanged, and
   the body carries the current settings and revision.
2. PUT without `If-Match` behaves exactly as before.
3. Two overlay writers from the same stale copy: both changes end up stored (real daemon).
4. The Settings window's autosave keeps the user's edit and the other writer's change when a
   write lands between its GET and its PUT.
5. Token and Origin checks on /settings are unchanged; 412 is only reachable after them.
6. The OPTIONS reply lists `if-match` among the allowed request headers.
