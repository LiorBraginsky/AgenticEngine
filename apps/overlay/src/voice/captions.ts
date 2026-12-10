/**
 * Captions for the voice pill (redesign v1, PRS-NEW variant B). DOM-free and pure.
 *
 * The pill shows the last lines of the conversation under the orb: what the user is saying (live,
 * replaced as the daemon's interim transcript grows), what the Engine is doing while it thinks,
 * and each sentence the Engine speaks, at the moment its audio starts. The view shows the newest
 * line in full colour and the older ones faded.
 *
 * Runtime state shared with the daemon (gate 2, spec voice-pill-captions):
 * - `user_partial` replaces the live user line; `user_turn` makes it final. An utterance the
 *   daemon dropped (a blip, an empty transcript) ends with `voice_state: listening` and no
 *   `user_turn`: the live line is removed then.
 * - `turn_retracted` re-opens the last user line: the merged turn's partials replace it.
 * - `speak_text` is shown when its audio starts (the controller times it), as an engine line.
 */
import type { VoiceIndicatorState } from "./voice-controller.js";

export type CaptionEvent =
  | { type: "partial"; text: string }
  | { type: "user"; text: string }
  | { type: "retract" }
  | { type: "activity"; text: string }
  | { type: "engine"; text: string }
  | { type: "reset" };

export type CaptionKind = "user" | "engine" | "activity";

export interface CaptionLine {
  readonly id: number;
  readonly kind: CaptionKind;
  readonly text: string;
  /** A user line still being spoken: the next partial replaces it. */
  readonly live: boolean;
}

export interface Captions {
  readonly lines: readonly CaptionLine[];
  readonly nextId: number;
}

/** Lines kept; the view shows about two, the rest scroll out of sight under the fade. */
export const MAX_CAPTION_LINES = 4;

export const EMPTY_CAPTIONS: Captions = { lines: [], nextId: 1 };

type Input = CaptionEvent | { type: "state"; state: VoiceIndicatorState };

export function reduceCaptions(c: Captions, ev: Input): Captions {
  const last = c.lines.at(-1);
  switch (ev.type) {
    case "reset":
      return EMPTY_CAPTIONS;
    case "partial":
      if (last?.kind === "user" && last.live) return replaceLast(c, { ...last, text: ev.text });
      return push(c, "user", ev.text, true);
    case "user":
      if (last?.kind === "user" && last.live) return replaceLast(c, { ...last, text: ev.text, live: false });
      return push(c, "user", ev.text, false);
    case "retract": {
      const i = findLastIndex(c.lines, (l) => l.kind === "user");
      if (i < 0) return c;
      const lines = c.lines.slice();
      lines[i] = { ...lines[i]!, live: true };
      // The merged turn's words go on that line: anything after it belonged to the retracted turn.
      return { ...c, lines: lines.slice(0, i + 1) };
    }
    case "activity":
      if (last?.kind === "activity") return replaceLast(c, { ...last, text: ev.text });
      return push(c, "activity", ev.text, false);
    case "engine":
      // "Searching memory…" turns into the answer.
      if (last?.kind === "activity") return replaceLast(c, { ...last, kind: "engine", text: ev.text });
      return push(c, "engine", ev.text, false);
    case "state":
      // Any state but hearing / thinking with a live line (back to listening, or to speaking after
      // a blip over the Engine): the daemon dropped that utterance without a user_turn.
      if (ev.state !== "hearing" && ev.state !== "thinking" && last?.kind === "user" && last.live) {
        return { ...c, lines: c.lines.slice(0, -1) };
      }
      if (ev.state === "idle") return EMPTY_CAPTIONS;
      return c;
  }
}

function push(c: Captions, kind: CaptionKind, text: string, live: boolean): Captions {
  const lines = [...c.lines, { id: c.nextId, kind, text, live }];
  return { lines: lines.slice(-MAX_CAPTION_LINES), nextId: c.nextId + 1 };
}

function replaceLast(c: Captions, line: CaptionLine): Captions {
  return { ...c, lines: [...c.lines.slice(0, -1), line] };
}

function findLastIndex<T>(xs: readonly T[], pred: (x: T) => boolean): number {
  for (let i = xs.length - 1; i >= 0; i--) if (pred(xs[i]!)) return i;
  return -1;
}
