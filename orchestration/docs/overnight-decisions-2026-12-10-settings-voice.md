# Agent decisions, 2026-12-10: Settings → Voice, one universal default voice (WP3 part 3)

- **Product decision (Lior, 2026-12-10 15:17 Kyiv):** the default voice is ONE multilingual model,
  because the language can change mid-conversation and a per-language voice fetched later would
  not be ready. Default = `zonos3-mini`. This amends ADR-0020 decision 3: per-language voices stay
  possible as overrides only. Spec `orchestration/docs/specs/settings-voice-one-default.md`
  (accepted-by-agent on Lior's decision; fresh pre-mortem done, its 2 blockers fixed here).
- **Lane: heavy** (settings.json shape change + migration, daemon and worker and overlay).
- **Migration:** old `voice.tts {uk,en,ru}` → `{default, languages}`. The store always wrote all
  three, so values equal to the old defaults are dropped (those users get the universal voice);
  any other value stays as that language's override. A half-old object is refused (400), not
  silently stripped. `version` stays 1; a downgraded daemon uses its own old defaults.
- **Download:** like every default voice before it, zonos3-mini (1.4 GB) downloads when voice
  first loads. Users who had the old defaults get that download on their next voice start.
- **Fallback retry:** a voice that fails to load speaks with macOS `say` for now, and is no longer
  remembered as loaded: the worker reports `degraded`, the daemon asks again after 2 minutes (or at
  once when the voices change), so a voice downloaded meanwhile is picked up without a restart.
- **merge.ts:** per-language overrides merge per language (no ATOMIC entry); tested.

Unproven on a Mac (gate 1), please try: Settings → Voice shows one "Voice"; speak Ukrainian,
then switch to English and Russian in the same conversation (one voice, right pronunciation?);
"+ Add language" → Українська → Holos, then Remove. Without AGENTIC_ZONOS_REF_AUDIO the preset
voice shipped with the weights is used; the product's own voice is a later step. Shots: project
files `ui-redesign/wp3/voice/`.
