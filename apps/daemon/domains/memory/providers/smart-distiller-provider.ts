import type { MemoryProvider, DistilledFact, DistillDelta, FactOp, RetrievedSlice } from "../memory-provider.js";
import type { MemoryStore } from "../store.js";
import { REDACTION_MARKER } from "../schema.js";
import { REMEMBERED_LABEL } from "../memory-provider.js";
import { complete, createRoleBaseClient, withCostRecording, type ModelClient, type ModelRef, type ModelRole, type RoleClientOptions } from "../../models/index.js";
import { normalizeFactText } from "../normalize-fact-text.js";
export { normalizeFactText };
import { memDebug, previewStr } from "../debug-log.js";

export const SMART_MAX_TOKENS = 4096;
export const SMART_DIGEST_MAX_MSGS_PER_THREAD = 50;

const RETRIEVE_SLICE_N = 20;

const FORGOTTEN_NUDGE_MAX = 10;

export const SMART_SYSTEM_PROMPT = `You are a memory distiller. Your job is to extract and deduplicate the key facts from the user's conversation archive.

Output ONLY a JSON array (no prose, no fences). Each element must be an object with exactly these fields:
- "fact": a concise, self-contained statement of the fact (non-empty string)
- "provenance": the messages.id or comma-joined ids the fact was derived FROM (must appear in the digest as [role|<id>] lines)
- "expiry": null, or a Unix epoch ms when the fact becomes stale
- "confidence": a number in [0, 1] indicating certainty

Rules:
- Deduplicate: one canonical fact per piece of information; cite all source threads in provenance.
- Compute counts and aggregates at distill time (e.g., "User has had 3 conversations").
- Set expiry:null unless the fact is clearly time-bound.
- Never output prose, markdown, or code fences — only the bare JSON array.
- If no facts are extractable, output [].
- Emit facts in order from most recent / most relevant to least recent, so that the most useful facts appear first.
- Write each "fact" in the SAME language the user used in the conversation (e.g. a Ukrainian conversation yields a Ukrainian "fact"); do not translate the user's language into English.`;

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
- The user often SPEAKS, and speech recognition mishears: a USER line can hold wrong or meaningless words. NEVER create, append, or replace a fact from a USER line that reads as garbled or makes no sense as something a person would tell an assistant, or that the ASSISTANT's reply shows it did not understand (it says a word was unclear or possibly misrecognized, or asks the user to repeat or clarify). If the user then repeats or corrects it clearly, use that clear statement instead. When in doubt, record nothing: a missing fact costs less than a false one.
- op:"replace" ONLY when the USER has stated something in THIS new tail that genuinely contradicts a candidate — copy its ordinal into "targetOrdinal" AND its exact text into "expectedTargetText". If the USER has stated something in THIS new tail that genuinely contradicts a candidate, use "replace". Otherwise, do NOT touch the candidate.
- op:"append" to add a same-kind item to an existing candidate — copy its ordinal into "targetOrdinal".
- op:"new" for all other facts not contradicting any shown candidate.
- When unsure WHICH op fits a clear statement, prefer "new" or "append". NEVER use "replace" speculatively — it is destructive.
- Never produce prose.
- Return [] if nothing new is worth recording.`;

export class SmartDistillError extends Error {
  readonly truncated: boolean;
  constructor(message: string, opts?: { truncated?: boolean }) {
    super(message);
    this.name = "SmartDistillError";
    this.truncated = opts?.truncated ?? false;
  }
}

export class DistillSkippedError extends Error {
  override name = "DistillSkippedError";
}

export interface DigestResult {
  text: string;
  empty: boolean;
}

export function buildDigest(store: MemoryStore): DigestResult {
  const threads = store.listThreads();
  const parts: string[] = [];
  const M = SMART_DIGEST_MAX_MSGS_PER_THREAD;

  for (const { thread_id } of threads) {
    const allMessages = store.readThreadMessagesForDistill(thread_id);

    const filtered = allMessages.filter(
      (m) =>
        m.content !== REDACTION_MARKER &&
        !store.isMessageQuarantined(m.id) &&
        !store.isFactTombstoned(m.id),
    );

    if (filtered.length === 0) continue;

    let slice = filtered;
    if (filtered.length > M) {
      console.warn(
        `[smart-distiller] thread ${thread_id}: ${filtered.length} messages exceeds limit ${M}; ` +
          `truncating to the last ${M} messages. Some older messages will not be distilled this run.`,
      );
      slice = filtered.slice(-M);
    }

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

export function extractJsonArray(raw: string): string {
  const trimmed = raw.trim();
  const first = trimmed.indexOf("[");
  const last = trimmed.lastIndexOf("]");
  if (first !== -1 && last !== -1 && first < last) {
    return trimmed.slice(first, last + 1);
  }
  return trimmed;
}

export function parseFacts(raw: string): DistilledFact[] {
  const cleaned = extractJsonArray(raw);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new SmartDistillError(
      `[smart-distiller] LLM response is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  if (!Array.isArray(parsed)) {
    throw new SmartDistillError(
      `[smart-distiller] LLM response is not a JSON array; got: ${typeof parsed}`,
    );
  }

  const facts: DistilledFact[] = [];

  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;

    const obj = item as Record<string, unknown>;

    if (typeof obj["fact"] !== "string" || obj["fact"].trim() === "") continue;

    if (typeof obj["provenance"] !== "string" || obj["provenance"].trim() === "") continue;

    const expiry = obj["expiry"];
    if (expiry !== null && typeof expiry !== "number") continue;

    if (typeof obj["confidence"] !== "number") continue;
    const confidence = Math.min(1, Math.max(0, obj["confidence"]));

    facts.push({
      fact: obj["fact"],
      provenance: obj["provenance"],
      scope: "cross-thread",
      expiry: expiry as number | null,
      confidence,
      authored_by: "machine",
    });
  }

  return facts;
}

