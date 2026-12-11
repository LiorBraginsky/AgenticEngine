# Overnight decisions 2026-12-11: live voice tests

Lior (2026-12-11 01:14 Kyiv): the tests we set up do not catch what he finds in five minutes of
live use; wants scripted tests that are live (models really hear and answer, the chain is followed
step by step). Agent decided alone (standing "decide yourself" of 2026-12-09).

| Decision | Why | What Lior should check |
| --- | --- | --- |
| Light lane (agent-chosen): test code only, no product code, no `.github`, no frozen surface. | Changes only `packages/e2e`, one script, one package.json script. | Nothing to approve. |
| Only the mic **device** is faked (an init script answers getUserMedia with a WebAudio stream). Everything after it is the overlay's real capture code. | BlackHole needs an install and a routing change on his Mac; the in-page stream tests the same code path and also runs in CI. | The physical mic + permission prompt stay in his live checklist. |
| The live suite runs the daemon with his real HOME (Keychain, HF and uv caches) but a throwaway data dir; settings.json is copied, never written. `stop()` removes only the scratch dir. | The Keychain and the model cache are what the app really uses; a fake HOME would hide the "which key / which model" bugs. | `~/.agentic-engine` is untouched after a run (mtime of settings.json). |
| Model downloads are off unless `--allow-downloads`. | His disk was filling up (2026-12-10). | — |
| Voice quality is judged by re-hearing: the reply audio goes back through the STT model and must match the words (≥ 50%). | An objective, repeatable "can anyone follow this voice" check without a human ear. | Listen to `*-reply.wav` once to see if the threshold matches his ear. |
| macOS CI (PR 203) is not counted as a gate: its jobs never got a runner (GitHub capacity annotation, cancelled after 15 min, on every push). | Honest status; the live suite on his Mac is the macOS gate for now. | Whether to keep PR 203 open or retry later. |

Unproven until the first run on his Mac: the live suite itself (it was written in the cloud; the
CI part, `voice-chain.test.ts`, runs green).
