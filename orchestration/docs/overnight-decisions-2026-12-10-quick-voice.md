# Agent decisions, 2026-12-10: quick voice hotkey

Same rules as the 2026-12-09 log: each entry is the decision, why, and what Lior should check.

- **Lane: light (agent-chosen).** The change adds a second way to start the existing voice
  session. It does not touch the mic capture code, OS permissions, Tauri capabilities, the
  daemon, or the voice wire. The mic still opens only on a user action (a global hotkey he
  presses), and the pill on screen says it is on. A `/security-review` still runs before merge.
- **Hotkey: ⌥⇧Space (Option+Shift+Space).** Next to the palette's ⌘⇧Space. Not ⌃⌥Space: macOS
  uses it to switch keyboard input sources, and Lior types in several languages. Not ⌥Space:
  Raycast's default. It is fixed for now; making both hotkeys editable in Settings is the next
  PR, after the Settings tabs work lands (another thread owns Settings).
- **The main window becomes the pill (232×48, top-right).** Not a new window: the voice session
  and the brain path live in the main webview, and WKWebView may pause mic capture in a hidden
  window. A visible pill keeps the webview live. The palette hotkey while the pill is up grows it
  back into the palette and voice keeps going. Answers in pill mode go to the widget card, placed
  under the pill.
- **Unproven on macOS (gate 1).** Lior should check, from a cold start of the built app with
  voice on in Settings:
  1. Press ⌥⇧Space while another app is focused: the pill appears top-right, says
     "Listening…", and the other app keeps the keyboard (typing still goes there).
  2. Speak a question: the pill shows Thinking… then Speaking…, and the answer is spoken.
  3. Press ⌥⇧Space again: voice ends, the pill disappears, the mic indicator in the menu bar
     goes off.
  4. Start the pill, then press ⌘⇧Space: the palette opens centred, voice still running.
  5. Voice off in Settings: the pill says "Voice is off: turn it on in Settings" for 4 s, then hides.

## After the separate review (1 blocker, fixed)

- **Blocker fixed:** ⌘⇧Space on a focused pill used to hide the window and end the
  conversation. The webview now tells Rust it is in pill mode (`set_pill_mode`, main window
  only), and the palette hotkey always grows a pill into the palette. Rust unit test
  `palette_hotkey_hides` covers the rule; the live path is step 4 above.
- **Also fixed:** voice starts only after the pill is on screen; keys no longer go to the hidden
  palette input; Escape on a focused pill ends voice; the palette is re-centred while hidden.
- **Accepted, logged:** the hotkey is not a DOM click, so WKWebView could keep the AudioContext
  suspended (silent replies). wry enables autoplay by default, so it should play. Unproven:
  step 2 above checks it. Any of our own webviews could emit `voice-hotkey`; they run only our
  code (MCP App iframes are sandboxed with an opaque origin), so no source check was added.
- **Second review: 0 blockers.** Nits fixed: × / Escape close the error moment at once; the
  webview resets Rust's pill flag on load (a reload cannot leave ⌘⇧Space unable to hide the
  palette); a hide queued before ⌘⇧Space no longer hides the palette it summoned. The reviewer
  also asked whether this is heavy lane (it adds a new trigger for the mic); asked Lior in the
  thread, light kept meanwhile.
