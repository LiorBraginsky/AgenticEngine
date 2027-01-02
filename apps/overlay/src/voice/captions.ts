import type { VoiceIndicatorState } from "./voice-controller.js";

export type CaptionEvent =
  | { type: "partial"; text: string; draft?: number }
  | { type: "user"; text: string }
  | { type: "retract" }
  | { type: "activity"; text: string }
  | { type: "engine"; text: string }
  | { type: "skipped"; turnId: string; text: string }
  | { type: "skip_over" }
  | { type: "reset" };

export type CaptionKind = "user" | "engine" | "activity";

export interface CaptionLine {
  readonly id: number;
  readonly kind: CaptionKind;
  readonly text: string;
  readonly live: boolean;
  readonly draft: number;
}

export interface SkippedLine {
  readonly turnId: string;
  readonly text: string;
}

export interface Captions {
  readonly lines: readonly CaptionLine[];
  readonly nextId: number;
  readonly skipped?: SkippedLine;
}

export const MAX_CAPTION_LINES = 4;

export const EMPTY_CAPTIONS: Captions = { lines: [], nextId: 1 };

type Input = CaptionEvent | { type: "state"; state: VoiceIndicatorState };

const TALKING: ReadonlySet<VoiceIndicatorState> = new Set(["listening", "hearing", "thinking", "working", "speaking"]);

export function reduceCaptions(c: Captions, ev: Input): Captions {
  const { skipped, ...spoken } = c;
  if (ev.type === "skipped") return { ...reduceSpoken(spoken, { type: "state", state: "listening" }), skipped: { turnId: ev.turnId, text: ev.text } };
  const next = reduceSpoken(spoken, ev);
  return skipped !== undefined && ev.type === "state" && TALKING.has(ev.state) ? { ...next, skipped } : next;
}

function reduceSpoken(c: Captions, ev: Exclude<Input, { type: "skipped" }>): Captions {
  const last = c.lines.at(-1);
  switch (ev.type) {
    case "reset":
      return EMPTY_CAPTIONS;
    case "skip_over":
      return c;
    case "partial":
      if (last?.kind === "user" && last.live) return replaceLast(c, { ...last, text: ev.text, draft: ev.draft ?? 0 });
      return push(c, "user", ev.text, true, ev.draft);
    case "user":
      if (last?.kind === "user" && last.live) return replaceLast(c, { ...last, text: ev.text, live: false, draft: 0 });
      return push(c, "user", ev.text, false);
    case "retract": {
      const i = findLastIndex(c.lines, (l) => l.kind === "user");
      if (i < 0) return c;
      const lines = c.lines.slice();
      lines[i] = { ...lines[i]!, live: true };
      return { ...c, lines: lines.slice(0, i + 1) };
    }
    case "activity":
      if (last?.kind === "activity") return replaceLast(c, { ...last, text: ev.text });
      return push(c, "activity", ev.text, false);
    case "engine":
      if (last?.kind === "activity") return replaceLast(c, { ...last, kind: "engine", text: ev.text });
      return push(c, "engine", ev.text, false);
    case "state":
      if (ev.state !== "hearing" && ev.state !== "thinking" && ev.state !== "working" && last?.kind === "user" && last.live) {
        return { ...c, lines: c.lines.slice(0, -1) };
      }
      if (ev.state === "idle") return EMPTY_CAPTIONS;
      return c;
  }
}

function push(c: Captions, kind: CaptionKind, text: string, live: boolean, draft = 0): Captions {
  const lines = [...c.lines, { id: c.nextId, kind, text, live, draft }];
  return { lines: lines.slice(-MAX_CAPTION_LINES), nextId: c.nextId + 1 };
}

function replaceLast(c: Captions, line: CaptionLine): Captions {
  return { ...c, lines: [...c.lines.slice(0, -1), line] };
}

function findLastIndex<T>(xs: readonly T[], pred: (x: T) => boolean): number {
  for (let i = xs.length - 1; i >= 0; i--) if (pred(xs[i]!)) return i;
  return -1;
}
