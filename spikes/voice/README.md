# Voice spike (roadmap Phase 1, ADR-0020)

Spike lane: this branch never merges to `main`. Synthetic memory only.

## What it is

A loopback-only test bench that compares realtime voice fronts with Claude as the brain:

- **OpenAI GPT-Live** over WebRTC with *client delegation*: GPT-Live talks, and when it delegates
  the page calls `ask_engine` (Claude) and sends the answer back with `session.commentary.append`.
- **Gemini Live** over a local WebSocket relay (the Google key stays on the server), with an
  `ask_engine` function tool answered by Claude on the server.
- The local pipeline (VAD + Whisper + TTS) comes later in this spike.

Per turn the page measures latency (your last voice frame → first assistant audio), barge-in stop
time, and brain time. Mark turns as understood/wrong and log echo by hand; download the JSON.

## Run

Keys live in the macOS Keychain (never in files):

```bash
security add-generic-password -s agentic-voice-spike -a openai -w
security add-generic-password -s agentic-voice-spike -a google -w
```

Claude uses the app's existing entry (`agentic-engine` / `ANTHROPIC_API_KEY`).

```bash
bun spikes/voice/server.ts
```

Open the printed `http://127.0.0.1:4317/#t=…` URL in Chrome (and later Safari / the Tauri shell).

Env overrides: `SPIKE_OPENAI_MODEL` (default `gpt-live-1.1`), `SPIKE_GEMINI_MODEL`
(`gemini-4-live`), `SPIKE_BRAIN_MODEL` (`claude-sonnet-5-5`), `SPIKE_PORT` (`4317`).

## Privacy

Audio is never written to disk or logged. Mic audio goes to the vendor under test only while a
session is open. The server checks Origin and a per-run token on every endpoint.
