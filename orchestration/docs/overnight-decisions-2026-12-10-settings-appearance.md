# Agent decisions, 2026-12-10: UI redesign v1, WP3 part 2 (Settings → Appearance)

Board https://claude.ai/artifact/877HyHwrbtmHMyCZD51FkP (R-SET Appearance, RdPresence), approved
by Lior 2026-12-10. Lior: pill default top-right, any place via Settings, style choice; palette and
pill configured separately.

- **Lane: light (agent-chosen).** The daemon only stores and validates a new optional
  `appearance` object in settings.json (theme, pill position, custom place, style). It has
  defaults, so every older settings.json parses (schema test). No endpoint, token/Origin check,
  Tauri capability or frozen surface changes. The pill already moved with `setPosition`.
- **New kind of stored data:** the pill's dragged place, as fractions (0..1) of the screen's work
  area, 3 decimals. Not personal; stored in settings.json beside the other preferences and in the
  overlay's localStorage copy (`engine.appearance`) so the pill is placed without a round trip.
- **Runtime state shared (gate 2):** Settings saves the whole object, then emits
  `appearance-pref`; the main window keeps its copy and places the pill on next show. A drag in
  the main window writes the place back with GET + replace `appearance.pill` + PUT (same lost
  write window as Settings' own save, see settings-screen notes).
- **Theme** applies to the Settings window only for now. The main window follows macOS (vibrancy
  `popover`); pinning palette/pill to a theme is a later step, the hint says so.
- **Pill style:** "With text (two lines)" = variant B (default); "Compact (one line)" = one caption
  line, 86 px tall. More styles later.

Unproven on a Mac (gate 1), please try: drag the pill and reopen it (stays where dropped);
pick "Bottom left" in Settings (moves on next show); with a second screen the place is relative to
the screen the pill opens on; theme Light/Dark in Settings. Shots: project files
`ui-redesign/wp3/appearance/`.

Review (separate pass, 0 blockers) follow-ups fixed in this PR: pill writes run in order and a
stale Engine reply never overwrites a newer local place; a drag ends when the pill hides (no late
move of the palette, `lostpointercapture` handled); a pill dropped half off screen snaps back
inside at once. Left as follow-up: a version check (ETag/If-Match) on PUT /settings, so a drag
saved between Settings' GET and PUT can't put back older values of other fields.
