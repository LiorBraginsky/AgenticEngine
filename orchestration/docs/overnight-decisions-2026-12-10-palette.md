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

## Follow-up: main window follows macOS light/dark (replaces PR #193, 2026-12-11)

- PR #193 was stuck on a conflict with `main`; redone on current `main`. Lane: light, chosen by
  the agent (no capability, protocol or daemon change; `windowEffects` is window config).
- `applyTheme("dark")` is gone from `main.ts`. The main window now takes the Appearance theme
  (Settings → Appearance → Theme), "Same as macOS" by default, at boot and on every save. That
  goes one step past #193 (which only removed the pin): the Theme setting existed since WP3 but
  reached the Settings window only; its hint said "the palette follows later".
- Native vibrancy `hudWindow` (always dark) → `popover` (follows macOS).
- Known limit: the vibrancy follows macOS, not the Theme setting. With Theme pinned opposite to
  macOS the glass (84–86 % opaque) sits on the other material; expected to be a faint tint
  difference. Making the native window follow the pin needs `core:window:allow-set-theme`, a
  capability widening, left out on purpose.
- **Unproven on a Mac** (gate 1). Lior should try: System Settings → Appearance Light, then
  Dark; open the palette and the voice pill in each. Then Settings → Appearance → Theme → Light
  while macOS is dark: palette and pill turn light without a restart.
