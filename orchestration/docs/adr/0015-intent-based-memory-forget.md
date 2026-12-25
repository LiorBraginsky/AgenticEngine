---
status: accepted
date: 2026-06-13
last-revised: 2026-12-25
deciders: [owner]
tags: [adr, memory, forget, transparency]
---

# ADR-0015: Forget by explicit intent, with separate artifacts per kind of forget

## Status

`accepted` (the owner, 2026-06-13), implemented. Revised 2026-12-08 (incremental distiller with
stable fact ids, [[0012-conversation-and-memory-model]] §3) and 2026-12-19 (one conversation:
forget one message or one day replaced forget-whole-thread). Revised 2026-12-25: a forgotten fact
leaves a fingerprint, not its text.

## Context

An earlier forget guessed what to erase from the shape of a provenance string. That let a
"forget this fact" scrub real conversation history and still let the fact come back on the next
distillation. Forget has to mean exactly what the user asked for.

## Decision

1. **Dispatch by intent.** Callers name the operation; nothing is inferred from id shapes.
   `POST /memory/forget` takes `target_type: "fact"` and `fact_id`. Any other value is rejected
   (400). Forgetting a message or a day was removed in 2026-12: only facts can be deleted.

   | Operation | Path | Guarantee |
   |---|---|---|
   | Forget a **fact** | `WriteGate.forgetFactById` | Durable delete of that one fact row + a fingerprint in `forgotten_fingerprints` so re-distillation suppresses it (best-effort, see 3). No message touched. |

   Messages erased before that change stay erased: their tombstones are still read.

2. **Separate artifacts never cross.** Fact-forget writes only fact-side tables
   (`distilled_facts`, `forgotten_fingerprints`, `replaced_facts`, `memory_action_events`); content scrubs use message-side tombstones
   (`mutations`). No caller, bug or client-sent field can make a fact-forget scrub a message.
3. **A fingerprint, not the text.** Whoever deletes the fact, only SHA-256 hashes of its match keys
   (its own words and the English key) stay. Its text and earlier wordings leave the fact-side
   tables; the conversation keeps its messages. A short fact can still be guessed from its hash by
   someone who already reads the database.
   Re-distillation drops a machine candidate whose key has the same hash. A model can still rephrase
   a forgotten fact, and it is not told what was forgotten, so this is best-effort.
4. **Human precedence.** Human-authored fact ▷ human re-authoring (clears the fingerprint) ▷
   fingerprint ▷ machine re-derivation. Suppression never removes a human-authored fact.
5. **Agent forget uses the same contract** ([[0016-agent-memory-action-tools]]): durable record, no
   content scrub, and a machine context can never forget a human-authored fact.

## Consequences
- Forget never destroys history the user did not ask to erase.
- `forgotten_fingerprints` grows without bound (fine at personal scale; compaction later if needed).
- Two different machine facts that normalize to the same text are both suppressed (benign).

## Related
[[../memory]] · [[0012-conversation-and-memory-model]] · [[0013-daemon-memory-write-http-surface-caller-auth]]

