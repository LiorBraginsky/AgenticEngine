# Agent decisions, 2026-12-10: fixes from Lior's first live test

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

- **Lane: light (agent-chosen).** Settings apply live, Settings in tabs, New conversation shows a
  fresh chat. No frozen surface, no auth/token/Origin change, no new endpoint, no new stored data.
  The settings view's `restartRequired` keeps its shape; its meaning narrows to "saved but not in
  use yet", which now normally stays false. The real producer → consumer path (PUT /settings →
  settings store → env layer → brain rebuild → WebSocket turn → model request) has a daemon test.
- **No restart for model changes, so no Restart button.** Lior asked for either. A saved change to
  the agent, a model, an endpoint or voice on/off now applies at once: the daemon re-layers the env
  names the model layer reads (names set in the real environment still win), rebuilds the brain
  provider and swaps the memory distiller; a turn already running finishes on the model it started
  with. A key stored from Settings also rebuilds the clients. Why not a button: a daemon restart
  from the UI needs a new Tauri command plus supervisor changes (heavy lane) for a case that no
  longer happens. If the engine ever reports a change as not in use, Settings says to quit and
  reopen from the menu bar.
- **New conversation.** From the command list it reset an already-empty palette and stayed on the
  list: nothing changed on screen. Now it opens an empty chat with a note and focus in the field.
  While an answer is still coming it says so instead of silently doing nothing.
- **Unproven live (gate 1), Lior should try on the Mac:** (1) Settings → Models: switch the brain
  (e.g. Ollama ↔ Claude), Save, ask a question at once without quitting; (2) Settings → Voice: turn
  voice on, Save, click the mic without restarting; (3) the five tabs (General, Models, Voice,
  Appearance, Connectors), ⌘1…⌘5, and that the last tab is remembered; (4) ⌘K → New conversation.
