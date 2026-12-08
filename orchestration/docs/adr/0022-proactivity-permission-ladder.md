---
status: accepted
date: 2026-12-08
deciders: [lior]
tags: [adr, proactivity, policy, scheduler, privacy, trust]
---

# ADR-0022: Proactivity through a permission ladder, and approval before side effects

## Status

`accepted` (Lior, 2026-12-07/08: the agent speaks first only with permission; no camera; never
during calls or Focus; daily loop = evening close → overnight prep → morning return, plus
anytime errands).

## Context

A companion that closes tasks must sometimes start the conversation ("you asked me to remind you")
and must prepare work while the user is away. Done badly, this is the fastest way to be
uninstalled: speaking during a call, nagging, or sending something the user did not approve.

## Decision

### 1. Silent by default; separate permissions
Three independent permissions, each `never` / `this once` / `on armed triggers`:
- **remember** (write to memory from a conversation),
- **prepare** (run background work: drafts, lookups, overnight prep),
- **speak first** (start talking without being asked).
Defaults: remember = on, prepare = on armed triggers, speak first = **off** until the user turns
it on during onboarding or later.

### 2. Only armed triggers may start a conversation
- A reminder or deadline the user set.
- The morning return, if the user armed it during an evening close.
- Resuming a project that has a pending handoff.
Opening the laptop or unlocking alone never qualifies.

### 3. Hard blocks (no setting can override)
The Engine never speaks first, and falls back to a silent card, when any of these is true or
cannot be verified: device locked; another app uses the microphone or camera (calls); screen
sharing, recording or full-screen presentation; macOS Focus / Do Not Disturb; quiet hours (default
21:00-08:00, configurable); a calendar meeting in progress; no headphones and the current place is
not marked private. **No camera**, ever, for presence detection.

### 4. Delivery
- A short visual cue first (presence/card pulse), then at most one sentence under ~10 seconds that
  delivers a result, never small talk or guilt.
- Any user input stops it immediately. One attempt per trigger; two ignored cues in a row
  downgrade that trigger to silent cards.
- Every spoken cue offers "why did you speak?" (the permission + trigger), "mute today",
  "never for this".

### 5. Approval gate for side effects
Anything that leaves the device or cannot be undone (sending email/messages, posting, paying,
deleting outside the Engine, calendar invites to others) is **prepared as a draft card** and
executed only after an explicit user approval in that card or by voice confirmation of that exact
item. Background jobs never execute side effects on their own. When the Engine acts on the user's
behalf toward a third party, it does not pretend to be the user in a way the user has not approved.

### 6. Scheduler
The scheduler in the core runs: evening close prompts (if armed), overnight prep jobs (cheap
models, within the per-user budget), morning return, and user reminders. Jobs are visible and
cancellable in settings.

## Consequences
- The Engine needs host signals (calls, Focus, screen sharing, headphones, calendar); the Mac
  host must provide them through the `Platform` interface ([[0018-portable-engine-core]]).
- Onboarding must ask for "speak first" explicitly; without it the daily loop runs on silent cards.

## Related
[[../vision]] §3, §7 · [[0020-realtime-voice-conversation]] · [[0023-presence-layer]]
