# Decisions 2026-12-12

## First run after onboarding: voice turns itself on, onboarding opens the main way

- Lane: light, chosen by the agent (overlay only; no daemon, protocol or shell change; settings
  are written through the existing PUT /settings).
- Decision: using voice is the user's yes to turning it on. Voice goes on when Talk is picked as
  the main way in Settings, when a Talk shortcut is recorded there, by the new "Turn voice on"
  button on that row, and when a session is refused with `voice_disabled` (mic button, pill):
  the overlay stores `voice.enabled: true` and starts the session again, once. This replaces
  the 2026-12-10 rule "Settings Talk does not turn voice on".
- Not changed: the shell still binds the Talk shortcut only while voice is on. So with Type as
  the main way and voice never used, the Talk shortcut does nothing until voice is turned on by
  one of the ways above. Consequence to know: from the first mic click on, voice is on and the
  Talk shortcut (a bare PageUp with Type as the main way) is taken system-wide, with no notice.
- The microphone now also opens at the end of onboarding, only when Talk was picked there and
  Start or Skip pressed. No permission, capability or auth code is touched, so the lane stayed
  light and no security review was run; Lior may want one.
- Onboarding's Start and Skip now open the command window, or the pill with voice when Talk
  was picked in that onboarding. "Ask Engine" with nothing typed opens the chat. The "Voice is off now" note on the
  Talk card is gone (it made the cards jump).
- Proven by tests: the real daemon refuses a session with voice off, the overlay's
  controller + auto-enable turn it on and the second session listens
  (`voice/auto-enable.realio.test.ts`).
- Unproven on macOS, Lior to check from a clean install (`scripts/reset-engine.sh` or a fresh data dir):
  1. Onboarding with Type, Start: the command window opens by itself.
  2. Click the mic in the command window: after the macOS microphone prompt voice starts (no
     "turn voice on in Settings"); only one microphone prompt appears.
  3. Settings → General: with voice off the Talk row shows "Turn voice on"; picking Talk as
     the main way or recording a Talk shortcut makes that shortcut open the pill at once.
  4. Onboarding with Talk, Start: the pill appears and listens (models may still be loading).
  5. "Ask Engine" with an empty field opens the chat.
  6. While voice turns itself on, the pill and the command window show "starting", never a
     flash of "voice is off".
  7. The first session that turned voice on by itself is heard (it starts after a settings
     write, not directly from the click).

## First-run steps leave a line in the log

- Lane: light, chosen by the agent, with a security review because the shell gets a new
  command that appends to a file.
- Why: Lior's logs of 2026-12-12 could not explain the first-run problems. Now one info line
  per event, names only (no keys, values, text or audio), all in `logs/daemon.log`:
  - daemon: `[voice] session started (stt <model id>)`, `[voice] session ended (<why>)`,
    `[settings] saved: <changed setting names>`, `[settings] save refused: ...`;
  - shell: `[shell] hotkeys: palette ..., voice ...` on every (re)registration,
    `[shell] hotkey fired: palette|voice|mute`, and what the webview alone sees through the new
    `note_event` command (six fixed names: microphone opened or unavailable, voice turned on by
    itself, onboarding done, onboarding picks not saved).
- Decision: the shell writes its lines into the daemon's log with its own append handle
  instead of a new HTTP endpoint on the daemon (no new network surface). `note_event` takes
  only names from a fixed list, only from the main and widget windows.
- Unproven on macOS: the Rust part is compiled by CI only (`cargo check`; its unit tests are not
  run there). Lior to check: after a first run, `grep -E "shell|voice. session|settings. sav"
  ~/.agentic-engine/logs/daemon.log` shows the hotkey registration, each hotkey press, the
  microphone line, the voice session start and end and the settings saves.
