# Spike: Engine as a voice front to a Claude Code session

Branch `spike/claude-code-voice-bridge`. **Never merges** (lane guard). Spec:
`orchestration/docs/specs/claude-code-voice-bridge.md` (on its own docs PR).

## What it is

`channel.ts` is a Claude Code **channel** (official research-preview contract): an MCP server
that Claude Code spawns over stdio. It pushes what Lior says into the running session, exposes one
`speak` tool so Claude can talk back, and relays tool-approval prompts. Engine reaches it over
`127.0.0.1` with a bearer token from `~/.agentic-engine/cc-bridge.json` (mode 0600). Any request
with an `Origin` header or a non-local `Host` is refused.

`voice-client.ts` is a terminal stand-in for Engine's voice pipeline: each typed line is a
transcript, every `speak` is printed and, on macOS, spoken with `say`.

## Try it on the Mac (about 3 minutes)

Needs Claude Code ≥ 2.1.234 signed in with your claude.ai account, and bun.

```bash
mkdir -p ~/cc-voice-test && cd ~/cc-voice-test
cat > .mcp.json <<'EOF'
{ "mcpServers": { "engine-voice": { "command": "bun",
  "args": ["<path to AgenticEngine>/spikes/claude-code-bridge/channel.ts"] } } }
EOF
# --rc also puts the session on claude.ai/code and the Claude phone app
claude --rc --dangerously-load-development-channels server:engine-voice
```

Answer the three start dialogs (trust folder, use MCP server, "I am using this for local
development"). In a second terminal:

```bash
cd <path to AgenticEngine> && bun spikes/claude-code-bridge/voice-client.ts
```

Type `привіт, що в цій папці?`. Expected: the Claude Code terminal shows
`← engine-voice: …`, Claude works, then calls `speak`; your Mac says the short answer.
Ask it to create a file: the approval prompt is spoken; type `так` to allow.

## What was proven here (Linux container)

- `bun test spikes/` (4 tests): the real `channel.ts` child, driven as Claude Code drives it
  (JSON-RPC on stdio) and as Engine drives it (HTTP + SSE): capabilities, `speak` → SSE,
  utterance → `notifications/claude/channel`, permission prompt → SSE, verdict only for an
  issued id and only once, 401 without token, 403 with Origin or foreign Host, 0600 token file.

## Not proven (needs the Mac demo)

- A real Claude Code session registering this **custom** channel with the development flag
  (the container's nested `claude` has no claude.ai login, so it stopped at the login screen).
- That Claude reliably calls `speak` at the end of each turn from the server `instructions` alone.
- Latency from utterance to spoken answer; how long answers feel by voice.
- Whether `--rc` and a development channel work together in one session.

## Learning note

1. There is **no public API for the claude.ai project chat** (Projects are a claude.ai/desktop/
   mobile surface only; not in the CLI). So "Engine talks to our project coordinator" has no clean
   path today. Fallbacks are computer use on the desktop app, or a reverse-engineered sessions
   API; both are fragile, the second also risky for the account.
2. There **is** an official, documented push-and-reply contract into a **local** Claude Code
   session: channels. It fits Engine exactly (Telegram/iMessage bridges are built the same way),
   carries permission prompts, and is ~250 lines with no new dependency.
3. Custom channels need `--dangerously-load-development-channels` during the preview and an
   interactive session (`-p` and the Agent SDK ignore the flag). Fine for Lior's own Mac; not
   shippable to users until the contract leaves preview or we publish to an allowlisted
   marketplace.
4. Remote Control (`--rc`) makes that same local session visible on claude.ai and the phone, and
   cross-session messaging lets it message other sessions, including cloud ones (one-way). That
   is the bridge toward the project chat.
5. Voice approval of tool use is powerful and risky; the spike forwards it only to the token-gated
   loopback client. The product version must put it under ADR-0022's approval rules.
