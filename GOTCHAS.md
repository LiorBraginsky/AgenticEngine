# Known gotchas

Engineering pitfalls we know about. Numbers are stable because code comments cite them: a new
item takes the next free number, and a removed number is never reused.

## Open

### Tools, widgets and sessions
1. Long-running tools give no progress feedback. Needs a progress event; in voice, a short spoken "working on it".
2. Cancelling a widget does not abort work already in flight. Pass an `AbortSignal` to model and tool calls; barge-in needs the same path.
3. Widgets cannot update partially (e.g. "3 of 10 done"). Use MCP Apps tool-result updates.
4. No default timeout policy for tools and user-input widgets. Suggested: 30 s tools, 5 min user input, per-tool override.
5. Parallel tool calls in one model step can race on shared state. Document per-tool concurrency assumptions.
9. Models produce malformed tool calls. Validate with Zod, return the error to the model, let it retry; never crash and never persist garbage keys.
10. A crashing MCP server must not crash the Engine. Out-of-process servers; supervise and restart; show a clear error card.
23. Several widgets compete for attention. Cap visible widgets (3); in voice, the spoken line names which card matters.
45. One session at a time in the overlay (`inFlight` guard). The real fix is concurrent sessions + background tasks + routing answers to widgets; do not patch it by closing the input on submit.

### Errors and providers
6. Invalid or expired API key. Clear error card + "enter a new key" in Settings, per provider.
7. Provider rate limits. Back off; degrade to a cheaper role mapping (ADR-0019).
8. Network down. Local voice and memory keep working; queue prep jobs; say honestly what is unavailable.
35. Consumer-subscription OAuth tokens (e.g. Claude Code's) must never be reused by the app. Vendor-prohibited and server-enforced.
38. `.env` keys load in `bun run dev` but not in a packaged app. Production keys come from the Keychain only.
42. Replies arrive only after full generation (no streaming); the overlay handshake timeout is 30 s as a stopgap. Fix: acknowledge at once, stream the text.
43. (removed: no longer applies)

### Long sessions
29. Long conversations overflow the model context. Needs compaction (summarise and keep the archive).
30. In-memory session state grows with long or many sessions. Cap, evict idle sessions, persist resumable state.

### Voice
48. Echo: the agent hears itself through laptop speakers and interrupts itself. Needs echo cancellation in the host.
49. False barge-in from background noise or the user's "mm-hm". Tune VAD; ignore short backchannels.
50. Mixed-language speech (Ukrainian with English terms) breaks STT or language detection. Include mixed EN/UK/RU samples in the voice eval.
51. Microphone permission denied or revoked on macOS. Detect, explain, fall back to text; never loop permission prompts.
52. Speaking aloud in the wrong context (call, shared screen, open office). Hard blocks in ADR-0022; when state is unknown, stay silent.
53. Cloud voice cost runs away (session left open). Idle timeout, per-user minute budget, cost telemetry per session.

### Security
26. Users must see clearly what an MCP server can do before enabling it. Plain-language tool list and permissions at enable time.
27. Revoking a server's permissions later. Settings toggle; the server gets a clean permission-denied.
28. Third-party code isolation. MCP servers out of process; MCP Apps in sandboxed iframes with strict CSP.
54. Prompt injection through tool results, web content, emails or MCP App messages. Treat all tool output as untrusted data; side effects only through the approval gate.

### Overlay
24. Strings in widgets and voice must be localisable (EN, UK, RU). No hard-coded user-facing English in the core.
25. Accessibility of widgets (keyboard, screen reader). Required for first-party MCP Apps.
32. (removed: no longer applies)
34. The input panel keeps old text across opens. Clear it on a new session (the timer half, #33, is fixed).
55. macOS throttles timers, and may pause the microphone, in a hidden or covered WKWebView. Measured in a bench app on macOS 26.6 (one run): the page of a window never shown stops after 5 s, one shown and hidden after 8 min. A window that polls while hidden sets `backgroundThrottling: "disabled"` (macOS 14 and later; measured, it keeps running), or the poll lives in Rust; the microphone opens only after its window is shown, and that window stays shown while voice is on. No CI test can see this.
56. `window.show()` on macOS puts a window in front without activating the app, so the user's app keeps the keyboard; `setFocus()` would take it. It does take the keyboard from Engine's own windows, such as Settings: do not show a window that is already visible. Not confirmed by a test: check by hand after touching the voice pill or the companion.
57. On macOS the shell reports the cursor in points times the primary monitor's scale, and converts a `PhysicalPosition` with the scale of the monitor the window was on. Work in points and set a `LogicalPosition`. Check by hand with two monitors of different scale. WebKit counts a pointer event's `screenY` from the top of the monitor the window is on, so it jumps when a drag crosses to a monitor with another top edge: take the travel down from the shell's cursor.
58. WebKit runs an AudioWorklet only if it reaches the destination. Keep the microphone node's one silent output connected, or the capture is silence.
59. WebKit keeps at most 16 live WebGL contexts and drops the oldest. All avatars share one renderer (`apps/overlay/src/presence/avatar/stage.ts`); free every context you create.
60. macOS ties the Microphone and Accessibility grants to the app's signature. An ad-hoc build gets a new one every time and loses them; `scripts/mac-signing-setup.sh` makes a stable one.
61. `security -i` cuts a command line at 4096 bytes and may exit 0 when the command failed: cap the line and read the item back. `security add-generic-password -w` without a value ignores stdin and prompts on the terminal.
62. macOS hides a window above the normal level (`alwaysOnTop`) from Mission Control, so nobody can carry it to another Space. Every floating window sets `visibleOnAllWorkspaces` and is on all of them, except perhaps over another app in full screen: that is not checked.
63. The first time an app opens Documents, Desktop, Downloads, Movies or another protected folder, macOS stops the calling thread until the person answers its window. `lstat` and the system's `realpath` do not ask; Bun's `realpathSync` does, because it opens the path. Look at a person's folder with the kernel's `pathEntry` and `realPath`, and open, list or save there only off the main thread (`user-files.ts`), after Engine's own card.
64. WebKit leaves strips of a scrolled page unpainted when a fixed or sticky element with a negative `z-index` lies inside the scrolled box: it gives the box a foreground layer whose scroll offset is stale until the next layer update, so a repaint during a scroll lands at the wrong height. Put such an element first in the box and give the content after it `position: relative`. Chromium does not show this.

## Resolved (kept because code comments cite them)
31. The Origin header is spoofable, so a local non-browser client could reach the Engine. Fixed: per-install token on the WebSockets and on every HTTP route but the OAuth callback (ADR-0013; route table in `packages/contracts`).
33. A stale hide timer closed a freshly reopened input. Fixed: the timer is scoped to its session (`apps/overlay/src/main.ts`).
44. The text widget did not resize to its content. Fixed: the window auto-resizes to content height.
46. `onnxruntime-node` crashes under Bun on macOS arm64. Use `onnxruntime-web` WASM directly; `onnxruntime-node` must stay out of the dependency tree.
47. `sqlite-vec` extension loading is fragile under Bun on macOS. Brute-force cosine over BLOB columns; do not add `sqlite-vec` below ~tens of thousands of rows.
