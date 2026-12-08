---
title: Open questions
status: living-document
last-major-update: 2026-12-08
---

# Open questions

Only questions that are still open. When one is decided, write the decision into the right doc
(an ADR, [[vision]] or [[roadmap]]) and **delete it from this list**. Product questions are
Lior's to decide; agents add options and evidence, not answers.

| # | Question | Needed by | Notes |
|---|---|---|---|
| 1 | **Voice vendors.** Which cloud realtime model and which local pipeline become the defaults? | Phase 1 | Spike measures latency, barge-in, echo, tool calls, UK/RU quality, cost per hour. The Claude API has no audio modality (checked 2026-12-04; re-check). |
| 2 | **Local voice vs "install and use".** A free local voice pipeline needs a model download (hundreds of MB) and may be weaker in Ukrainian. Is that acceptable for the free tier, or is the free tier text-and-cards with metered cloud voice? | Phase 1 | Conflict between "free tier costs us ~$0" and "lightweight, no heavy local models". |
| 3 | **Who pays for inference in the beta?** Bring-your-own-key, a hosted proxy with Free/Pro tiers, or both? Price points? | Phase 7 | Cloud realtime voice is ~$20-45 per heavy user per month (Dec 2026 estimates). |
| 4 | **Default deployment beyond the Mac.** When mobile arrives, does the Engine run embedded on the phone, hosted per user, or synced between devices? Where does memory live then? | Before mobile | [[adr/0018-portable-engine-core]] keeps all three possible. |
| 5 | **Minimum age and AI disclosure wording.** 18+ only (council advice) or 16+? | Phase 7 | Companion-style products face specific rules for minors in some regions. |
| 6 | **Product name and brand.** "Jarvis" is a metaphor only (trademark). What is the public name? | Phase 7 | Working name: AgenticEngine. |
| 7 | **Conversation history view.** Captions are stored; how does the user browse past conversations (per thread list, timeline, search)? | Phase 6 | Memory window already lists threads. |
| 8 | **Wake word.** Ever listen for a wake word, or only explicit open/armed triggers? | After MVP | [[adr/0020-realtime-voice-conversation]] says no always-on listening for v1. |
| 9 | **Long-running "do work" tasks** (build an app, research for an hour). A background-task tier via MCP tools with sandboxing? | After MVP | Must not weaken the security posture; never default-on code execution. |
| 10 | **License.** The repository is public. Open source (which license) or source-available? | Phase 7 | |

## Related
[[vision]] · [[roadmap]] · [ADR index](adr/README.md)
