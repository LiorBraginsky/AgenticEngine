# Agent decisions 2026-12-10: hotkey fixes after Lior's live test

Lane: **light** (agent-chosen; overlay + shell hotkeys + settings schema default, no frozen surface,
no auth/Keychain/permission change).

| PR | Decision | Why | What Lior should check |
| --- | --- | --- | --- |
| this PR | The palette hotkey (⌘⇧Space) is bound in every `usage` mode; `usage` now only turns the voice hotkey on or off. | Live test: settings.json had `usage: "voice"`, so the shell released ⌘⇧Space; ⌥⇧Space registered but never fired, so nothing opened. A registration that "succeeds" but never fires cannot be detected, so the only safe rule is: never release the way in. | Choose "Voice only" in Settings → General; ⌘⇧Space still opens the palette. |
| this PR | Recording a shortcut listens on the whole document (capture phase) and focuses the button. | WebKit on macOS does not focus a `<button>` on click, so its own `keydown` never fired: "record new hotkey" did nothing. | Settings → General → Keyboard shortcuts: click a shortcut, press keys, it changes. |
| this PR | Voice hotkey default is **PageUp** alone; PageUp, PageDown and F1–F20 may be a shortcut without ⌘/⌃/⌥ (they type no text). | Lior asked for PageUp. | PageUp (fn+↑ on a MacBook keyboard) starts voice. While Engine runs, PageUp no longer scrolls in other apps. **Unproven on macOS**: that a modifier-less PageUp registers and that fn+↑ triggers it. |

Existing settings.json files keep their saved voice hotkey (the default only applies to a new or
reset file).
