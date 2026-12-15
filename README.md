# AgenticEngine

> **A voice companion that closes your tasks.**
> Talk to it like a person. It remembers what you owe, prepares the next step while you are away,
> and brings it back when you can act. Widgets are its hands.

**Status (December 2026):** working prototype on macOS. Text conversation with real Claude replies
and a complete, transparent memory system (threads, stable facts, local hybrid retrieval, "forget"
that really forgets). Voice, the daily loop, MCP Apps widgets and installable packaging are next.

## Read first

| Doc | What it answers |
|---|---|
| [ADRs](orchestration/docs/adr/README.md) | Current architecture decisions. |
| [Known gotchas](GOTCHAS.md) | Engineering pitfalls. |
| [Running](RUNNING.md) | How to run, test and debug. |

## Repository

| Path | What |
|---|---|
| `packages/daemon` | The Engine (Bun, TypeScript): WebSocket + HTTP on `127.0.0.1:7777`, providers, memory, secrets |
| `packages/protocol` | Zod schemas for the host ↔ Engine protocol |
| `apps/overlay` | The Mac host (Tauri 2): input panel, widgets, Memory window, tray |
| `orchestration/` | Product docs, ADRs and the development process |

## Quick start (macOS)

```bash
bun install
bun test && bun run lint:strict && bun run typecheck   # the quality gates
bun run --cwd packages/daemon keychain-set             # once: store ANTHROPIC_API_KEY in the Keychain
LLM_PROVIDER=anthropic-api bun run --cwd packages/daemon dev   # terminal A: the Engine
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
