import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskModeReply, TaskRefusal, type TaskMode } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import type { Action } from "./decide.js";
import { Gate } from "./gate.js";
import { allGrants, grantFolder } from "./grants.js";
import { modeRoute } from "./mode-route.js";
import { placeOf } from "./places.js";
import { TaskStore } from "./store.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "mode-")));
  const db = openDb(join(home, "memory.sqlite"));
  closers.push(() => rmSync(home, { recursive: true, force: true }), () => db.close());
  const store = TaskStore.open(db)!;
  const folder = join(home, "demo");
  mkdirSync(folder);
  const place = placeOf(join(folder, "a.md"), home)!;
  grantFolder(db, place.folders[0]!, 1);
  const t = { mode: "manual" as TaskMode, saves: true };
  const route = modeRoute({ save: (mode) => { if (t.saves) t.mode = mode; return t.saves; }, allowedFolders: () => allGrants(db).length });
  const send = (body: unknown): Response | Promise<Response> =>
    route(new Request("http://127.0.0.1/tasks/mode", { method: "POST", body: JSON.stringify(body) }), { params: {}, url: new URL("http://127.0.0.1/tasks/mode") });
  const gate = new Gate({ store, mode: () => t.mode, allowTool: () => true, around: () => ({ home, dataDir: placeOf(join(home, "engine"), home)! }) });
  return { t, send, gate, store, place };
}

test("the mode is saved, and the reply says how many folders tasks may work in", async () => {
  const { t, send } = setup();
  const res = await send({ mode: "auto" });
  expect([res.status, TaskModeReply.parse(await res.json()), t.mode]).toStrictEqual([200, { mode: "auto", allowedFolders: 1 }, "auto"]);
});

test("Bypass without a confirmation, an unknown mode and extra fields are refused, and a save that failed is told", async () => {
  const { t, send } = setup();
  for (const body of [{ mode: "bypass" }, { mode: "bypass", confirm: false }, { mode: "auto", confirm: true }, {}, { mode: "auto", more: 1 }]) {
    const res = await send(body);
    expect([res.status, TaskRefusal.parse(await res.json()).error]).toStrictEqual([400, "bad_body"]);
  }
  t.saves = false;
  const res = await send({ mode: "auto" });
  expect([res.status, TaskRefusal.parse(await res.json()).error, t.mode]).toStrictEqual([500, "not_saved", "manual"]);
});

test("Bypass with a confirmation is saved", async () => {
  const { t, send } = setup();
  const res = await send({ mode: "bypass", confirm: true });
  expect([res.status, t.mode]).toStrictEqual([200, "bypass"]);
});

test("a new mode counts from the next step and answers no card", async () => {
  const { send, gate, store, place } = setup();
  const text = { text: "x", truncated: false };
  const write: Action = { kind: "write", place, content: text, diff: text, change: "create" };
  const prepare = () => ({ action: write, target: "a.md" });
  const step = (id: string): number => store.addStep(id, { kind: "tool", status: "queued", name: "write_file", input: "{}" }, 2)!;
  const asked = store.create({ threadId: "th", title: "A" }, { text: "a" }, 1).id;
  const n = step(asked);
  expect(gate.start(asked, n, prepare, 3).do).toBe("waiting");
  await send({ mode: "auto" });
  expect([store.task(asked)?.status, store.step(asked, n)?.status, store.step(asked, n)?.answer]).toStrictEqual(["waiting", "waiting", null]);
  const next = store.create({ threadId: "th", title: "B" }, { text: "b" }, 1).id;
  expect(gate.start(next, step(next), prepare, 4).do).toBe("run");
  await send({ mode: "manual" });
  const later = store.create({ threadId: "th", title: "C" }, { text: "c" }, 1).id;
  expect(gate.start(later, step(later), prepare, 5).do).toBe("waiting");
});
