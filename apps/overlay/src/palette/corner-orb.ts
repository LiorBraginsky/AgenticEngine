/**
 * The orb on the palette's corner. It hangs over a top corner of the palette and sticks out past
 * the frame, so it lives in a small window of its own (orb.html) that the palette window places,
 * shows and hides. Tauri-free: the two windows are reached through `CornerOrbDeps`.
 */
import type { PresenceState } from "../presence/state.js";

/** Tauri window label of the orb window (tauri.conf.json). */
export const ORB_LABEL = "orb";
/** Tauri event, palette window → orb window: { state }. */
export const EV_ORB_STATE = "orb-state";

const STATES: readonly PresenceState[] = ["idle", "listening", "thinking", "working", "speaking", "attention"];

/** Parse an orb-state payload with an allowlist; anything else is undefined. */
export function parseOrbState(raw: unknown): PresenceState | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const s = (raw as { state?: unknown }).state;
  return STATES.find((x) => x === s);
}

/** The orb window's side (logical px): a 76 px orb whose canvas is 160% of it, must match tauri.conf.json. */
export const ORB_WINDOW = 124;
/**
 * How far the orb's centre sits inside the palette's corner, sideways and downward. With a 38 px
 * radius the orb still sticks out past the frame: 17 px to the side and 21 px above.
 */
export const ORB_IN_X = 21;
export const ORB_IN_Y = 17;

export type OrbCorner = "right" | "left";

export interface PaletteRect {
  x: number;
  y: number;
  width: number;
}

/** The orb window's top-left for a palette at this place (logical px). */
export function cornerOrbPlace(palette: PaletteRect, corner: OrbCorner = "right"): { x: number; y: number } {
  const cx = corner === "right" ? palette.x + palette.width - ORB_IN_X : palette.x + ORB_IN_X;
  const cy = palette.y + ORB_IN_Y;
  return { x: Math.round(cx - ORB_WINDOW / 2), y: Math.round(cy - ORB_WINDOW / 2) };
}

export interface CornerOrbDeps {
  /** The palette window's place now (logical px), or null when it is not known. */
  paletteRect(): Promise<PaletteRect | null>;
  moveTo(x: number, y: number): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
  /** Tell the orb window what to draw. */
  send(state: PresenceState): void;
  /** The look has an orb (voice only shows none). */
  enabled(): boolean;
}

export interface CornerOrb {
  /** The palette is on screen: the orb goes to its corner, in front of it. */
  show(): void;
  hide(): void;
  setState(state: PresenceState): void;
  readonly visible: boolean;
}

export function createCornerOrb(deps: CornerOrbDeps): CornerOrb {
  let state: PresenceState = "idle";
  let visible = false;
  // Shows and hides run one after another; a hide asked for meanwhile wins over a show in flight.
  let chain: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>): void => {
    chain = chain.then(job).catch(() => {/* best effort: the palette works without its orb */});
  };
  return {
    get visible() {
      return visible;
    },
    show() {
      if (!deps.enabled()) {
        this.hide();
        return;
      }
      visible = true;
      queue(async () => {
        if (!visible) return;
        const r = await deps.paletteRect();
        if (r === null || !visible) return;
        const at = cornerOrbPlace(r);
        await deps.moveTo(at.x, at.y);
        deps.send(state);
        // Also when it is already shown: showing orders it in front of the palette again.
        if (visible) await deps.show();
      });
    },
    hide() {
      if (!visible) return;
      visible = false;
      queue(() => deps.hide());
    },
    setState(next) {
      state = next;
      if (visible) deps.send(next);
    },
  };
}
