# Agent decisions, 2026-12-10 (Lior away)

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

## Voice

- **Voice on/off moved into Settings (light lane, agent-chosen).** `settings.json` gets
  `voice.enabled` (default `false`, so nothing changes until Lior turns it on). The daemon reads
  it at start through the existing settings-under-env layer as `AGENTIC_VOICE=1`; an
  `AGENTIC_VOICE` in the environment still wins. Why: a Finder-launched `.app` cannot set env
  vars, and the packaging thread already ships the worker script and `uv` path (PR 176). The
  Settings window shows it as "Voice conversation: Off/On" in the Voice section; it takes effect
  on restart. Not new sensitive data: one boolean preference.
  **Lior should check:** in the built app, Settings → Voice → On, Save, quit and reopen Engine,
  then click the mic. Unproven live (gate 1).
- **PR 164's squash title still says "Russian language id".** The word-list language id it named
  was removed before the merge (Lior's ruling: no per-language workarounds); only the title was
  stale. Nothing to undo.
