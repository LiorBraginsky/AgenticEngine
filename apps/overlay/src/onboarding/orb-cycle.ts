import type { PresenceState } from "../presence/state.js";

export const ORB_CYCLE = [
  { state: "idle", ms: 2_000 },
  { state: "listening", ms: 2_000 },
  { state: "working", ms: 4_000 },
] as const satisfies readonly { state: PresenceState; ms: number }[];
export type CycleState = (typeof ORB_CYCLE)[number]["state"];

export function cycleOrb(show: (state: CycleState) => void): () => void {
  let turn = 0;
  let timer: ReturnType<typeof setTimeout>;
  const wait = (): void => {
    timer = setTimeout(() => {
      turn = (turn + 1) % ORB_CYCLE.length;
      wait();
      show((ORB_CYCLE[turn] ?? ORB_CYCLE[0]).state);
    }, (ORB_CYCLE[turn] ?? ORB_CYCLE[0]).ms);
  };
  wait();
  return () => clearTimeout(timer);
}
