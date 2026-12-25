import type { TurnRecord } from "./turn-taker.js";

export const askedTurn = (id: string, now: number): TurnRecord => ({
  id,
  audio: new Int16Array(0),
  endedAt: now,
  startedAt: now,
  emitted: true,
  retracted: false,
  superseded: false,
  replying: false,
  done: false,
  forced: false,
  parts: [],
});
