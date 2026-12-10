# Agent decisions 2026-12-10: Engine as a voice front to Claude Code

| PR | Decision | Why | What Lior should check |
|---|---|---|---|
| this docs PR | Spec `claude-code-voice-bridge.md` stays `proposed`, not accepted-by-agent. | Phase 1 depends on an unproven assumption (a real session registers a custom dev channel and calls `speak` every turn); a heavy-lane spec needs the fresh-thread pre-mortem first. | Run the spike README demo on the Mac (~3 min). |
| spike PR | Lane: spike for the bridge (agent-chosen); Phase 1 will be heavy. | New network-facing path into Claude Code + voice approval of tool use. | Nothing until the demo. |
| this docs PR | Use Claude Code channels, not computer use or the reverse-engineered sessions API, and not the project chat yet. | Channels are the only documented push-and-reply contract; the project chat has no public API. | Agree or object to phase 2 (voice desk thread on the Mac). |
