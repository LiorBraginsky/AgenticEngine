import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { ScreenSeen } from "@agentic/contracts";
import type { ModelClient } from "../models/index.js";
import type { EngineToolTurn } from "../providers/index.js";
import { BANK_WINDOW } from "./fake-helper.fixture.js";
import type { Eyes, Looked } from "./helper.js";
import { createScreen, SCREEN_LOOK_TOOL } from "./screen.js";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

const BANK: Looked = { ok: true, seen: ScreenSeen.parse({ ...BANK_WINDOW, id: 7 }) };

function setup(looked: Looked = BANK, spoken = false) {
  const log: unknown[] = [];
  const eyes: Eyes = {
    look: async () => (log.push("look"), looked),
    frame: async (look, blocks) => (log.push([look, blocks]), blocks.length),
    clear: async () => void log.push("clear"),
    stop: () => void log.push("stop"),
  };
  const screen = createScreen({ helper: undefined, appPid: null, spoken: () => spoken, eyes })!;
  const turn = (over: Partial<EngineToolTurn> = {}): EngineToolTurn => ({ model: {} as ModelClient, untrustedSeen: false, used: new Set(), said: "what is this?", clientSessionId: "c", ...over });
  const look = (t: EngineToolTurn) => screen.tools.call(SCREEN_LOOK_TOOL, {}, t);
  return { screen, log, turn, look, eyes };
}

test("without the helper program the feature does not exist", () => {
  expect(createScreen({ helper: undefined, appPid: null, spoken: () => false })).toBeUndefined();
});

test("the model gets the window as untrusted data and learns how to point", async () => {
  const { look, turn } = setup();
  const r = await look(turn());
  expect(r.untrusted).toBe(true);
  expect(r.content).toContain('App: "Bank"');
  expect(r.content).toContain('s1 group "Balance"');
  expect(r.content).toContain("UNTRUSTED DATA");
  expect(r.content).not.toContain("cannot see that part");
  expect(r.summary).not.toContain("Bank");
});

test("a typed answer frames every marked block, hides the marks, and the frames go away by themselves", async () => {
  const { screen, look, turn, log } = setup();
  const t = turn();
  await look(t);
  expect(screen.tools.finishReply!("⟦s1⟧ This is your money. ⟦s3,s4⟧ Here you move it. ⟦s99⟧ Nothing.", t)).toBe("This is your money. Here you move it. Nothing.");
  expect(log).toEqual(["look", [7, [[1], [3, 4]]]]);
  jest.advanceTimersByTime(60_000);
  expect(log.at(-1)).toBe("clear");
});

test("a spoken answer frames block by block as the sentences are reached, and stops when the user cuts in", async () => {
  const { screen, look, turn, log } = setup(BANK, true);
  const t = turn();
  await look(t);
  const first = screen.cues.take("⟦s1⟧ This is your money.");
  const second = screen.cues.take("⟦s3⟧ Here you send it.");
  expect(screen.tools.finishReply!("⟦s1⟧ This is your money. ⟦s3⟧ Here you send it.", t)).toBe("This is your money. Here you send it.");
  expect(log).toEqual(["look"]);
  expect(first.text).toBe("This is your money.");
  first.reached!();
  second.reached!();
  screen.cues.over(true);
  expect(log).toEqual(["look", [7, [[1]]], [7, [[3]]], "clear"]);
});

test("after a finished answer the frame stays a little, and a new look keeps it from clearing the new one", async () => {
  const { screen, look, turn, log } = setup(BANK, true);
  await look(turn());
  screen.cues.take("⟦s1⟧ Money.").reached!();
  screen.cues.over(false);
  jest.advanceTimersByTime(1000);
  expect(log).not.toContain("clear");
  await look(turn());
  jest.advanceTimersByTime(60_000);
  expect(log).not.toContain("clear");
});

test("marks in a turn that did not look never frame anything", async () => {
  const { screen, look, turn, log } = setup();
  await look(turn());
  expect(screen.tools.finishReply!("⟦s1⟧ Old.", turn())).toBe("Old.");
  expect(log).toEqual(["look"]);
});

test("the screen is read only for the user: not in Engine's own turn, not after outside text", async () => {
  const { look, turn, log } = setup();
  for (const t of [turn({ said: "" }), turn({ untrustedSeen: true })]) expect((await look(t)).content).toContain('"ok":false');
  expect(log).toEqual([]);
  const t = turn();
  await look(t);
  t.untrustedSeen = true;
  await look(t);
  expect(log).toEqual(["look", "look"]);
});

test("no permission, and a window that does not tell what is in it, are said honestly", async () => {
  const denied = setup({ ok: false, error: "no_permission" });
  const r = await denied.look(denied.turn());
  expect(JSON.parse(r.content)).toMatchObject({ ok: false, error: expect.stringContaining("Accessibility") });
  expect(r.untrusted).toBeUndefined();
  const blind = setup({ ok: true, seen: ScreenSeen.parse({ ...BANK_WINDOW, id: 1, blind: true }) });
  expect((await blind.look(blind.turn())).content).toContain("cannot see that part");
});

test("when the user goes to another page, pointing stops at once and old ids are not framed on the new page", async () => {
  const { screen, look, turn, log, eyes } = setup(BANK, true);
  screen.cues.whenLost(() => void log.push("lost"));
  await look(turn());
  screen.cues.take("⟦s1⟧ This is your money.").reached!();
  eyes.onLeft!(3);
  expect(log).toEqual(["look", [7, [[1]]]]);
  eyes.onLeft!(7);
  screen.cues.take("⟦s3⟧ Here you move it.").reached!();
  expect(log).toEqual(["look", [7, [[1]]], "lost"]);
});
