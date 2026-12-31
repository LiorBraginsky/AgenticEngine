# Voice

With voice on, the user presses the voice hotkey, speaks, and hears the answer. Mute stops what
they say from becoming a turn. With voice off, nothing turns it on except the explicit switches.
Saying goodbye ends the voice conversation and closes the pill. Each spoken sentence is answered in
its own language.

## Sub-features

- `F5.turn`: the hotkey starts listening, a spoken phrase becomes one `user_turn`, and the answer is spoken (`speak_text` plus audio).
- `F5.mute`: while muted, speech makes no `user_turn`.
- `F13.mic-burgundy`: with voice off, the palette's mic has `data-voice="off"`, is drawn burgundy, and says `Voice is off: turn it on in Settings`.
- `F13.click`: a click on the off mic shows `off: turn voice on in Settings` and opens no voice socket or microphone.
- `F13.hotkey`: the voice hotkey event, while voice is off, brings the orb, which says `Voice is off.` (and the size, such as `2.6 GB download.`, when voice models are not on this Mac) with one button, `Turn voice on`, and starts nothing by itself. The offer stays 10 s; its cross, or the same shortcut again, hides it at once.
- `F13.place`: another place chosen in Settings, Look moves the orb at once, also when it waits at the edge.
- `F13.no-implied`: changing the `Call the orb` shortcut, or the pill's place, leaves voice off.
- `F13.turn-on`: a press on the orb's `Turn voice on` writes the switch and starts the talk.
- `F15.goodbye`: the brain calls `end_conversation`, the goodbye is spoken, the daemon sends `voice_end {reason:"user_asked"}`, and the overlay hides its voice window.
- `F17.reply-language` (manual): each sentence is answered in the language it was spoken in.
- `F5.real-audio` (manual): microphone permission, real speech recognition and real speech output.

## How to get to it (user POV)

- Turn voice on (onboarding Talk, Settings → Voice and language, or `Turn voice on`). Press ⌃⌘O and speak. Press it again to stop.
- With voice off, the palette's mic is burgundy, and ⌃⌘O brings the orb (or the pill) with `Turn voice on`.
- Say "ok, that's all, thanks". Engine says goodbye and the pill closes.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS, and `python3` is on PATH (otherwise these flows are `BLOCKED`).

Steps:

- **Spoken turn and mute (`F5.turn`, `F5.mute`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F5`. The voice socket is driven as the overlay drives it.
  - Observe: `voice_start` → `voice_state listening` → `user_turn "fake transcript N samples"` → `speak_text "You said: …"` with audio samples. After mute, there is no `user_turn` and no `voice_error`.
  - Evidence: `F5/voice-transcript.jsonl`, `F5/ws-transcript.jsonl`.
- **Voice off (`F13.*`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F13`.
  - It delivers `panel-shown`, then `voice-hotkey` (resent only while the page has not taken it), then reloads the page and clicks `#voice-toggle`.
  - In Settings it records `⌥J` on `[data-hotkey="voice"]` and clicks the dashed spot `Bottom left` on the Look page. As the control, it checks the switch `input[name="voice-enabled"]`, then clears it.
  - Last, it reloads the main page, delivers `voice-hotkey` and clicks the orb's `Turn voice on`.
  - Observe: the mic colour equals panel.css's off colour, each action shows `off: turn voice on in Settings` on a page that showed only `off`, and no `/voice` frame is sent. `__e2eMic.opened` is 0, and `voice.enabled` stays false until the switch. After the orb's button, `voice.enabled` is true and `/voice` frames are sent.
  - Evidence: `F13/1-mic-off.png`, `F13/2-after-voice-hotkey.png`, `F13/3-mic-clicked.png`, `F13/4-settings-voice-tab.png`, `F13/5-turned-on-from-the-orb.png`.
- **Goodbye (`F15.goodbye`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F15`.
  - It delivers `voice-hotkey` until `#companion` is visible and listening, then plays 1 s of speech plus silence into `__e2eMic.play`.
  - Observe: `speak_text "Bye, talk soon!"`, then `voice_end user_asked`, and one more `plugin:window|hide` from the main window.
  - Evidence: `F15/1-voice-listening.png`, `F15/2-after-voice-end.png`, `F15/ws-transcript.jsonl`, `F15/shell-calls.json`.
- **Reply language (`F17.reply-language`).** Manual only. In the built app with real voice models, turn voice on with English and Ukrainian, then say one sentence in Ukrainian and one in English in separate turns. Each answer is spoken in the language of its sentence. Then switch the reply language to English and repeat: the answers are in English.
- **Real audio (`F5.real-audio`).** Manual: grant the microphone permission, press ⌃⌘O, speak Ukrainian, and hear the answer. Mute: no audio goes out.

## Gotchas

- The fake worker hears any speech as `fake transcript N samples`. The scripted brain decides from that text, not from real words.
- A local model calls Engine's tools (here, `end_conversation`) only with `AGENTIC_MODEL_TOOLS=1`. Without it, `F15` waits forever for `voice_end`.
- The voice hotkey toggles. Send it again only while the voice surface is not on screen, or you will stop the session you just started.
- `/voice` answers 404 while voice is off, by design.
- The default look has an orb, so the voice surface is `#companion`. `#voice-pill` is used only for the look without one.
- `F13.hotkey` is proven by the orb's words and its one button appearing on a page that showed only the idle `off`, then no socket and no mic. That the shell binds the hotkey while voice is off is not proven here: see Manual only in `SKILL.md`.
