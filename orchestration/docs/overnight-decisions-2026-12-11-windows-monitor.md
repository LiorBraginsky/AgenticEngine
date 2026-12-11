# Agent decisions, 2026-12-11 night: windows on the monitor in use (PR 207 follow-ups)

Same rules as the earlier logs: each entry is the decision, why, and what Lior should check.

- **Lane: light (agent-chosen).** Overlay and Tauri shell only. No frozen surface, no daemon
  change, no token/Origin/loopback change, no new endpoint, no new stored data, and
  `src-tauri/capabilities/` is untouched. One window flag changes in `tauri.conf.json` (below).
- **Settings and Memory open on the monitor with the pointer.** `show_window` (palette commands
  and the tray menu) now places a window that was hidden on the pointer's monitor, centred in its
  work area. A window already on that monitor stays where the user left it; a window already on
  screen or minimized only comes forward (it does not jump). The monitor match and the centring are now pure
  functions with unit tests (`cargo test`, run locally: CI only runs `cargo check`).
- **The pill takes the first press (`acceptFirstMouse: true` on the `main` window only).** Why:
  the pill is shown without activating the app (tao's `set_visible` is `makeKeyAndOrderFront` with
  no app activation), so the app is inactive when the user presses on it, and wry's
  `acceptsFirstMouse` is false by default. macOS then spends the first press on activating the app
  and the webview never sees it. This is read from the tao 0.38 and wry 0.58 sources, not seen on
  a Mac: it is the most likely reason the pill "could not be dragged" (the drag code has been
  there since PR 194), and it would also make × need two clicks. Not a capability and no new
  permission.
- **Left for Lior: the same flag on the cards (`widget` window).** Cards have the same first-press
  problem (a drag or a button may need a click first). But with the flag, an approval card that
  appears under the pointer while the user is clicking in their own app would be answered by that
  click (Allow in one stray click). That touches the approval gate, which stays with Lior, so the
  cards keep the macOS default and a test pins it. Options if the two-click feel bothers him: the
  flag plus a short arm delay on Allow, or the flag on cards that are not approvals.
- **Pill drag uses the shared helper** (`makeWindowDraggable`, the PR 207 follow-up). Same
  behaviour: drag by the background, × never drags, the dropped place is clamped to the screen and
  saved as "Where I dragged it". The helper now also ends a drag whose release it never saw (the pill
  hid mid-drag), so a later hover cannot move the window; this covers the cards too.
- **Appearance and the pill agree both ways.** A drag is saved as the custom place and Settings
  shows it (Settings reloads when it gets focus). New: picking a place or style in Settings moves
  a pill that is on screen at once, on the monitor it is on; before, it moved only the next time.
- **"A voice turn waits on a card" (PR 207 follow-up): closed, no code.** Checked on main: only
  the offline mock agent asks for a pick (`awaiting_pick`), and since PR 207 it answers only when
  chosen by name. With a real model a turn ends with its cards (an approval card does not hold the
  turn and can be answered by voice), and since PR 216 the pill is the only surface for a spoken
  answer. Nothing a normal voice turn can wait on is left.
- **Proof:** Rust unit tests for the monitor match and centring (two monitors, Retina primary,
  negative origins, oversized window). L1 e2e (real daemon + overlay in Chromium, two simulated
  monitors, fake voice worker and fake microphone): the pill opens on the pointer's monitor, a drag
  moves it, the place is saved and shown in Settings, a corner picked in Settings moves it back.
  A config test pins `acceptFirstMouse` (main only).
- **Unproven, needs Lior's demo on a Mac with two displays (gate 1):** everything about real
  macOS windows. Steps: `/mnt/project-files/live-tests/windows-monitor-2026-12-11.md` (project
  files). In short: (1) Settings and Memory open on the display with the pointer, from the palette
  and from the tray; (2) the pill drags on the FIRST press while another app is active, and × works
  with one click; Settings dragged off-centre reopens where it was left (same display); (3) a dragged pill comes back where it was dropped and Settings → Appearance
  says "Where I dragged it"; (4) picking a corner in Settings moves the pill at once; (5) mixed
  Retina / non-Retina displays, and a display left of or above the main one.
- **Known gap, not fixed here:** `acceptFirstMouse` also means a click on the visible palette while
  another app is active acts at once (runs the command under the pointer) instead of only focusing
  it. That is how launchers behave; say so if it feels wrong.
