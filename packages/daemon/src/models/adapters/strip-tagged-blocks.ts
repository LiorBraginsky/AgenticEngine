/**
 * Removes `<think>…</think>` and `<tool_call>…</tool_call>` blocks from a ModelClient's
 * streamed text (Phase 2 S2b). Local models (Qwen3 on Ollama) may put their reasoning, or a
 * tool call the server did not parse, into plain content; neither may reach the user or the
 * distiller's JSON parser. Works across delta boundaries. Leading whitespace left behind by
 * a removed block at the very start is dropped too.
 */
import type { ModelEvent } from "../types.js";

const BLOCKS: ReadonlyArray<readonly [open: string, close: string]> = [
  ["<think>", "</think>"],
  ["<tool_call>", "</tool_call>"],
];

/** Length of the longest suffix of `s` that could still grow into `tag`. */
function partialSuffix(s: string, tag: string): number {
  for (let n = Math.min(s.length, tag.length - 1); n > 0; n--) if (tag.startsWith(s.slice(-n))) return n;
  return 0;
}

export async function* stripTaggedBlocks(events: AsyncIterable<ModelEvent>): AsyncIterable<ModelEvent> {
  let held = ""; // text not yet safe to emit
  let close: string | null = null; // closing tag we are inside of
  let emittedAny = false;

  /** Consume `held` as far as is safe; return the text to emit (one delta per call). */
  function drain(final: boolean): string {
    let out = "";
    for (;;) {
      if (close !== null) {
        const end = held.indexOf(close);
        if (end === -1) {
          if (final) {
            // The block never closed before a non-text event or the end: drop it and leave
            // the block, so text after (e.g. after a tool call) is kept.
            held = "";
            close = null;
          } else {
            held = held.slice(held.length - partialSuffix(held, close));
          }
          return out;
        }
        held = held.slice(end + close.length);
        close = null;
        continue;
      }
      // Earliest full opening tag.
      let at = -1;
      let block: (typeof BLOCKS)[number] | undefined;
      for (const b of BLOCKS) {
        const i = held.indexOf(b[0]);
        if (i !== -1 && (at === -1 || i < at)) [at, block] = [i, b];
      }
      if (block) {
        out += held.slice(0, at);
        held = held.slice(at + block[0].length);
        close = block[1];
        continue;
      }
      // No full tag: keep back only a tail that may still become one.
      const keep = final ? 0 : Math.max(...BLOCKS.map(([open]) => partialSuffix(held, open)));
      out += held.slice(0, held.length - keep);
      held = held.slice(held.length - keep);
      return out;
    }
  }

  function* flush(final: boolean): Generator<ModelEvent> {
    let out = drain(final);
    if (!emittedAny) out = out.replace(/^\s+/, "");
    if (out) {
      emittedAny = true;
      yield { type: "text", delta: out };
    }
  }

  for await (const ev of events) {
    if (ev.type === "text") {
      held += ev.delta;
      yield* flush(false);
      continue;
    }
    yield* flush(true);
    yield ev;
  }
  yield* flush(true);
}
