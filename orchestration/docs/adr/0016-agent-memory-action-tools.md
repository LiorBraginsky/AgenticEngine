---
status: accepted
date: 2026-07-10
last-revised: 2026-12-08
deciders: [owner]
tags: [adr, memory, agent-tools, security]
---

# ADR-0016: Agent memory tools and their guardrails

## Status

`accepted` (the owner, 2026-07-10), implemented, including the `memory_search` read tool
(2026-07-13). Revised 2026-12-08 to the current state. The general tool host is now
[[0021-widgets-are-mcp-apps]]; this ADR keeps the memory-specific guardrails, which apply
whatever mechanism exposes the tools.

## Context

When the user says "forget that" or "remember this", the agent must actually do it, not just say
it did. But a model that can write to memory is the most attractive target for prompt injection:
one successful injection could plant or delete facts that affect every future conversation.

## Decision

1. **Engine-owned memory tools.** `memory_remember`, `memory_forget` (write) and `memory_search`
   (read). They run inside the Engine; the host never sees them. They are a closed, namespaced
   set: adding a memory tool is a deliberate change, classified read/write in a registry.
   `memory_search` takes an optional `when` (a day, an ISO week or a month) and returns a date and
   a kind with every result. `rule_save` writes rules, not facts, and is not a memory tool
   ([[0028-period-records-switches-and-rules]]). Tasks have no memory tools.
2. **Capability-conditional.** No memory port (mock provider, no key) means no tools, and the
   system prompt says honestly that the agent cannot change memory. The agent never claims a tool
   it lacks or denies one it has.
3. **Guardrails** (constitutive, not optional):
   - (a) **Targeting:** the agent can only target facts injected in this turn, by a server-side
     ordinal map plus an expected-text check. It never addresses facts by ids it invented.
   - (b) **Caps:** at most 3 actions per turn, one fact per forget, no bulk operations.
   - (c) **Human precedence:** machine context can never delete or edit a human-authored fact.
   - (d) **Write parity:** agent-written facts go through the same scan, dedup and replace logic
     as distilled facts and are stamped machine-authored with provenance to the thread.
   - (e) **Audit:** every action and every refusal writes a durable event visible in the Memory
     window. No confirmation dialog; the visible audit is the safeguard.
   - (f) **Typed refusals,** never exceptions.
   - (g) **Outside text:** in a turn that read outside text, and in the turn after it,
     `memory_remember` needs a quote that stands in the person's message of that turn.
4. **Forget contract** = [[0015-intent-based-memory-forget]] fact-forget with machine context, plus a
   suppression record so the distiller does not re-learn the fact from the conversation about
   forgetting it. An explicit later "remember X" clears that record.
5. **No update tool.** A prompted correction is `memory_remember` targeting the old fact for
   replacement, through the one existing replace path.
6. **Search is untrusted input.** `memory_search` results carry no ordinals (cannot be targeted
   for writes), pass the memory scanner (flagged snippets are withheld), and are framed as quoted
   untrusted data. **Ceiling:** a fully successful injection can steer the current reply and, at
   most, write one scanned machine fact or delete up to 3 in-view machine facts, all audited.

## Consequences
- "Forget X" really forgets, and the user can see that it did.
- Any new agent tool family that changes state (mail, calendar, files) must define an equally
  explicit guardrail set and pass the approval gate ([[0022-proactivity-permission-ladder]]).

## Related
[[../memory]] · [[0012-conversation-and-memory-model]] · [[0015-intent-based-memory-forget]]
