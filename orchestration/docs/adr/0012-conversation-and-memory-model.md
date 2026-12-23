---
status: accepted
date: 2026-06-04
last-revised: 2026-12-08
deciders: [owner]
tags: [adr, memory, threads, transparency]
---

# ADR-0012: Memory model: threads, a shared fact store, and transparency

## Status

`accepted` (2026-06-04), with the incremental-distiller amendment (2026-06-13) and the edit/forget
rider (2026-07-10) folded in. Revised 2026-12-08: the interaction parts of the original ADR (one
agent, push-to-talk voice, "widgets not a chat log") moved to
[[0020-realtime-voice-conversation]] and [[0023-presence-layer]]; this ADR now covers memory only.
All of it is implemented ([[../memory]]).

## Context

A companion that closes tasks must remember people, projects and promises across days. Opaque,
always-injecting memory is the main reason users abandon AI companions (they lose trust when it
silently forgets or misremembers), and it is a poisoning surface: one planted "fact" re-injects
into every future conversation.

## Decision

1. **Threads.** Each conversation is a thread. Within a thread the agent has the thread's own
   messages; across threads it has the shared fact store.
2. **Two stores.**
   - **Archive:** every message, lossless, append-only, searchable (SQLite + FTS5).
   - **Fact store:** distilled facts, shared across threads, injected into each turn.
   - **Period records:** day, week and month summaries, built only while the person has turned them on
     ([[0028-period-records-switches-and-rules]]). Derived data, never injected by themselves.
   Retrieval engines (vectors, graphs) are swappable providers, never the source of truth.
3. **Incremental distillation, stability first.** After a conversation, and only while automatic
   facts are on ([[0028-period-records-switches-and-rules]]), the distiller extracts
   facts from that conversation only and, per fact, either replaces one contradicting existing
   fact, appends to a same-kind fact, or adds a new one. **A fact persists unchanged until** a
   genuinely contradicting fact replaces it, the user edits it, or it is forgotten. Fact ids are
   stable. The fact store is durable state (back it up, migrate it); it can be rebuilt by
   replaying the archive, but only as an explicit admin action.
4. **Transparency is mandatory** (invisible by default, always reachable):
   - (a) the user can view, edit and forget what is remembered;
   - (b) distillation is an observable, recoverable event, never a silent side effect;
   - (c) every fact carries provenance (source thread/messages) and authorship;
   - (d) every memory write passes a security scan before it can reach a prompt;
   - (e) machine processes never overwrite, edit or delete a human-authored fact;
   - (f) one thread's working context never leaks into another except through the scanned,
     tagged fact store.
5. **Edit semantics.** Editing a fact changes its text in place, keeps its id and marks it
   human-authored (durable "yours" badge). Editing an archive message (correction-as-append) still
   exists but is scheduled for removal: the archive should become read-only history and the fact
   store the only editable surface. Do not build on message editing.
6. **Fact source-independence.** A fact changes or disappears only by (1) manual edit,
   (2) an agent memory action the user prompted ([[0016-agent-memory-action-tools]]), or
   (3) explicit fact-forget. Erasing source content (a message or a whole thread) never deletes
   the facts derived from it.

## Consequences

### Positive
- Memory is stable, auditable and erasable; a wrong fact is a visible, fixable event.
- The poisoning chain (plant once, inject forever) is broken by scanning, provenance and
  human precedence.

### Negative
- The fact store is durable state with backup/migration burden.
- Contradiction detection is best-effort: a missed contradiction leaves a redundant fact the user
  may need to remove.
- Distillation quality depends on the `memory` model role; model changes need the golden eval.

## Related
[[../memory]] · [[0013-daemon-memory-write-http-surface-caller-auth]] · [[0015-intent-based-memory-forget]] ·
[[0016-agent-memory-action-tools]] · [[0017-embedding-provider-plane-and-egress-posture]]
