# Decisions 2026-12-12

## First run after onboarding: voice turns itself on, onboarding opens the main way

- Lane: light, chosen by the agent (overlay only; no daemon, protocol or shell change; settings
  are written through the existing PUT /settings).
- Decision: using voice is the user's yes to turning it on. Voice goes on when Talk is picked as
  the main way in Settings, when a Talk shortcut is recorded there, by the new "Turn voice on"
  button on that row, and when a session is refused with `voice_disabled` (mic button, pill):
  the overlay stores `voice.enabled: true` and starts the session again, once. This replaces
  the 2026-12-10 rule "Settings Talk does not turn voice on".
- Not changed: the shell still binds the Talk shortcut only while voice is on (a bare PageUp is
  not taken from other apps for a feature that is off). So with Type as the main way and voice
  never used, the Talk shortcut does nothing until voice is turned on by one of the ways above.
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
