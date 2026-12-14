---
status: accepted-by-agent
date: 2026-12-11
lane: heavy (behaviour shared by the daemon and the overlay: a new daemon reply the overlay acts on)
extends: voice-in-app-v1.md, engine-claude-code-tool.md (engine tool plane)
---

# Ending a voice conversation by voice

## Problem (Lior, 2026-12-11 00:51 Kyiv)

"When I tell it ok, that's all, thanks, or close, it should close the pill itself." Today only the
voice hotkey, × or Escape end a voice conversation.

## Decision

- **The model decides, not a word list.** Lior bans per-language rules, and speech is mixed
  (surzhyk, UK/EN/RU). The brain gets an engine tool `end_conversation()` (no arguments) on the
  engine tool plane. Its description says when to call it (goodbye, that's all, close, stop
  listening; in any language) and when not to (stop the current answer, cancel a task, thanks and
  go on), and to reply with a very short goodbye after it.
- **Declared only while a voice session can speak** (`VoiceHub.canSpeak`). A call acts only on
  the spoken turn that this brain session answers: the daemon passes the turn's
  `client_session_id` to the tool (`AdvanceHooks.clientSessionId` → `EngineToolTurn`), and the
  voice session must hold a live `turn_link` with that id. A typed turn, a retracted turn whose
  brain is still running, or another session's turn gets "nothing was closed". Refused after
  untrusted text in the same turn (connector result, memory search), like `claude_code`: outside
  text must not close the user's session.
  Assumption: the overlay's `turn_link` reaches the daemon before the model's tool call (it is
  sent as soon as the turn is sent; a model round takes far longer). If it loses that race the
  tool says nothing was closed and voice simply stays on.
- **Goodbye first, then close.** The session marks `endPending`. When that turn's speech job ends
  (its last audio frame is sent; an empty reply counts), the daemon sends the new voice-wire
  message `voice_end {reason: "user_asked"}` and stops listening (mic frames ignored). If the
  reply is not spoken (a permission question waits), the end is dropped (see below).
- **Barge-in, a retracted turn or a new user turn cancels the end**: the user talking over the
  goodbye means they are not done.
- **The end happens only when the goodbye was said to the end** (a TTS error still ends). If
  anything cuts it (a Claude Code permission question, an announcement) or a permission question
  waits for its yes/no, the end is dropped and voice stays on, so the question can be answered by
  voice; the user can say goodbye again (fix after PR 213, reported by the speak-first review).
- **Overlay:** on `voice_end` the controller closes the mic at once (OS indicator off), lets the
  queued goodbye play (`player.pendingMs()` + 150 ms, capped at 15 s for a suspended
  AudioContext), then `stop()` exactly like the hotkey: state `idle`, `voice_stop` sent, and the
  quick-voice pill hides through its existing `voice-ended` step. In the palette, voice just ends.
  Unmuting during that drain does not reopen the mic.

## Wire (additive)

`voice_end` is a new `ServerMessage` member in `@agentic/voice-wire` (not the frozen
`@agentic/protocol`). An older overlay ignores it (test: the pre-change union rejects the frame);
the daemon has then stopped listening while that overlay still shows the pill, until the user
ends it. The overlay and daemon ship in one .app, so this mix only happens in dev.

## Runtime state shared (gate 2)

- Daemon `VoiceSession.endPending` ↔ the overlay's turn → `speak` flow: the end waits for the
  overlay's final `speak` of the turn, which `runTurn` always sends (empty on errors).
- `voice_end` comes after `speak_done` for the same turn; the overlay owns playback timing.
- Test of the real producer → consumer path: `end-conversation.daemon.test.ts` (real daemon,
  scripted brain, fake voice worker, overlay side played by the test).

## Unproven (needs Lior live)

Whether the real models call the tool reliably on "ок, все, дякую" / "закрийся" / mixed speech
and not on "stop" mid-answer; that the goodbye is heard fully before the pill hides on macOS.

## Typed turns close the window too (2026-12-12, accepted-by-agent)

Problem (Lior, live test 2026-12-12): typed "можеш зачинитися" gets "I can't close the window
myself". Closing works only by voice.

- **Same tool, same decision by the model.** `end_conversation` is declared on every turn that has
  engine tools, not only while a voice session can speak. Its description says it ends the
  conversation and closes Engine's window.
- **Daemon.** A call first tries the voice path above (a live `turn_link` for this
  `client_session_id`). When no voice turn is linked, the tool marks the brain turn
  (`EngineToolTurn.closeWindow`) and the provider ends that turn with
  `session_end {reason: "closed_by_request"}` instead of `"completed"`. Still refused after
  untrusted text in the turn, and once per turn. The reason stays `"completed"` when the turn
  also left something to answer or watch: an app or approval card, another engine tool that
  marked the turn (a started agent or ritual; opening a project does not), or outside text
  read after the call (pre-mortem B1). While a voice conversation is on, a turn that is not
  its spoken turn (typed, or retracted) gets a refusal instead: the overlay hides nothing
  during voice, so the model must not promise a close; it answers in one short sentence: Esc
  closes it (the first press ends voice), or say it aloud.
- **Overlay.** A turn it sent as typed text that ends with `closed_by_request` shows its reply
  (the goodbye) as usual, then hides the palette and the answer card after 1.5 s. "Hide" is the
  palette's Escape: the thread is kept, nothing is dismissed or distilled. The hide has its own
  timer; a new request, a key press or click in the palette, a ritual's Start or summoning it again cancels it. Nothing is
  hidden while a voice session is on (typed text during voice does not end voice; voice ends by
  voice or its hotkey). A turn the overlay sent as spoken ignores the reason: its end belongs to
  `voice_end` alone, so a retracted spoken turn whose brain still ran closes nothing (as before).
- **Wire.** No change to `@agentic/protocol`: `SessionEndReason` is an open string by contract
  (D1, "any other string degrades gracefully"). An overlay that does not know the reason treats
  it as `completed` (no status card) and stays open. Test: the frozen parser accepts the frame.
- **Runtime state shared (gate 2).** The daemon's reason on `session_end` ↔ the overlay's
  per-turn `spoken` flag, `voiceRef.active` and its close timer (`closeScheduler`, `sessionToken`). Test of the real
  path: real daemon, scripted brain calling the tool on a typed turn, real `ConnectionManager`
  on the overlay side reading the reason (`typed-close.realio.test.ts`).
- **Unproven (needs Lior live):** real models call the tool on typed "закрийся" and not on
  "close the file"; the 1.5 s feels right.
