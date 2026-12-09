/**
 * smart-distiller-provider.ts — LLM-backed incremental memory distiller (Haiku).
 *
 * id = "smart". Non-default; selected via MEMORY_PROVIDER=smart + resolvable key.
 *
 * Architecture: implements the v2-03 MemoryProvider port. `distill` runs in the
 * Phase-1 compute seam (outside any tx — the LLM await lives here). Reads ONLY
 * the just-ended thread's NEW TAIL (since its last distill_through_turn watermark),
 * fetches FTS5/BM25 candidates over the FULL corpus (outside any tx), asks Haiku
 * to propose a DistillDelta of targeted FactOps, and returns the delta.
 *
 * NEVER-THROW CONTRACT: any failure surfaces as a rejected promise to registration's
 * Phase-1 catch (→ recordDistillFailure). distill() does NOT swallow errors.
 *
 * The dead Layer-1/Layer-T/Layer-P projection post-filters are DROPPED from distill
 * (they filtered a full projection that no longer exists; forget is now durable delete
 * — a forgotten machine fact's row is removed from distilled_facts, with the AFTER DELETE
 * trigger keeping fact_fts/fact_topics in sync; no read-time suppression remains).
 * _getForgottenSuppression removed (3.0b — orphaned). retrieve kept exactly as-is.
 */

import type { MemoryProvider, DistilledFact, DistillDelta, FactOp, RetrievedSlice } from "../memory-provider.js";
import type { MemoryStore } from "../store.js";
import { REDACTION_MARKER } from "../schema.js";
import { REMEMBERED_LABEL } from "../../providers/system-prompt.js";
import type { ResolveOpts } from "../../secrets/cloud-secrets.js";
import type { ModelClient } from "../../models/types.js";
import { complete } from "../../models/complete.js";
import { createAnthropicModelClient } from "../../models/adapters/anthropic.js";
import { DEFAULT_ROLE_MODELS, roleModelRef } from "../../models/config.js";
import { logCostSink, withCostRecording } from "../../models/cost.js";
// Imported from the shared module to avoid a store→provider import cycle.
// Also re-exported so external callers can still use "from ./smart-distiller-provider.js".
import { normalizeFactText } from "../normalize-fact-text.js";
export { normalizeFactText };
import { memDebug, previewStr } from "../debug-log.js";

// ── Tunable constants (exported for unit tests) ────────────────────────────

/** Default memory-role model (override: AGENTIC_MODEL_MEMORY). No sampling params / prefill (400 on Haiku 5.5). */
export const SMART_MODEL = DEFAULT_ROLE_MODELS.memory.model;
/**
 * Cap on the LLM OUTPUT (the JSON delta op array). RUNWAY, NOT A CURE.
 * The v2-03 incremental path outputs ONE conversation's delta (new-tail ops), so the
 * output is bounded by the new-tail size, not the total archive. Any fixed cap can still
 * be hit if a single new-tail is unusually large; the stop_reason guard in distill()
 * makes the wall OBSERVABLE and NON-CORRUPTING (trigger="distill-truncated"), which is
 * the NAMED trigger for the future summarization tier (spec §1, out of scope) — the
 * actual fix. Do not treat a higher cap as the solution.
 */
export const SMART_MAX_TOKENS = 4096;
/** Per-thread message count limit before loud truncation. */
export const SMART_DIGEST_MAX_MSGS_PER_THREAD = 50;

/** Bounded slice retrieved from distilled_facts to inject at new-thread start. */
const RETRIEVE_SLICE_N = 20;

/**
 * 2c chunk-01 review FIX 3: bound the D6c soft prompt nudge to the most-recent N
 * forgotten facts. It is a SOFT nudge only — the D6b delta-apply consult is the real
 * (deterministic) suppression — so correctness never rests on this constant; it only
 * caps monotonic hot-path token growth as the corpus of forgotten facts grows.
 */
const FORGOTTEN_NUDGE_MAX = 10;

// ── System prompt (D10 — frozen shape) ────────────────────────────────────

