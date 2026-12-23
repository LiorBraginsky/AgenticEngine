---
status: proposed
date: 2026-12-23
deciders: [owner]
tags: [adr, tasks, permissions, recovery]
---

# ADR-0026: Tasks are saved steps, one policy function and permissions that do not expire

## Status

`proposed`. Amends [[0013-daemon-memory-write-http-surface-caller-auth]],
[[0014-connection-model-persistent-ws-dismiss-thread-adoption]], [[0021-widgets-are-mcp-apps]],
[[0022-proactivity-permission-ladder]] and [[0024-layered-structure]].

## Context

A person asks for work that outlives a turn: search, compare, write a report. The conversation loop
lives for one turn. Approvals today live ten minutes in memory. A task must survive a restart, wait
for the person without a deadline, and work with any connected model.

## Decision

1. **A task is a row and a list of steps** in the memory database. A small loop over the existing
   model client runs the next step. The conversation loop is not reused. States: `working`,
   `waiting`, `done`, `failed`, `stopped`. A paused task is `working` with a retry time.
2. **Intent before effect.** A step is saved as `started` before its tool runs and as `done` after.
   After a crash a step is repeated only if repeating is safe (reads, searches), checked by hash
   (a file write), or marked `unknown` and handed to the model (a command, a connector action).
   Recovery starts only after the port is bound.
3. **Engine is the harness; the model decides the work.** A model reached by key, through a router
   or on this Mac has no tools of its own: Engine sends it the tools, runs what it asks for and
   returns the result, the same way for every provider. No third-party agent is embedded. An
   external agent that brings its own tools keeps its own loop; Engine starts it, shows it and
   takes the result.
4. **Three modes.** One pure function, `decide(call, mode, grants, steps)`, returns `run`, `ask` or
   `refuse`. *Manual* asks before changes, commands and connector actions. *Auto*, the default,
   works alone inside an allowed folder, deleting included. *Bypass* does not use the sandbox and does
   not ask about files, folders, commands or the internet. No model tool, voice command, rule or
   card changes the mode; it has its own token route, and Bypass needs an explicit confirmation.
   `decide()` runs again when a step starts or is recovered, with the mode of that moment. A mode
   change answers no card, and leaving Bypass stops processes started without the sandbox.
   Rules never grant a permission.
5. **A permission is the waiting step itself.** It stores the exact request and a hash of the stored
   call and its target. The answer route takes the hash the card showed; a mismatch asks again. A
   permission is used once, in the transaction that starts the step, and never expires. Only a
   button answers; voice does not.
6. **What asks in Auto.** One file outside the allowed folders (create it and keep changing it in
   this task); a new folder (for this task or always); the internet for commands, once per folder;
   an action marked destructive or made by a connector that is a local program, until the person
   allows that tool for good; a tool the person set to ask; a start after outside text. The last
   two ask in every mode.
7. **Addresses.** Outside Bypass a task opens only addresses the person gave, a search returned or a fetched page
   linked to, and their parent paths without a query. Others are refused with the reason. Web
   search is the person's model provider or a connector they added; Engine ships no search of its
   own.
8. **Starting.** A task starts from the conversation. If that turn or the one before read outside
   text, it waits for a button that shows the brief. A message to a task is never a permission.
9. **Keeping.** Tasks are kept like the conversation and cannot be forgotten one by one. Every
   write after a wait first checks that the task is still working.
10. **Connectors.** A task uses the person's connectors. In Auto the actions of
   remote connectors run without a card unless marked destructive; local programs run outside the
   sandbox as the person, so they ask. In Manual every action asks. The person's choice for a tool in
   Settings wins in every mode. The conversation keeps its own, stricter policy.

## Consequences

- A third mutating route family (`tasks`) exists. A new domain `tasks` stands below `rituals`.
- The task journal stores tool arguments and results for good. Only a full reset removes them.
- A weak model gets the same protection as a strong one, at the price of some refusals a clever
  judge would allow.
- In Auto, text a task read can talk the model into a message or a record through a connector, and
  nothing stops it. In Bypass there is no limit at all beyond the person's own account.

## Related
[[0027-commands-run-in-a-sandbox]] · [[0028-period-records-switches-and-rules]]
