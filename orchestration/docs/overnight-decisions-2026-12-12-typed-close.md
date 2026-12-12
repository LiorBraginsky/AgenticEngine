# Decisions 2026-12-12: typed text closes the window

- Lane: heavy, chosen by the agent (a daemon reply the overlay acts on). Spec: last section of
  `specs/voice-end-conversation.md`, accepted-by-agent after a pre-mortem from a fresh agent
  (3 blockers, all decided in the spec: no close when a card or agent is left, own timer that
  typing cancels, nothing hidden during voice).
- No frozen surface changed: `session_end.reason` is an open string; the new value is
  `closed_by_request`. An overlay that does not know it stays open.
- `end_conversation` is now offered on every turn, not only during voice.
- Unproven, needs Lior's demo: type "можеш зачинитися" in the palette: a short goodbye, then
  the window hides after about 1.5 s; "закрий файл" or "дякую" alone does not close it; by
  voice the pill still closes as before.
- Also unproven (timer wiring in `main.ts` has no automated test): a click or a key in the
  palette, or a new conversation, within 1.5 s keeps the window; a proactive card that appears
  in that time stays; typed "close" while voice is on gets "say it aloud or use the voice
  hotkey" and nothing closes. Known gap: while voice is still loading its models the model may
  say the window closes and it stays open.
