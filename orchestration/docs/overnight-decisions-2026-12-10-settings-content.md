# Agent decisions, 2026-12-10: UI redesign v1, WP3 (Settings content)

Board https://claude.ai/artifact/877HyHwrbtmHMyCZD51FkP (R-SET, SET-08, SET-09), approved by Lior
2026-12-10. WP3 is split into three PRs so the heavy part stays small:

1. **Rows and groups (this PR), light lane (agent-chosen):** overlay only, no schema or daemon
   change. General, Model, Privacy, Advanced, Connectors restyled to one-level grouped rows.
   Moves from the audit: roles and custom servers → Advanced (A-08, A-09); who answers and
   running refs → Advanced "Developer" (A-03, A-04); one "+ Add connector" (A-19).
   Not done here (need a new capability or Rust change, follow-ups): "Open at login" (needs the
   autostart plugin), "Memory · Open" from Settings (open_window accepts only the palette window).
2. **Appearance (next PR):** theme System/Light/Dark, presence cards, voice pill position (default
   top-right, 6 points + drag, remembered) and pill style (A/B). New optional settings fields with
   defaults (additive, old files parse).
3. **Voice (heavy lane, last):** one STT + one default voice + per-language overrides; settings
   migration with an old-schema parse test, spec and pre-mortem.

Unproven on a Mac (gate 1): the look in light and dark. Shots: project files `ui-redesign/wp3/`.
