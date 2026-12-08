---
status: accepted
date: 2026-12-08
deciders: [lior]
supersedes: [0006, 0007, 0009]
tags: [adr, voice, ux, latency, privacy]
---

# ADR-0020: Natural realtime voice conversation is the primary interface

## Status

`accepted` for the interaction model and the architecture pattern (Lior, 2026-12-07/08: natural
voice conversation is the core; push-to-talk and turn-by-turn text are no longer interesting).
The **vendor** of the realtime voice model is **not chosen**: it is decided by the voice spike
(roadmap Phase 1). Replaces ADR-0006 (dual hotkey, hotkey per turn), ADR-0007 (push-to-talk,
Whisper, no TTS) and ADR-0009 (text as the main answer surface).

## Context

The product is a companion you talk to. That needs sub-second responses, interruption
(barge-in), and natural speech. Research in December 2026 found that realtime speech-to-speech
models do this well, but cost roughly $20-45 per active user per month at heavy use, and that the
Claude API has no audio modality. Full cascaded pipelines (STT → LLM → TTS) are cheaper and can
run locally, but are slower and less natural.

## Decision

1. **Open voice session.** One action (hotkey, click on the presence, or an armed proactive
   trigger) opens a conversation that stays open: the user talks, the Engine answers aloud, either
   side can continue, and the user can interrupt at any time. It ends on "bye", a click, or
   silence timeout. No hold-to-talk per turn.
2. **Hybrid architecture.** A realtime voice front (role `voice`) handles listening, turn-taking,
   barge-in and speaking. It answers simple things itself and delegates anything needing memory,
   tools or reasoning through **one tool, `ask_engine`**, to the brain loop. The brain's result
   comes back as text for the voice front to speak, plus any widgets.
3. **Two voice tiers behind the `voice` role.**
   - **Local pipeline:** local VAD + speech-to-text + text-to-speech on the device, brain via the
     configured `brain`/`fast` roles. Zero cloud audio cost, but a model download and possibly
     weaker Ukrainian.
   - **Cloud realtime:** a speech-to-speech model for the most natural conversation, metered in
     minutes (paid tier, a daily allowance, or bring-your-own-key).
   The rest of the Engine cannot tell which tier is active. **Which tier the free plan uses is
   decided after the Phase 1 spike** from measured quality and cost (Lior, 2026-12-08).
4. **Text is a fallback, not a mode.** The user can type into the same session (quiet places);
   it is the same turn underneath. Spoken replies are short; detail goes to a card/widget.
   Captions of the conversation are available and are the source for the conversation history.
5. **Languages:** English first, Ukrainian second, Russian third, auto-detected per session and
   configurable. A voice vendor that cannot do Ukrainian well cannot be the default.
6. **Privacy rules:**
   - Audio is never written to disk and never logged.
   - Mic audio leaves the device only in the cloud tier, and the settings screen says so.
   - No always-on listening and no wake word in the first version: the mic is open only during a
     session, and the presence shows clearly when it is listening.
   - Global mute in the tray stops the mic immediately.
7. **Protocol additions** (guarded surface, implemented with the voice work): session voice
   state (`listening` / `thinking` / `speaking` / `idle`), partial captions, barge-in/cancel of
   the current reply, and session resume.

## Consequences

### Positive
- The product finally matches its promise: you talk, it talks back, and it shows things.
- Claude (or any brain) stays in charge of memory and tools regardless of voice vendor.
- A free plan stays possible: either local voice or a capped cloud allowance.

### Negative
- Two voice paths to build and test (local and cloud).
- Echo cancellation, interruption and latency on the Mac must be proven in a spike before the
  design is final.
- Cloud tier streams microphone audio to a third party: a deliberate, disclosed change to the
  "nothing leaves the device" posture of [[0017-embedding-provider-plane-and-egress-posture]].

## Alternatives considered
- **Push-to-talk with text answers** (old ADR-0007): cheap, but not a companion. Rejected by Lior.
- **Cloud speech-to-speech only:** best quality, but ~$20+/user/month kills a free tier.
- **Local cascaded only:** free, but less natural; kept as one of the two tiers.

## Related
[[0019-model-roles-and-provider-layer]] · [[0022-proactivity-permission-ladder]] · [[0023-presence-layer]]
