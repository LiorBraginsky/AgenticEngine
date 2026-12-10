# Agent decisions, 2026-12-10: UI redesign v1, WP4 (palette restyle, board R-PAL)

Lior approved redesign v1 on 2026-12-10 (board https://claude.ai/artifact/877HyHwrbtmHMyCZD51FkP,
section R-PAL). Plan: project file `ui-board/redesign-plan.md`. Lane: light (from the approved plan).

- **Palette moved to `--ds-*` tokens and ds primitives** (`icon`, `keycaps`): monochrome line icons
  with the accent only on the selected row, keycaps for every shortcut, 20 px borderless field,
  mic as a line icon in the field, answers as plain text with a small orb mark, opaque ⌘K menu,
  breathing orb for long thinking. Placeholder is now "Ask Engine anything…" (board copy). The
  "Commands"/"Actions" section headings are gone (not on the board). Keyboard and a11y behaviour
  from PR #173 unchanged (all palette tests still pass).
- **Main window pinned to dark (`applyTheme("dark")` in main.ts).** The palette works in light and
  dark, but the main window's native vibrancy is `hudWindow` (dark) and the quick-voice pill in the
  same window still uses dark-only legacy tokens. Light glass on dark HUD would look muddy and the
  pill would not match. Remove the pin when WP5 moves the pill to `--ds-*` and the window effect
  follows macOS appearance (try a semantic material such as `popover` in tauri.conf.json).
- **Unproven on a Mac** (gate 1). Playwright gallery shots, light and dark, in project files
  `ui-redesign/wp4-palette-*.png`. Lior should try: palette hotkey → palette looks like R-PAL-01b (dark),
  type, ↑↓, ⌘K menu, ask a question (answer as text with an orb), voice mic button on/off.

## Follow-up: dark pin removed (after WP5, PR #188)

- The voice pill is on `--ds-*` now, so `applyTheme("dark")` is gone from main.ts and the main
  window's native vibrancy changed from `hudWindow` (always dark) to `popover`, a material that
  follows macOS appearance. A test guards both. **Unproven on a Mac:** switch System Settings →
  Appearance between Light and Dark, open the palette and the voice pill in each; both should
  match the board (R-PAL-01a/b) with no muddy grey glass.
