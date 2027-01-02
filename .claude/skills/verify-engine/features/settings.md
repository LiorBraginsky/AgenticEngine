# Settings

The user changes Engine in the Settings window. A change is saved at once, reads back the same
everywhere, and survives reopening. A bad save is refused and changes nothing. A new brain model
answers the next turn without a restart. Reset asks before it erases anything.

## Sub-features

- `F4.change`: a change in Settings (Look → pill position) is in `settings.json` and in `GET /settings`, and shows again when Settings is reopened.
- `F4.bad-save`: `PUT /settings` with an invalid value answers 400 and leaves `settings.json` unchanged.
- `F16.model`: a model added by name on the page of an own server and picked in Thinks is saved with no restart note, and the next typed turn goes to it.
- `F16.after-restart`: after a daemon restart, the new model is still the one used.
- `F11.ask`: General → `Reset Engine…` only asks. Nothing is erased yet.
- `F11.confirm`: `Erase and restart` asks the shell to wipe (`reset_engine`) once, then to restart (`finish_reset`).
- `F11.wipe` (manual): the shell's wipe of the data dir and of the Keychain items, then the restart into onboarding.

## How to get to it (user POV)

- Tray → Settings…, or ⌘, while the palette is open. The pages are General, Look, Voice and language, Memory, Permissions, Connectors, Models, Spending; Activity log and Licences open from rows on General, Limits for each kind of work from a row on Spending. ⌘F finds any setting by name.
- Models → the own server → type the name of a model → Add. Thinks opens: press the model to use it.
- General → `Reset Engine…` → `Erase and restart`.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS.

Steps:

- **Change and read back (`F4.change`, `F4.bad-save`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F4`.
  - It clicks the dashed spot `Bottom left` in the preview on the Look page.
  - Observe: `settings.json` and `GET /settings` both have `appearance.pill.position = "bottom-left"`. After a reload, the spot `Bottom left` is the pressed one.
  - It then sends `PUT /settings {"agent":"nope"}`. Observe: 400, and `settings.json` is byte for byte the same.
  - Evidence: `F4/1-look-before.png`, `F4/2-look-after-reopen.png`, `F4/bad-put.json`, `F4/data-settings.json`.
- **Ad hoc on the launched instance.** Run `bun packages/e2e/src/verify/verify.ts api GET /settings` or `bun packages/e2e/src/verify/verify.ts api PUT /settings '<full settings json>'`. The output is saved in `manual/`.
- **Model change (`F16.model`, `F16.after-restart`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F16`.
  - The scripted model answers `This is <model>.` The first turn gets `This is scripted-brain.`
  - It fills `input[name="server-model"]` on the page of the server `scripted` with `scripted-brain-two`, adds it, and presses its row in Thinks.
  - Observe: `settings.json` has the brain `…:scripted-brain-two@scripted`, there is no `[data-note="restart"]`, and `GET /settings/turns` reports no restart needed. The next turn gets `This is scripted-brain-two.`, and no `restart_daemon` was sent to the shell.
  - The flow then runs safety net S3 (`packages/e2e/src/safety-net/s3-settings.test.ts`) for the restart case.
  - Evidence: `F16/1-settings-brain-changed.png`, `F16/2-answer-from-the-new-model.png`, `F16/model-requests.json`.
- **Reset (`F11.ask`, `F11.confirm`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F11`.
  - Observe: after `Reset Engine…` there is no `reset_engine` call. After `Erase and restart`, there is exactly one `reset_engine`, then `finish_reset`.
  - Evidence: `F11/1-reset-asks.png`, `F11/shell-calls.json`.
- **Wipe (`F11.wipe`).** Manual, on a machine you can wipe: Reset in the built app. Engine comes back in onboarding, with an empty data dir and no stored keys.

## Gotchas

- Settings saves on change or blur, not with a Save button. Wait for the file, not for the UI.
- The Settings page shows `Engine connected` once it has read the daemon. Act only after that.
- Picking a model from a provider tile on the Models page can reach a real vendor. Use the page of the scripted server.
- In the stand-in, `reset_engine` is answered by the test. The wipe in `reset.rs` is never run here.
