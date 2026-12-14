# Agent decisions 2026-12-14: onboarding languages step

- **PR:** feat(onboarding): languages step with voice models, Change, Add language and Download.
- **Lane (agent-chosen):** light. Overlay only; it uses the existing `/settings/voice-models`
  routes (token + Origin already checked), no new endpoint, no frozen surface, no schema change.
- **Decisions:**
  - The step lists one model that listens (all languages, input never locked) and one row per
    language with its voice. English is the first row (Lior 2026-12-14); "Add language" adds more.
  - Rows show the models the Engine uses now. Only a model the user picked there (Change, or
    Download of the model shown) is written; a row left alone keeps the Engine's model. So an
    onboarding shown again never replaces stored models.
  - Moving on asks the Engine to download the STT, the listed languages' voices and the helpers.
  - The onboarding window is 520 wide (was 360) and goes back to 360 when it ends.
- **Unproven, needs Lior's demo (Tauri window, real downloads):**
  1. First run: step 3 shows "Listening" and "English" with model names and sizes within a second or two.
  2. Download on a row shows a moving bar with "x of y", then "On this Mac".
  3. Change opens the model list in the widget window and the pick sticks.
  4. Add language adds Українська; Continue; `logs/daemon.log` shows the downloads queued.
  5. After Start, the first Talk does not wait for a download.
  6. After onboarding, answer cards are the usual width and sit at the right edge.
