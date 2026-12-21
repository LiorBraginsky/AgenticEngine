# Engine verification map

This directory is the maintained source for verifying what an Engine user can do. Read this index
first, then follow the feature file for the area you are proving. Every critical flow id is listed
in exactly one feature file.

## Baseline preconditions

- macOS, bun 1.4.x, `python3` on PATH, Google Chrome (or `E2E_CHROMIUM_PATH` pointing at a Chromium).
- `bun install` has been run. The overlay is built by the harness on first use (`vite build`, cached per process).
- Nothing in this map uses port 7777, `~/.agentic-engine`, the real Keychain or `.env` files. If a recipe seems to need one of them, stop: it is a manual item.
- `bun packages/e2e/src/verify/verify.ts launch` is running (in the background), and `doctor` is all PASS.

## Driving conventions

How `drive` starts its instances and delivers shell events is in `SKILL.md`, section Drive.

- The scripted model is the brain (`openai-compat:scripted-brain@scripted`). Each flow writes its own script, so the model's answer shows which history and which tools reached it.
- Overlay handles: placeholder text, ids, `data-*` attributes and `name=` attributes. Not CSS classes for layout and not positions.
- A key-like value is built at runtime (for example `["test","verify","not-a-real-key"].join("-")`) and never written as a literal.

## Proof and skip reporting

- A PASS needs the action plus a second view of the result: a file on disk, a `GET`, or what the model received.
- Which files hold that proof for each kind of flow is in `SKILL.md`, section Evidence.
- `BLOCKED` means a precondition was missing (for example no `python3`, or no built app). The reason is printed. Never report a blocked flow as passed through another path.
- A manual item is reported as `MANUAL` with its recipe, not as passed.

## Feature entry contract

Each feature file has an H1, a paragraph, and exactly four H2s in this order:
1. `Sub-features`: ids with one line each.
2. `How to get to it (user POV)`.
3. `Driving it with verify.ts`: preconditions, then labeled steps, each with its command and its observable result.
4. `Gotchas`.

## Features

A new user-facing feature gets a new file in this folder with its flows, following the contract above, and a line below.

- [Conversation](./conversation.md): a typed turn with an answer, and one conversation across restarts.
- [First run](./first-run.md): onboarding, languages, voice left off, a key stored.
- [Memory](./memory.md): remember, recall in a new conversation, correct, forget.
- [Settings](./settings.md): change and read back, bad save refused, model change, Reset.
- [Voice](./voice.md): spoken turn, mute, voice off, goodbye by voice, reply language.
- [Connectors](./connectors.md): an MCP connector, read tools, actions behind Allow.
- [Rituals and cards](./rituals-and-cards.md): a ritual run in the same conversation, proactive cards.
- [Access](./access.md): the token and Origin gates on every route and socket.
- [External agents](./external-agents.md): the coding-agent bridge, off by default.
- [Built app](./built-app.md): the daemon executable the Mac app bundles.