export const SMART_SYSTEM_PROMPT = `You are a memory distiller. Your job is to extract and deduplicate the key facts from the user's conversation archive.

Output ONLY a JSON array (no prose, no fences). Each element must be an object with exactly these fields:
- "fact": a concise, self-contained statement of the fact (non-empty string)
- "provenance": the messages.id or comma-joined ids the fact was derived FROM (must appear in the digest as [role|<id>] lines)
- "scope": MUST be "thread-local" (relevant only to one thread) or "cross-thread" (relevant across sessions). NEVER use "global".
- "expiry": null, or a Unix epoch ms when the fact becomes stale
- "confidence": a number in [0, 1] indicating certainty

Rules:
- Deduplicate: one canonical fact per piece of information; cite all source threads in provenance.
- Compute counts and aggregates at distill time (e.g., "User has had 3 conversations").
- Set expiry:null unless the fact is clearly time-bound.
- Never scope a fact "global".
- Never output prose, markdown, or code fences — only the bare JSON array.
- If no facts are extractable, output [].
- Emit facts in order from most recent / most relevant to least recent, so that the most useful facts appear first.
- Write each "fact" in the SAME language the user used in the conversation (e.g. a Ukrainian conversation yields a Ukrainian "fact"); do not translate the user's language into English.`;

// ── v2-03 delta system prompt ──────────────────────────────────────────────

/**
 * System prompt for the incremental delta distiller (v2-03).
 *
 * The LLM receives:
 *   - The new-tail text (messages the user sent since the last distill watermark).
 *   - A numbered candidate pool (1..K) of existing facts from the store.
 *
 * It must return ONLY a JSON array of FactOps; no prose, no fences.
 *
 * Asymmetric-risk bias: "replace" is destructive (loses a fact).
 * Prompt instructs: emit "replace" ONLY for a genuine contradiction;
 * when uncertain, prefer "new" or "append", NEVER "replace".
 *
 * D-V6e (language preservation): "fact" is in the user's language.
 * D-V4c (canonical): "canonical" is a lowercased English match key.
 * Q6 (topics vocabulary): coarse, prompt-nudged, lowercase-kebab.
 */
export const SMART_DELTA_SYSTEM_PROMPT = `You are an incremental memory distiller. You will receive:
1. A NEW TAIL: the recent messages from a conversation thread.
2. A CANDIDATE POOL: numbered existing facts from the memory store (ordinals 1..K).

Output ONLY a JSON array of ops (no prose, no markdown fences). Each element:
{
  "op": "new" | "append" | "replace",
  "fact": "<fact text in the USER's language>",
  "canonical": "<lowercased English match key for dedup/search>",
  "topics": ["#about-user" | "#preferences" | "#projects" | "#relationships" | ...],
  "targetOrdinal": <integer 1..K, ONLY for "append" or "replace">,
  "expectedTargetText": "<the exact fact text at that ordinal, ONLY for "replace">"
}

Rules:
- "fact": write in the SAME language the user used (e.g. Ukrainian conversation → Ukrainian fact). Do NOT translate.
- "canonical": always a lowercased English phrase for FTS5 matching (e.g. "user likes tea").
- "topics": use #about-user, #preferences, #projects, #relationships; add others sparingly.
- Derive facts ONLY from the USER's statements in the NEW TAIL. ASSISTANT lines are the agent's own replies (often restating remembered facts) — NEVER create or replace a fact based on an ASSISTANT line. A user QUESTION (e.g. "what is my name?", "як мене звати?") is a REQUEST, NOT a statement — NEVER create, append, or replace a fact from a user question. Only a user STATEMENT (a declaration of new information) is a fact source. A question is not a fact source.
- op:"replace" ONLY when the USER has stated something in THIS new tail that genuinely contradicts a candidate — copy its ordinal into "targetOrdinal" AND its exact text into "expectedTargetText". If the USER has stated something in THIS new tail that genuinely contradicts a candidate, use "replace". Otherwise, do NOT touch the candidate.
- op:"append" to add a same-kind item to an existing candidate — copy its ordinal into "targetOrdinal".
- op:"new" for all other facts not contradicting any shown candidate.
- When uncertain, prefer "new" or "append". NEVER use "replace" speculatively — it is destructive.
- Never emit a "global" scope. Never produce prose.
- Return [] if nothing new is worth recording.`;

// ── Error type ─────────────────────────────────────────────────────────────

export class SmartDistillError extends Error {
  /** True only for the output-truncation case (stop_reason:"max_tokens").
   *  Lets the Phase-1 catch route truncation to a DISTINCT trigger
   *  ("reprojection-truncated") vs a generic parse/LLM failure
   *  ("reprojection-failed"). Defaults false so existing throw sites
   *  (parseFacts) keep the generic-failure routing. */
  readonly truncated: boolean;
  constructor(message: string, opts?: { truncated?: boolean }) {
    super(message);
    this.name = "SmartDistillError";
    this.truncated = opts?.truncated ?? false;
  }
}

