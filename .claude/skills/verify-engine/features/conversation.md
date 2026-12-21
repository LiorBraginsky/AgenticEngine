# Conversation

A user types into the palette and gets an answer. Engine keeps a single ongoing conversation: after
the daemon restarts, the next turn continues the latest conversation that was not forgotten,
including one that was closed (dismissed). A forgotten conversation never comes back.

## Sub-features

- `F1.turn`: a typed turn gets an answer, in the palette or the widget card.
- `F1.frames`: the main socket carries `session_ack`, `tool_call show_text`, `session_end` (`completed`), with no error.
- `F14.restart`: after a restart, a turn with no thread id continues the same conversation, and the model sees its earlier turns.
- `F14.dismissed`: a conversation closed by the user (its socket closed, status `dismissed`) still continues after a restart.
- `F14.forgotten`: a forgotten conversation, even the most recent one, is skipped. Its words reach neither the model nor any user view.

## How to get to it (user POV)

- Press ⌘⇧Space. The palette opens. Type, then press Enter. The answer appears in the palette, or in the widget card when the palette is hidden.
- Quit Engine and open it again (or the daemon restarts on its own), then type again: the conversation goes on.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS.

Steps:

- **Typed turn in the overlay (`F1.turn`, `F1.frames`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F1`.
  - The palette is filled with `hello engine` (placeholder `Ask Engine anything…`) and Enter is pressed.
  - Observe: `Engine heard: hello engine` is shown in the widget or palette. The frames are `session_ack`, `tool_call show_text`, `session_end`, with reason `completed`.
  - Evidence: the page that shows the answer, shot after the answer is on it: `F1/2-answer-card.png` (the widget card, the usual case) or `F1/2-answer-in-palette.png`; then the other page, `F1/3-palette-after-turn.png` or `F1/3-widget-after-turn.png`; `F1/ws-transcript.jsonl`.
- **Typed turn on the launched instance.**
  - Run `bun packages/e2e/src/verify/verify.ts turn "hello base"`.
  - Observe: `frames: session_ack -> show_text -> session_end` and `shown: Engine heard: hello base`, saved under `manual/`.
- **Restart (`F14.restart`, `F14.dismissed`, `F14.forgotten`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F14`.
  - It sends a turn, restarts the daemon, and sends a turn with no thread id.
  - Observe: the scripted model answers `History has 2 user messages.`, and `GET /memory/threads` lists one thread.
  - It then runs `packages/e2e/src/flows/one-conversation-forgotten.test.ts` and `apps/daemon/src/one-conversation-restart.daemon.test.ts`. Those cover a newer conversation that is forgotten on disk while the daemon is down (only the kept one reaches the model, and the forgotten words are in no view), and the dismissed thread being continued.
  - Evidence: `F14/ws-before-restart.jsonl`, `F14/ws-after-restart.jsonl`, `F14/threads-after-restart.json`, `F14/bun-test-output.txt`.

## Gotchas

- The answer may be shown in the widget card instead of the palette, depending on which window is visible. Check both.
- The product can no longer forget a whole conversation. A forgotten thread exists only as on-disk state left by an earlier version. The test writes that state into the data dir between two daemon runs, as an upgrade would find it. That is the only way to reach `F14.forgotten`.
- Facts drawn from a forgotten message stay in memory by design. Do not treat them as the forgotten conversation coming back.
