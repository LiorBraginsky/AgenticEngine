# Rituals and cards

Rituals are recurring check-ins the user sets up, such as a morning check-in at 07:00. When one is
due, the user starts it, and it runs in the same single conversation with a label where it begins.
Proactive cards are things Engine offers on its own. The user can dismiss one, mute for today, or
choose "Never speak for this".

## Sub-features

- `F7.create`: `POST /rituals {name, times}` creates a ritual, and `GET /rituals` reads it back.
- `F7.due-run`: a due run shows in the palette's Rituals view with Start. Start runs it in the same conversation (still one thread).
- `F7.label`: the chat shows `<name> · started <time>` and then `▶ <name>` as the ritual's opening turn.
- `F7.schedule-wait` (not driven): the scheduler turning a ritual into a due run at its time.
- `F8.card`: an offer (`POST /proactive/offer`, 202) reaches the widget as `.proactive-card` with its text.
- `F8.never`: `Never speak for this` closes the card and saves the trigger in `settings.json` (`proactivity.silenced`, key `<kind>:<id>`).

## How to get to it (user POV)

- Palette → Escape to the list → Rituals → set one up, or Start a due one.
- Cards appear in the widget window by themselves. Each has `Never speak for this` and the other actions.

## Driving it with verify.ts

Preconditions:

- `doctor` is all PASS.

Steps:

- **Ritual (`F7.create`, `F7.due-run`, `F7.label`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F7`.
  - It types `first question`, then sends `POST /rituals {"name":"Morning check-in","times":["03:00"]}`.
  - It writes a due run into `rituals.sqlite` (`ritual_runs`, status `due`), as the scheduler does.
  - In the palette it presses Escape, clicks `.pl-item[data-id="rituals"]`, then the `Start` button in `.rt-panel`.
  - Observe: `GET /memory/threads` has one thread, and the chat rows include `Morning check-in · started HH:MM` and `▶ Morning check-in`.
  - Evidence: `F7/ritual-create.json`, `F7/1-rituals-view-due.png`, `F7/2-chat-with-ritual-block.png`, `F7/chat-rows.json`.
- **Card (`F8.card`, `F8.never`).**
  - Run `bun packages/e2e/src/verify/verify.ts drive F8`. Speak first is `once`.
  - It sends `POST /proactive/offer {"trigger":{"kind":"ritual","id":"verify-1","label":"Call the bank"},"text":…}`.
  - Observe: 202, and `.proactive-card` shows the text. After `Never speak for this`, the card is gone and `proactivity.silenced` holds `ritual:verify-1`.
  - Evidence: `F8/1-card.png`, `F8/data-settings.json`, `F8/proactive-after-never.json`.

## Gotchas

- Waiting for a ritual's real time is not done. The due run is written directly, so `F7.schedule-wait` is covered only by `rituals.daemon.test.ts`.
- `Never speak for this` stops Engine speaking first for that trigger. A later offer from the same trigger is still accepted and arrives as a silent card (observed: `F8/proactive-after-never.json`).
- The Rituals view lists due runs only from the daemon's view at open time. Write the due run before opening it.
