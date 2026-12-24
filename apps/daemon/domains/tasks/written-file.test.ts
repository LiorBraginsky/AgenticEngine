import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskViewReply } from "@agentic/contracts";
import { openDb, type Database } from "@agentic/kernel";
import { TaskStore } from "./store.js";
import { viewRoute } from "./view-routes.js";
import { openCommand, openFileRoute, type WrittenFile } from "./written-file.js";

let home: string;
let db: Database;
let store: TaskStore;
let id: string;
let opened: WrittenFile[];
let opens: boolean;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "tasks-file-")));
  db = openDb(join(home, "tasks.sqlite"));
  store = TaskStore.open(db)!;
  ({ id } = store.create({ threadId: "th", title: "T" }, { text: "brief" }, 1));
  opened = [];
  opens = true;
});
afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

const step = (name: string, text: string, input: unknown = {}): unknown =>
  store.addStep(id, { kind: "tool", status: "done", name, input: JSON.stringify(input), output: JSON.stringify({ text }) }, 2);
function saved(name: string): string {
  const path = join(home, name);
  writeFileSync(path, "words");
  step("write_file", `Saved ${path}`);
  return path;
}
const ctx = (task: string) => ({ params: { id: task }, url: new URL("http://127.0.0.1/") });
const post = async (task = id, body = "{}"): Promise<number> => {
  const route = openFileRoute({ store, home, row: () => ({}) as never, open: (file) => { opened.push(file); return Promise.resolve(opens); } });
  return (await route(new Request("http://127.0.0.1/", { method: "POST", body }), ctx(task))).status;
};
const file = async () => {
  const deps = { store, home, mode: () => "auto" as const, pausedBy: () => null, cost: () => ({ usd: null, unknownCalls: 0 }) };
  return TaskViewReply.parse(await (await viewRoute(deps)(new Request("http://127.0.0.1/"), ctx(id))).json()).file;
};

test("the last file the task wrote opens; the caller cannot name another", async () => {
  saved("first.md");
  const last = saved("last\u202E.md");
  expect(await file()).toStrictEqual({ name: "last\uFFFD.md", opens: true });
  expect(await post(id, JSON.stringify({ path: "/etc/passwd" }))).toBe(200);
  expect(opened).toStrictEqual([{ path: last, opens: true }]);
});

test("a file that a program could run is only shown in Finder", async () => {
  for (const name of ["run.command", "page.html", "a.app", "notes.md.sh", "noending"]) {
    saved(name);
    expect(await file()).toStrictEqual({ name, opens: false });
  }
});

test("a file that is gone, was deleted by the task or became a link is not offered; the one before it is", async () => {
  const first = saved("first.txt");
  const gone = saved("gone.txt");
  unlinkSync(gone);
  expect((await file())?.name).toBe("first.txt");
  symlinkSync(first, gone);
  expect((await file())?.name).toBe("first.txt");
  step("write_file", `Deleted ${first}`);
  expect(await file()).toBeUndefined();
  expect([await post(), opened]).toStrictEqual([404, []]);
});

test("text opens in the text editor whatever app the file itself asks for; the rest is only shown", () => {
  expect(openCommand({ path: "/d/a.md", opens: true })).toStrictEqual(["/usr/bin/open", "-t", "/d/a.md"]);
  expect(openCommand({ path: "/d/a.command", opens: false })).toStrictEqual(["/usr/bin/open", "-R", "/d/a.command"]);
});

test("a folder turned into a link to itself does not take the task's result away", async () => {
  saved("first.txt");
  mkdirSync(join(home, "out"));
  saved("out/a.md");
  rmSync(join(home, "out"), { recursive: true });
  symlinkSync(join(home, "out"), join(home, "out"));
  expect((await file())?.name).toBe("first.txt");
});

test("a write that was finished just before a crash counts too", async () => {
  saved("first.txt");
  const second = join(home, "second.txt");
  writeFileSync(second, "words");
  step("write_file", "Done.", { path: second, content: "words" });
  expect((await file())?.name).toBe("second.txt");
  unlinkSync(join(home, "first.txt"));
  writeFileSync(join(home, "first.txt"), "words");
  step("write_file", "Done.", { path: second, delete: true });
  expect((await file())?.name).toBe("first.txt");
});

test("a write finished before a crash is not followed through a link that came later", async () => {
  for (const folder of ["out", "private"]) {
    mkdirSync(join(home, folder));
    writeFileSync(join(home, folder, "a.md"), "words");
  }
  step("write_file", "Done.", { path: "~/out/a.md", content: "words" });
  expect((await file())?.name).toBe("a.md");
  rmSync(join(home, "out"), { recursive: true });
  symlinkSync(join(home, "private"), join(home, "out"));
  expect(await file()).toBeUndefined();
});

test("only what write_file saved counts: not a refusal, a folder or the words of another tool", async () => {
  mkdirSync(join(home, "folder"));
  const path = join(home, "secret.txt");
  writeFileSync(path, "words");
  step("write_file", `Saved ${join(home, "folder")}`);
  step("write_file", "There is no such file.");
  step("read_page", `Saved ${path}`);
  expect(await file()).toBeUndefined();
});

test("an unknown task and a file that did not open are said so", async () => {
  saved("a.txt");
  opens = false;
  expect([await post("11111111-1111-4111-8111-111111111111"), await post()]).toStrictEqual([404, 500]);
});
