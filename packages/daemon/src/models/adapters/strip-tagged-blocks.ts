/**
 * Removes `<think>…</think>` and `<tool_call>…</tool_call>` blocks from a ModelClient's
 * streamed text (Phase 2 S2b). Local models (Qwen3 on Ollama) may put their reasoning, or a
 * tool call the server did not parse, into plain content; neither may reach the user or the
 * distiller's JSON parser. Works across delta boundaries. Leading whitespace left behind by
 * a removed block at the very start is dropped too.
 */
import type { ModelEvent } from "../types.js";

const TAGS = ["think", "tool_call"] as const;

export async function* stripTaggedBlocks(events: AsyncIterable<ModelEvent>): AsyncIterable<ModelEvent> {
  let held = ""; // text not yet safe to emit (may start a tag)
  let inside: string | null = null; // closing tag we are waiting for
  let emittedAny = false;

  function* drain(final: boolean): Generator<ModelEvent> {
    for (;;) {
      if (inside !== null) {
        const end = held.indexOf(inside);
        if (end === -1) {
          // Keep only what could still begin the closing tag.
          held = final ? "" : held.slice(Math.max(0, held.length - (inside.length - 1)));
          return;
        }
        held = held.slice(end + inside.length);
        inside = null;
        continue;
      }
      const lt = held.indexOf("<");
      const cut = lt === -1 ? held.length : lt;
      let out = held.slice(0, cut);
      held = held.slice(cut);
      if (!emittedAny) out = out.replace(/^\s+/, "");
      if (out) {
        emittedAny = true;
        yield { type: "text", delta: out };
      }
      if (held === "") return;
      const open = TAGS.find((t) => held.startsWith(`<${t}>`));
      if (open) {
        held = held.slice(open.length + 2);
        inside = `</${open}>`;
        continue;
      }
      const couldOpen = TAGS.some((t) => `<${t}>`.startsWith(held));
      if (couldOpen && !final) return; // wait for more text
      // A plain "<": emit it and go on.
      emittedAny = true;
      yield { type: "text", delta: "<" };
      held = held.slice(1);
    }
  }

  for await (const ev of events) {
    if (ev.type === "text") {
      held += ev.delta;
      yield* drain(false);
      continue;
    }
    yield* drain(true);
    yield ev;
  }
  yield* drain(true);
}
