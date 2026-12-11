# Agent decisions 2026-12-11: voice per language without setup, download on choice

Lior, 2026-12-10 23:12Z: "per-language voices look weird, I want it automatic"; "a model must
download as soon as it is chosen in Settings, not when voice is first opened"; "the settings for
models and voices are still confusing". Lior asleep, standing "decide yourself".

| Decision | Why | What Lior should check |
|---|---|---|
| Lane: light (agent-chosen). No frozen surface, no new endpoint, no new stored data. | Daemon reacts to a settings save it already receives; overlay layout only. | — |
| A settings save that chooses a voice model not chosen before queues its download (plus the always-needed helpers) at once, voice on or off. Unrelated saves fetch nothing, so a failed download is not retried on every save. | Onboarding (PR 217) picks the models before Talk is chosen; the old path fetched only when voice started. Same downloader, same Hugging Face sources, same argv and env whitelist as the Download button: no new network capability. | Pick another voice in Settings → Voice; Voice models shows it downloading at once. |
| Voice section: one fixed row per language (Українська, English, Русский) showing the voice that speaks it now; no "default voice" picker and no "+ Add language". A row without a choice of its own shows the voice that fills in (tts.default). | Engine already picks the voice by the language of each reply; the screen now says so instead of asking the user to configure it. | Settings → Voice reads simply; speak UK then EN in one turn and hear the two voices. |
| Voice models panel: "Used now" first; every other model folded under "Other models (N) · X MB on this Mac". | The full list of eight models read as "all of these are needed". | — |

Unproven until Lior's live run: the download starting from a save on his Mac (unit and daemon
tests cover it with a fake downloader), and how the folded list reads.
