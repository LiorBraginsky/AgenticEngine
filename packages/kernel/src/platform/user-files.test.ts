import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deleteUserFile, listFolder, readUserFile, replaceUserFile } from "./user-files.js";

let dir: string;
beforeEach(() => (dir = realpathSync(mkdtempSync(join(tmpdir(), "user-files-")))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const at = (...parts: string[]): string => join(dir, ...parts);
const fifo = (path: string): void => void Bun.spawnSync(["mkfifo", path]);

test("reads the bytes and the mode of a file", () => {
  writeFileSync(at("a"), "words");
  chmodSync(at("a"), 0o640);
  expect(readUserFile(at("a"), 5)).toStrictEqual({ bytes: new Uint8Array(Buffer.from("words")), mode: 0o640 });
});

test("says what is wrong and never waits on a pipe", () => {
  writeFileSync(at("big"), "123456");
  mkdirSync(at("folder"));
  writeFileSync(at("folder", "x"), "x");
  symlinkSync(at("big"), at("link"));
  symlinkSync(at("folder"), at("way"));
  fifo(at("pipe"));
  const problems = ["none", "big", "folder", "link", "pipe", "way/x"].map((n) => readUserFile(at(n), 5));
  expect(problems).toStrictEqual([{ problem: "missing" }, { problem: "too_large" }, { problem: "not_a_file" }, { problem: "not_a_file" }, { problem: "not_a_file" }, { problem: "moved" }]);
});

test("writing keeps the mode, makes missing folders and leaves no temporary file", () => {
  writeFileSync(at("a.sh"), "old");
  chmodSync(at("a.sh"), 0o777);
  expect(replaceUserFile(at("a.sh"), "new", statSync(at("a.sh")).mode & 0o777)).toBe(true);
  expect([readFileSync(at("a.sh"), "utf8"), statSync(at("a.sh")).mode & 0o777]).toStrictEqual(["new", 0o777]);
  expect(replaceUserFile(at("x", "y", "z".repeat(255)), "deep", undefined)).toBe(true);
  expect([readdirSync(dir).sort(), readdirSync(at("x", "y"))]).toStrictEqual([["a.sh", "x"], ["z".repeat(255)]]);
});

test("writing does not touch another file that is a hard link to the same data", () => {
  mkdirSync(at("outside"));
  writeFileSync(at("outside", "secret"), "kept");
  linkSync(at("outside", "secret"), at("inside"));
  expect(replaceUserFile(at("inside"), "changed", 0o600)).toBe(true);
  expect([readFileSync(at("outside", "secret"), "utf8"), readFileSync(at("inside"), "utf8")]).toStrictEqual(["kept", "changed"]);
});

test("writing and deleting refuse a path that goes through a link or stands on a folder", () => {
  mkdirSync(at("outside"));
  writeFileSync(at("outside", "f"), "kept");
  symlinkSync(at("outside"), at("way"));
  symlinkSync(at("outside", "f"), at("link"));
  for (const path of ["way/f", "way/new", "way/more/new", "link", "outside"]) expect({ path, wrote: replaceUserFile(at(path), "x", undefined) }).toStrictEqual({ path, wrote: false });
  for (const path of ["way/f", "link", "outside", "none"]) expect({ path, gone: deleteUserFile(at(path)) }).toStrictEqual({ path, gone: false });
  expect([readdirSync(dir).sort(), readdirSync(at("outside")), readFileSync(at("outside", "f"), "utf8")]).toStrictEqual([["link", "outside", "way"], ["f"], "kept"]);
  expect([deleteUserFile(at("outside", "f")), readdirSync(at("outside"))]).toStrictEqual([true, []]);
});

test("a folder lists names in order with their kinds and does not follow links", () => {
  mkdirSync(at("b"));
  writeFileSync(at("a"), "123");
  symlinkSync(at("gone"), at("c"));
  fifo(at("d"));
  expect(listFolder(dir).map((e) => [e.name, e.kind])).toStrictEqual([["a", "file"], ["b", "folder"], ["c", "link"], ["d", "other"]]);
  expect(listFolder(dir)[0]!.bytes).toBe(3);
});
