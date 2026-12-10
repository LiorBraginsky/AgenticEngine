# Agent decisions 2026-12-10: Engine as a voice front to Claude Code

| PR | Decision | Why | What Lior should check |
|---|---|---|---|
| spike PR 190 | Lane: spike for the bridge (agent-chosen), never merges. | Settle the unknown first: does a real session take a custom dev channel. | Done: Lior's Mac demo passed 2026-12-10 15:46 Kyiv. |
| this PR | Heavy lane; spec `claude-code-voice-bridge.md` marked **accepted-by-agent** after a fresh pre-mortem (3 blockers, all resolved in the spec). | Lior authorized deciding alone; the demo proved the load-bearing assumption. | Read the spec's Decision section. |
| this PR | Use Claude Code channels, not computer use or the reverse-engineered sessions API; project chat out of scope. | Channels are the only documented push-and-reply contract; the project chat has no public API. | Agree or object to phase 2 (voice desk thread). |
| this PR | **New network-facing path**: daemon `/bridge` WebSocket. Token gate as usual, then any Origin refused (the browser allowlist does not apply). | The channel is a local process with no Origin; refusing every Origin keeps browser pages out entirely. `/security-review` run, see PR. | Nothing; flag if you want the bridge off by default. |
| this PR | No voice approval of Claude Code tool prompts in phase 1. | ADR-0022 has no voice-approval rule detailed enough; Lior is fine with auto mode. | Decide later if you want spoken approvals. |
| this PR | voice-wire additive: `voice_target`, `bridge_turn`, `bridge_status` (not a frozen surface). | Old overlays ignore unknown types and never send `voice_target`. | — |
| this PR | **Unproven**: in-app mic → Claude Code → Engine voice on macOS. | No Mac in CI. | Run the steps in the PR body. |
| this PR | Accepted risks from the security review (0 blockers): (a) in Claude Code mode anything the mic hears (a video, another person) becomes input to a session that may run tools in auto mode; (b) the channel trusts whatever listens on 127.0.0.1:7777, so a squatter process could take the token and inject text while Engine is down. | Same-user local trust; Lior chose auto mode. Follow-ups: a challenge-response (daemon proves it holds the token before the channel sends it), and push-to-talk or a spoken confirmation for risky actions in Claude Code mode. | Say if (a) worries you: we can make Claude Code mode push-to-talk. |
| this PR | Two Claude Code sessions with the channel: the newer one takes Engine's voice, the older stays off (no reconnect loop). | Avoid utterances flipping between repos. | Restart the session you want to talk to. |
