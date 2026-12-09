---
title: Vision
status: living-document
last-major-update: 2026-12-08
owner: Lior (product decisions are his; agents propose, never decide)
---

# Vision

> **A voice companion that closes your tasks.**
> You talk to it like a person. It remembers what you owe, prepares the next step while you are
> away, and brings it back at the moment you can act. Widgets are its hands.

Internal shorthand: **"a super Jarvis."** That is a metaphor for the team, never a product name or
a marketing claim (it is someone else's trademark). The working product name is **AgenticEngine**.

This document is the product source of truth. If any other document disagrees with it, this one
wins and the other one is a bug. Decisions below were made by Lior on 2026-12-07/08 after a model
council review; the reasoning lives in project history, not here.

---

## 1. The problem

People who work alone at a computer carry dozens of small open loops: a reply they promised, a
file they need to send, a decision they postponed, "remind me tomorrow". Today they either keep
those loops in their head, scatter them across notes and to-do apps that never act, or ask a
chatbot that forgets everything the moment the tab closes.

Voice assistants exist (Siri, Gemini, ChatGPT voice), but they are one-shot: they answer and
forget. A plain "voice assistant on the Mac" is already a commodity. What does not exist is a
voice companion that **holds your unfinished work across days and actually finishes parts of it**.

## 2. What we build

A **portable Engine** (the "heart") with a voice you talk to naturally, a memory that persists,
and hands that act through widgets and connected services.

1. **Natural realtime voice conversation is the core interface.** You speak, it answers out loud,
   you can interrupt it mid-sentence. Text input exists as a quiet fallback, not as a chat app.
2. **It closes tasks, not just answers questions.** It captures what you owe, drafts the reply,
   prepares the file, reminds you at the right moment, and asks before anything leaves your
   machine.
3. **Memory is the moat.** It remembers people, projects and promises across days. You can always
   see what it remembers, correct it, and make it forget. (Shipped; see [[memory]].)
4. **Widgets are its hands.** When it needs to show you something or let you choose, it renders an
   interactive widget next to the conversation. Any service can plug in as a widget through the
   open **MCP Apps** standard (see [[adr/0021-widgets-are-mcp-apps]]).
5. **The Engine is portable.** It runs on the Mac first. The same core later runs on mobile, on
   home assistants, or hosted, with a thin platform adapter for each.

## 3. The daily loop (what makes people use it every day)

"Viral" for us means **people want to use it every day**, not a share button.

The loop is built on **rituals the user defines**: when and how often is their choice. For one
person it is an evening wrap-up, for another a morning start, for someone else several short
check-ins a day or a ritual at every project switch.

| Moment | What happens | Length |
|---|---|---|
| **Close** (in a ritual) | You say what is open: "Wrapping up. Jo wants layout two, and nudge Dave about the invoice." | ~15 s of voice |
| **Prep** (between rituals) | The Engine prepares: links the file, drafts the nudge, queues the reminder. Nothing is sent. | background, cheap models |
| **Return** (next ritual, or when you sit down) | Only if you allowed it: one short spoken line plus a card with the drafts, ready to approve. | under 10 s |
| **Anytime errands** | Between rituals you just talk: "remind me at 3", "draft a reply to this", "what did I promise Anna?" | any time |

Rules of the loop:
- **Rituals are user-defined**: any time of day, any number per day, on a schedule or on an event
  ("when I open the Acme project"). The Engine may suggest a rhythm; it never imposes one.
- The return is **short**: one sentence, a result, never small talk or guilt.
- **Nothing leaves your machine without your approval** (sending an email, posting, paying).
- Project switches use the same mechanism ("leave this for future me" / "where did I leave
  this?").

## 4. Who it is for

**First segment: anyone who works solo on a Mac** (freelancers, consultants, founders, designers,
students, remote employees): people with many open loops and no assistant.

Not first: teams and enterprise, people without a Mac (mobile comes later through the portable
core). Minimum age is an open question ([[open-questions]]).

## 5. Languages

1. **English** first: product copy, default voice, tests.
2. **Ukrainian** second: Lior's own daily language, must work well in conversation and memory.
3. **Russian** third.
4. Later, ideally any language the voice and brain models support.

The product is **not positioned** as a Ukrainian-language app. Language is a user setting with
auto-detection; nothing in the core may assume one language (memory already handles cross-script
facts, see [[memory]]).

## 6. Presence: character, orb, or voice only

- The user picks a **presence**: one of **3-4 preset characters**, a minimal **orb**, or
  **voice-only** (nothing on screen). Any of them can be hidden with one click.
- No avatar editor at the start. Presets are the place to invest craft.
- The character never changes what the Engine can do; it is a skin over the same behavior.

## 7. Speaking first (proactivity)

The agent is **silent by default**. It may speak first only through an explicit **permission
ladder** the user controls (see [[adr/0022-proactivity-permission-ladder]]):

- Separate permissions to *remember*, to *prepare a draft*, and to *speak aloud*.
- It speaks first only on a trigger the user armed (scheduled reminder, a ritual's return, resuming
  a project with a pending handoff). Opening the laptop alone never qualifies.
- **Never** during a call, screen sharing, presentation, macOS Focus/Do Not Disturb, quiet hours,
  or when the microphone or camera is in use by another app. When unsure, it shows a silent card.
- **No camera.** No continuous open-mic listening.
- Every spoken cue can answer "why did you speak?" and offers "mute today" / "never for this".

## 8. Settings

Very flexible, but with good defaults so that **install and use** works with zero setup beyond
sign-in. Everything behavioral (voice, presence, language, proactivity, which models, which
services) is a setting; the defaults are opinionated. See [[architecture]] §Config.

## 9. Product principles (use these to settle arguments)

1. **Voice first, never voice only.** Speak by default; widgets show what voice cannot.
2. **Close the loop.** Prefer features that finish a task over features that talk about it.
3. **Trust over cleverness.** Visible memory, approvals before side effects, honest "I don't know".
4. **Short.** Spoken output is brief; the card carries the detail.
5. **Lightweight.** Install and use. No heavy local model setup required for the default path.
6. **Provider-agnostic.** Any model provider can fill any role (local, OpenAI, Anthropic, Chinese
   providers...). No single vendor is load-bearing.
7. **Private by default.** Memory lives with the user. Anything that leaves the device is named
   and consented to (see [[adr/0017-embedding-provider-plane-and-egress-posture]]).
8. **Costs are a feature.** The free plan must have a small, capped cost per user; expensive
   realtime voice is metered, capped or bring-your-own-key.

## 10. What we are NOT

- **Not a chatbot or chat app.** There is a conversation history you can look at, but the product
  is the voice + the closed tasks, not a scrolling transcript.
- **Not an emotional-companion app.** Warmth is welcome; the promise is follow-through.
- **Not a launcher or command palette.**
- **Not a closed ecosystem.** Integrations use open standards (MCP, MCP Apps).
- **Not a heavy local-AI install.** Local models are an option, never a requirement.

## 11. How we will know it works

1. **Now:** Lior uses it every working day for his own rituals (close → prep → return), in English
   and Ukrainian, on his Mac. Lior is the first tester; there is no separate manual
   (Wizard-of-Oz) test.
2. **Next:** people outside Lior's circle install it without help and are still using it after
   30 days.
3. **Then:** enough of them pay for the hosted tier that the unit economics hold (see
   [[adr/0019-model-roles-and-provider-layer]] for cost guardrails).

## Related

- [[architecture]]: how this becomes software
- [[roadmap]]: the order we build it in
- [[open-questions]]: what is still undecided
- [[glossary]]: the words we use
