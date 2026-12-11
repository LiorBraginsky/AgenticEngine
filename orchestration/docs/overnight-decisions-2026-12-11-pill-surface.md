# Overnight decisions 2026-12-11: one surface while the voice pill is up

Lior's live test (2026-12-11 01:05 Kyiv, screenshots in the project thread): during a voice
conversation the pill (variant B, captions), the widget's presence orb and the widget answer
card stacked on top of each other and repeated the same text.

## Decision: the pill is the only surface for spoken turns

- **What.** A spoken turn while the quick-voice pill is on screen shows no widget thinking card
  and no widget answer card (`shownInPill`, `apps/overlay/src/palette/routing.ts`). The pill's
  captions already show what was heard (`user_partial`), what Engine does (`activity`) and the
  answer sentence by sentence (`speak_text`). With no card, the widget window (and its orb)
  stays hidden.
- **Kept on the widget:** pickers and MCP App cards (they need its surface), and error/timeout/
  offline status cards (the pill does not say why a turn failed). A typed turn while the pill is
  up still gets its card. If the pill closes mid-turn, the answer goes to the card as before (the
  rule is checked when each card would show).
- **Lane:** light, agent-chosen. Overlay only: no daemon reply, wire frame or frozen surface
  changes; the decision uses state the overlay already owns (`quickRef.isPill`).
- **Why not keep the card for long answers:** redesign v1 (approved 2026-12-10) makes the pill
  variant B the voice surface; a second card with the same words is the bug Lior reported.

## Unproven, needs Lior's demo (gate 1)

Only the routing rule has an automated test; the window behaviour is unproven on macOS.
Lior: start voice with the voice hotkey, say "Привіт", and check that only the pill shows (no
orb, no card under it) and that the answer appears in the pill's captions. Then expand the pill
to the palette (⌘⇧Space) and ask by voice again: the answer shows in the palette, not a card.

## Follow-ups

- Turns spoken in the pill are not recorded in the palette chat, so expanding the pill does not
  show them yet.
- If speech output fails (TTS error) the pill shows the error state, not the answer text.
