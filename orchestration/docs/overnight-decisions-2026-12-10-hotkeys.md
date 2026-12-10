# Agent decisions, 2026-12-10: hotkeys editable in Settings

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

- **Lane: light (agent-chosen, per Lior's standing "decide yourself").** A new preference in
  settings.json and the shell re-registering its own global shortcuts. No capability change, no
  new network surface, no new kind of user data (two key names).
- **Where the hotkeys live: `hotkeys.palette` / `hotkeys.voice` in settings.json.** The daemon
  validates them (canonical accelerator grammar, at least one of ⌘ ⌃ ⌥, the two must differ) and
  the Tauri shell reads the same file itself (`hotkeys.rs`), at start and when Settings asks
  (`apply_hotkeys`, no arguments). Why: it works before the daemon is up, and no webview can hand
  the shell an arbitrary shortcut. Runtime state shared (gate 2): the file. The daemon writes it
  atomically (temp + rename); the shell treats it as untrusted and falls back to defaults.
- **The palette hotkey is never left unbound.** If a new one is taken by another app, the old one
  stays and Settings says so under the field. A taken voice hotkey is simply off, with the same note.
- **Settings UI: General → Keyboard shortcuts.** Click the key cap, press the new keys, Save. Works
  at once, no restart.
- **Unproven on macOS (gate 1).** Lior should check: change "Talk to Engine" to e.g. ⌃⌥J, Save,
  press it from another app (pill appears); old ⌥⇧Space does nothing now. Then pick a key macOS
  owns (e.g. ⌘Space) for "Open Engine": Settings should say it is taken and ⌘⇧Space keeps working.
  Known limit: you cannot record a combo that is currently one of Engine's own hotkeys (the shell
  takes it first); it is already in use anyway.

## After the separate review (0 blockers)

- Fixed: ⌃⌥M is reserved for mute (schema refuses it, the shell registers mute first and never
  hands it out); swapping the two keys works in one save (both are released before either is
  registered); a Rust test parses every key the schema allows with every modifier order.
- Accepted: if even the default ⌘⇧Space is taken, the palette has no hotkey (logged; the tray
  menu still opens Settings). `apply()` itself has no automated test (it needs the real
  global-shortcut plugin): Lior's demo above covers it.
