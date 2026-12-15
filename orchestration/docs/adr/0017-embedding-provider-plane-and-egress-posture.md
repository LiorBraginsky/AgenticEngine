---
status: accepted
date: 2026-07-13
last-revised: 2026-12-08
deciders: [owner]
tags: [adr, memory, embeddings, privacy, egress]
---

# ADR-0017: Local-first embeddings and the egress posture

## Status

`accepted` (the owner, 2026-07-14), implemented. Revised 2026-12-08: the embedding plane is now the
`embeddings` role of [[0019-model-roles-and-provider-layer]], and the egress posture below is the
general rule for any personal data leaving the device (voice audio included, see
[[0020-realtime-voice-conversation]]).

## Context

Embedding memory text means handing personal content to a model. Where that model runs is a
privacy decision, not a performance knob. Vectors are also derived state: model-specific, bound to
the content they came from, and silently wrong if mixed across models.

## Decision

1. **Embedding provider interface** `{ id, modelId, dims, embed(texts) → vectors | null }`.
   `null` never throws and never blocks: retrieval degrades to lexical (BM25) only.
2. **Local by default.** The default runs in-process via `onnxruntime-web` WASM (model `multilingual-e5-small`),
   with no native addon (the native ONNX path crashes under Bun). Nothing leaves the device.
3. **Egress rule (general):** personal content (memory, audio, files) leaves the device only
   through a lane the user explicitly enabled and the settings screen names. **No default and no
   fallback may silently switch to a cloud lane.** A failed local lane degrades; it never escalates
   to cloud on its own.
4. **Vector lifecycle.** Embed at write time; stamp `model_id` on every vector; never compare
   vectors from different models; a model change is an explicit, logged full re-embed. Scrubbed
   content's vectors are deleted in the same transaction, and async embedding re-checks tombstones.
5. **Boring storage.** SQLite BLOB columns and brute-force cosine in TypeScript; no vector
   extension, no ANN index until the corpus reaches tens of thousands of rows.

## Consequences
- Cross-language retrieval (e.g. Ukrainian fact, English question) works with zero egress.
- Ukrainian/Russian quality of the local model must be watched with the golden eval
  (`packages/daemon/scripts/retrieval-golden-eval.ts`); if it fails, a hosted lane may be offered
  as an explicit opt-in, never as a default.
- First run downloads the model (~100+ MB); until then retrieval is lexical only.

## Related
[[../memory]] · [[../research/2026-07-13-hybrid-retrieval-bm25-embeddings]] · [[0019-model-roles-and-provider-layer]]
