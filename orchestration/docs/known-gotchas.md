---
title: Known gotchas
status: living-document
last-major-update: 2026-12-08
---

# Known gotchas

Engineering pitfalls we know about. Not product decisions (those are in [[open-questions]] and
ADRs). Numbers are stable because code comments cite them; new items get the next free number,
and removed numbers are not reused.

## Open

### Tools, widgets and sessions
| # | Gotcha | Note |
|---|---|---|
| 1 | Long-running tools give no progress feedback. | Needs a progress event; in voice, a short spoken "working on it". |
| 2 | Cancelling a widget does not abort work already in flight. | Pass an `AbortSignal` to model and tool calls; barge-in needs the same path. |
| 3 | Widgets cannot update partially (e.g. "3 of 10 done"). | MCP Apps tool-result updates; design with Phase 3. |
| 4 | No default timeout policy for tools and user-input widgets. | Suggested: 30 s tools, 5 min user input, per-tool override. |
| 5 | Parallel tool calls in one model step can race on shared state. | Document per-tool concurrency assumptions. |
| 9 | Models produce malformed tool calls. | Validate with Zod, return the error to the model, let it retry; never crash and never persist garbage keys. |
| 10 | A crashing MCP server must not crash the Engine. | Out-of-process servers; supervise and restart; surface a clear error card. |
| 23 | Several widgets compete for attention. | Cap visible widgets (3); in voice, the spoken line names which card matters. |
| 45 | One session at a time in the overlay (`inFlight` guard). | Real fix is concurrent sessions + background tasks + routing answers to widgets; do not patch by closing the input on submit. |

### Errors and providers
| # | Gotcha | Note |
|---|---|---|
| 6 | Invalid or expired API key. | Clear error card + "enter a new key" in settings, per provider. |
| 7 | Provider rate limits. | Back off; degrade to a cheaper role mapping ([[adr/0019-model-roles-and-provider-layer]]). |
| 8 | Network down. | Local voice + memory keep working; queue overnight jobs; say honestly what is unavailable. |
| 35 | Consumer-subscription OAuth tokens (e.g. Claude Code's) must never be reused by the app. | Vendor-prohibited and server-enforced. Official API keys only. |
| 38 | `.env` keys load in `bun run dev` but not in a packaged app. | Production keys come from the Keychain only. |
| 42 | Replies arrive only after full generation (no streaming); the overlay handshake timeout is 30 s as a stopgap. | Fixed by streaming in Phase 2: ack immediately, stream text. |
| 43 | No "thinking" feedback while the model works. | Voice state `thinking` + presence animation (Phase 4). |

### Long sessions
| # | Gotcha | Note |
|---|---|---|
| 29 | Long conversations overflow the model context. | Needs compaction (summarize-and-keep-archive); open voice sessions make this urgent. |
| 30 | In-memory session state grows with long or many sessions. | Cap, evict idle sessions, persist resumable state. |

### Voice (new)
| # | Gotcha | Note |
|---|---|---|
| 48 | Echo: the agent hears itself through laptop speakers and interrupts itself. | Needs echo cancellation in the host; prove in the Phase 1 spike. |
| 49 | False barge-in from background noise or the user's "mm-hm". | Tune VAD; ignore short backchannels; test in noisy rooms. |
| 50 | Mixed-language speech (Ukrainian with English terms) breaks STT or language detection. | Include mixed EN/UK/RU samples in the voice eval. |
| 51 | Microphone permission denied or revoked on macOS. | Detect, explain, fall back to text; never loop permission prompts. |
| 52 | Speaking aloud in the wrong context (call, shared screen, open office). | Hard blocks in [[adr/0022-proactivity-permission-ladder]]; when state is unknown, stay silent. |
| 53 | Cloud voice cost runs away (session left open). | Idle timeout, per-user minute budget, cost telemetry per session. |

### Security
| # | Gotcha | Note |
|---|---|---|
| 26 | Users must see clearly what an MCP server can do before enabling it. | Plain-language tool list and permissions at enable time. |
| 27 | Revoking a server's permissions later. | Settings toggle; server gets a clean permission-denied. |
| 28 | Third-party code isolation. | MCP servers out of process; MCP Apps in sandboxed iframes with strict CSP. |
| 54 | Prompt injection through tool results, web content, emails or MCP App messages. | Treat all tool output as untrusted data; side effects only through the approval gate. |

### Overlay
| # | Gotcha | Note |
|---|---|---|
| 24 | Strings in widgets and voice must be localizable (EN, UK, RU). | No hardcoded user-facing English in the core. |
| 25 | Accessibility of widgets (keyboard, screen reader). | Required for first-party MCP Apps. |
| 32 | The overlay opens on the primary monitor, not the one the user is on. | Resolve the active monitor before positioning windows. |
| 34 | The input panel keeps old text across opens. | Clear on new session (the timer half, #33, is fixed). |

## Resolved (kept because code comments cite them)
| # | What it was | Resolution |
|---|---|---|
| 31 | Origin header is spoofable, so a local non-browser client could reach the Engine. | Per-install token on WS and `/memory/*` ([[adr/0013-daemon-memory-write-http-surface-caller-auth]]). |
| 33 | A stale hide timer closed a freshly reopened input. | Timer is scoped to its session (`apps/overlay/src/main.ts`). |
| 44 | Text widget did not resize to content. | Window auto-resizes to content height. |
| 46 | `onnxruntime-node` crashes under Bun on macOS arm64. | Use `onnxruntime-web` WASM directly; `onnxruntime-node` must stay out of the dependency tree. |
| 47 | `sqlite-vec` extension loading is fragile under Bun on macOS. | Brute-force cosine over BLOB columns; do not add `sqlite-vec` below ~tens of thousands of rows. |

## Cleanups owed
- `packages/daemon/src/session.ts` (`handleSessionStart`) and its test are unused by `index.ts`;
  delete after confirming no importer.
- About 35% of lines in `packages/` and `apps/` are comments, many citing chunk ids, spec sections
  and old ADR numbers. Shrink comments to the "why" as code is touched; history lives in git.
