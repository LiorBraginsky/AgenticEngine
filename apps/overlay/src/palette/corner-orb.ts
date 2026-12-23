import type { PresenceState } from "../presence/state.js";

export const ORB_LABEL = "orb";
export const EV_ORB_STATE = "orb-state";

const STATES: readonly PresenceState[] = ["idle", "listening", "thinking", "working", "speaking", "attention"];

export type OrbPlace = "above" | "screen" | "edge";
const PLACES: readonly OrbPlace[] = ["above", "screen", "edge"];

export function parseOrbState(raw: unknown): { state: PresenceState; place: OrbPlace } | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const r = raw as { state?: unknown; place?: unknown };
  const state = STATES.find((x) => x === r.state);
  const place = PLACES.find((x) => x === r.place);
  return state === undefined || place === undefined ? undefined : { state, place };
}

export const ORB_WINDOW = 224;
export const ORB_ABOVE = 58;

export interface Point {
  x: number;
  y: number;
}

export interface OrbSpot {
  centre: Point;
  tucked: boolean;
}

export interface PaletteRect {
  x: number;
  y: number;
  width: number;
}

const windowAt = (centre: Point): Point => ({
  x: Math.round(centre.x - ORB_WINDOW / 2),
  y: Math.round(centre.y - ORB_WINDOW / 2),
});

export function orbAbovePalette(palette: PaletteRect): Point {
  return windowAt({ x: palette.x + palette.width / 2, y: palette.y - ORB_ABOVE });
}

export function coversOrb(palette: PaletteRect & { height: number }, centre: Point, radius: number): boolean {
  const dx = centre.x - Math.min(palette.x + palette.width, Math.max(palette.x, centre.x));
  const dy = centre.y - Math.min(palette.y + palette.height, Math.max(palette.y, centre.y));
  return Math.hypot(dx, dy) < radius;
}

export interface CornerOrbDeps {
  paletteRect(): Promise<PaletteRect | null>;
  moveTo(x: number, y: number): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
  send(state: PresenceState, place: OrbPlace): void;
  enabled(): boolean;
}

export interface CornerOrb {
  show(): void;
  hide(): void;
  standIn(spot: Promise<OrbSpot | null>): Promise<void>;
  standDown(): void;
  setState(state: PresenceState): void;
  readonly visible: boolean;
}

export function createCornerOrb(deps: CornerOrbDeps): CornerOrb {
  let state: PresenceState = "idle";
  let place: OrbPlace = "above";
  let visible = false;
  let held: Promise<OrbSpot | null> | undefined;
  let chain: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>): Promise<void> => {
    chain = chain.then(job).catch(() => {});
    return chain;
  };
  const put = async (at: Point, where: OrbPlace): Promise<void> => {
    place = where;
    await deps.moveTo(at.x, at.y);
    deps.send(state, place);
    if (visible) await deps.show();
  };
  const hideNow = (): void => {
    held = undefined;
    if (!visible) return;
    visible = false;
    void queue(() => deps.hide());
  };
  return {
    get visible() {
      return visible;
    },
    show() {
      if (!deps.enabled()) {
        hideNow();
        return;
      }
      visible = true;
      void queue(async () => {
        const spot = await held;
        if (!visible) return;
        if (spot) return put(windowAt(spot.centre), spot.tucked ? "edge" : "screen");
        const r = await deps.paletteRect();
        if (r !== null && visible) await put(orbAbovePalette(r), "above");
      });
    },
    hide() {
      const mine = held;
      if (mine === undefined) {
        hideNow();
        return;
      }
      void queue(async () => {
        if ((await mine) === null && held === mine) hideNow();
      });
    },
    standIn(spot) {
      if (!deps.enabled()) return Promise.resolve();
      held = spot;
      visible = true;
      return queue(async () => {
        const s = await spot;
        if (s !== null && visible && held === spot) await put(windowAt(s.centre), s.tucked ? "edge" : "screen");
      });
    },
    standDown: hideNow,
    setState(next) {
      state = next;
      if (visible) deps.send(next, place);
    },
  };
}
