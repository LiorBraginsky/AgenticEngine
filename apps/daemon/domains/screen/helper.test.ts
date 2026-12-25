import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heardBy, helperScript } from "./fake-helper.fixture.js";
import { ScreenHelper } from "./helper.js";

let dir: string;
let open: ScreenHelper[] = [];
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "screen-helper-"))));
afterEach(() => {
  for (const h of open) h.stop();
  open = [];
  rmSync(dir, { recursive: true, force: true });
});
const fakeHelper = (look?: object, leaveAfterFrame?: number) => {
  const [program, heard] = [join(dir, "screen-helper"), join(dir, "heard.jsonl")];
  writeFileSync(program, helperScript(process.execPath, heard, look, leaveAfterFrame), { mode: 0o755 });
  return { program, heard: () => heardBy(existsSync(heard) ? readFileSync(heard, "utf8") : "") };
};
const helper = (program: string): ScreenHelper => {
  const h = new ScreenHelper([program]);
  open.push(h);
  return h;
};

test("the helper starts with the first look, answers, and is asked to frame that look", async () => {
  const fake = fakeHelper();
  const h = helper(fake.program);
  await h.clear();
  expect(await h.frame(1, [[1]])).toBe(0);
  expect(fake.heard().starts).toBe(0);
  const looked = await h.look();
  expect(looked).toMatchObject({ ok: true, seen: { window: { app: "Bank" } } });
  const id = looked.ok ? looked.seen.id : -1;
  expect(await h.frame(id, [[1], [3, 4]])).toBe(2);
  expect(fake.heard().asks.map((a) => a.do)).toEqual(["look", "frame"]);
  expect(fake.heard().starts).toBe(1);
});

test("without permission the helper is started anew next time, so a permission given in between counts", async () => {
  const fake = fakeHelper({ ok: false, error: "no_permission" });
  const h = helper(fake.program);
  expect(await h.look()).toEqual({ ok: false, error: "no_permission" });
  expect(await h.look()).toEqual({ ok: false, error: "no_permission" });
  expect(fake.heard().starts).toBe(2);
});

test("a program that is missing, dies or talks nonsense is a failed look, not a hanging one", async () => {
  expect(await helper(join(dir, "nothing-here")).look()).toEqual({ ok: false, error: "helper_failed" });
  expect(await helper("/bin/false").look()).toEqual({ ok: false, error: "helper_failed" });
});

test("the helper says by itself that the framed page was left, and answers go on as before", async () => {
  const h = helper(fakeHelper(undefined, 1).program);
  const left = new Promise<number>((resolve) => void (h.onLeft = resolve));
  const looked = await h.look();
  const id = looked.ok ? looked.seen.id : -1;
  expect(await h.frame(id, [[1]])).toBe(1);
  expect(await left).toBe(id);
  expect((await h.look()).ok).toBe(true);
});

test("colours wait for the helper to start, and the glow comes back when the helper had to be started anew", async () => {
  const fake = fakeHelper({ ok: false, error: "no_window" });
  const h = helper(fake.program);
  await h.paint({ light: null, dark: [0.5, 0.5, 1] });
  await h.glow("off");
  expect(fake.heard().starts).toBe(0);
  await h.glow("on");
  expect(fake.heard().asks.map((a) => a.do)).toEqual(["paint", "glow"]);
  await h.look();
  await h.glow("on");
  expect(fake.heard().starts).toBe(2);
  expect(fake.heard().asks.slice(3).map((a) => a.do)).toEqual(["paint", "glow", "glow"]);
});

test("a stopped helper is never started again; a password app is said at once, without a new start", async () => {
  const fake = fakeHelper({ ok: false, error: "closed" });
  const h = helper(fake.program);
  expect(await h.look()).toEqual({ ok: false, error: "closed" });
  expect(await h.look()).toEqual({ ok: false, error: "closed" });
  expect(fake.heard().starts).toBe(1);
  h.stop();
  await h.glow("on");
  expect(await h.look()).toEqual({ ok: false, error: "helper_failed" });
  expect(fake.heard().starts).toBe(1);
});
