---
status: accepted-by-agent
date: 2026-12-10
lane: heavy (deletes user data, deletes Keychain items, new shell command)
---

# Reset Engine

## Problem

Lior wanted a clean slate after a confusing live test ("start as if from a clean sheet"). He was
given a one-off script (`scripts/reset-engine.sh`, PR 199), but users need the same thing from the
app, without Terminal.

## Behaviour

Settings → About → "Reset Engine…". The first click only shows what goes and what stays. "Erase
and restart" calls the shell command `reset_engine`, which takes no arguments and is accepted from
the `settings` window only. Only when it has wiped does the page clear localStorage (shared by
all windows) and call `finish_reset`, which restarts the app. A refusal leaves the page's data
alone. The shell:

1. Refuses (`foreign-daemon`) if a daemon it did not start listens on 127.0.0.1:7777 (`bun run
   dev`): that daemon would keep the files open and write them back. It refuses (`no-data-dir`) if
   the data dir is not an absolute folder named `.agentic-engine`, or is the home folder or one of
   its parents. An `AGENTIC_DATA_DIR` override under another name is refused: the daemon writes
   `auth-token` into any folder it is given, so a marker proves nothing. A data dir that is a
   symlink is refused, and its canonical path must pass the same checks.
2. Stops its own daemon with `sidecar::stop` (SIGTERM, 10 s grace; the supervisor stops too), so
   nothing writes during the wipe. Then it waits, up to 40 s, until the supervisor thread has ended
   (its longest back-off is 30 s) and nothing listens on the port: a supervisor caught between its
   check and a spawn may start a daemon that `adopt` then kills. If that does not happen, nothing is deleted (`still-running`) and the app restarts,
   so it is never left without a daemon. If the wipe itself fails unexpectedly, the app restarts too.
3. Deletes the connectors' Keychain items: service `agentic-engine`, accounts `connector.*`, as
   listed by `security dump-keychain` (attributes only, no `-d`). The list is taken before step 2;
   if the Keychain cannot be listed (locked), the reset refuses (`keychain-locked`) and nothing is
   stopped or deleted. API keys
   (`ANTHROPIC_API_KEY` …) and the ChatGPT sign-in (`chatgpt.*`) are **kept** (Lior, 2026-12-10:
   "everything except API keys").
4. Deletes every entry of the data dir except `models/`. Links are removed, never followed.
5. Removes the "Open at Login" LaunchAgent plist.
6. The shell clears every webview's browsing data (WKWebsiteDataStore: localStorage holds onboarding done,
   presence, appearance and the Settings tab).
7. Returns. The page clears localStorage and calls `finish_reset`, which restarts the app
   (`request_restart`). If the page never calls it (window closed), the shell restarts by itself
   after 5 s. A Keychain that cannot be listed, or a data folder that cannot be read, is reported
   as a failure, never as success. The new process starts a fresh daemon (new auth token,
   default settings) and shows onboarding.

Anything that could not be removed is returned by name and logged. The reset still restarts the
app.

Known gaps: a dev daemon on another port (`AGENTIC_DAEMON_PORT`) that shares the data dir is not
detected (only 127.0.0.1:7777 is probed). WebKit writes the cleared storage asynchronously, so
`finish_reset` waits 2 s before it restarts; whether that is enough is part of Lior's demo.

## Non-goals

- Deleting API keys from the UI (a later "also erase API keys" option, if asked).
- Deleting downloaded voice models (Hugging Face cache) or the embedding model.
- Undo. The confirmation step is the only guard; nothing is backed up.

## Trust boundary

The webview passes nothing. What is deleted is fixed in `src-tauri/src/reset.rs`, so a page cannot
aim the reset at another folder or Keychain item. Keychain account names come from the Keychain's
own listing, are filtered to `connector.[A-Za-z0-9._-]+`, and are passed as an argument array
(no shell). No new capability or permission is added: it is an app command checked by window label,
like `apply_hotkeys`.

## Shared runtime state (gate 2)

The data dir is shared by the daemon (writer), the shell (token reader, hotkeys reader) and the
Claude Code channel (reads `auth-token`). The daemon is stopped before the wipe and the app is
restarted after it. A Claude Code `engine-voice` channel reads `auth-token` once at start
(bridge/channel.ts), so after a reset it is rejected until Claude Code restarts. That is acceptable.
Child processes of the daemon (voice worker, stdio MCP servers) are expected to end with it. If one
outlives it, it could write into the data dir after the wipe. That is unproven, and is part of Lior's
demo (`ps` after a reset).

## Proof

- Rust unit tests (`cargo test --lib reset`): picking Keychain accounts, keeping models, refusing
  unsafe dirs, wiping a temp dir. CI runs only `cargo check`/`clippy`, so these are **unproven in
  CI**.
- Overlay DOM tests: two-step confirm, a single call, how a refusal is shown.
- **Unproven on macOS, needs Lior's demo**: click Reset → the app restarts into onboarding,
  `~/.agentic-engine` holds only `models/`, connector items are gone and the API keys stay.
