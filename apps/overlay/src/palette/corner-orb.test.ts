import { expect, test } from "bun:test";
import { ORB_ABOVE, ORB_WINDOW, createCornerOrb, orbAbovePalette, parseOrbState, type CornerOrbDeps, type OrbSpot } from "./corner-orb.js";
import { noteBackgroundFailures } from "../lifecycle/background.js";
import { parkedSpot } from "../voice/companion.js";

const PALETTE = { x: 345, y: 213, width: 750, height: 474 };

test("with no orb on screen, the palette's orb floats centred above its top edge and does not reach it", () => {
  expect(orbAbovePalette(PALETTE)).toEqual({ centre: { x: 345 + 375, y: 213 - ORB_ABOVE }, place: "above" });
  expect(ORB_ABOVE).toBeGreaterThan(88 / 2);
});

test("an orb on screen keeps its place; one the palette would cover moves above it", () => {
  expect(parkedSpot({ x: 1188, y: 37 }, false, PALETTE)).toEqual({ centre: { x: 1308, y: 149 }, place: "screen" });
  expect(parkedSpot({ x: 1320, y: 300 }, true, PALETTE)).toEqual({ centre: { x: 1440, y: 412 }, place: "edge" });
  expect(parkedSpot({ x: 600, y: 300 }, false, PALETTE).place).toBe("above");
  expect(parkedSpot({ x: 600, y: 40 }, false, PALETTE).place).toBe("above");
  expect(parkedSpot({ x: 600, y: 0 }, false, PALETTE).place).toBe("screen");
});

test("the state from another window is taken from an allowlist", () => {
  expect(parseOrbState({ state: "thinking", place: "edge" })).toEqual({ state: "thinking", place: "edge" });
  expect(parseOrbState({ state: "<b>", place: "edge" })).toBeUndefined();
  expect(parseOrbState({ state: "thinking", place: "<b>" })).toBeUndefined();
  expect(parseOrbState("thinking")).toBeUndefined();
  expect(parseOrbState(null)).toBeUndefined();
});

function aboveAt(): { x: number; y: number } {
  const { centre } = orbAbovePalette({ x: 100, y: 200, width: 750 });
  return { x: centre.x - ORB_WINDOW / 2, y: centre.y - ORB_WINDOW / 2 };
}

function setup(over: Partial<CornerOrbDeps> = {}) {
  const log: string[] = [];
  let look = true;
  const deps: CornerOrbDeps = {
    paletteRect: () => Promise.resolve({ x: 100, y: 200, width: 750 }),
    moveTo: (x, y) => { log.push(`move ${x},${y}`); return Promise.resolve(); },
    raise: () => Promise.resolve(),
    show: () => { log.push("show"); return Promise.resolve(); },
    hide: () => { log.push("hide"); return Promise.resolve(); },
    send: (s, place) => { log.push(`send ${s} ${place}`); return Promise.resolve(); },
    pose: () => Promise.resolve(undefined),
    enabled: () => look,
    ...over,
  };
  const orb = createCornerOrb(deps);
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { orb, deps, log, settle, setLook: (on: boolean) => { look = on; } };
}

test("palette shown: the orb is placed above it, told its state, then shown", async () => {
  const t = setup();
  t.orb.setState("thinking");
  t.orb.show();
  await t.settle();
  const at = aboveAt();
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

const SPOT: OrbSpot = { centre: { x: 1308, y: 149 }, place: "screen" };

test("an orb that could not be placed is noted as a background failure", async () => {
  let notes = 0;
  noteBackgroundFailures(() => { notes += 1; });
  const t = setup({ paletteRect: () => Promise.reject(new Error("no window")) });
  t.orb.show();
  await t.settle();
  noteBackgroundFailures(() => {});
  expect(notes).toBe(1);
});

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
  await t.orb.standIn(Promise.resolve({ ...SPOT, place: "edge" }));
  expect(t.log).toContain("send idle edge");
  t.orb.hide();
  await t.settle();
  expect(t.log).not.toContain("hide");
  t.orb.standDown();
  await t.settle();
  expect(t.log.at(-1)).toBe("hide");
  t.orb.show();
  await t.settle();
  const above = aboveAt();
  expect(t.log).toContain(`move ${above.x},${above.y}`);
});

