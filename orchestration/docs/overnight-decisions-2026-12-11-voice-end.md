# Overnight decisions 2026-12-11: ending voice by voice

| PR | Decision | Why | What Lior should check or demo |
|---|---|---|---|
| (this PR) | Lane heavy, chosen by the agent: daemon and overlay behaviour both change (new `voice_end` reply). Spec `specs/voice-end-conversation.md` accepted-by-agent. | Lior asked while away for the night ("decide yourselves"). | — |
| (this PR) | The brain decides via an `end_conversation` tool, not keyword lists. | Lior bans per-language rules; mixed speech. | Say "ок, все, дякую", "закрийся", "that's all, thanks", "всё, пока": Engine says a short goodbye and the pill hides after it. |
| (this PR) | Additive voice-wire message `voice_end`; talking over the goodbye cancels the end. | Old overlays ignore it; a user who keeps talking is not done. | Say "stop" mid-answer: the answer stops but the pill must stay. |
| (this PR) | Unproven behaviour: real-model tool choice and macOS playback timing. | Only automated tests with a scripted model so far. | The two checks above, from a clean build. |
