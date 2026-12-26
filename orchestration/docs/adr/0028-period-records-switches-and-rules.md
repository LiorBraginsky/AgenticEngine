---
status: proposed
date: 2026-12-23
deciders: [owner]
tags: [adr, memory, summaries, rules, consent]
---

# ADR-0028: Period records, two background switches, and rules as a plain file

## Status

`proposed`. Amends [[0012-conversation-and-memory-model]], [[0015-intent-based-memory-forget]],
[[0016-agent-memory-action-tools]], [[0019-model-roles-and-provider-layer]] and
[[0022-proactivity-permission-ladder]].

## Context

"What did I do in September?" needs summaries. Building them spends the person's money on work
they did not ask for. A standing wish ("always include prices") is not a fact about the person and
must not be mixed with memory.

## Decision

1. **One format.** A period record is a day, a week or a month with lines. Every line
   carries its source day, copied by code; a model never writes a date. A week is chosen day lines, a
   month is chosen week lines. Day records are deleted when their week is saved. Weeks stay.
2. **Input.** A day is built from that day's messages and the titles and end states of its tasks.
   Task results never enter a record.
3. **No job table.** Due work is computed from the database, oldest first, one call at a time,
   after the port is bound. A day is a local day; its label is text only and need not be unique.
4. **Two switches.** `memory.facts` (automatic facts) and `memory.summaries` (period records) are
   each unanswered, on or off, and never change each other. Unanswered and off mean no background
   model call for that work. With facts off nothing new is saved, also when the person asks:
   Engine says that it is off and where to turn it on. Unanswered, a direct "remember this" is
   saved. The conversation is always kept, existing facts stay. Summaries start from the moment
   they are turned on.
5. **Who does it.** The `memory` role is the person's main model unless they chose another.
6. **Deleting.** The person can delete only facts. Messages, days, records and tasks are kept; a full
   reset removes everything.
7. **Reading.** `memory_search` takes `when` and returns lines with dates. Before a reply Engine
   also searches day and week lines by meaning on the device and adds up to three, 600 characters
   in all, as records, not instructions. Their vectors are stored beside them and go with them.
   Day records are made without the text of replies that used a tool or a connector, so outside
   text does not come back this way. Older records of a time with such replies are left out.
   Days still in the shown messages are left out, and a line can still name a fact that was
   forgotten. A separate kind of data is the conversation page: up to 2400 characters in five
   sections, built from the conversation only, placed after the fixed instructions and before the messages. It exists only
   while `memory.summaries` is on. The model proposes line changes; code checks the source, sets
   the date and applies them. The page is labelled as records, not instructions, and grants no
   permission. The person can see it in Memory and delete a line.
8. **Rules.** `rules.md` holds one rule per line. A rule quoted from the person's message of this turn is
   saved at once in their words. A rule in the model's words is saved at once unless this turn or the one
   before read outside text; then it needs a button. So does any rule from a long or many-line (maybe pasted)
   message. Undo removes the line. Rules stand before data in the prompt and never grant a permission.

## Consequences

- A deleted fact can still be found in the text of the conversation.
- Something said by accident cannot be removed alone.
- Summaries on the main model cost more than on a small one; the ledger shows it.

## Related
[[0026-tasks-saved-steps-policy-permissions]] · [[0025-action-records]]
