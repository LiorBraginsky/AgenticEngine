import type { EngineToolPort } from "../domains/providers/index.js";

export function onePort(planes: () => EngineToolPort[]): EngineToolPort {
  return {
    tools: () => planes().flatMap((p) => p.tools()),
    handles: (name) => planes().some((p) => p.handles(name)),
    call: (name, input, turn) =>
      planes().find((p) => p.handles(name))?.call(name, input, turn) ??
      Promise.resolve({ content: JSON.stringify({ ok: false, error: "not ready" }), summary: "Tried to use a tool" }),
    returnsOwnWords: (name) => planes().some((p) => p.returnsOwnWords?.(name) === true),
    notDone: (said, called) => planes().map((p) => p.notDone?.(said, called)).find((note) => note !== undefined),
    onlyReads: (name) => planes().some((p) => p.onlyReads?.(name) === true),
    readAhead: (turn) => planes().find((p) => p.readAhead)?.readAhead?.(turn) ?? Promise.resolve(undefined),
    promptSection: (threadId, tools) => planes().map((p) => p.promptSection?.(threadId, tools) ?? "").filter((s) => s !== "").join("\n\n"),
    withoutMarks: (text) => planes().reduce((t, p) => p.withoutMarks?.(t) ?? t, text),
    finishReply: (text, turn) => planes().reduce((t, p) => p.finishReply?.(t, turn) ?? t, text),
  };
}
