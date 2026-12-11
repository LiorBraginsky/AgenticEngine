# Overnight decisions 2026-12-11: ending voice by voice

| PR | Decision | Why | What Lior should check or demo |
|---|---|---|---|
| #213 | Lane heavy, chosen by the agent: daemon and overlay behaviour both change (new `voice_end` reply). Spec `specs/voice-end-conversation.md` accepted-by-agent. | Lior asked while away for the night ("decide yourselves"). | — |
| #213 | The brain decides via an `end_conversation` tool, not keyword lists. | Lior bans per-language rules; mixed speech. | Say "ок, все, дякую", "закрийся", "that's all, thanks", "всё, пока": Engine says a short goodbye and the pill hides after it. |
| #213 | Additive voice-wire message `voice_end`; talking over the goodbye cancels the end. | Old overlays ignore it; a user who keeps talking is not done. | Say "stop" mid-answer: the answer stops but the pill must stay. |
| #213 | Unproven behaviour: real-model tool choice and macOS playback timing. | Only automated tests with a scripted model so far. | The two checks above, from a clean build. |
| (follow-up PR) | A goodbye cut by a permission question or announcement, or a question waiting for its yes/no, no longer ends voice; the end is dropped. | Ending then cancelled the question and Claude Code got an automatic "no" it could not get by voice. | Ask Claude Code to do something that needs permission, then say "все, дякую" while it asks: the question must still be asked and answerable; say goodbye again afterwards. |
