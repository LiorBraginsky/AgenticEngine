# Decisions 2026-12-12: live captions without re-reading the whole utterance

Lane light, chosen by the agent (daemon turn taker only; wire, overlay and worker unchanged).
Lior's decision (2026-12-12): re-transcribing the growing utterance every second is not
acceptable.

- A caption transcribes only its open window. A window that reaches 3 s is closed at the quietest
  frame of its last second, its text is kept, the next window starts there. A continued turn
  shows the text already heard and transcribes only the new audio.
- The turn itself is still transcribed whole, once, at its end: what the brain gets is unchanged.
- Measured (audio handed to STT for captions, steady speech): 10 s of speech 46 s → 18 s,
  15 s of speech 108 s → 28 s; the longest single caption request 14 s → 3 s.
- Not chosen: true streaming STT. The default STT (Parakeet through transformers) has no
  streaming decode; it would mean another engine, which cannot be judged without the Mac.
- Unproven on macOS. Lior to check: captions in the pill still follow speech about once a
  second in a long phrase; words at a window seam (every ~3 s) may differ from the final text,
  which replaces the caption when the turn ends.
