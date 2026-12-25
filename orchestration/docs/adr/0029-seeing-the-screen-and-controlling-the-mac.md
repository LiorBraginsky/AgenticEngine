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
   an MCP server that comes with the app. Either one works without the other.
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
7. **Control is off until a button turns it on.** After that one yes covers one piece of work in the
   conversation. It ends when the conversation closes, on Stop, or after five minutes without actions;
   the program is stopped with it. Background tasks cannot use control.
8. **A spoken yes** is understood by the model in any language. Turning control on, and anything that
   sends, pays or deletes, needs the button every time. So does Enter, except in an app's own search
   or address field.
9. **Closed apps.** Password apps are never read. Control is also closed to System Settings, terminals,
   code editors, automation apps and Engine itself. The list is code, not a setting.

## Consequences

- An app that tells Accessibility nothing (a video, a drawing area) cannot be explained; Engine says so.
- The model chooses whether a press is one that cannot be undone. A misled model can choose wrongly;
  `SECURITY.md` lists this limit and the others.
- Both programs use Engine's own Accessibility permission, so the person gives it once.

## Related
[[0021-widgets-are-mcp-apps]] · [[0026-tasks-saved-steps-policy-permissions]] · [[0027-commands-run-in-a-sandbox]]
