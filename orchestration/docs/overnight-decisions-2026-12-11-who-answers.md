# Agent decisions, 2026-12-11 night: who answers each turn (PR 214)

Lior was going to sleep and said to decide alone. Lane: **light**, chosen by the agent. The PR
touches settings HTTP routes and the voice worker's event lines, but no frozen surface, no
auth model change and no schema migration.

| Decision | Why | What Lior should check or demo |
|---|---|---|
| New **turn trace**: `[turn]` lines in daemon.log, plus `<dataDir>/logs/turns.log` (JSONL, owner-only) | The 2026-12-10 live test: the mock answered for hours and no log said so. Stores a **new kind of user data**: model ids, languages, timings, error codes. Never what was said. | `tail -f ~/.agentic-engine/logs/turns.log` while talking. Every turn should show heard / answered / spoken. |
| New endpoint `GET /settings/turns` | The Model tab polls it every 3 s. `GET /settings` reads the Keychain once per key, so it is too heavy to poll. Same handler as the other settings routes: Host, Origin allowlist and token. | Settings → Model → "Who answers you". |
| New endpoint `POST /settings/voice-models/remove` | ~9 GB of voice models nobody used, and no way to remove them in the app. It deletes only `<HF cache>/models--<catalogue repo>`, and the path comes from the catalogue, never from the request. It refuses a model in use, the helpers, the built-in voice, and anything downloading. Two clicks in the UI. | Remove the models not in use (checklist in the PR). |
| Default brain: `claude-sonnet-4-6` → `claude-sonnet-5-5` | Newer, and cheaper in cost.ts ($2/$10 vs $3/$15 per MTok). It applies only where `models.brain` is not set (the Claude quick-setup choice). | Ask Engine something: the Model tab should say claude-sonnet-5-5 (Anthropic). |
| Default voices: each language gets its own voice again (uk Holos, en Kokoro, ru Qwen3-TTS), and the macOS voice fills gaps; ZONOS3-Mini is no longer the default | Lior heard ZONOS3-Mini (English preset) and found it awful. No open model speaks uk/en/ru equally well, so we go back to one voice per language. This reverses the 2026-12-10 "one voice for every language" default, which was only possible with ZONOS. **Existing settings files are not migrated**: Lior sets his voices in Voice → Voice per language. | Pick Holos / Kokoro / Qwen3 per language and judge them. If one voice for all languages is still the goal, we need to find and test a better multilingual model. |
| Parakeet (UK) catalogue patterns now match the repo's real files | The catalogue asked for `special_tokens_map.json` and `vocab*`, which that repo does not have, so the download always "failed" even though the model was on disk. | The Parakeet row says "✓ On this Mac". |

Unproven until Lior's run: everything visible in the UI, and the voice fallback trace on a real worker.