// ── Text normalization (re-exported from normalize-fact-text.ts) ─────────────
//
// The single canonical definition lives in memory/normalize-fact-text.ts to avoid
// a store→provider import cycle (store.ts needs normalizeFactText for the
// forgotten_facts primitives). All callers import from this file (the re-export
// above keeps the public API address unchanged: "from ./smart-distiller-provider.js").
//
// Algorithm: NFKC → lowercase → strip REMEMBERED_LABEL prefix →
//   collapse whitespace runs to one space + trim →
//   strip trailing sentence punctuation (. ! ? ; ,) → strip surrounding quotes.
//
// Conservative exact-after-normalize match. A generative distiller can defeat
// this by rephrasing the fact. Never call this a hard guarantee.

// ── Digest builder (D8) ────────────────────────────────────────────────────

export interface DigestResult {
  text: string;
  empty: boolean;
}

/**
 * Builds the per-thread digest for the LLM.
 *
 * Format per thread:
 *   === thread <threadId> ===
 *   [role|<messageId>] <content>
 *   ...
 *
 * Rules (D8 triple — same as dumb-tail):
 *   - Skip messages whose content === REDACTION_MARKER (tombstoned)
 *   - Skip messages that are quarantined (isMessageQuarantined)
 *   - Skip messages whose id is fact-tombstoned (isFactTombstoned)
 *
 * Per-thread: if the surviving message count > M, take the LAST M and
 * emit a loud console.warn. NEVER silently drop the whole thread.
 */
export function buildDigest(store: MemoryStore): DigestResult {
  const threads = store.listThreads();
  const parts: string[] = [];
  const M = SMART_DIGEST_MAX_MSGS_PER_THREAD;

  for (const { thread_id } of threads) {
    const allMessages = store.readThreadMessagesForDistill(thread_id);

    // Apply the D8 triple filter
    const filtered = allMessages.filter(
      (m) =>
        m.content !== REDACTION_MARKER &&
        !store.isMessageQuarantined(m.id) &&
        !store.isFactTombstoned(m.id),
    );

    if (filtered.length === 0) continue;

    // Truncation: take the last M; emit loud warn
    let slice = filtered;
    if (filtered.length > M) {
      console.warn(
        `[smart-distiller] thread ${thread_id}: ${filtered.length} messages exceeds limit ${M}; ` +
          `truncating to the last ${M} messages. Some older messages will not be distilled this run.`,
      );
      slice = filtered.slice(-M);
    }

    // Emit the thread block
    const lines: string[] = [`=== thread ${thread_id} ===`];
    for (const m of slice) {
      lines.push(`[${m.role}|${m.id}] ${m.content}`);
    }
    parts.push(lines.join("\n"));
  }

  if (parts.length === 0) {
    return { text: "", empty: true };
  }

  return { text: parts.join("\n\n"), empty: false };
}

// ── Parse contract (D10 — defensive) ──────────────────────────────────────

/**
 * Extract the JSON array substring from raw LLM output, tolerating any wrapper.
 *
 * v2-06 D — real LLM non-deterministically wraps its JSON array in markdown
 * fences (any backtick count), inline single-backticks, prose preambles, or
 * trailing prose DESPITE the prompt forbidding it. The anchored-fence strip
 * only handles an exactly-anchored triple-fence; any other wrapper falls
 * through to JSON.parse → throws.
 *
 * Strategy: locate the FIRST '[' and the LAST ']'; if both exist and first < last,
 * return raw.slice(first, last+1). This strips fences of any backtick count,
 * language tags, leading prose, and trailing prose in one move.
 * If no '[' ... ']' bracket pair is found, return the trimmed input so the
 * existing "not valid JSON" / "not an array" SmartDistillError still fires for
 * genuinely-bad output — the never-drop failure path is preserved.
 */
export function extractJsonArray(raw: string): string {
  const trimmed = raw.trim();
  const first = trimmed.indexOf("[");
  const last = trimmed.lastIndexOf("]");
  if (first !== -1 && last !== -1 && first < last) {
    return trimmed.slice(first, last + 1);
  }
  // No bracket pair found — return as-is so the caller's JSON.parse throws
  return trimmed;
}

