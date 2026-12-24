import type { ModelEvent } from "../types.js";

const TOOL_CALL = "<tool_call>";
const BLOCKS: ReadonlyArray<readonly [open: string, close: string]> = [
  ["<think>", "</think>"],
  [TOOL_CALL, "</tool_call>"],
];

function partialSuffix(s: string, tag: string): number {
  for (let n = Math.min(s.length, tag.length - 1); n > 0; n--) if (tag.startsWith(s.slice(-n))) return n;
  return 0;
}

export async function* stripTaggedBlocks(events: AsyncIterable<ModelEvent>): AsyncIterable<ModelEvent> {
  let held = "";
  let close: string | null = null;
  let emittedAny = false;
  let lostCall = false;

  function drain(final: boolean): string {
    let out = "";
    for (;;) {
      if (close !== null) {
        const end = held.indexOf(close);
        if (end === -1) {
          if (final) {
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
        lostCall ||= block[0] === TOOL_CALL;
        continue;
      }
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
    yield ev.type === "done" && ev.stopReason === "end" && lostCall ? { ...ev, stopReason: "other" } : ev;
  }
  yield* flush(true);
}
