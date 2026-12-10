# Decisions 2026-12-10: onboarding "main way" (ONB-04 rethink)

Lior's live test (2026-12-10 21:04 Kyiv): "Voice only" and "Both" looked the same (they were: the
palette hotkey is always bound since PR 199), he wanted the hotkeys editable right in that step,
and the pick to be the *main* way that forbids nothing. Model council (3 lenses: simplicity,
voice-first habit, engineer/minimalist) agreed: drop "Both". Lior picked option A (main way +
shortcuts) and added: **the main hotkey follows the main way** (main = Talk → ⌘⇧Space opens voice,
the window gets the other shortcut).

- **Lane: light** (agent-chosen). The daemon schema is untouched (`usage` still parses
  keyboard | voice | both); the overlay writes only keyboard | voice. Old "both" (and a missing
  value) reads as **Type**, whether voice is on or not: its keys are the Type layout (⌘⇧Space opens
  the window), and the rule is "the main shortcut opens the main way" (`mainWayOf`; review fix).
- **Hotkey binding no longer reads `usage`** (hotkeys.rs `plan(voice_enabled)`): palette always,
  voice whenever voice is on. A main way never takes a hotkey away.
- **Changing the main way swaps the two shortcuts** (`swapHotkeys`), in onboarding and in
  Settings → General. The palette may not be a bare key, so when PageUp would move to it, the
  window gets ⌥⇧Space (`SECONDARY_PALETTE`; ⌘⇧Space if voice already holds ⌥⇧Space). Switching
  back gives voice ⌥⇧Space, not PageUp (one less magic rule; Lior can rebind).
- **Talk turns voice on** in onboarding and now in Settings too (otherwise the main shortcut would
  do nothing). Type leaves voice as it was, so trying Talk in Settings and going back leaves voice
  on: a deliberate change from the old "trying modes never leaves voice on" (the reviewer flagged
  it; the mic permission prompt is still only at first use). If voice is later turned off while
  Talk is main, Settings says the main shortcut does nothing and how to fix it.
- Onboarding sends the whole shown pair of shortcuts when either differs (not a diff), so a stale
  copy of the Engine's keys can't leave both on one key; a refused or never-saved pick is logged
  (console.warn, no values).
- Onboarding sends main only what changed (`{ usage?, hotkeys? }` on `usage-chosen`); main writes
  through the daemon (which validates the accelerators) and asks the shell to re-apply hotkeys.

**Proven:** unit tests (onboarding, usage, Settings shortcuts) and the L1 e2e
"onboarding: main way" (real daemon + real widget/main pages: Talk + a shortcut recorded on the
card land in settings.json, voice on, `apply_hotkeys` called).
**Unproven (needs Lior on the Mac):** the shell actually re-binding ⌘⇧Space to voice after the
swap (hotkeys.rs tests compile in CI via cargo check but are not run on Linux); recording a key
that is currently bound globally (the OS may eat it before the webview, same as in Settings).
Try: fresh onboarding → pick Talk → ⌘⇧Space starts the pill, ⌥⇧Space opens the window.
