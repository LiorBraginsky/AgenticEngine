# AgenticEngine Mac host (overlay)

The Mac host for AgenticEngine (Tauri v2). Today: a global hotkey opens a text input panel; the
Engine's answer renders in a widget window; the tray opens the Memory window.

## Prerequisites

- Rust toolchain (`rustup`), needed to compile the Tauri shell.
- Bun 1.x.
- From the repo root: `bun install`.

## Run (development)

Terminal A, the Engine:
```
cd apps/daemon && bun run dev        # add LLM_PROVIDER=anthropic-api for real replies
```
Terminal B, the host:
```
cd apps/overlay && bun run tauri dev
```
The Vite dev server is pinned to port **1420** (`vite.config.ts`, `strictPort: true`) because
a dev daemon (`bun run dev`, which sets `AGENTIC_ENV=dev`) allows `http://localhost:1420` as an
Origin (`packages/kernel/src/http/origin.ts`); another port gets a 403 on the WebSocket upgrade.
The packaged app's daemon never allows it. `predev` frees port 1420 if an old Vite process
is still holding it.

## Build

From the repo root:
```
bun run build:app
```
The `.app` lands in `src-tauri/target/release/bundle/macos/`. It bundles the Engine as a sidecar
(`Contents/MacOS/agentic-daemon`), starts it on launch and stops it on quit; see
`src-tauri/src/sidecar.rs` and `RUNNING.md` ("Build the Mac app") at the repo root.
A plain `bun run tauri build` still works and makes an `.app` without the Engine.

## macOS Accessibility permission (required for the global hotkey)

The hotkey (`⌘⇧Space`) needs Accessibility access: System Settings → Privacy & Security →
Accessibility → add your terminal (for `tauri dev`) or `overlay.app` (for the build) and enable it.
Re-grant after switching terminals or renaming the app.

## Structure

| Path | What |
|---|---|
| `src/main.ts` | Input panel, session handling, widget routing |
| `src/ws/` | Persistent WebSocket connection manager (token + reconnect) |
| `src/widgets/`, `src/widget.ts` | Widget window rendering (to be replaced by MCP Apps iframes) |
| `src/memory/`, `src/memory.ts` | Memory window (view / edit / forget) |
| `src-tauri/` | Rust shell: windows, tray, global hotkey, token read |

Two windows: `main` (input panel, owns the WebSocket) and `widget` (content-sized, always on top,
no WebSocket). They talk through Tauri events, which are not part of the Engine protocol.

## Origins (allowlist: `packages/kernel/src/http/origin.ts`)

| Context | Origin | Allowed |
|---|---|---|
| `tauri dev` | `http://localhost:1420` | only a dev daemon (`AGENTIC_ENV=dev`) |
| built `.app` | `tauri://localhost` | yes |
