# Overnight decisions 2026-12-11: onboarding "Preferred language" step

Lior (live test, 2026-12-11 01:06 Kyiv): onboarding needs a Preferred language so the
recommended voice models download right away, not when Voice is first opened.

| Decision | Why | What Lior should check |
|---|---|---|
| Light lane, agent-chosen. Overlay only: no daemon or schema change; the pick goes through the existing `PUT /settings`. | Nothing frozen moves; the write path (widget → main `EV_USAGE_CHOSEN` → `writeEngineUsage`) already exists for the main-way step. | — |
| New step 3 of 5, "Which language do we speak?": Українська / English / Русский. Sets `voice.stt` to the pack's STT and `voice.tts.languages[lang]` to its voice. uk → Parakeet uk fine-tune + HolosTTS; en → Parakeet v3 multilingual + Kokoro; ru → Whisper turbo + Qwen3-TTS. | One STT + one voice per pick (Lior: no per-language arrays). These are the catalog's best per language. | That the three packs sound right. |
| `voice.replyLanguage` is NOT changed (stays "Same as I speak"). | Lior asked for auto-detect; locking replies to the picked language would answer Ukrainian to English speech. Input is never locked (ADR-0020 decision 4). | If you want "always reply in my language", it is still in Settings → Voice. |
| The pick is written when the user presses Continue on that step, not at Start. The system language is pre-selected; Continue confirms it, Skip on a pre-selection writes nothing (a language the user clicked is a pick and is kept). Picking a language also swaps the one shared STT (`voice.stt`). | Downloads can begin while the user is still on the next steps. A pre-selection that silently costs ~3 GB on Skip would be wrong. | — |
| Start does not resend a language already written on its step (would undo a model changed in Settings meanwhile). | Review nit. | — |
| Download on save is the Engine's job (settings thread's follow-up PR). Until that lands, this step only stores the choice and the models still download when voice first needs them. | Coordinator split the work; no second download path in the overlay. | **Unproven on macOS**: that the download starts right after Continue on the language step; that the WebView reports the system language (`navigator.languages`) for the pre-selection. |