/**
 * Parse the raw LLM response into DistilledFact[].
 *
 * Defensive steps:
 *   1. extractJsonArray: locate first '[' / last ']' to strip any wrapper
 *      (fences, inline backticks, prose preamble/trailer — v2-06 D).
 *   2. JSON.parse in try/catch → throw SmartDistillError on failure.
 *   3. Assert top-level is an array → throw SmartDistillError if not.
 *   4. Per-element: validate shape; drop bad elements (one bad ≠ whole failure).
 *      Valid scope = "thread-local" | "cross-thread" only ("global" → dropped).
 *      Confidence clamped to [0, 1]. Provenance unresolvable → kept (layer 2 backstops).
 *   5. Stamp authored_by: "machine" on every surviving element.
 *
 * Throws SmartDistillError on non-JSON or non-array response.
 * Returns [] (empty array) if all elements are malformed — acceptable (5b).
 */
export function parseFacts(raw: string): DistilledFact[] {
  // Step 1: extract JSON array (tolerates any wrapper shape — v2-06 D)
  const cleaned = extractJsonArray(raw);

  // Step 2: JSON.parse
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new SmartDistillError(
      `[smart-distiller] LLM response is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  // Step 3: assert array
  if (!Array.isArray(parsed)) {
    throw new SmartDistillError(
      `[smart-distiller] LLM response is not a JSON array; got: ${typeof parsed}`,
    );
  }

  // Step 4+5: per-element validate, drop bad, stamp authored_by
  const validScopes = new Set(["thread-local", "cross-thread"]);
  const facts: DistilledFact[] = [];

  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;

    const obj = item as Record<string, unknown>;

    // Validate 'fact': non-empty string
    if (typeof obj["fact"] !== "string" || obj["fact"].trim() === "") continue;

    // Validate 'provenance': string (may be unresolvable — kept, layer 2 backstops)
    if (typeof obj["provenance"] !== "string" || obj["provenance"].trim() === "") continue;

    // Validate 'scope': must be "thread-local" or "cross-thread"; "global" → drop
    if (typeof obj["scope"] !== "string" || !validScopes.has(obj["scope"])) continue;

    // Validate 'expiry': null or number
    const expiry = obj["expiry"];
    if (expiry !== null && typeof expiry !== "number") continue;

    // Validate 'confidence': number, clamped to [0, 1]
    if (typeof obj["confidence"] !== "number") continue;
    const confidence = Math.min(1, Math.max(0, obj["confidence"]));

    facts.push({
      fact: obj["fact"],
      provenance: obj["provenance"],
      scope: obj["scope"] as "thread-local" | "cross-thread",
      expiry: expiry as number | null,
      confidence,
      authored_by: "machine",
    });
  }

  return facts;
}

// ── v2-03 delta op parser ──────────────────────────────────────────────────

/**
 * Parse the raw LLM response into FactOp[].
 *
 * Defensive steps:
 *   1. extractJsonArray: locate first '[' / last ']' to strip any wrapper
 *      (fences, inline backticks, prose preamble/trailer — v2-06 D).
 *   2. JSON.parse in try/catch → throw SmartDistillError on failure.
 *   3. Assert top-level is an array → throw SmartDistillError if not.
 *   4. Per-element: validate shape; drop malformed ops (one bad ≠ whole failure).
 *      Valid op ∈ {"new","append","replace"}. Non-empty fact string. canonical string
 *      (default "" → caller falls back to normalizeFactText). topics array.
 *      targetOrdinal: small positive integer (optional). expectedTargetText: string (optional).
 *      Never emit a global-scoped anything (no scope field on FactOp — enforced by port).
 *
 * Throws SmartDistillError on non-JSON or non-array response.
 * Returns [] if all elements are malformed.
 */
export function parseOps(raw: string): FactOp[] {
  // Step 1: extract JSON array (tolerates any wrapper shape — v2-06 D)
  const cleaned = extractJsonArray(raw);

  // Step 2: JSON.parse
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new SmartDistillError(
      `[smart-distiller] LLM delta response is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  // Step 3: assert array
  if (!Array.isArray(parsed)) {
    throw new SmartDistillError(
      `[smart-distiller] LLM delta response is not a JSON array; got: ${typeof parsed}`,
    );
  }

  // Step 4: per-element validate and collect good ops
  const validOps = new Set(["new", "append", "replace"]);
  const ops: FactOp[] = [];

  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;

    const obj = item as Record<string, unknown>;

    // Validate 'op': must be "new" | "append" | "replace"
    if (typeof obj["op"] !== "string" || !validOps.has(obj["op"])) continue;

    // Validate 'fact': non-empty string
    if (typeof obj["fact"] !== "string" || obj["fact"].trim() === "") continue;

    // Validate 'canonical': string (may be empty — caller falls back to normalizeFactText)
    const canonical = typeof obj["canonical"] === "string" ? obj["canonical"] : "";

    // Validate 'topics': array of strings
    const topicsRaw = obj["topics"];
    const topics: string[] = Array.isArray(topicsRaw)
      ? (topicsRaw as unknown[]).filter((t): t is string => typeof t === "string")
      : [];

    // Optional 'targetOrdinal': small positive integer
    let targetOrdinal: number | undefined;
    if (obj["targetOrdinal"] !== undefined) {
      const ord = obj["targetOrdinal"];
      if (typeof ord === "number" && Number.isInteger(ord) && ord >= 1) {
        targetOrdinal = ord;
      }
      // malformed targetOrdinal → drop the field but keep the op (demote to new on apply)
    }

    // Optional 'expectedTargetText': string
    let expectedTargetText: string | undefined;
    if (typeof obj["expectedTargetText"] === "string") {
      expectedTargetText = obj["expectedTargetText"];
    }

    ops.push({
      op: obj["op"] as FactOp["op"],
      fact: obj["fact"],
      canonical,
      topics,
      ...(targetOrdinal !== undefined ? { targetOrdinal } : {}),
      ...(expectedTargetText !== undefined ? { expectedTargetText } : {}),
    });
  }

  return ops;
}

