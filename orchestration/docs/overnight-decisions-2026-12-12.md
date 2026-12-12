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
- Onboarding's Start and Skip now open the main way (command window, or the pill with voice
  for Talk). "Ask Engine" with nothing typed opens the chat. The "Voice is off now" note on the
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
  6. The first session that turned voice on by itself is heard (it starts after a settings
     write, not directly from the click).
