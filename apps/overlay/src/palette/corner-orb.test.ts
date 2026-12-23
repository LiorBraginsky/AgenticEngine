import { expect, test } from "bun:test";
import { ORB_ABOVE, ORB_WINDOW, createCornerOrb, orbAbovePalette, parseOrbState, type CornerOrbDeps, type OrbSpot } from "./corner-orb.js";
import { parkedSpot } from "../voice/companion.js";

const PALETTE = { x: 345, y: 213, width: 750, height: 474 };

test("with no orb on screen, the palette's orb floats centred above its top edge and does not reach it", () => {
  const at = orbAbovePalette(PALETTE);
  expect({ cx: at.x + ORB_WINDOW / 2, cy: at.y + ORB_WINDOW / 2 }).toEqual({ cx: 345 + 375, cy: 213 - ORB_ABOVE });
  expect(ORB_ABOVE).toBeGreaterThan(88 / 2);
});

test("an orb on screen keeps its place; one the palette would cover has no place to stand", () => {
  expect(parkedSpot({ x: 1188, y: 37 }, false, PALETTE)).toEqual({ centre: { x: 1308, y: 149 }, tucked: false });
  expect(parkedSpot({ x: 1320, y: 300 }, true, PALETTE)).toEqual({ centre: { x: 1440, y: 412 }, tucked: true });
  expect(parkedSpot({ x: 600, y: 300 }, false, PALETTE)).toBeNull();
  expect(parkedSpot({ x: 600, y: 40 }, false, PALETTE)).toBeNull();
  expect(parkedSpot({ x: 600, y: 0 }, false, PALETTE)).not.toBeNull();
});

test("the state from another window is taken from an allowlist", () => {
  expect(parseOrbState({ state: "thinking", place: "edge" })).toEqual({ state: "thinking", place: "edge" });
  expect(parseOrbState({ state: "<b>", place: "edge" })).toBeUndefined();
  expect(parseOrbState({ state: "thinking", place: "<b>" })).toBeUndefined();
  expect(parseOrbState("thinking")).toBeUndefined();
  expect(parseOrbState(null)).toBeUndefined();
});

function setup(over: Partial<CornerOrbDeps> = {}) {
  const log: string[] = [];
  let look = true;
  const deps: CornerOrbDeps = {
    paletteRect: () => Promise.resolve({ x: 100, y: 200, width: 750 }),
    moveTo: (x, y) => { log.push(`move ${x},${y}`); return Promise.resolve(); },
    show: () => { log.push("show"); return Promise.resolve(); },
    hide: () => { log.push("hide"); return Promise.resolve(); },
    send: (s, place) => { log.push(`send ${s} ${place}`); },
    enabled: () => look,
    ...over,
  };
  const orb = createCornerOrb(deps);
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { orb, log, settle, setLook: (on: boolean) => { look = on; } };
}

test("palette shown: the orb is placed above it, told its state, then shown", async () => {
  const t = setup();
  t.orb.setState("thinking");
  t.orb.show();
  await t.settle();
  const at = orbAbovePalette({ x: 100, y: 200, width: 750 });
  expect(t.log).toEqual([`move ${at.x},${at.y}`, "send thinking above", "show"]);
  expect(t.orb.visible).toBe(true);
});

test("while shown it follows the state; a later show orders it in front again", async () => {
  const t = setup();
  t.orb.show();
  await t.settle();
  t.log.length = 0;
  t.orb.setState("speaking");
  expect(t.log).toEqual(["send speaking above"]);
  t.orb.show();
  await t.settle();
  expect(t.log.at(-1)).toBe("show");
});

test("palette hidden: the orb hides, once; a hide right behind a show wins", async () => {
  const t = setup();
  t.orb.show();
  t.orb.hide();
  await t.settle();
  expect(t.log).toEqual(["hide"]);
  expect(t.orb.visible).toBe(false);
  t.orb.hide();
  await t.settle();
  expect(t.log).toEqual(["hide"]);
});

test("voice only has no orb: nothing is shown, and one on screen is hidden when the look changes", async () => {
  const t = setup();
  t.setLook(false);
  t.orb.show();
  await t.settle();
  expect(t.log).toEqual([]);
  t.setLook(true);
  t.orb.show();
  await t.settle();
  t.log.length = 0;
  t.setLook(false);
  t.orb.show();
  await t.settle();
  expect(t.log).toEqual(["hide"]);
});

test("a shell that cannot place the window does not break the palette or later shows", async () => {
  let fail = true;
  const t = setup({ paletteRect: () => (fail ? Promise.reject(new Error("no window")) : Promise.resolve({ x: 0, y: 0, width: 750 })) });
  t.orb.show();
  await t.settle();
  expect(t.log).toEqual([]);
  fail = false;
  t.orb.show();
  await t.settle();
  expect(t.log.at(-1)).toBe("show");
});

const SPOT: OrbSpot = { centre: { x: 1308, y: 149 }, tucked: false };

test("an orb already on screen: it stays at its place whichever way the palette is shown, and none hangs above the palette", async () => {
  const t = setup();
  await t.orb.standIn(Promise.resolve(SPOT));
  expect(t.log).toEqual(["move 1196,37", "send idle screen", "show"]);
  t.orb.show();
  await t.settle();
  expect(t.log.filter((x) => x.startsWith("move"))).toEqual(["move 1196,37", "move 1196,37"]);
});

test("the palette closed: the orb on screen waits until its own window is back, then leaves", async () => {
  const t = setup();
  await t.orb.standIn(Promise.resolve({ ...SPOT, tucked: true }));
  expect(t.log).toContain("send idle edge");
  t.orb.hide();
  await t.settle();
  expect(t.log).not.toContain("hide");
  t.orb.standDown();
  await t.settle();
  expect(t.log.at(-1)).toBe("hide");
  t.orb.show();
  await t.settle();
  const above = orbAbovePalette({ x: 100, y: 200, width: 750 });
  expect(t.log).toContain(`move ${above.x},${above.y}`);
});

test("an orb the palette would cover moves above it, and leaves with the palette", async () => {
  const t = setup();
  await t.orb.standIn(Promise.resolve(null));
  expect(t.log).toEqual([]);
  t.orb.show();
  await t.settle();
  expect(t.log).toContain("send idle above");
  t.orb.hide();
  await t.settle();
  expect(t.log.at(-1)).toBe("hide");
});
