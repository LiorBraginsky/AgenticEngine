---
title: Memory subsystem (as built)
status: living-document
last-major-update: 2026-12-08
---

# Memory subsystem (as built)

Memory is the most finished part of the Engine and the product's moat: the companion has to
remember people, projects and promises across days, and the user has to be able to see, correct
and erase what it remembers. This page is the map of what exists. The binding decisions are in
ADRs 0012, 0013, 0015, 0016, 0017; the code is in `packages/daemon/src/memory/`.

## 1. Model

- A **thread** is one conversation. Every message is stored in an **archive** that is never
  silently rewritten (`messages`).
- After turns, a **distiller** extracts durable **facts** from the thread into the
  **distilled store** (`distilled_facts`). Facts are shared across all threads: this is the
  "super-chat" ([[adr/0012-conversation-and-memory-model]]).
- Every new turn gets the relevant facts **injected**, tagged with their provenance.
- Facts are **stable**: a fact stays unchanged until something explicitly replaces, edits or
  forgets it (ADR-0012 amendment 2026-06-13).
- Facts are **source-independent**: erasing the conversation a fact came from does not delete the
  fact; forgetting the fact is a separate act (ADR-0012 rider, Ruling 2).

## 2. Main parts

| Part | File(s) | What it does |
|---|---|---|
| Store + schema | `store.ts`, `schema.ts` | SQLite (`bun:sqlite`): threads, messages, facts, tombstones, forgotten facts, embeddings, FTS5 indexes, audit events. |
| Write gate | `write-gate.ts` | The only path that writes or scrubs memory; scans writes for injection ([[adr/0012-conversation-and-memory-model]] 5d) and enforces human-over-machine precedence. |
| Scanner | `scanner/memory-scanner.ts` | Flags prompt-injection / poisoning attempts in content headed for memory. |
| Distiller | `providers/smart-distiller-provider.ts` | LLM-based incremental fact extraction (model: `claude-haiku-5-5`). Falls back to `providers/dumb-tail-provider.ts` (no LLM) when no key is available. |
| Retrieval | `embedding/hybrid-ranker.ts` | BM25 (FTS5) + embedding cosine fused with RRF; below 50 facts the whole fact set is the candidate pool; above that the hybrid ranker picks candidates. |
| Embeddings | `embedding/local-wasm-embedding-provider.ts` | Local `multilingual-e5-small` via `onnxruntime-web` WASM; nothing leaves the device ([[adr/0017-embedding-provider-plane-and-egress-posture]]). |
| Hatch | `hatch.ts` | User-facing operations: view, edit a fact, forget a fact, forget a whole thread. |
| HTTP surface | `http-routes.ts` | `/memory/*` on loopback: reads open, writes need the per-install token ([[adr/0013-daemon-memory-write-http-surface-caller-auth]]). |
| Agent tools | `../providers/memory-action-tools.ts`, `memory-action-port.ts` | `memory_remember`, `memory_forget`, `memory_search` for the agent, with hard caps and a visible audit trail ([[adr/0016-agent-memory-action-tools]]). |
| Memory window | `apps/overlay/src/memory/` | In-app view/edit/forget with provenance, reachable from the tray. |

### When distillation runs

- On **dismiss** (the socket closes: "New conversation", × on the card, app quit).
- On **idle** (since 2026-12-10): a thread with no new turn for `AGENTIC_MEMORY_IDLE_MS`
  (default 3 min, `0` = off) is distilled without being dismissed (`idle-consolidation.ts`). The
  overlay keeps one thread open until "New conversation", so dismiss alone left most talk
  undistilled. Both paths are incremental and idempotent (watermarks), so they never duplicate.

### Embedding model download

The packaged app sets `AGENTIC_EMBED_AUTODOWNLOAD=1` (sidecar.rs), so the first start downloads
`multilingual-e5-small` (≈135 MB) from Hugging Face, pinned to one commit and checked by SHA-256.
Until it is on disk, retrieval is lexical only (BM25). Dev runs still download only on request.

## 3. Forget semantics ([[adr/0015-intent-based-memory-forget]])

- **Forget a fact:** removes it now and records it so re-distillation does not bring it back
  (best-effort suppression, stated honestly).
- **Forget a thread:** one transaction scrubs message content, search indexes and vectors and
  leaves a visible "forgotten" husk. Facts derived from it survive unless forgotten separately.
- **Edit a fact:** a human edit is marked human-authored and machine processes can never
  overwrite or delete it.

## 4. Invariants every change must keep

1. Nothing in memory is silently overwritten; every machine write passes the write gate.
2. Human-authored facts outrank machine facts; machine context cannot delete or edit them.
3. Scrubbed content never comes back: vectors and index rows are removed in the same
   transaction, and async embedding re-checks tombstones.
4. Embeddings from different models are never compared; a model change is a full re-embed.
5. Memory works without any cloud key (degraded quality, not an outage).
6. The user can always see what the agent remembers and why (provenance), and can erase it.

## 5. What memory needs next (for the daily loop)

These are roadmap items, not built:
- **Commitments** as a first-class type: who, what, by when, status, source. A ritual's close
  writes them; prep and the return read them.
- **Storage behind an interface** so the core can run where `bun:sqlite` does not (mobile,
  hosted); see [[adr/0018-portable-engine-core]].
- **Distiller model from config** (`memory` role) instead of a constant; see
  [[adr/0019-model-roles-and-provider-layer]].
- **Multilingual quality**: English, Ukrainian and Russian facts must dedupe and retrieve across
  languages (the embedding leg already bridges scripts; keep a golden eval for it:
  `packages/daemon/scripts/retrieval-golden-eval.ts`).

## Related

[[architecture]] · [[research/README]] (retrieval research behind §2)