export function parseOps(raw: string): FactOp[] {
  const cleaned = extractJsonArray(raw);

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (e) {
    throw new SmartDistillError(
      `[smart-distiller] LLM delta response is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  if (!Array.isArray(parsed)) {
    throw new SmartDistillError(
      `[smart-distiller] LLM delta response is not a JSON array; got: ${typeof parsed}`,
    );
  }

  const validOps = new Set(["new", "append", "replace"]);
  const ops: FactOp[] = [];

  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;

    const obj = item as Record<string, unknown>;

    if (typeof obj["op"] !== "string" || !validOps.has(obj["op"])) continue;

    if (typeof obj["fact"] !== "string" || obj["fact"].trim() === "") continue;

    const canonical = typeof obj["canonical"] === "string" ? obj["canonical"] : "";

    const topicsRaw = obj["topics"];
    const topics: string[] = Array.isArray(topicsRaw)
      ? (topicsRaw as unknown[]).filter((t): t is string => typeof t === "string")
      : [];

    let targetOrdinal: number | undefined;
    if (obj["targetOrdinal"] !== undefined) {
      const ord = obj["targetOrdinal"];
      if (typeof ord === "number" && Number.isInteger(ord) && ord >= 1) {
        targetOrdinal = ord;
      }
    }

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

export type SmartDistillerOptions = RoleClientOptions & { connection?: ModelRole };

export class SmartDistillerProvider implements MemoryProvider {
  readonly id = "smart";

  private readonly _model: ModelClient;

  constructor(opts: SmartDistillerOptions = {}) {
    const { connection = "memory", ...clientOpts } = opts;
    this._model = withCostRecording(createRoleBaseClient(connection, clientOpts), "memory");
  }

  get modelRef(): ModelRef {
    return this._model.ref;
  }

  async distill(store: MemoryStore, triggerThreadId: string): Promise<DistillDelta> {
    const state = store.readThreadDistillState(triggerThreadId);
    const sinceTurn = state.distilled_through_turn;

    const allTail = store.readNewTailSince(triggerThreadId, sinceTurn);

    const tail = allTail.filter(
      (m) =>
        m.content !== REDACTION_MARKER &&
        !store.isMessageQuarantined(m.id),
    );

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

    const tailText = tail
      .map((m) => `[${m.role}|${m.id}] ${m.content}`)
      .join("\n");

    // Phase 4b: hybrid candidate-fetch over the FULL corpus (outside any tx). Below ALL_FACTS_CAP
    // this is all-facts (unchanged); above it, the hybrid ranker (BM25 ∪ embedding-cosine, RRF)
    // REPLACES BM25-only — closing the cross-language candidate miss (hybrid-retrieval 2d, spec §3.5).
    const candidates = await store.fetchCandidatesRanked(tailText);
    const candidateIds = candidates.map((c) => c.id);

    const poolLines = candidates.map((c, i) => {
      const topicsStr = c.topics.length > 0 ? ` [${c.topics.join(", ")}]` : "";
      return `${i + 1}. ${c.fact}${topicsStr}`;
    });
    const poolSection =
      poolLines.length > 0
        ? `\nEXISTING FACTS (candidates 1..${candidates.length}):\n${poolLines.join("\n")}`
        : "\nEXISTING FACTS: (none yet)";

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
    if (!response.ok) {
      throw new DistillSkippedError(`[smart-distiller] model call failed (${response.kind}): ${response.detail}`);
    }

    if (response.stopReason === "max_tokens") {
      throw new SmartDistillError(
        "[smart-distiller] LLM delta output hit the SMART_MAX_TOKENS cap (stop_reason=max_tokens); " +
          "the op array is truncated. Not parsing the partial body.",
        { truncated: true },
      );
    }

    const ops = parseOps(response.text);

    return {
      threadId: triggerThreadId,
      ops,
      candidateIds,
      distilledThroughMarker,
      distilledThroughTurn,
    };
  }

  async retrieve(store: MemoryStore, forThreadId: string): Promise<RetrievedSlice> {
    const rows = store.readInjectableFacts(RETRIEVE_SLICE_N);
    const live = rows.filter(
      (f) => !store.isFactTombstoned(f.provenance),
    );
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
