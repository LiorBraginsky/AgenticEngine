# Agent decisions, 2026-12-10: UI redesign v1, WP2 (Settings shell)

Lior approved redesign v1 on 2026-12-10 (board https://claude.ai/artifact/877HyHwrbtmHMyCZD51FkP,
R-SET, SET-07, SET-09, G-11). Plan: project file `ui-board/redesign-plan.md`. Lane: light (from
the approved plan; no frozen surface, no daemon change).

- **Sidebar IA = the SET-09 audit:** General, Model, Voice, Appearance, Connectors, Privacy,
  Advanced, About. Today's cards are only re-homed; WP3 rewrites the content. Moves: Quick setup →
  Model (A-01), Assistant ("who answers", running refs) → Advanced (A-03/A-04), Local endpoints →
  Advanced (A-09), Proactivity → Privacy (A-06/A-07), env overrides → Advanced. Roles stay in Model
  until WP3 adds the one-model picker, so Model never loses the current choice.
- **Autosave replaces Save/Revert (A-20, G-11).** A choice saves at once, typing after a 600 ms
  pause (and on window blur). Each save keeps the PR 155 rule: GET the latest copy, send only the
  user's edits on top (merge.ts unchanged). Edits made while a save is in flight stay in the draft
  and go out in the next save. Undo (toast button, ⌘Z outside text fields, 20 deep) re-applies the
  values from before that save through the same merge, so a change made elsewhere is kept.
  A rejected save keeps the edit and lists the engine's issues; it is not retried until the next
  edit. An unreachable engine keeps the edit; the next focus reload sends it.
- **Connection status** moved from a card to a status dot at the foot of the sidebar (A-02). A
  problem (engine unreachable, token, settings-file error, restart note) still shows as a card in
  every section.
- **Settings window** default size 720×720 → 820×640, min width 520 → 640 (sidebar 190 px).
- **About** shows the app version via Tauri `getVersion` (in `core:default`; capability unchanged).
- **Unproven on a Mac (gate 1):** the look in light and dark, the sidebar keyboard, autosave, the
  toast and ⌘Z. Lior should try: open Settings, switch sections with the sidebar, ↑/↓ and ⌘1…⌘8;
  change a popup (toast "Saved · Undo" appears, the change applies without a restart), press Undo;
  type a model name and leave the field; switch macOS appearance light/dark.
  Playwright shots (stubbed engine): project files `ui-redesign/wp2/`.
