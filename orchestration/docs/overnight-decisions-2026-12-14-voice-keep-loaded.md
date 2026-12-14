# Agent decisions 2026-12-14: voice models stay loaded

- **PR:** fix(voice): the voice worker stays loaded while the app runs.
- **Lane (agent-chosen):** light. Daemon only (`voice/hub.ts`); no frozen surface, no auth, no schema.
- **Decision:** the default 10-minute idle kill of the voice worker is gone. The worker and its
  models stay in memory until voice is turned off or the daemon stops. `AGENTIC_VOICE_IDLE_MS`
  still sets an idle kill (tests use 0).
- **Why:** Lior, 2026-12-14: after 10 minutes the next Talk waited about 21 s for the models to
  load again, and it looked like a new download.
- **Cost:** the models' memory (a few GB on the Mac) is held for the whole app run, not only
  around conversations. Turning voice off in Settings frees it.
- **Unproven, needs Lior's demo:** on the Mac, leave the app idle for 15+ minutes, press Talk:
  the pill listens at once and `logs/daemon.log` has no `no voice session for 600 s` line.
