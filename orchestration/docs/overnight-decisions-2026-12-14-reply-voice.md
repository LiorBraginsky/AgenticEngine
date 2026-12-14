# Agent decisions 2026-12-14: reply voice on a switch to Russian

- **Lane:** light (agent-chosen; Lior was testing live). No frozen surface, no security surface.
- **Decision:** the language of a text (a reply sentence, a transcript, an announcement) is told
  by one function, `identifyLang` in `packages/daemon/src/voice/text.ts`: the alphabets of the
  languages rule out what the text cannot be, a statistical identifier (`tinyld`) decides the
  rest when it is clear, and a text that could be either keeps a language the conversation was
  in. The worker no longer guesses the language of a transcript: a model without language id
  answers `lang: ""` and the daemon tells it.
- **Why:** Lior's live test: uk → en → ru in one conversation, the first Russian reply started in
  the Ukrainian voice. The STT (trained without Russian) heard the turn as Ukrainian and most
  Russian sentences have none of the four letters the old rule went by.
- **New dependency:** `tinyld` 1.3.4 (MIT, no dependencies, pure JS, last release 2024-01).
  Loaded when voice is first used: about 0.1 s and 40 MB.
- **Review:** three separate passes. A sweep of 2610 voiced sentences against `main` (stable
  and switching conversations, three kinds of STT): wrong 424 → 212, and in that sweep no sentence `main`
  got right is wrong now. Known miss outside it: a word the identifier wrongly holds to be of
  one language only ("отець" is read as Russian). After a uk → ru switch heard by an STT that names no language: 67 → 19
  wrong of 116.
- **Trade-off:** a text that could be either language follows the conversation's languages, no
  longer a fixed Ukrainian default. After ru → en, an ambiguous Ukrainian sentence gets the
  Russian voice until a clear one comes; the mirror case (ru → en → ru) is now right.
- **Unproven, Lior to check live:** uk → en → ru → uk in one conversation, each reply spoken by its
  own voice from the first sentence. Known limit: short Russian sentences with no letter or word
  that tells them from Ukrainian ("Да, конечно.", "Привет!") are still read by the voice of the
  language heard; the next clear sentence switches.
