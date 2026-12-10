# Agent decisions, 2026-12-10: integration smoke (Lior away)

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

- **Morning smoke script (PR 180, light lane, agent-chosen).** `scripts/morning-smoke.sh` and
  `scripts/smoke/daemon-smoke.ts` boot the real daemon (the bundled binary on macOS) as a
  separate process on a temp data dir, with every model role on a fake loopback model, and drive
  settings, a chat turn, memory, connectors and the approval card. Why: ~15 PRs from six threads
  merged overnight and only in-process tests covered them; the first run found that "Engine
  examples" never started inside the compiled daemon (fixed in #169, PR 172 closed as a
  duplicate). The smoke reads which Keychain keys exist (GET /settings) but calls no paid API.
  **Lior should check:** `bun upgrade` (CI is on 1.4.4; 1.3.x fails six card tests), then
  `scripts/morning-smoke.sh` on the Mac. Unproven on macOS (gate 1), notably the `codesign -v`
  step on the bundled daemon.
- **Open question, not decided:** unknown OpenAI-compatible models (all Ollama models today) run
  without tools unless `AGENTIC_MODEL_TOOLS=1`, which a Finder-launched app cannot set. With a
  local brain the Engine therefore uses no memory tools and no connectors. Left to the
  model-layer thread and the small-model eval (#170/#175).
