import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inCloudFolder, inDataDir, isClosedFile, isClosedFolder, placeOf, systemAsksAbout } from "./places.js";

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "tasks-places-")));
  mkdirSync(join(home, "demo", "src"), { recursive: true });
  mkdirSync(join(home, ".engine-data"));
  writeFileSync(join(home, "demo", "a.ts"), "x");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const at = (...parts: string[]): string => join(home, ...parts);
const shape = (path: string) => {
  const { folders, ...rest } = placeOf(path, home)!;
  return { ...rest, nearest: folders.slice(0, 2).map((f) => f.path) };
};

test("a place is the real path with every folder above it, nearest first", () => {
  const place = placeOf(at("demo", "a.ts"), home)!;
  expect(place).toMatchObject({ path: at("demo", "a.ts"), exists: true, isFolder: false });
  expect(place.folders[0]).toStrictEqual({ path: at("demo"), ino: statSync(at("demo")).ino });
  expect(place.folders[1]?.path).toBe(home);
  expect(place.folders.at(-1)?.path).toBe("/");
  expect(shape(at("demo"))).toStrictEqual({ path: at("demo"), exists: true, isFolder: true, nearest: [at("demo"), home] });
});

test("home, dots and a slash at the end lead to the same place", () => {
  const demo = placeOf(at("demo"), home);
  expect(["~/demo", `${home}/demo/`, `${home}/demo/src/..`, `${home}/./demo//`].map((p) => placeOf(p, home))).toStrictEqual([demo, demo, demo, demo]);
  expect(placeOf("~", home)?.path).toBe(home);
});

test("what does not exist yet stands in the nearest folder that does", () => {
  const path = at("demo", "new", "deep", "b.ts");
  expect(shape(path)).toStrictEqual({ path, exists: false, isFolder: false, nearest: [at("demo"), home] });
});

test("a link counts as the place it leads to, and a name past it too", () => {
  mkdirSync(at("secret"));
  symlinkSync(at("secret"), at("demo", "out"));
  expect(shape(at("demo", "out", "new.txt"))).toStrictEqual({ path: at("secret", "new.txt"), exists: false, isFolder: false, nearest: [at("secret"), home] });
});

test("a link that leads nowhere, a name below a file, a relative path and a zero byte are no place", () => {
  symlinkSync(at("gone"), at("demo", "dangling"));
  symlinkSync(at("demo", "loop"), at("demo", "loop"));
  const wrong = [at("demo", "dangling"), at("demo", "dangling", "x"), at("demo", "loop"), at("demo", "a.ts", "x"), "demo/a.ts", "", `${at("demo")}\0`];
  expect(wrong.map((p) => placeOf(p, home))).toStrictEqual(wrong.map(() => undefined));
});

test("Engine's folder is known by its path and by the folder itself", () => {
  const data = placeOf(at(".engine-data"), home)!;
  const inside = placeOf(at(".engine-data", "x", "new"), home)!;
  expect([inDataDir(data, data), inDataDir(inside, data), inDataDir(placeOf(at("demo"), home)!, data)]).toStrictEqual([true, true, false]);
  renameSync(at(".engine-data"), at("moved"));
  expect(inDataDir(placeOf(at("moved", "new"), home)!, data)).toBe(true);
  const missing = placeOf(at("not-made-yet"), home)!;
  expect([inDataDir(placeOf(at("demo"), home)!, missing), inDataDir(placeOf(at("not-made-yet", "x"), home)!, missing)]).toStrictEqual([false, true]);
});

test("closed folders", () => {
  const h = "/Users/p";
  const closed = ["/", "/Users", h, `${h}/.config`, `${h}/.ssh/keys`, `${h}/Library`, `${h}/library/Mail`, `${h}/Library/CloudStorage`, `${h}/Library/Mobile Documents`, "/etc", "/private/etc/ssh", "/usr/local", "/System", "/Applications/A.app", "/Volumes", "/var/db"];
  expect(closed.filter((p) => !isClosedFolder(p, h))).toStrictEqual([]);
  const open = [`${h}/Documents`, `${h}/demo/.git`, `${h}/Libraryish`, `${h}/Library/CloudStorage/Box`, `${h}/Library/Mobile Documents/com~apple~CloudDocs`, "/Volumes/Disk", "/etcetera", "/private/tmp/x"];
  expect(open.filter((p) => isClosedFolder(p, h))).toStrictEqual([]);
});

test("a visible file right in the home folder is open though the folder is not", () => {
  const h = "/Users/p";
  expect([`${h}/note.md`, `${h}/.zshrc`, "/note.md", `${h}/Library/x`, `${h}/Library/CloudStorage/x`].map((p) => [dirname(p) === h, isClosedFile(p, h)])).toStrictEqual([
    [true, false],
    [true, true],
    [false, true],
    [false, true],
    [false, true],
  ]);
});

test("only folders shared through a cloud are cloud folders", () => {
  const h = "/Users/p";
  expect([`${h}/Library/CloudStorage/Box`, `${h}/Library/Mobile Documents/com~apple~CloudDocs/a.md`, `${h}/Library/CloudStorage`, `${h}/Documents`].map((p) => inCloudFolder(p, h))).toStrictEqual([true, true, false, false]);
});

test("a home written in other letters is as closed as the home itself, and the folders the system guards are known through a link to home", () => {
  const other = home.toUpperCase();
  expect([other, join(other, ".ssh"), join(other, "LIBRARY"), join(other, "demo")].map((p) => isClosedFolder(p, home))).toStrictEqual([true, true, true, false]);
  expect(["/library/x", "/.ssh", "/work"].map((p) => isClosedFolder(p, "/"))).toStrictEqual([true, true, false]);
  symlinkSync(home, `${home}-link`);
  try {
    expect([at("Documents", "a"), at("documents"), "/Volumes/Disk", at("demo")].map((p) => systemAsksAbout(p, `${home}-link`))).toStrictEqual([true, true, true, false]);
  } finally {
    rmSync(`${home}-link`);
  }
});

test("the other macOS ways to write a path to home lead nowhere or to a closed place", () => {
  for (const path of ["/.vol/16777234/2", "/.vol/16777234/2/.ssh/key", "/.nofollow/Users/ann/.ssh"]) expect({ path, place: placeOf(path, "/Users/ann") }).toStrictEqual({ path, place: undefined });
  const twin = "/System/Volumes/Data/Users/ann";
  expect([isClosedFolder(twin, "/Users/ann"), isClosedFile(`${twin}/notes.md`, "/Users/ann"), isClosedFile(`${twin}/.ssh/key`, "/Users/ann")]).toStrictEqual([true, true, true]);
});

test("a place that exists but whose real path the system does not tell is no place, and nothing can be made below it", () => {
  symlinkSync(at("gone"), at("lost"));
  expect([placeOf(at("lost"), home), placeOf(at("lost", "new.md"), home)]).toStrictEqual([undefined, undefined]);
});
