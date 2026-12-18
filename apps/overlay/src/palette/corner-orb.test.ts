/** The palette's corner orb: where its window goes, when it is shown, what it is told. */
import { expect, test } from "bun:test";
import { ORB_OUT_X, ORB_OUT_Y, ORB_WINDOW, cornerOrbPlace, createCornerOrb, parseOrbState, type CornerOrbDeps } from "./corner-orb.js";

test("the orb's centre sits just outside the palette's top corner, right by default", () => {
  const palette = { x: 345, y: 213, width: 750 };
  const r = cornerOrbPlace(palette);
  expect({ cx: r.x + ORB_WINDOW / 2, cy: r.y + ORB_WINDOW / 2 }).toEqual({ cx: 345 + 750 + ORB_OUT_X, cy: 213 - ORB_OUT_Y });
  const l = cornerOrbPlace(palette, "left");
  expect(l.x + ORB_WINDOW / 2).toBe(345 - ORB_OUT_X);
  expect(l.y).toBe(r.y);
});

test("the state from another window is taken from an allowlist", () => {
  expect(parseOrbState({ state: "thinking" })).toBe("thinking");
  expect(parseOrbState({ state: "<b>" })).toBeUndefined();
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
    send: (s) => { log.push(`send ${s}`); },
    enabled: () => look,
    ...over,
  };
  const orb = createCornerOrb(deps);
  /** Run the queued window calls (promise callbacks only, no timers). */
  const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  return { orb, log, settle, setLook: (on: boolean) => { look = on; } };
}

test("palette shown: the orb is placed at the corner, told its state, then shown", async () => {
  const t = setup();
  t.orb.setState("thinking"); // not on screen: nothing is sent yet
  t.orb.show();
  await t.settle();
  const at = cornerOrbPlace({ x: 100, y: 200, width: 750 });
  expect(t.log).toEqual([`move ${at.x},${at.y}`, "send thinking", "show"]);
  expect(t.orb.visible).toBe(true);
});

test("while shown it follows the state; a later show orders it in front again", async () => {
  const t = setup();
  t.orb.show();
  await t.settle();
  t.log.length = 0;
  t.orb.setState("speaking");
  expect(t.log).toEqual(["send speaking"]);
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
