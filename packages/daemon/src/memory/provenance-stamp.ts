import type { Envelope } from "@agentic/protocol";
import { REMEMBERED_LABEL } from "../providers/system-prompt.js";

/**
 * Line appended to show_text content when a reply used injected cross-thread memory.
 *
 * Points at the in-overlay Memory window (tray → "Open Memory…", the exact live label
 * in apps/overlay/src-tauri/src/lib.rs). The old history.html port-URL was dropped
 * (spec 2026-07-13-in-answer-provenance-affordance §0.3): the overlay is by definition
 * running when this line renders, so the tray path is always available, and the URL was
 * inert plain text anyway (text-reply.ts is textContent-only).
 */
export function provenanceLine(): string {
  return `\n\n— this reply used remembered context · view it in the menu bar → Open Memory…`;
}

/**
 * Pure helper — stamps a provenance line onto a show_text tool_call envelope.
 *
 * If `env` is a `tool_call` whose `payload.tool === "show_text"`, returns a deep
 * copy with the provenance line appended to `payload.args.text.content`.
 * All other envelopes are returned as the SAME reference (no allocation).
 *
 * The stamped envelope passes `parseEnvelope` validation because `content` is
 * an unconstrained string in `TextPrimitive` (primitives.ts:47-51).
 *
 * FROZEN: does not modify packages/protocol/** (additive string growth only).
 */
export function stampProvenance(env: Envelope): Envelope {
  if (env.type !== "tool_call") return env;
  if (env.payload.tool !== "show_text") return env;

  const original = env.payload.args.text.content;
  return {
    ...env,
    payload: {
      ...env.payload,
      args: {
        text: {
          ...env.payload.args.text,
          content: original + provenanceLine(),
        },
      },
    },
  };
}

/** The reply text without the provenance line: speech and captions never carry it. */
export function stripProvenance(text: string): string {
  return text.split(provenanceLine()).join("");
}

/** What a turn was given: the remembered facts and everything already said in this conversation. */
export interface MemoryUse {
  /** The remembered facts injected this turn (with or without their `[remembered] N.` prefix). */
  facts: string[];
  /** This conversation so far: the user's message of this turn and the thread's own earlier messages. */
  conversation: string[];
}

const WORD = /[\p{L}\p{N}]{4,}/gu;
const STEM_CHARS = 4;
/** A word that many facts share ("user", "likes") says nothing about which fact a reply used. */
const MAX_FACTS_SHARING_A_WORD = 2;

/** Word starts, so inflected forms of a word match in any language (no word lists, no per-language rules). */
function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.normalize("NFKC").toLowerCase().match(WORD) ?? []) out.add(w.slice(0, STEM_CHARS));
  return out;
}

const ORDINAL = /^\d+\.\s/;
function factText(fact: string): string {
  const body = fact.startsWith(REMEMBERED_LABEL) ? fact.slice(REMEMBERED_LABEL.length) : fact;
  return body.replace(ORDINAL, "");
}

/**
 * Did the reply draw on a remembered fact? True when it says a word that comes from a fact and
 * was not said in this conversation. Facts are injected on every turn whether or not they bear
 * on the question, so "a fact was injected" is not a reason to tell the user about memory
 * (Lior, live test 2026-12-12: the line was on almost every reply).
 *
 * A text guess, on purpose quiet when unsure: a reply that rephrases a fact in other words, or
 * in another language, gets no line. The Memory window always shows everything.
 */
export function replyUsesMemory(reply: string, use: MemoryUse): boolean {
  if (use.facts.length === 0) return false;
  const factStems = use.facts.map((f) => stems(factText(f)));
  const sharedBy = new Map<string, number>();
  for (const fs of factStems) for (const st of fs) sharedBy.set(st, (sharedBy.get(st) ?? 0) + 1);
  const said = stems(use.conversation.join("\n"));
  for (const st of stems(stripProvenance(reply))) {
    const n = sharedBy.get(st);
    if (n !== undefined && n <= MAX_FACTS_SHARING_A_WORD && !said.has(st)) return true;
  }
  return false;
}

/** The provenance line goes on a show_text reply that drew on memory; every other envelope is returned as is. */
export function stampIfMemoryUsed(env: Envelope, use: MemoryUse | undefined): Envelope {
  if (!use || env.type !== "tool_call" || env.payload.tool !== "show_text") return env;
  return replyUsesMemory(env.payload.args.text.content, use) ? stampProvenance(env) : env;
}