// ── DI options ─────────────────────────────────────────────────────────────

export interface SmartDistillerOptions {
  /** Pre-built model client (Phase 2 S1b). Takes highest precedence. */
  model?: ModelClient;
  /** Injected resolver options for unit tests (fakes the Keychain without shelling out). */
  resolverOpts?: ResolveOpts;
  /** Direct key injection (callers with an explicit key). Empty string = resolve. */
  apiKey?: string;
  /** HTTP seam for tests (a fake Anthropic endpoint behind the real adapter). */
  fetch?: typeof globalThis.fetch;
  /** Adapter retry count (tests pass 0). */
  maxRetries?: number;
}

function defaultMemoryModel(opts: SmartDistillerOptions): ModelClient {
  // roleModelRef("memory") only yields "anthropic" until S2 adds other providers.
  const ref = roleModelRef("memory");
  const client = createAnthropicModelClient({
    model: ref.model,
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    ...(opts.resolverOpts ? { resolverOpts: opts.resolverOpts } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.maxRetries !== undefined ? { maxRetries: opts.maxRetries } : {}),
  });
  return withCostRecording(client, "memory", logCostSink);
}

// ── Provider class ─────────────────────────────────────────────────────────

/**
 * SmartDistillerProvider — LLM-backed incremental distiller (Haiku).
 *
 * id = "smart". Non-default; register via MEMORY_PROVIDER=smart.
 *
 * distill(store, triggerThreadId) — v2-03 incremental flow:
 *   1. Read distilled_through_turn (resilient, R2).
 *   2. readNewTailSince(threadId, distilled_through_turn) — filter tombstones/quarantine.
 *   3. Empty tail → short-circuit {ops:[], candidateIds:[]} (no LLM call).
 *   4. Build tail text; fetchCandidatesRanked(tailText) — ALL facts when corpus ≤ ALL_FACTS_CAP (50); hybrid RRF ranker (≤ CANDIDATE_TOP_K) above the cap (2d).
 *   5. Build numbered candidate pool (1..K → {fact, topics}).
 *   6. ONE LLM call (SMART_DELTA_SYSTEM_PROMPT; outside any tx — Phase-1 compute seam).
 *   7. stop_reason guard → throw SmartDistillError({truncated:true}).
 *   8. parseOps(rawText) → FactOp[] (defensive; drops malformed ops).
 *   9. Return DistillDelta {threadId, ops, candidateIds, distilledThroughMarker, distilledThroughTurn}.
 *
 * Dead Layer-1/Layer-T/Layer-P projection post-filters DROPPED (they filtered a full
 * projection that no longer exists; forget is now durable delete — forgotten machine facts
 * are removed from distilled_facts, AFTER DELETE trigger keeps fact_fts/fact_topics in sync).
 *
 * _getForgottenSuppression removed (3.0b — orphaned). retrieve KEPT exactly as-is.
 *
 * Any failure (LLM/parse) rejects — routes to registration's never-drop failure path.
 */
