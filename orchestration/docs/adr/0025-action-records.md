---
status: proposed
date: 2026-12-19
deciders: [owner]
tags: [adr, memory, conversation, privacy]
---

# ADR-0025: Engine's actions are kept as short records

## Status

`proposed`. The owner approved the stored format; this file records it.

## Decision

1. **What is stored.** Table `action_records` in the memory SQLite database, next to `messages`: id,
   the reply it belongs to (`message_id`), time, kind (recalled, remembered, forgot, connector,
   tool), place (a short service name from app or connector metadata), a one-line summary the
   app writes (a fixed phrase: a connector tool's says only what its server declared, "Used a
   read-only tool" when the read-only hint is true, else "Used a tool"; the app never guesses
   from a tool's name what it did), outcome (done, failed, needs_approval), an optional link (a fact
   id, or an http(s) URL from a trusted structured field) and a count of identical actions folded
   into it. No link is written for connector actions yet: the app has no trusted URL field for
   one today. `messages.input` (voice or text, nullable) says how a user message arrived.
2. **What is never stored.** Tool arguments, tool results, page text, tokens, prompts, model
   text, or a fact's text. A fact is named by id only; its text is read live, so a forgotten
   fact's text survives nowhere in a record.
3. **Written by the app** at the end of a turn, from the real calls only. Not mirrored to the
   thread JSONL files.
4. **Retention.** 90 days. The rule is applied when the daemon starts: records older than that
   are deleted then, not while it runs.
5. **Erased with forget.** Forgetting a message or a day deletes the records of those messages'
   turns (a turn's user message takes the records of every reply of that turn). Forgetting a
   fact keeps the record; the line then counts it without text.

## Consequences

The line under a reply survives a restart. Older replies without records keep the earlier
derivation from the memory audit. Checks: the action-records daemon tests.
