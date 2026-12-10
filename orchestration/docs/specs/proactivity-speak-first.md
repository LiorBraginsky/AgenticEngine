---
status: accepted-by-agent
date: 2026-12-10
lane: heavy (presence detection from OS signals; daemon ↔ overlay behaviour; new HTTP endpoint)
implements: adr/0022-proactivity-permission-ladder.md §1-4
---
# Speak first, with permission

## Brief
- **Problem.** ADR-0022 says Engine may start talking only with the user's permission, only for
  an armed trigger, never in the hard-block situations, and falls back to a silent card. Settings
  already has `proactivity.speakFirst` (never / once / armed) and quiet hours, but nothing reads
  them. The rituals thread (scheduler, reminders, the "return" of prepared work) needs one place
  to hand a message to the user.
- **Non-goals.** No camera, ever. No new OS permission prompt (no Calendar, no Full Disk Access,
  no Focus entitlement). Engine never opens the microphone on its own. No ritual store or
  scheduler (rituals thread). No character work (presence thread).
- **Demo.** With voice on and every check green, a trigger shows a cue card, then Engine says one
  sentence; the card offers Why? / Mute today / Never for this. With any check red or unknown the
  same trigger shows the card only, and Settings → Privacy shows which check stopped it.

## Design

**D1 One seam.** `ProactivityPort.offer({ trigger, text, action? })` (`proactivity/types.ts`) is the
only way to reach the user unasked. Trigger kinds are the ADR §2 list: `ritual`, `reminder`,
`handoff`. Callers never call `voiceHub.announce` for proactive output. `text` is cut to its first
sentence and 200 characters; control characters are stripped. `action` (start a ritual, open
commitments) is passed through to the card's button.

**D2 Levels (speakFirst).**
- `never` (default): card only.
- `once` (shown as "Ask each time"): card with a **Say it** button. Pressing it is the "this once"
  permission: the daemon speaks that one item if a voice session is open. A user press is not
  speaking first, so the hard blocks do not apply to it.
- `armed`: speak if every check below passes, else card.

**D3 Hard blocks, fail closed.** Each check is `clear`, `blocked` or `unknown`; anything but
`clear` means card. Checks: device locked; another app uses the mic; camera in use; screen
sharing / recording / presentation; Focus or Do Not Disturb; calendar meeting in progress; quiet
hours (settings, default 21:00-08:00, local time); audio is private (headphones, or the user
marked the place private: new `proactivity.privatePlace`, default false). No setting overrides a
block. Engine-side checks also gate speech: a voice session must be open and quiet
(`announce(..., { polite: true })`), muted-today and silenced triggers (D5) give a card.

**D4 Mac signals in this PR.** Read by the daemon with argument-array commands, no new
permission: screen locked (`ioreg -n Root -d1 -a`, `CGSSessionScreenIsLocked`). Every other OS
check reports `unknown` until it has a detector, so **on a Mac today speech is blocked and the
feature runs on cards**, exactly as ADR-0022 §3 requires ("or cannot be verified"). Detectors are
follow-ups (CoreAudio mic in use, CoreMediaIO camera, output device for headphones, Focus via a
user-installed Shortcuts automation, calendar via a connector). Tests drive the speech path with an
injected signal source.

**D5 Delivery (ADR §4).** The item enters the outbox. The cue is the card on screen + presence
`attention`: the widget posts `shown` when it drew the card (never during first-run onboarding,
which the card waits for), and only then, after 1.5 s, the daemon re-checks and speaks it. No
`shown` within 30 s: card only. Listing an item (the poll) is not showing it (one sentence, polite). Barge-in stops it (voice session,
unchanged). One attempt per offer. Card buttons: **Why?** (permission + trigger + first block, as
text), **Mute today** (`proactivity.mutedUntil` = next local midnight), **Never for this**
(adds `{key, label}` to `proactivity.silenced`). A spoken item with no interaction for 10 min is
"ignored"; two ignored in a row for the same mute key silence it (`why: "ignored"`). Any
interaction resets the count. Settings → Privacy lists silenced triggers with Restore, and shows
Unmute while muted.

**D6 Overlay transport.** No push channel exists outside an open voice socket, and the frozen
protocol is not touched. The main window polls `GET /proactive?after=<seq>` every 10 s (loopback,
trivial cost) and posts `POST /proactive/<id>` `{event: shown|withdrawn|opened|dismissed|why|mute_today|never|say}`. `withdrawn`: the overlay took the card off screen without the user (a turn drew over it, the window hid); a waiting sentence goes back to wait for the next `shown`, and it is not an interaction. The card's action runs in the palette (main window): `start_ritual` through the rituals start path (fresh thread bound to the run), `open_commitments` opens the rituals view; Tauri shows the palette. Handled items (dismissed, muted,
silenced, opened) are not listed again, so a reloaded overlay does not replay them.
`GET /proactive/status` returns the level and each check's state for Settings. All three: Host
guard, Origin allowlist, bearer token, 4 KB body cap (32 KB for `/offer`), zod-parsed body. The outbox is in memory
(last 20 items, items expire after 12 h); nothing about a trigger is stored except silenced keys
and labels in settings.json.

## Runtime state shared (gate 2)
- Daemon owns: outbox (seq, items), per-key ignore counters, pending speech timers.
- settings.json: `proactivity.{speakFirst, quietHours, privatePlace, mutedUntil, silenced}` written
  by both the Settings window (PUT) and the daemon (mute/never/ignore). The window's next save
  sends what it loaded; a daemon write in between can be overwritten (known gap, logged).
- Overlay owns: last seen seq, cards on screen.

## Tests
Policy table (every level × each block × unknown), quiet hours across midnight, sentence cut,
ignore downgrade, mute today, never for this, "Say it", HTTP gates (no token 401, bad Origin 403,
bad Host 403, bad body 400, too large 413), real producer → consumer: offer → GET /proactive →
POST event → settings changed; daemon speech via a fake voice session; overlay poller and card.
