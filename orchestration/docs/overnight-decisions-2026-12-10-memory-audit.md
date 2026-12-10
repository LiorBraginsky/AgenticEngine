# Overnight decisions 2026-12-10/11: memory audit

Lior asked (2026-12-10 ~00:17 Kyiv) to check whether the old memory subsystem (super-chat, forget,
hybrid search, distillation) still works end to end. Lane chosen by the agent: **light** (daemon-
internal behaviour, no wire or schema change), plus a security note because a download turns on.

## Findings

| Area | Status | Evidence |
|---|---|---|
| Archive, facts, provenance, forget fact / thread, edit | works | 497 memory tests pass; real-daemon tests (thread-forget, hatch, write-gate) |
| Distiller model from Settings (memory role, any vendor) | works | `memory-provider-selector.ts` uses `roleCredential("memory")`; keyless → DumbTail |
| Cross-thread injection ("super-chat") | **broken in practice** | distillation ran only on dismiss; the overlay keeps one thread until "New conversation" (main.ts `resetConversation`), voice uses the same path. New test `idle-consolidation.daemon.test.ts` was red. |
| Hybrid search (BM25 + embeddings) | **semantic leg never on in the app** | model downloads only with `AGENTIC_EMBED_AUTODOWNLOAD=1`, which nothing set; ADR-0017 says the first run downloads it |

## Decisions

1. **Idle distillation.** After each finished turn a per-thread timer restarts; after 3 min of
   quiet the thread is distilled without being dismissed. Why: no overlay change needed, works for
   text and voice, the distiller is already incremental and idempotent. Cost: one memory-role call
   per quiet period with new messages.
2. **Embedding model download on in the packaged app**, pinned to commit
   `761b726dd34fb83930e26aab4e9ac3899aa1fa78` with SHA-256 checks (before this it downloaded from
   `main` unchecked). Only a public model is fetched; no user content leaves the device
   (ADR-0017 egress rule holds).

## What Lior should check (unproven on the Mac)

- Say or type a fact ("my sister is Dana"), wait ~3 min WITHOUT "New conversation", then ⌘N and
  ask "who is my sister?" → Engine answers from memory.
- After the first start with internet, `~/.agentic-engine/models/` holds the e5 model; ask in
  English about a fact said in Ukrainian → found.

## Not done (follow-ups)

- A long-lived thread gets cross-thread facts only from its first turn plus per-turn retrieval;
  rolling a thread over after hours of silence is a separate decision.
- No progress UI for the ~135 MB download.
