---
status: accepted
date: 2026-12-08
deciders: [owner]
tags: [adr, proactivity, policy, scheduler, privacy, trust]
---

# ADR-0022: Proactivity through a permission ladder, and approval before side effects

## Status

`accepted` (the owner, 2026-12-07/08: the agent speaks first only with permission; no camera; never
during calls or Focus; daily loop = user-defined rituals (close → prep → return) plus anytime
errands; 2026-12-09: rituals happen whenever the user wants, evening, morning or several times a
day).

## Context

A companion that closes tasks must sometimes start the conversation ("you asked me to remind you")
and must prepare work while the user is away. Done badly, this is the fastest way to be
uninstalled: speaking during a call, nagging, or sending something the user did not approve.

## Decision

### 1. Silent by default; separate permissions
Two independent permissions, each `never` / `this once` / `on armed triggers`:
- **prepare** (run background work: drafts, lookups, prep between rituals),
- **speak first** (start talking without being asked).
Defaults: prepare = on armed triggers, speak first = **off** until the user turns
it on during onboarding or later. Writing to memory in the background has two switches of its own,
silent until the person answers ([[0028-period-records-switches-and-rules]]).
One case needs no speak first: while a voice conversation is open and its microphone is on, the
Engine may say how a task the person started has ended. With no conversation it never does.

### 2. Only armed triggers may start a conversation
- A reminder or deadline the user set.
- A ritual the user defined (its time or event), including the return of prepared work.
- Resuming a project that has a pending handoff.
- A task the person started needs them, or has finished.
Opening the laptop or unlocking alone never qualifies.

### 3. Hard blocks (no setting can override)
The Engine never speaks first, and falls back to a silent card, when any of these is true or
cannot be verified: device locked; another app uses the microphone or camera (calls); screen
sharing, recording or full-screen presentation; macOS Focus / Do Not Disturb; quiet hours (default
21:00-08:00, configurable); a calendar meeting in progress; no headphones and the current place is
not marked private. For the ended task of point 1 only the locked screen, "mute today" and "never
for this" block: the person is already talking with the Engine. **No camera**, ever, for presence detection.

### 4. Delivery
- A short visual cue first (presence/card pulse), then at most one sentence under ~10 seconds that
  delivers a result, never small talk or guilt.
- Any user input stops it immediately. One attempt per trigger; two ignored cues in a row
  downgrade that trigger to silent cards.
- Every spoken cue offers "why did you speak?" (the permission + trigger), "mute today",
  "never for this".
- The ended task of point 1 has no cue and may take a few sentences: it waits for a pause, at most
  two minutes. Unsaid or cut short, it becomes a silent card. It never counts as ignored.

### 5. Approval gate for side effects
In the conversation and in rituals, anything that leaves the device or cannot be undone (sending email/messages, posting, paying,
deleting outside the Engine, calendar invites to others) is **prepared as a draft card** and
executed only after an explicit user approval in that card or by voice confirmation of that exact
item. Background jobs never execute side effects on their own, with one exception: a task the
person started acts inside its mode and what they allowed ([[0026-tasks-saved-steps-policy-permissions]],
[[0027-commands-run-in-a-sandbox]]), connector actions included. Control of this Mac asks once for a piece of work ([[0029-seeing-the-screen-and-controlling-the-mac]]). When the Engine acts on the user's
behalf toward a third party, it does not pretend to be the user in a way the user has not approved.

### 6. Scheduler
The scheduler in the core runs the user's rituals: their prompts (if armed), prep jobs between
them (cheap models, within the per-user budget), the return, and user reminders. Rituals are
user-defined: any time of day, any number per day, scheduled or event-based; none is built in. Jobs are visible and
cancellable in settings.

## Consequences
- The Engine needs host signals (calls, Focus, screen sharing, headphones, calendar); the Mac
  host must provide them through the `Platform` interface ([[0018-portable-engine-core]]).
- Onboarding must ask for "speak first" explicitly; without it the daily loop runs on silent cards.

## Related
[[../vision]] §3, §7 · [[0020-realtime-voice-conversation]] · [[0023-presence-layer]]
