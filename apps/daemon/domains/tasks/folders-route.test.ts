import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AllowedFoldersReply, TaskRefusal } from "@agentic/contracts";
import { openDb } from "@agentic/kernel";
import type { Action } from "./decide.js";
import { folderRemoveRoute, foldersRoute } from "./folders-route.js";
import { Gate } from "./gate.js";
import { grantFolder, grantInternet } from "./grants.js";
import { placeOf } from "./places.js";
import { TaskStore } from "./store.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0).reverse()) close();
});

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "folders-")));
  const db = openDb(join(home, "memory.sqlite"));
  closers.push(() => rmSync(home, { recursive: true, force: true }), () => db.close());
  const store = TaskStore.open(db)!;
  const place = (name: string) => {
    mkdirSync(join(home, name));
    return placeOf(join(home, name, "a.md"), home)!;
  };
  const gate = new Gate({ store, mode: () => "auto", allowTool: () => true, around: () => ({ home, dataDir: placeOf(join(home, "engine"), home)! }) });
  const ctx = { params: {}, url: new URL("http://127.0.0.1/tasks/folders") };
  const list = async () => AllowedFoldersReply.parse(await (await foldersRoute(db)(new Request(ctx.url.href), ctx)).json()).folders;
  const remove = async (body: unknown): Promise<Response> => folderRemoveRoute(db)(new Request(ctx.url.href, { method: "POST", body: JSON.stringify(body) }), ctx);
  return { home, db, store, gate, place, list, remove };
}

test("the list names every folder with a lasting permission, and one taken out is asked about again", async () => {
  const { home, db, store, gate, place, list, remove } = setup();
  const [demo, notes] = [place("demo"), place("notes")];
  for (const { folders } of [demo, notes]) grantFolder(db, folders[0]!, 1);
  grantInternet(db, demo.folders[0]!);
  const before = await list();
  expect(before.map(({ path, internet }) => [path, internet])).toStrictEqual([[join(home, "demo"), true], [join(home, "notes"), false]]);

  const text = { text: "x", truncated: false };
  const start = (at: typeof demo): string => {
    const { id } = store.create({ threadId: "th", title: "A" }, { text: "a" }, 1);
    const n = store.addStep(id, { kind: "tool", status: "queued", name: "write_file", input: "{}" }, 2)!;
    const action: Action = { kind: "write", place: at, content: text, diff: text, change: "create" };
    return gate.start(id, n, () => ({ action, target: "a.md" }), 3).do;
  };
  expect(start(demo)).toBe("run");
  const res = await remove({ id: before[0]!.id });
  expect([res.status, AllowedFoldersReply.parse(await res.json()).folders]).toStrictEqual([200, [before[1]!]]);
  expect([start(demo), start(notes)]).toStrictEqual(["waiting", "run"]);

  grantFolder(db, demo.folders[0]!, 4);
  expect((await list())[0]).toMatchObject({ path: join(home, "demo"), internet: false });
});

test("a folder that is already gone changes nothing, and a body that is not an id is refused", async () => {
  const { db, place, list, remove } = setup();
  grantFolder(db, place("demo").folders[0]!, 1);
  expect((await remove({ id: crypto.randomUUID() })).status).toBe(200);
  for (const body of [{}, { id: "demo" }, { path: "/" }, { id: crypto.randomUUID(), more: 1 }]) {
    const res = await remove(body);
    expect([res.status, TaskRefusal.parse(await res.json()).error]).toStrictEqual([400, "bad_body"]);
  }
  expect(await list()).toHaveLength(1);
});
