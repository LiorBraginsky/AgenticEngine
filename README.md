# AgenticEngine

> **A voice companion that closes your tasks.**
> Talk to it like a person. It remembers what you owe, prepares the next step while you are away,
> and brings it back when you can act. Widgets are its hands.

**Status (December 2026):** working prototype on macOS. Text conversation with real Claude replies and a
transparent memory system (threads, stable facts, local hybrid retrieval, facts you can edit and delete).
Voice, rituals (the daily loop), MCP Apps connectors and `.app` packaging have code; see the ADR table.

## Read first

| Doc | What it answers |
|---|---|
| [ADRs](orchestration/docs/adr/README.md), [architecture map](ARCHITECTURE.md) | Current architecture decisions; the structure as built (generated). |
| [Known gotchas](GOTCHAS.md) | Engineering pitfalls. |
| [Running](RUNNING.md) | How to run, test and debug. |

## Repository

| Path | What |
|---|---|
| `apps/daemon` | The Engine (Bun, TypeScript): WebSocket + HTTP on `127.0.0.1:7777`; one folder per domain in `domains/` |
| `packages/` | `contracts` (route table, schemas), `kernel` (platform door, router), `daemon-client`, `protocol`, `voice-wire`, `voice-worker` |
| `apps/overlay` | The Mac host (Tauri 2): input panel, widgets, Memory window, tray |
| `orchestration/` | Architecture decision records (ADRs) |

## Quick start (macOS)

```bash
bun install
bun run check                                      # the quality gates: lint, typecheck, tests, build
bun run --cwd apps/daemon keychain-set             # once: store ANTHROPIC_API_KEY in the Keychain
LLM_PROVIDER=anthropic-api bun run --cwd apps/daemon dev   # terminal A: the Engine
bun run --cwd apps/overlay tauri dev                    # terminal B: the Mac host (needs Rust)
```
Press `⌘⇧Space` and type. Details and Accessibility permission: [apps/overlay/README.md](apps/overlay/README.md).

## Stack

TypeScript everywhere; Bun runtime; Tauri 2 for the Mac host; SQLite (+ FTS5) for memory; local
multilingual embeddings via `onnxruntime-web`; Claude via the Anthropic API today, any provider per
role next ([ADR-0019](orchestration/docs/adr/0019-model-roles-and-provider-layer.md)); MCP and MCP Apps
for tools and widgets ([ADR-0021](orchestration/docs/adr/0021-widgets-are-mcp-apps.md)).

## License

Apache 2.0 (see [LICENSE](LICENSE)).
