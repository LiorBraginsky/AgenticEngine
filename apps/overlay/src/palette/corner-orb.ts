import type { PresenceState } from "../presence/state.js";
import type { OrbPose } from "../presence/avatar/pose.js";
import { createSerial } from "../settings/api.js";
import { background } from "../lifecycle/background.js";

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
  place: OrbPlace;
  pose?: OrbPose | undefined;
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

export function orbAbovePalette(palette: PaletteRect): OrbSpot {
  return { centre: { x: palette.x + palette.width / 2, y: palette.y - ORB_ABOVE }, place: "above" };
}

export function coversOrb(palette: PaletteRect & { height: number }, centre: Point, radius: number): boolean {
  const dx = centre.x - Math.min(palette.x + palette.width, Math.max(palette.x, centre.x));
  const dy = centre.y - Math.min(palette.y + palette.height, Math.max(palette.y, centre.y));
  return Math.hypot(dx, dy) < radius;
}

export interface CornerOrbDeps {
  paletteRect(): Promise<PaletteRect | null>;
  moveTo(x: number, y: number): Promise<void>;
  raise(): Promise<void>;
  show(): Promise<void>;
  hide(): Promise<void>;
  send(state: PresenceState, place: OrbPlace, pose?: OrbPose): Promise<void>;
  pose(): Promise<OrbPose | undefined>;
  enabled(): boolean;
}

export interface CornerOrb {
  show(): void;
  refresh(): void;
  hide(): void;
  standIn(spot: Promise<OrbSpot | null>): Promise<void>;
  standDown(): void;
  follow(spot: OrbSpot): void;
  setState(state: PresenceState): void;
  pose(): Promise<OrbPose | undefined>;
  readonly visible: boolean;
}

export function createCornerOrb(deps: CornerOrbDeps): CornerOrb {
  let state: PresenceState = "idle";
  let place: OrbPlace = "above";
  let visible = false;
  let wanted = false;
  let onScreen = false;
  let held: Promise<OrbSpot | null> | undefined;
  const serial = createSerial();
  const queue = (job: () => Promise<void>): void => background(serial(job), "palette/corner-orb");
  const put = async (spot: OrbSpot, due: () => boolean): Promise<void> => {
    const at = windowAt(spot.centre);
    place = spot.place;
    await deps.moveTo(at.x, at.y);
    await deps.send(state, place, onScreen ? undefined : spot.pose);
    if (!onScreen) await deps.pose();
    if (due()) await deps.raise();
    if (due()) {
      await deps.show();
      onScreen = true;
    }
  };
  const hideNow = (): void => {
    if (!visible) return;
    visible = false;
    queue(async () => {
      onScreen = false;
      await deps.hide();
    });
  };
  return {
    get visible() {
      return visible;
    },
    refresh() {
      if (wanted) this.show();
    },
    show() {
      wanted = true;
      if (!deps.enabled()) {
        hideNow();
        return;
      }
      visible = true;
      const mine = held;
      const due = (): boolean => wanted && visible && held === mine;
      queue(async () => {
        const spot = await mine;
        if (!due()) return;
        if (spot) return put(spot, due);
        const r = await deps.paletteRect();
        if (r !== null && due()) await put(orbAbovePalette(r), due);
      });
    },
    hide() {
      wanted = false;
      const mine = held;
      if (mine === undefined) {
        hideNow();
        return;
      }
      queue(async () => {
        if ((await mine) !== null || held !== mine) return;
        held = undefined;
        hideNow();
      });
    },
    standIn(spot) {
      held = spot;
      wanted = true;
      if (!deps.enabled()) return Promise.resolve();
      visible = true;
      const placed = serial(async () => {
        const s = await spot;
        if (s !== null && visible && held === spot) await put(s, () => visible && held === spot);
      });
      background(placed, "palette/corner-orb");
      return placed.catch(() => {});
    },
    standDown() {
      wanted = false;
      held = undefined;
      hideNow();
    },
    follow(spot) {
      if (!visible || place !== "above") return;
      const at = windowAt(spot.centre);
      background(deps.moveTo(at.x, at.y), "palette/corner-orb");
    },
    pose: () => (onScreen ? deps.pose() : Promise.resolve(undefined)),
    setState(next) {
      if (next === state) return;
      state = next;
      if (visible) background(deps.send(next, place), "palette/corner-orb");
    },
  };
}
