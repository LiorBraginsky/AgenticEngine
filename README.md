<div align="center">
<img src="docs/images/orb.webp" width="200" alt="The Engine orb, moving as it listens">
<h1>Engine</h1>
<p><b>A voice companion for your Mac that remembers you, works in the background and leaves you in control.</b><br>
Open source. Works with cloud or local models. Speech recognition and voices run on your Mac unless you choose a cloud service.</p>
<p><a href="#what-it-does">What it does</a> · <a href="#how-it-is-built">How it is built</a> · <a href="#run-it">Run it</a> · <a href="#what-comes-next">What comes next</a></p>
<img src="docs/images/hero.webp" width="900" alt="An Engine conversation with two background tasks, and a card that asks before saving a file">
</div>

Press a shortcut and talk, or type. Engine answers in a small window over whatever you are doing. Give it a longer job and it carries on in the background while you keep talking, then comes back with the result or a question.

> **Status, December 2026:** an early prototype for macOS, under daily development. There is no ready-made download yet, so you build it from source.

## What it does

<table><tr valign="top">
<td width="33%"><img src="docs/images/voice.webp" width="400" alt="The orb speaking an answer, with captions below it"><br><b>Talks with you.</b><br>You can interrupt an answer, switch language in the middle of a conversation, or say goodbye to end it. It understands 40 languages. English is the default voice and you add others. Pick who speaks and how fast.</td>
<td width="33%"><img src="docs/images/tasks.webp" width="400" alt="A task asking to save a file, with Deny, Always allow and Allow once"><br><b>Finishes tasks in the background.</b><br>A task can search the web if your model supports it, read pages, work with files, run commands and use your connected services. You see every step and an approximate cost. It asks before it touches a folder you have not allowed. Inside allowed folders, Auto mode works on its own and Manual mode asks before every change. Bypass, which you turn on yourself after a warning, does not stop to ask about folders or changes.</td>
<td width="33%"><img src="docs/images/memory.webp" width="400" alt="The list of facts Engine remembers, each with Edit and Forget"><br><b>Remembers, in the open.</b><br>There is one ongoing conversation, and the facts Engine keeps are a list you can read, edit and delete. Finding the right memory happens on your Mac. What is found goes to the model you chose.</td>
</tr></table>

- **Voice, set up your way.** Easy picks free models that run on your Mac. Manual lets you choose one for each language, such as Pokka, which speaks 21 languages, or [Engine Parakeet](https://huggingface.co/libradev/engine-parakeet), a speech recognition model we fine-tuned for nine. Cloud, the newest and least tested option, uses OpenAI, Grok, Google, ElevenLabs, Soniox or Deepgram with your own key.
- **Any model.** Anthropic, OpenAI, Google, OpenRouter or any compatible server, with your own key. Or run local: Engine has its own local model server and also finds Ollama and LM Studio.
- **Connectors.** Any [MCP](https://modelcontextprotocol.io) server plugs in, with a built-in list that includes GitHub, Notion, Linear, Jira and Stripe. Services can show their own cards through MCP Apps.
- **Rituals.** Check-ins at the times you choose. Engine speaks first only if you let it.

## How it is built
```mermaid
flowchart LR
  you((You)) <--> host["Mac app<br/>Tauri 2, Rust, TypeScript"]
  host <-->|"WebSocket + HTTP, 127.0.0.1 only"| engine["Engine daemon<br/>Bun, TypeScript"]
  engine <--> voice["Voice worker<br/>Python, MLX"]
  engine <--> store[("SQLite<br/>memory, tasks")]
  engine <--> models["Models<br/>cloud or local"]
  engine <--> mcp["MCP connectors"]
```
- **Permission is code, not a prompt.** One function decides about every step of a task right before it runs, and text from a web page or a connector is treated as untrusted. In the default mode commands run in a macOS sandbox, limited to the folder you allowed. The limits are written down in [SECURITY.md](SECURITY.md).
- **Tasks survive a restart.** Each step is saved before it runs. After a crash Engine repeats only what is safe to repeat.
- **The architecture is a test.** Dependencies point one way: apps, domains, kernel, contracts. A [test](packages/e2e/src/arch) fails the build when new code breaks that, and the [map](ARCHITECTURE.md) is generated from the code.
- **Tested as a user would use it.** End-to-end tests drive the app's real pages in Chromium against a real daemon and a scripted model.

See it step by step in [How Engine works](docs/how-it-works.md). Decisions and their reasons are in the [ADRs](orchestration/docs/adr/README.md). Hard-won lessons are in [GOTCHAS.md](GOTCHAS.md).

## Run it
You need a Mac with Apple silicon and macOS 14 or newer, [Bun](https://bun.sh) 1.4, Rust, the Xcode command line tools and `uv` for voice.
```bash
git clone https://github.com/LiorBraginsky/AgenticEngine.git && cd AgenticEngine
bun install --frozen-lockfile
bun run build:app
open apps/overlay/src-tauri/target/release/bundle/macos/Engine.app
```

The first run asks for your languages, which turns voice on, then for a model, a look and a colour, shows the two shortcuts, and asks what to remember. Then press `⌘⇧Space` to type, or `⌃⌘O` to talk. Voice models are a download of several GB. Development, tests and logs: [RUNNING.md](RUNNING.md).

## What comes next
Not in Engine yet: seeing the screen and using the Mac for you, a signed app you can simply download, and later a phone and cloud version.

Engine is open source under the [Apache 2.0](LICENSE) license, except the characters: the forest spirit, the pixel mage and the chibi belong to their author and may be used only as part of Engine, see [NOTICE](NOTICE).
