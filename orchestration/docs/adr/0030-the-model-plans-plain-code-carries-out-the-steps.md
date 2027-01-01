---
status: proposed
date: 2026-12-31
deciders: [owner]
tags: [adr, screen, control, permissions, speed]
---

# ADR-0030: The model plans, plain code carries out the steps

## Status

`proposed`. Amends points 6 and 7 of [[0029-seeing-the-screen-and-controlling-the-mac]]. Point 7 is not built yet.

## Context

One request to write and send took about 18 seconds, more than half of it model calls: the model
looked at the window after every action. A small local model as the hands was tried on invented
windows: when the wanted element was missing, it pressed another one instead of saying so.

## Decision

1. **A plan is a list of the actions that exist already**, at most 8. A step names an element by its id
   in a window the model has read. Code never picks an element by itself.
2. **Code goes on only while the page is the same.** After each step it compares the window with the
   one the model read. All of this must hold: the same app, window, address and title; the same
   headings, choice, lists and dialogs; less than a fifth of what the model saw gone, and less than a
   fifth new; the next element is the same one, by name, kind and place. Otherwise, or in doubt, the
   model looks again before the next step. A menu, a list of suggestions, a dialog, a scroll, a link
   and another window always go back to the model.
3. **The daemon runs the plan, not the helper.** Each step goes through the same gate as a single
   call: permission, limits, second look, Stop, speech. The helper only acts and compares windows.
4. **One send, and only as the last step.** It gets today's checks. Paying and deleting need the
   button, and the plan stops there.
5. **The plan stops at a surprise**: a step without effect, an unexpected dialog, another app in front,
   the person speaks or stops it. The model then gets each step by its tool and its outcome (done, failed,
   not known, not run) and the answer to the last step that ran. That answer holds the window as it is, if
   the helper could still read it. When the person began to speak between two steps, there is no window,
   and the model reads it again before it goes on.
6. **What was done is recorded only after the helper reports that the step ran**, never from the plan
   ahead of time, because the check before a send relies on it. The text, the app and the name of what was
   opened come from that step's own arguments; the chat of a send comes from what the helper saw.
7. **A live window** is kept in memory from Accessibility notifications, with a read before each step
   as the fallback. Only the front window, only during a conversation, and only while seeing is on or
   work is allowed.
8. **A ready window cannot start an action.** While work is allowed and See the screen is on, the
   model gets the window together with each request, and the separate question, asked at the same
   time, decides from the person's own words whether they asked for an action. Until it says yes,
   nothing the model made of the window is done, said or shown. On no, or without an answer, that is
   thrown away and the model is asked again without the window.

## Consequences

- The model does not see the window between steps on one page, and sees every new page before a press.
- Work over many pages gains little: each page still costs a call to the model.
- The share of a fifth is a first estimate, to be checked on real apps.
- Steps on one page follow each other in under a second, so there is less time to stop them.
- No small model is bundled.
- A plan belongs to one window, so its display can be added, and moving a window can become an action.

## Related
[[0022-proactivity-permission-ladder]] · [[0029-seeing-the-screen-and-controlling-the-mac]]