export class SmartDistillerProvider implements MemoryProvider {
  readonly id = "smart";

  /** Key resolution is lazy inside the adapter (first distill), and never logs the key. */
  private readonly _model: ModelClient;

  constructor(opts: SmartDistillerOptions = {}) {
    this._model = opts.model ?? defaultMemoryModel(opts);
  }

  /**
   * Incremental distill — reads the new tail since the last distill watermark.
   *
   * NEVER-THROW: LLM/parse failures surface as rejected promises to registration's
   * Phase-1 catch (recordDistillFailure). This method does NOT swallow errors.
   *
   * The dead Layer-1/Layer-T/Layer-P projection post-filters are NOT applied here —
   * they filtered a full projection that no longer exists. The store read-side
   * suppression (MAJOR-1, relay-004) covers the live slice. _getForgottenSuppression
   * removed (3.0b — orphaned). retrieve is kept for the retrieve() path.
   */
  async distill(store: MemoryStore, triggerThreadId: string): Promise<DistillDelta> {
    // Phase 1: read watermark (resilient R2 — column may be absent on pre-v2-03 stores)
    const state = store.readThreadDistillState(triggerThreadId);
    const sinceTurn = state.distilled_through_turn;

    // Phase 2: read new tail since the watermark (tombstone/quarantine-honored).
    // `readNewTailSince` uses `turn_index > sinceTurn` (strict greater-than).
    // `sinceTurn = -1` is the sentinel for "never distilled yet" (schema default).
    // A thread's first message is at turn_index = 0, so turn_index > -1 = all messages.
    // After a real distill the watermark is advanced to maxTurnIndex (≥ 0), so
    // -1 correctly captures only the first-distill case without a special branch.
    const allTail = store.readNewTailSince(triggerThreadId, sinceTurn);

    // Filter: drop REDACTION_MARKER (tombstoned) and quarantined messages
    const tail = allTail.filter(
      (m) =>
        m.content !== REDACTION_MARKER &&
        !store.isMessageQuarantined(m.id),
    );

    // Phase 3: empty tail → short-circuit (no LLM call)
    const distilledThroughMarker = store.readThreadMarker(triggerThreadId);
    const distilledThroughTurn = store.maxTurnIndex(triggerThreadId);

    if (tail.length === 0) {
      return {
        threadId: triggerThreadId,
        ops: [],
        candidateIds: [],
        distilledThroughMarker,
        distilledThroughTurn,
      };
    }

    // Phase 4: build tail text — "[role|id] content" line format, one line per message
    const tailText = tail
      .map((m) => `[${m.role}|${m.id}] ${m.content}`)
      .join("\n");

    // Phase 4b: hybrid candidate-fetch over the FULL corpus (outside any tx). Below ALL_FACTS_CAP
    // this is all-facts (unchanged); above it, the hybrid ranker (BM25 ∪ embedding-cosine, RRF)
    // REPLACES BM25-only — closing the cross-language candidate miss (hybrid-retrieval 2d, spec §3.5).
    const candidates = await store.fetchCandidatesRanked(tailText);
    const candidateIds = candidates.map((c) => c.id);

    // Phase 5: build numbered candidate pool for the prompt (1..K → {fact, topics})
    const poolLines = candidates.map((c, i) => {
      const topicsStr = c.topics.length > 0 ? ` [${c.topics.join(", ")}]` : "";
      return `${i + 1}. ${c.fact}${topicsStr}`;
    });
    const poolSection =
      poolLines.length > 0
        ? `\nEXISTING FACTS (candidates 1..${candidates.length}):\n${poolLines.join("\n")}`
        : "\nEXISTING FACTS: (none yet)";

    // ── D1 distill INPUT log (env-gated, zero-cost when OFF) ─────────────────
    // Logs tail + candidates just before the LLM call — the diagnosis enabler.
    memDebug("distill", {
      threadId: triggerThreadId,
      sinceTurn,
      tail: tail.map((m) => ({
        id: m.id,
        role: m.role,
        len: m.content.length,
        preview: previewStr(m.content),
      })),
      candidates: candidates.map((c, i) => ({
        ordinal: i + 1,
        id: c.id,
        factPreview: previewStr(c.fact),
      })),
    });

    // Phase 6: ONE LLM call (outside any tx — grill #6 seam)

    // D6c soft layer (spec §3.6, 2c chunk-01): nudge the LLM not to re-emit facts the user
    // asked to forget. Honestly ranked a nudge, not defense (the D6b consult is the real
    // suppression). Gated STRICTLY on non-empty so the common-case prompt (no forgets yet)
    // stays byte-unchanged and every existing prompt/userContent test stays green. Bounded to
    // the most-recent FORGOTTEN_NUDGE_MAX (2c-01 review FIX 3 — unbounded would grow this
    // prompt monotonically, cross-thread, as the forgotten-fact corpus grows).
    const forgotten = store.readForgottenFacts(FORGOTTEN_NUDGE_MAX);
    const forgottenSection =
      forgotten.length > 0
        ? `\n\nDo NOT re-emit facts the user asked to forget: ${forgotten.map((f) => f.raw_text).join("; ")}.`
        : "";

    const userContent = `NEW TAIL:\n${tailText}${poolSection}${forgottenSection}`;

    const response = await complete(this._model, {
      system: SMART_DELTA_SYSTEM_PROMPT,
      messages: [{ role: "user", content: userContent }],
      maxTokens: SMART_MAX_TOKENS,
    });
    // A model/key failure rejects → registration's never-drop failure path (unchanged contract).
    if (!response.ok) {
      throw new Error(`[smart-distiller] model call failed (${response.kind}): ${response.detail}`);
    }

    // Phase 7: output-truncation guard — throw a DISTINCT truncation error
    // so registration can route to trigger="distill-truncated" (not "distill-failed").
    if (response.stopReason === "max_tokens") {
      throw new SmartDistillError(
        "[smart-distiller] LLM delta output hit the SMART_MAX_TOKENS cap (stop_reason=max_tokens); " +
          "the op array is truncated. Not parsing the partial body.",
        { truncated: true },
      );
    }

    // Phase 8: defensive parse (throws SmartDistillError on bad JSON/non-array; drops malformed ops)
    const ops = parseOps(response.text);

    // Phase 9: return the delta
    return {
      threadId: triggerThreadId,
      ops,
      candidateIds,
      distilledThroughMarker,
      distilledThroughTurn,
    };
  }

