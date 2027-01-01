import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteUserFile, listFolder, listUserFolder, readUserFile, replaceUserFile, userFileFacts } from "./user-files.js";

let dir: string;
beforeEach(() => (dir = realpathSync(mkdtempSync(join(tmpdir(), "user-files-")))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const at = (...parts: string[]): string => join(dir, ...parts);
const seen = (path: string): string | undefined => userFileFacts(at(path))?.stamp;
const fifo = (path: string): void => void Bun.spawnSync(["mkfifo", path]);

test("reads the bytes and the mode of a file", async () => {
  writeFileSync(at("a"), "words");
  chmodSync(at("a"), 0o640);
  expect(await readUserFile(at("a"), 5)).toStrictEqual({ bytes: new Uint8Array(Buffer.from("words")), ...userFileFacts(at("a"))! });
  expect(userFileFacts(at("a"))).toMatchObject({ mode: 0o640, size: 5 });
});

test("says what is wrong and never waits on a pipe", async () => {
  writeFileSync(at("big"), "123456");
  mkdirSync(at("folder"));
  writeFileSync(at("folder", "x"), "x");
  symlinkSync(at("big"), at("link"));
  symlinkSync(at("folder"), at("way"));
  fifo(at("pipe"));
  const problems = await Promise.all(["none", "big", "folder", "link", "pipe", "way/x"].map((n) => readUserFile(at(n), 5)));
  expect(problems).toStrictEqual([{ problem: "missing" }, { problem: "too_large" }, { problem: "not_a_file" }, { problem: "not_a_file" }, { problem: "not_a_file" }, { problem: "moved" }]);
});

test("writing keeps the mode, makes missing folders and leaves no temporary file", async () => {
  writeFileSync(at("a.sh"), "old");
  chmodSync(at("a.sh"), 0o777);
  expect(await replaceUserFile(at("a.sh"), "new", { mode: statSync(at("a.sh")).mode & 0o777, seen: seen("a.sh") })).toBe(true);
  expect([readFileSync(at("a.sh"), "utf8"), statSync(at("a.sh")).mode & 0o777]).toStrictEqual(["new", 0o777]);
  expect(await replaceUserFile(at("x", "y", "z".repeat(255)), "deep", { mode: undefined, seen: undefined })).toBe(true);
  expect([readdirSync(dir).sort(), readdirSync(at("x", "y"))]).toStrictEqual([["a.sh", "x"], ["z".repeat(255)]]);
});

test("writing does not touch another file that is a hard link to the same data", async () => {
  mkdirSync(at("outside"));
  writeFileSync(at("outside", "secret"), "kept");
  linkSync(at("outside", "secret"), at("inside"));
  expect(await replaceUserFile(at("inside"), "changed", { mode: 0o600, seen: seen("inside") })).toBe(true);
  expect([readFileSync(at("outside", "secret"), "utf8"), readFileSync(at("inside"), "utf8")]).toStrictEqual(["kept", "changed"]);
});

test("writing and deleting refuse a path that goes through a link or stands on a folder", async () => {
  mkdirSync(at("outside"));
  writeFileSync(at("outside", "f"), "kept");
  symlinkSync(at("outside"), at("way"));
  symlinkSync(at("outside", "f"), at("link"));
  for (const path of ["way/f", "way/new", "way/more/new", "link", "outside"]) expect({ path, wrote: await replaceUserFile(at(path), "x", { mode: undefined, seen: seen(path) }) }).toStrictEqual({ path, wrote: false });
  for (const path of ["way/f", "link", "outside", "none"]) expect({ path, gone: deleteUserFile(at(path), seen(path) ?? "") }).toStrictEqual({ path, gone: false });
  expect([readdirSync(dir).sort(), readdirSync(at("outside")), readFileSync(at("outside", "f"), "utf8")]).toStrictEqual([["link", "outside", "way"], ["f"], "kept"]);
  expect([deleteUserFile(at("outside", "f"), seen("outside/f")!), readdirSync(at("outside"))]).toStrictEqual([true, []]);
});

test("a folder lists names in order with their kinds and does not follow links", async () => {
  mkdirSync(at("b"));
  writeFileSync(at("a"), "123");
  symlinkSync(at("gone"), at("c"));
  fifo(at("d"));
  expect(listFolder(dir).map((e) => [e.name, e.kind])).toStrictEqual([["a", "file"], ["b", "folder"], ["c", "link"], ["d", "other"]]);
  expect(listFolder(dir)[0]!.bytes).toBe(3);
  expect(await listUserFolder(dir)).toStrictEqual(listFolder(dir));
});

test("a file that changed or appeared since it was looked at is neither replaced nor deleted", async () => {
  writeFileSync(at("a"), "one");
  const before = seen("a")!;
  const { atime, mtime } = statSync(at("a"));
  writeFileSync(at("a"), "two");
  utimesSync(at("a"), atime, mtime);
  expect(deleteUserFile(at("a"), before)).toBe(false);
  writeFileSync(at("a"), "someone else");
  expect(await replaceUserFile(at("a"), "x", { mode: undefined, seen: before })).toBe(false);
  expect(await replaceUserFile(at("a"), "x", { mode: undefined, seen: undefined })).toBe(false);
  expect(deleteUserFile(at("a"), before)).toBe(false);
  expect([readdirSync(dir), readFileSync(at("a"), "utf8")]).toStrictEqual([["a"], "someone else"]);
});

test("of two writes that looked at the same file only one is placed", async () => {
  writeFileSync(at("a"), "one");
  const how = { mode: undefined, seen: seen("a") };
  const placed = await Promise.all([replaceUserFile(at("a"), "first", how), replaceUserFile(at("a"), "second one", how)]);
  expect(placed.filter(Boolean)).toHaveLength(1);
  expect([readdirSync(dir), readFileSync(at("a"), "utf8")]).toStrictEqual([["a"], placed[0] ? "first" : "second one"]);
});

test("a write stopped while it waits for the system places nothing", async () => {
  const stop = new AbortController();
  const writing = replaceUserFile(at("a"), "x", { mode: undefined, seen: undefined, signal: stop.signal });
  stop.abort();
  expect([await writing, readdirSync(dir)]).toStrictEqual([false, []]);
});

test("opening, listing and saving leave the thread free while the system works", async () => {
  writeFileSync(at("a"), "one");
  for (const work of [() => readUserFile(at("a"), 5), () => listUserFolder(dir), () => replaceUserFile(at("b"), "x", { mode: undefined, seen: undefined })]) {
    let done = false;
    const working = work().then(() => (done = true));
    for (let i = 0; i < 1000; i++) await Promise.resolve();
    expect(done).toBe(false);
    await working;
  }
});

test("a folder that the system holds back stops neither other folders nor a file that is already saved", async () => {
  for (const folder of ["held", "free"]) mkdirSync(at(folder));
  writeFileSync(at("held", "f"), "x");
  writeFileSync(at("free", "f"), "x");
  const child = `
    import { mock } from "bun:test";
    import * as real from "node:fs/promises";
    const { open } = { ...real };
    const never = () => new Promise(() => undefined);
    mock.module("node:fs/promises", () => ({ ...real, open: async (path, ...how) => {
      if (path.includes("/held/")) return never();
      const file = await open(path, ...how);
      return new Proxy(file, { get: (f, key) => (key === "close" ? (path.endsWith(".tmp") ? never : () => f.close()) : typeof f[key] === "function" ? f[key].bind(f) : f[key]) });
    } }));
    const { readUserFile, replaceUserFile } = await import(${JSON.stringify(join(import.meta.dir, "user-files.ts"))});
    const [dir] = process.argv.slice(-1);
    for (let i = 0; i < 5; i++) void readUserFile(dir + "/held/f", 9);
    const read = await readUserFile(dir + "/free/f", 9);
    const saved = await replaceUserFile(dir + "/free/new", "x", { mode: undefined, seen: undefined });
    process.stdout.write(JSON.stringify([read.size, saved]));
    process.exit(0);`;
  const run = Bun.spawnSync([process.execPath, "-e", child, dir], { env: { ...process.env, HOME: dir }, timeout: 4_000 });
  expect({ out: run.stdout.toString(), err: run.stderr.toString() }).toStrictEqual({ out: "[1,true]", err: "" });
  expect(await replaceUserFile(at("free", "later"), "x", { mode: undefined, seen: undefined, stillAllowed: () => false })).toBe(false);
  expect(readdirSync(at("free")).sort()).toStrictEqual(["f", "new"]);
});
