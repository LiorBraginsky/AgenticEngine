# Settings Voice: one default voice, per-language overrides (WP3 part 3)

Status: accepted-by-agent 2026-12-10. Product decision by Lior, 2026-12-10 15:17 Kyiv: the default
voice must be ONE universal multilingual model, because the language can change in the middle of a
conversation and a per-language voice fetched later would not be ready then. This amends ADR-0020
decision 3 (one voice per reply language): per-language voices stay possible, as overrides only.
Board SET-08 (approved 2026-12-10). Lane: heavy (settings.json shape change with a migration).

> **Amended 2026-12-10 ~23:00 UTC (PR 214, accepted-by-agent).** Lior's live test: ZONOS3-Mini,
> the only universal voice (English preset), sounded awful, and he asked for the voice to follow
> the detected language automatically. New defaults: `languages` = `{ uk: holos-uk, en: kokoro-en,
> ru: qwen3-tts-ru }` (a voice made for each language), `default` = `macos-say` (fills a language
> with no voice of its own). The migration now keeps every old per-language value instead of
> dropping the old defaults. The concern behind the universal voice (a voice fetched only when
> the language switches would not be ready) is answered by downloading chosen voices when they
> are saved, not when voice starts (follow-up PR). The shape `{ default, languages }` is unchanged.

## Problem

`voice.tts` in settings.json is `{ uk, en, ru }`: three voices, one per reply language, always all
three. The Voice section shows three popups. Lior asked for one STT and one voice, with
"+ Add language" only for someone who wants a different voice for one language (SET-08).

## Change

1. **Schema** (`packages/daemon/src/settings/schema.ts`). `voice.tts` becomes
   `{ default: <tts id that speaks every voice language>, languages: { uk?, en?, ru? } }`.
   `languages` holds only the overrides; each id must speak its language (same check as today).
   `default` must speak uk, en and ru. Default value: `zonos3-mini` (the only local voice that
   speaks all three; catalogue `isDefault` moves to it, and the per-language rows lose it).
2. **Migration on parse** (`z.preprocess`, same file). A `tts` object that has none of `default`
   / `languages` but has `uk` / `en` / `ru` keys is the old shape. The store always wrote all
   three keys, so an old file can't tell a chosen voice from a default one. Rule: a key whose value
   is the OLD default for that language (holos-uk, kokoro-en, qwen3-tts-ru) is dropped; any other
   value was a real choice and becomes an override. So `{ default: "zonos3-mini", languages:
   { <only the changed keys> } }`: every user who never touched the voices gets the universal one.
   A missing `tts` gives `{ default: "zonos3-mini", languages: {} }`. `version` stays 1: an older
   daemon reading a new file strips the unknown keys and uses its own defaults (no load error).
3. **One resolver** (`resolveTts` in `catalog.ts`): language → `languages[lang] ?? default`.
   index.ts's VoiceHub `settings()` getter and `GET /settings/voice-models` `inUse` use it. The
   worker protocol (`load { stt, tts: {uk,en,ru} }`) and the VoiceHub / session code are unchanged.
4. **Overlay** (`apps/overlay/src/settings`). Types follow the new shape. The Voice section shows:
   Voice on/off, Reply language; "Default models": Speech recognition, Voice (every language);
   "Voice per language": one row per override with a Remove, and "+ Add language" (a popup of
   the languages without an override, then that language's voices). "Models on this Mac" (the
   download panel) stays as it is; its "+ Add model" catalogue search is a follow-up.

## Shared runtime state

- settings.json on disk: written by the daemon only (store.ts); read by the daemon and, for
  hotkeys only, by the Tauri shell (lib.rs reads `hotkeys`, never `voice`).
- `GET/PUT /settings`: the overlay sends the whole settings object built by merge.ts on the
  latest copy. merge.ts merges `voice.tts.languages` per language: a removed override is
  `undefined` in the draft, differs from the base and wins (JSON drops it), while a change another
  window made to a different language is kept. No ATOMIC entry needed (tested).
- VoiceHub reads `settings()` on each voice_start/prewarm; the resolved map has the same type
  as before, so the worker cache key (worker-host.ts) changes only when a voice really changes.

## Failure modes

- zonos3-mini not downloaded (1.4 GB): like every default voice before it, the first voice load
  downloads it (mlx-audio `load`), so users who had the old defaults wait for that download on
  their next voice start. Only if the load fails (offline, no memory) does the worker fall back to
  macOS `say`; it then reports `degraded` and the daemon tries again at most every 2 minutes.
- Language per sentence: ZONOS3 reads the language from the text itself. mlx-audio's `lang_code`
  only picks its English number normalizer, which the worker already turns off for uk/ru
  (checked in mlx-audio 0.6.6 `tts/models/zonos3/model.py`). Quality across uk/en/ru and mixed
  sentences is unproven until Lior's Mac check.
- Voice identity: without AGENTIC_ZONOS_REF_AUDIO the preset voice shipped with the Apache-2.0
  weights is used. The product's own voice (one we have the rights to) is a later step.
- An override for a language its voice does not speak: rejected by PUT (400), as today.
- Downgrade to an older daemon: voices fall back to that daemon's defaults; nothing breaks.

## Tests

- Old-shape file with the old defaults parses to `{ default: "zonos3-mini", languages: {} }`; one
  with a changed voice keeps just that voice as an override (old-schema parse tests).
- A new file round-trips; `default` that does not speak a language is rejected; an override in
  the wrong language is rejected.
- `resolveTts` covers override and fallback; index.ts path: a settings file with an override
  reaches the VoiceHub's load config (producer → consumer).
- merge.ts: removing an override stays removed while another language changed elsewhere is kept.
- Overlay: Voice section adds and removes an override; the draft has the new shape.

## Not in scope

"+ Add model" searchable catalogue (SET-08) and the multilingual voice quality itself (Lior's Mac
check: `packages/voice-worker/smoke.py` with zonos3-mini).
