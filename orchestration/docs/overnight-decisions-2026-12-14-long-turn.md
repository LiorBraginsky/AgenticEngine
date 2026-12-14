# Agent decisions 2026-12-14: a long spoken turn stays one turn

- **Lane:** light (agent-chosen). Daemon only (`packages/daemon/src/voice/turn-taker.ts`); the
  messages to the overlay are unchanged, a long turn just arrives as one `user_turn`.
- **Decision:** speech longer than 30 s is no longer cut into 30 s turns. Every 30 s the part
  heard so far is transcribed in the background, cut at a quiet frame, and the texts are joined
  when the user stops. A turn is force-ended only after 5 minutes of unbroken speech (a VAD stuck
  on noise). Live captions no longer stop after 15 s.
- **Why:** Lior's live test: after about 30 s of talking Engine answered mid-phrase, the answer
  was cancelled and the phrase split in two; captions froze in the middle of a long phrase.
- **Unproven, Lior to check live:** talk for 40 to 60 s without a long pause: captions keep
  updating, Engine answers once, after you stop, and the answer covers the whole phrase. The seam
  between two parts may lose or double a word if there was no gap to cut at.
