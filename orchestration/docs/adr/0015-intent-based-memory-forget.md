---
status: accepted
date: 2026-06-13
last-revised: 2026-12-19
deciders: [owner]
tags: [adr, memory, forget, transparency]
---

# ADR-0015: Forget by explicit intent, with separate artifacts per kind of forget

## Status

`accepted` (the owner, 2026-06-13), implemented. Revised 2026-12-08 (incremental distiller with
stable fact ids, [[0012-conversation-and-memory-model]] §3) and 2026-12-19 (one conversation:
forget one message or one day replaced forget-whole-thread).

## Context

An earlier forget guessed what to erase from the shape of a provenance string. That let a
"forget this fact" scrub real conversation history and still let the fact come back on the next
distillation. Forget has to mean exactly what the user asked for.

## Decision

1. **Dispatch by intent.** Callers name the operation; nothing is inferred from id shapes.
   `POST /memory/forget` takes `target_type: "fact" | "message" | "day"` (`fact_id`, `message_id`,
   or `from` and `to`). Any other value is rejected (400).

   | Operation | Path | Guarantee |
   |---|---|---|
   | Forget a **fact** | `WriteGate.forgetFactById` | Durable delete of that one fact row + a `forgotten_facts` record so re-distillation suppresses it (best-effort, see 3). No message touched. |
   | Forget a **message** or a **day** | `WriteGate.forgetMessage` / `forgetRange` | One transaction: scrub the content of those messages, their FTS rows, vectors and audit text; then the mirror lines. A "forgotten" husk stays visible. Their action records are deleted ([[0025-action-records]]). **No fact touched**: a fact learned from a forgotten message stays until it is forgotten itself. |

2. **Separate artifacts never cross.** Fact-forget writes only fact-side tables
   (`distilled_facts`, `forgotten_facts`); content scrubs use message-side tombstones
   (`mutations`). No caller, bug or client-sent field can make a fact-forget scrub a message.
3. **Honest suppression ceiling.** Re-distillation drops a machine candidate whose normalized
   text matches a forgotten fact, and the distiller is told which texts not to re-emit. A
   generative model can still rephrase a forgotten fact; this is best-effort and is described to
   users as such.
4. **Human precedence.** Human-authored fact ▷ human re-authoring (clears the forgotten record) ▷
   machine forget record ▷ machine re-derivation. Suppression never removes a human-authored fact.
5. **Agent forget uses the same contract** ([[0016-agent-memory-action-tools]]): durable record, no
   content scrub, and a machine context can never forget a human-authored fact.

## Consequences
- Forget never destroys history the user did not ask to erase.
- `forgotten_facts` grows without bound (fine at personal scale; compaction later if needed).
- Two different machine facts that normalize to the same text are both suppressed (benign).

## Related
[[../memory]] · [[0012-conversation-and-memory-model]] · [[0013-daemon-memory-write-http-surface-caller-auth]]

