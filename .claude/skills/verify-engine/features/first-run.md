# First run

On first launch, onboarding asks which languages the user speaks, who does the thinking, how Engine
should look and which colour its windows wear, and shows the two shortcuts that call it. Continue on the
language step turns voice on; Skip before it leaves voice as it was. Start is always open: it opens the
palette, never the microphone.
A model key typed into Settings is stored in the Keychain and never written to disk.

## Sub-features

- `F2.onboarding`: welcome, languages (`en` plus an added one), thinking model, look, colour, shortcuts, memory.
- `F2.languages`: the languages picked are saved in `settings.json`.
- `F2.voice-on`: Continue on the language step turns voice on, and the microphone stays closed.
- `F2.shortcuts`: one step shows both shortcuts and asks for no main way.
- `F2.nothing-implied`: the thinking step picks no model for the user.
- `F2.key`: a key for a custom https model server is stored, and its state reads `present`. On disk it exists only in the Keychain (the fake one here). Provable on macOS only: elsewhere the daemon has no Keychain and answers 404.
- `F2.model-download` (manual): picking a model in onboarding and downloading it.

## How to get to it (user POV)

- Start Engine with an empty data dir. The onboarding card opens in the widget window.
- Use Settings → Models → Connect a service → Your own server to add a server; its page takes its key.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS. The flow's instance has no `engine.ui.onboarded` flag.

Steps:

- **Onboarding (`F2.onboarding`, `F2.languages`, `F2.voice-on`, `F2.shortcuts`, `F2.nothing-implied`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F2`.
  - It clicks `.ob-next` on the welcome step, then `.ob-add` and `.ob-addlang[data-language="uk"]`. At the thinking step it picks nothing, then finishes the look step, leaves the colour step without a pick and passes the shortcuts step.
  - Observe: `settings.json` has the languages `uk` and `en`, and voice is enabled. Zero models are picked.
  - Evidence: `F2/1-welcome.png` … `F2/7-memory.png`, `F2/settings-after-onboarding.json`.
- **A key (`F2.key`).**
  - The flow saves an extra server `https://models.invalid/v1` with `PUT /settings`, then reads `GET /settings`.
  - Observe: its key `compat:remote` is `missing`.
  - It then sends `POST /settings/key` with a runtime-built fake value and the server's address.
  - Observe: the state reads back `present`.
  - Evidence: `F2/keys-before.json`, `F2/key-store-reply-states.json`.
- **Model download (`F2.model-download`).** Manual. Use a release checklist item (Settings → Models, download the smallest model, wait for 100%, run a turn on it).

## Gotchas

- Never click the provider tiles in onboarding. They can reach real vendors or a local model server on the default port.
- The scripted model on loopback needs no key, so the key path needs an https server. That server is never called, because it is not given any role.
- Model downloads go to a hard-coded Hugging Face address. There is no switch to redirect them, and the owner decided not to add one, so this stays manual.
- Continue on the language step starts the voice model download (`[voice-models] chosen in Settings, fetching if missing: …, pokka, …` in `F2/daemon.log`). Here it fails on purpose ("uv is not installed": the daemon's PATH has no `uv`), so nothing is fetched. A FAIL on `no real voice worker and no uv run under it` means that guard broke: stop and run `cleanup`.