  /**
   * Compose the bounded distilled slice for injection at a new thread's start.
   * Identical contract to DumbTailProvider.retrieve.
   *
   * v2-04: the isForgottenNormalizedText backstop is REMOVED from THIS retrieve() path
   * (Ruling 1-b) — durable-delete already keeps a forgotten fact out of distilled_facts,
   * so retrieve() needs no suppression check of its own. This does NOT mean forgotten_facts
   * is dead: as of 2c chunk-01 it is LIVE again — the D6c soft nudge above (readForgottenFacts)
   * and the D6b consult in distiller-registration.ts are the real defenses against re-derivation.
   * Retains: isFactTombstoned (MF-05 T1.2 — mutations tombstone backstop).
   */
  async retrieve(store: MemoryStore, forThreadId: string): Promise<RetrievedSlice> {
    // MF-04 (5f): scope-filtered read — thread-local facts of OTHER threads excluded.
    const rows = store.readDistilledFactsForThread(forThreadId, RETRIEVE_SLICE_N);
    // Backstop: isFactTombstoned (MF-05 T1.2 — mutations tombstone)
    const live = rows.filter(
      (f) => !store.isFactTombstoned(f.provenance),
    );
    // ── D1 retrieve log (env-gated, zero-cost when OFF) ──────────────────────
    memDebug("retrieve", {
      forThreadId,
      injected: live.map((f, i) => ({
        id: f.id,
        factPreview: previewStr(f.fact),
        order: i,
      })),
    });
    return Promise.resolve({
      messages: live.map((f) => ({ role: "user" as const, content: `${REMEMBERED_LABEL}${f.fact}` })),
      injectedFactIds: live.map((f) => f.id),
    });
  }
}

// Note: sortedSet / setsEqual / Layer-P (provenance-SET equality filter) were dropped in
// v2-03 — the distill path no longer runs a full projection post-filter.
// _getForgottenSuppression (which built provSets) was removed in 3.0b: the private helper
// was orphaned when the Layer-1/T/P post-filters were dropped from distill(). forget is now
// durable delete (v2-04): forgotten machine facts are deleted from distilled_facts; the AFTER
// DELETE trigger keeps fact_fts/fact_topics in sync. No read-time suppression remains.
