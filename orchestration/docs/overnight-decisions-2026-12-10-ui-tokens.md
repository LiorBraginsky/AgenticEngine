# Agent decisions, 2026-12-10: UI redesign v1, WP1 (tokens + base components)

Lior approved redesign v1 (board https://claude.ai/artifact/877HyHwrbtmHMyCZD51FkP, Rd* boards) on
2026-12-10. Plan: project file `ui-board/redesign-plan.md`. Lane: light (from the approved plan).

- **New `--ds-*` tokens live beside the legacy `--ui-*` ones, not instead of them.** Every window
  imports `tokens.css`; rewriting `--ui-*` in place would restyle the palette, widget cards and
  Settings all at once, half-migrated (they hard-code dark-glass assumptions). WP2/WP4/WP6/WP7
  each move one window to `--ds-*` + `ds.css`, then the last one deletes `--ui-*`.
  Only legacy change: "Inter" removed from the `--ui-font*` stacks (it was a fallback only).
- **Theme switch:** follows macOS appearance through `prefers-color-scheme`; `<html data-theme>`
  pins light or dark (for the Appearance setting and the gallery). Pinned-dark values duplicate
  the media block; a test fails if they drift.
- **System accent:** `--ds-accent` is `-apple-system-control-accent` where WebKit supports it,
  else blue (`#007aff` / `#0a84ff`). **Unproven:** whether Tauri's WKWebView reports the user's
  accent. Lior should check: open `ui-gallery.html?view=ds` in the dev app, change System Settings →
  Appearance → Accent colour, and see the switch and selected sidebar icon follow. If not, a
  follow-up reads `NSColor.controlAccentColor` in Rust and sets the variable.
- **Tests for `src/ui/*.test.ts` are run by `bun test` but not by any tsconfig** (same as palette
  tests). Adding them to `tsconfig.memory-dom-tests.json` is a tsconfig edit, which is Lior's call;
  checked locally with a throwaway config instead (clean).
- **Visual result unproven on a Mac** (gate 1). Playwright gallery shots, light and dark:
  project files `ui-redesign/wp1-ds-light.png`, `wp1-ds-dark.png`.
