---
status: proposed
date: 2026-12-25
deciders: [owner]
tags: [adr, screen, control, accessibility, permissions]
---

# ADR-0029: Seeing the screen and controlling the Mac

## Status

`proposed`. Amends [[0022-proactivity-permission-ladder]] and adds the `screen` domain to the order
in [[0024-layered-structure]].

## Context

The person wants to ask about what is in front of them, be shown the place while Engine explains it,
and have Engine do things in their apps. A yes for every press made that unusable. A window may also
hold text written to mislead the model.

## Decision

1. **Two parts that do not know each other.** Seeing is the domain `screen`. Control is a connector:
   an MCP server that comes with the app. Either one works without the other, and
   each has a switch of its own: See the screen, on at first, and control, off at first.
2. **Small native programs.** Both are programs in `packages/mac-helpers` that the daemon starts and
   stops. They share only the crate that reads windows. No other code calls the system's
   Accessibility interface.
3. **Text, not pictures.** Windows are read through Accessibility, with the position of each part. No
   screenshot is taken and the Screen Recording permission is never asked for.
4. **Only a coloured frame.** Engine frames the part it talks about and lets the screen's edge glow
   while it watches or may act. No words are drawn over other apps. Colours come from Appearance.
5. **When it looks.** When the person asks about the screen, and for five minutes after that also
   while they speak, so that the answer is not late.
6. **What it read is outside text.** If a model that got a window read ahead wants to act, the window
   is taken away and the model is asked again, so a window cannot start an action.
7. **Control is off until a button turns it on.** After that, asked means allowed: what the person asks
   for is done and sent without a card. A separate question to the model decides from the person's own
   words, never from the words on the screen. Work ends when the conversation closes, on Stop, or after
   five minutes without actions; the program is stopped with it. Background tasks cannot use control.
8. **A card stays for the rest.** What pays or deletes needs the button every time, also when it was
   asked for. What was not asked for needs a yes, and a spoken one is enough; it is understood in any
   language. Right before a send the window is checked again: another chat or text stops it.
9. **Closed apps.** Password apps are never read. Control is also closed to System Settings,
   terminals, code editors and automation apps. Engine's own windows are read when the person asks
   about them, but never pressed or typed in: its permission cards are there. The list is code, not a
   setting.

## Consequences

- macOS gives no public way to move a window from another desktop. Engine asks macOS to go there, and
  says so when that does not happen.
- An app that tells Accessibility nothing (a video, a drawing area) cannot be explained; Engine says so.
- The program asks by itself before a press when written text waits in a field. `SECURITY.md` lists
  the limits.
- **Buy and Delete.** A press on a web page, or in an app's own dialog, that may not be undone gets a
  second look: a separate question to the model, which sees only that element and the words around it.
  Unless it plainly says that the press can be taken back, and on any error or delay, the button asks.
  It costs about a second per press and, with a cloud model, a little money. The owner preferred this
  to no guard, and to a question before every button. A list of words was no way out: it would be one
  per language.
- **What stays open.** That second look is a model's judgement, and a page can write misleading words
  around a button. Links that lead to an address, and buttons in an app's ordinary window, do not get it.

- **A misheard message can go out** and cannot be taken back. The owner chose this over a card before
  each send: with a card for every step it is easier to do the work by hand.
- Both programs use Engine's own Accessibility permission, so the person gives it once.

## Related
[[0021-widgets-are-mcp-apps]] · [[0026-tasks-saved-steps-policy-permissions]] · [[0027-commands-run-in-a-sandbox]]
