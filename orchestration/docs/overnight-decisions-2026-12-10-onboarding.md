# Agent decisions, 2026-12-10: onboarding redesign + mode step (WP7, R-ONB / ONB-04)

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

- **Lane: light (agent-chosen, per Lior's standing "decide yourself"); the reviewer flagged it as
  maybe heavy.** Same kind of change as the hotkeys PR (#183): one more additive preference in
  settings.json, read by the shell. No new capability, endpoint, Tauri permission or kind of user
  data. It does flip `voice.enabled`, but only on the user's explicit pick, exactly like the
  existing Settings → Voice toggle; the macOS microphone prompt is unchanged (first use). The
  daemon ↔ shell boundary gets the producer → consumer test gate 2 asks for (below). Lior: if
  you want this re-done on the heavy lane, say so and it gets a spec + pre-mortem.
- **New setting `usage`: "keyboard" | "voice" | "both", default "both".** Top-level in
  settings.json (daemon schema `USAGE_MODES`). "both" is how the app behaved before, so an older
  file, or a user who skips onboarding, keeps both hotkeys. Additive: the old schema parses the new
  file (unknown keys are stripped) and the new schema parses old files (test in schema.test.ts).
- **The shell binds only the hotkeys the mode uses (hotkeys.rs).** Keyboard: only ⌘⇧Space.
  Voice only (with voice on): only ⌥⇧Space. The user is never left without a hotkey: if the
  voice hotkey cannot be registered, the palette hotkey is bound after all. Runtime state shared
  (gate 2): settings.json (daemon writes, shell reads), and `voice.enabled`.
- **Only choosing a mode is a pick (a click, or arrow keys as in any radio group); choosing
  Voice only or Both turns voice on (`voice.enabled = true`).** Continue and Skip write nothing,
  so clicking through never switches the microphone feature on or changes the hotkeys. The step
  shows Both (the daemon default; the board drew Keyboard) until the Engine answers (the widget retries while the daemon starts), then the
  Engine's stored mode, which is what the shell binds. When that mode uses voice but voice is
  off, the card says "Voice is off now. Click Voice only or Both to turn it on." (Review rounds
  pulled in opposite directions on auto-enabling; this keeps what you see equal to what is bound
  and makes turning voice on an explicit click.)
- **Who writes it.** The widget (onboarding) only reads settings (to show the user's real
  shortcuts); it hands the mode to main (`usage-chosen` event), which owns settings writes and may
  call `apply_hotkeys`. Main runs the presence write and the usage write one at a time
  (`createSerial`), so neither whole-object PUT undoes the other. First run can end before the
  daemon is up, so main retries with backoff for ~1 minute while the daemon is unreachable, and
  stops at once if it refuses (bad token, invalid settings).
- **Producer → consumer test (gate 2).** `store.test.ts` checks that the file SettingsStore writes
  equals `apps/overlay/src-tauri/fixtures/settings-daemon-written.json`, and the Rust test
  `reads_a_settings_file_the_daemon_wrote` parses that same fixture into Voice + the saved keys.
- **Voice only with voice turned off later binds ⌘⇧Space too** (the shell reads `voice.enabled`),
  so the user is never left with only a dead voice hotkey; Settings shows the palette row as in
  use. One owner for "voice on" vs Use belongs to the Settings content redesign (WP3).
- **Settings → Keyboard shortcuts → Use sets only the mode**; voice stays its own switch (Voice
  tab), so trying modes there never leaves voice on. Voice only with voice off keeps ⌘⇧Space.
- **Retries are short:** main retries the onboarding write at most 4 s apart (~70 s in all) and
  a newer pick retires an older loop (checked when the queued write runs). Accepted: a Settings
  save of a different Use inside that ≤4 s gap after the daemon comes up would be overwritten.
- **Accepted:** voice only releases ⌘⇧Space as soon as voice is on and its hotkey registers; if
  voice then fails at use (model not downloaded, microphone denied) the way back is the tray menu
  or Settings. The quick setup ("Choose how I think") re-reads settings right before its own PUT,
  so it keeps main's usage write. The Settings window still saves on its own, outside main's write queue; its Save
  merges onto the latest server copy (merge.ts), so it keeps main's change unless the user edited
  the same field. If the daemon is unreachable for over ~1 minute after onboarding, the pick is
  dropped (logged here, not shown); the user can set Use in Settings.
- **Accepted (shell nits):** in voice only with the voice key owned by another app, each apply
  releases and re-binds the fallback ⌘⇧Space; and an invalid hand-edited palette key is not
  reported while the fallback binds the default.
- **Unproven in CI:** the Rust half of the producer → consumer test (`cargo test --lib hotkeys`,
  9 tests, passed locally on Linux) does not run in CI, which only runs `cargo check`/`clippy`.
  Adding `cargo test` to the Tauri job edits `.github/`, which is Lior's call.
- **Log file name** follows the existing per-topic pattern (`overnight-decisions-2026-12-10-*.md`,
  as hotkeys, quick-voice, connectors do).
- **Onboarding is now 4 steps (board R-ONB):** hello, mode + shortcuts (ONB-04), look, memory +
  "choose how I think". Built from the WP1 ds primitives, light and dark follow macOS.
  Deviation from the board: the look step keeps all four presences (Orb, Ember, Bit, Voice only);
  the board drew three. Dropping Bit from first run would hide a feature nobody asked to remove.
  The board's per-shortcut "Change" button is left out (R-ONB drew none); shortcuts change in Settings.
- **Unproven on macOS (gate 1).** Lior should check from a clean first run (delete the
  `onboarded` flag in the widget's localStorage or a fresh data dir): pick "Keyboard", finish,
  then ⌥⇧Space does nothing and ⌘⇧Space opens Engine. Settings → Keyboard shortcuts → Use shows
  "Keyboard"; switch to "Voice only", Save: ⌘⇧Space stops, ⌥⇧Space starts voice. Also look at
  the card in light and dark mode. Screenshots: project files ui-redesign/wp7-onboarding/.
