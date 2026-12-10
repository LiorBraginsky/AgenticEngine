---
status: accepted-by-agent (2026-12-10; Lior approved redesign v1 incl. PRS-NEW variant B, and said agents decide alone; see overnight-decisions-2026-12-10-voice-pill.md)
date: 2026-12-10
lane: heavy (behaviour shared by the daemon and the overlay: new voice-wire frames)
board: https://claude.ai/artifact/877HyHwrbtmHMyCZD51FkP (RdPresence, PRS-B1/B2)
---

# Spec: voice pill with captions (redesign v1, WP5)

## Problem

The quick-voice pill (⌥⇧Space, PR #181) is 232×48 with one state word. Lior chose variant B of
the redesign: always one size (~380 px), the orb or character with a sound / thinking animation on
top, and the conversation as text under it: while listening, the user's own words; while thinking,
what the Engine is doing; while speaking, the answer. Two lines, the older one faded.

The overlay cannot build this from what it has today: the voice socket only gives the final
transcript (`user_turn`), and the reply arrives whole (show_text) long after speech started.

## Demo that convinces Lior

Cold start, voice on. Press ⌥⇧Space: a 380×106 pill top-right, orb + flat wave, "Listening…".
Speak: the wave moves and your words appear under it while you talk, growing. Stop: three dots,
your sentence fades up, "Searching memory…" (or "Using Notion…") if it uses a tool. It speaks:
each sentence appears as its audio starts, the previous one fades. Talk over it: speech and its
pending captions stop. Light and dark macOS appearance both look right.

## Non-goals

- Pill position setting (6 points + drag) and pill-variant choice in Appearance: WP3 / later.
- Captions in the palette or the widget card. Word-level karaoke timing (sentence level only).
- Any change to the frozen `@agentic/protocol` envelope.

## Design

Three additive voice-wire frames, daemon → overlay, display only (nothing they carry goes to the
brain or to speech):

| frame | when | from |
|---|---|---|
| `user_partial {text}` | while the user talks: every 1.0 s of new speech (one STT at a time, not past 15 s) and at each pause | TurnTaker interim STT + the existing pause speculation |
| `speak_text {turn_id, text}` | right before a sentence's first audio frame | VoiceSession pump |
| `activity {turn_id, label}` | a model round that calls tools, before speech starts | provider `round_end.tools` (names only) via ReplyTap |

Interim STT is on in the daemon (`AGENTIC_VOICE_INTERIM=0` turns it off). The worker runs one STT
at a time, so an interim in flight can delay the final STT by one interim's run time.

Overlay: `captions.ts` (pure reducer) keeps the last 4 lines; the pill shows 2 (bottom-aligned,
older lines faded under a top mask). The controller shows a `speak_text` when the player's queue
reaches it (`pendingMs()`), and drops pending captions on barge-in and stop.

## Runtime state shared (gate 2)

- A live user line is replaced by each `user_partial`, finalised by `user_turn`, and removed when
  the state returns to `listening` with no `user_turn` (blip or empty transcript).
- `turn_retracted` re-opens the last user line; the merged turn's partials replace it.
- After `barge_in`, captions in transit are dropped until the next `speak_started`, like audio.
- An older overlay ignores the three new types (discriminated union → undefined); tested with the
  previous schema. A newer overlay against an older daemon simply gets no captions.

## Privacy and security

Transcript and reply text already cross this loopback, token + Origin checked socket. Nothing new
is stored or logged. Tool names (not arguments) become an activity label. All caption text is set
with `textContent`.