test("the place of the orb on screen is unknown: one floats above the palette, and leaves with it", async () => {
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

test("the palette opened again and again before the orb's window settles: every opening finishes", async () => {
  const t = setup();
  let start = (): void => {};
  let quick: Promise<void> = new Promise((r) => { start = r; });
  let opened = 0;
  for (let i = 0; i < 4; i++) {
    const standing = t.orb.standIn(quick.then(() => SPOT));
    t.orb.show();
    quick = quick.then(() => standing).then(() => { opened += 1; });
  }
  start();
  for (let i = 0; i < 10; i++) await t.settle();
  expect(opened).toBe(4);
  expect(t.log.at(-1)).toBe("show");
});

test("the look goes to voice only and back while the orb stands in: it returns to its place", async () => {
  const t = setup();
  await t.orb.standIn(Promise.resolve(SPOT));
  t.setLook(false);
  t.orb.refresh();
  await t.settle();
  expect(t.log.at(-1)).toBe("hide");
  t.log.length = 0;
  t.setLook(true);
  t.orb.refresh();
  await t.settle();
  expect(t.log).toEqual(["move 1196,37", "send idle screen", "show"]);
});

test("the look changes after the palette closed: no orb comes up", async () => {
  const t = setup();
  t.orb.show();
  t.orb.hide();
  await t.settle();
  t.log.length = 0;
  t.orb.refresh();
  await t.settle();
  expect(t.log).toEqual([]);
});

test("the palette closed while a later show is under way: the orb on screen is not shown again before it leaves", async () => {
  for (const slowStep of ["move", "raise"]) {
    let closing = false;
    const slow = Promise.withResolvers<void>();
    const t = setup();
    const wait = (step: string) => (closing && step === slowStep ? slow.promise : Promise.resolve());
    const orb = createCornerOrb({ ...t.deps, moveTo: () => wait("move"), raise: () => wait("raise") });
    await orb.standIn(Promise.resolve(SPOT));
    expect(t.log.filter((x) => x === "show")).toHaveLength(1);
    closing = true;
    orb.show();
    await t.settle();
    orb.hide();
    slow.resolve();
    await t.settle();
    expect(orb.visible).toBe(true);
    expect(t.log.filter((x) => x === "show")).toHaveLength(1);
    orb.standDown();
    await t.settle();
    expect(t.log.at(-1)).toBe("hide");
  }
});

test("the orb's window comes on screen only after it has drawn what it was told, with the pose of the orb it stands in for", async () => {
  const pose = { at: 1, values: [1, 2] };
  const drawn = Promise.withResolvers<undefined>();
  const sent: unknown[] = [];
  const t = setup({ pose: () => drawn.promise, send: (_s, _place, p) => { sent.push(p); return Promise.resolve(); } });
  void t.orb.standIn(Promise.resolve({ ...SPOT, pose }));
  await t.settle();
  expect(sent).toEqual([pose]);
  expect(t.log).not.toContain("show");
  drawn.resolve(undefined);
  await t.settle();
  expect(t.log.at(-1)).toBe("show");
  t.orb.show();
  await t.settle();
  expect(sent).toStrictEqual([pose, undefined]);
});

test("the orb's window is asked whether it has drawn only after its state was delivered", async () => {
  const delivered = Promise.withResolvers<void>();
  let asked = 0;
  const t = setup({ send: () => delivered.promise, pose: () => { asked += 1; return Promise.resolve(undefined); } });
  t.orb.show();
  await t.settle();
  expect(asked).toBe(0);
  delivered.resolve();
  await t.settle();
  expect(asked).toBe(1);
  expect(t.log.at(-1)).toBe("show");
});

test("the orb above the palette follows it while it is dragged; one at its own place, or hidden, does not", async () => {
  const t = setup();
  const above = orbAbovePalette({ x: 1500, y: 300, width: 750 });
  t.orb.follow(above);
  expect(t.log).toEqual([]);
  t.orb.show();
  await t.settle();
  t.log.length = 0;
  t.orb.follow(above);
  expect(t.log).toEqual([`move ${above.centre.x - ORB_WINDOW / 2},${above.centre.y - ORB_WINDOW / 2}`]);
  await t.orb.standIn(Promise.resolve({ centre: { x: 60, y: 60 }, place: "edge" }));
  t.log.length = 0;
  t.orb.follow(above);
  expect(t.log).toEqual([]);
});
