---
status: accepted
date: 2026-06-13
last-revised: 2026-12-08
deciders: [owner]
tags: [adr, memory, forget, transparency]
---

# ADR-0015: Forget by explicit intent, with separate artifacts per kind of forget

## Status

`accepted` (the owner, 2026-06-13), implemented. Revised 2026-12-08 to the current state: the
per-message forget path and the "forget fact and its sources" escape were retired when the
distiller became incremental with stable fact ids ([[0012-conversation-and-memory-model]] §3);
thread-forget was added.

## Context

An earlier forget guessed what to erase from the shape of a provenance string. That let a
"forget this fact" scrub real conversation history and still let the fact come back on the next
distillation. Forget has to mean exactly what the user asked for.

## Decision

1. **Dispatch by intent.** Callers name the operation; nothing is inferred from id shapes.
   `POST /memory/forget` takes `target_type: "fact" | "thread"`. Any other value is rejected (400).

   | Operation | Path | Guarantee |
   |---|---|---|
   | Forget a **fact** | `Hatch.forgetFactById` → `WriteGate.forgetFactById` | Durable delete of that one fact row + a `forgotten_facts` record so re-distillation suppresses it (best-effort, see 3). No message touched. |
   | Forget a **thread** | `Hatch.forgetThread` → `WriteGate.forgetThread` | One transaction: scrub message content, FTS rows and vectors; keep a visible "forgotten" husk; audit text scrubbed. **No fact touched** (fact source-independence). Refused (409) while the thread is live. |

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

## Amendment 2026-12-18

For the one-conversation model, forget one message or one day replaces forget-whole-thread on the
user route: `target_type` also takes `"message"` (`message_id`) and `"day"` (`from`, `to`). Each
scrubs the messages' content, FTS rows, vectors, mirror lines and audit text, as a thread forget
does for every message. Facts stay ([[0012-conversation-and-memory-model]] Decision 6). The
`"thread"` target remains until a later change removes it.
