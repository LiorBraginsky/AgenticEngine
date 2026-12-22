import type { PresenceState } from "../presence/state.js";

export const ORB_LABEL = "orb";
export const EV_ORB_STATE = "orb-state";

const STATES: readonly PresenceState[] = ["idle", "listening", "thinking", "working", "speaking", "attention"];

export function parseOrbState(raw: unknown): PresenceState | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const s = (raw as { state?: unknown }).state;
  return STATES.find((x) => x === s);
}

export const ORB_WINDOW = 124;
export const ORB_IN_X = 21;
export const ORB_IN_Y = 17;

export type OrbCorner = "right" | "left";

export interface PaletteRect {
  x: number;
  y: number;
  width: number;
}

export function cornerOrbPlace(palette: PaletteRect, corner: OrbCorner = "right"): { x: number; y: number } {
  const cx = corner === "right" ? palette.x + palette.width - ORB_IN_X : palette.x + ORB_IN_X;
  const cy = palette.y + ORB_IN_Y;
  return { x: Math.round(cx - ORB_WINDOW / 2), y: Math.round(cy - ORB_WINDOW / 2) };
}

export interface CornerOrbDeps {
  paletteRect(): Promise<PaletteRect | null>;
  moveTo(x: number, y: number): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
  send(state: PresenceState): void;
  enabled(): boolean;
}

export interface CornerOrb {
  show(): void;
  hide(): void;
  setState(state: PresenceState): void;
  readonly visible: boolean;
}

export function createCornerOrb(deps: CornerOrbDeps): CornerOrb {
  let state: PresenceState = "idle";
  let visible = false;
  let chain: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>): void => {
    chain = chain.then(job).catch(() => {});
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
