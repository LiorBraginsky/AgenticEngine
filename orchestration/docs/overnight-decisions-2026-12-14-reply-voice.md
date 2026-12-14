# Agent decisions 2026-12-14: reply voice on a switch to Russian

- **Lane:** light (agent-chosen; Lior was testing live). No frozen surface, no security surface.
- **Decision:** the language of a text (a reply sentence, a transcript, an announcement) is told
  by one statistical identifier (`identifyLang` in `packages/daemon/src/voice/text.ts`, on the
  `tinyld` package) instead of two copies of a letter list (і/ї/є/ґ vs ы/э/ъ/ё). A text that could
  be either language keeps a language the conversation was in. The worker no longer guesses the
  language of a transcript: a model without language id answers `lang: ""` and the daemon tells it.
- **Why:** Lior's live test: uk → en → ru in one conversation, the first Russian reply started in
  the Ukrainian voice. The STT (trained without Russian) heard the turn as Ukrainian and most
  Russian sentences have none of the four telling letters.
- **New dependency:** `tinyld` 1.3.4 (MIT, no dependencies, pure JS, last release 2024-01).
- **Unproven, Lior to check live:** uk → en → ru → uk in one conversation, each reply spoken by its
  own voice from the first sentence. Known limit: a first sentence that is a word of both
  languages ("Готово.", "Давай.") is still read by the voice of the language heard.
