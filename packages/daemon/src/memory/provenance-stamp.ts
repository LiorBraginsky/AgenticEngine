import type { Envelope } from "@agentic/protocol";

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
  /** The text of the remembered facts injected this turn (no label, no ordinal). */
  facts: string[];
  /** This conversation so far: the user's message of this turn and the thread's own earlier messages. */
  conversation: string[];
}

const WORD = /[\p{L}\p{N}]{4,}/gu;
const STEM_CHARS = 4;
const SHARED_WORDS_NEEDED = 2;

/** Word starts, so inflected forms of a word match in any language (no word lists, no per-language rules). */
function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.normalize("NFKC").toLowerCase().match(WORD) ?? []) out.add(w.slice(0, STEM_CHARS));
  return out;
}

/**
 * Did the reply draw on a remembered fact? True when it shares two words with one fact and at
 * least one of them was not said in this conversation ("what is my name?" → "Your name is
 * Lior": `name` ties the reply to the fact, `Lior` is what memory added). Facts are injected on
 * every turn whether or not they bear on the question, so "a fact was injected" is not a reason
 * to tell the user about memory (Lior, live test 2026-12-12: the line was on almost every reply).
 *
 * A text guess, on purpose quiet when unsure: a reply that rephrases a fact, answers in another
 * language or with one word of it gets no line, and so does one that answers from memory_search.
 * The Memory window always shows everything. The exact answer needs the model to say which
 * facts it used, or retrieval that injects only relevant facts (neither is built).
 */
export function replyUsesMemory(reply: string, use: MemoryUse): boolean {
  if (use.facts.length === 0) return false;
  const said = stems(use.conversation.join("\n"));
  const replyStems = stems(stripProvenance(reply));
  return use.facts.some((fact) => {
    let shared = 0;
    let fresh = false;
    for (const st of stems(fact)) {
      if (!replyStems.has(st)) continue;
      shared++;
      if (!said.has(st)) fresh = true;
    }
    return fresh && shared >= SHARED_WORDS_NEEDED;
  });
}

/** The provenance line goes on a show_text reply that drew on memory; every other envelope is returned as is. */
export function stampIfMemoryUsed(env: Envelope, use: MemoryUse | undefined): Envelope {
  if (!use || env.type !== "tool_call" || env.payload.tool !== "show_text") return env;
  return replyUsesMemory(env.payload.args.text.content, use) ? stampProvenance(env) : env;
}
