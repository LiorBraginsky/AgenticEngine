import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usualPath } from "./real-path.js";
import { changedAt, ensureDir, isDirectory, moveFile, pathEntry, pathExists, readText, readTextStart, realPath, removeFolder, writeFileAtomic } from "./files.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "kernel-files-"));
  dirs.push(d);
  return d;
}
const modeOf = (p: string): number => statSync(p).mode & 0o777;

for (const temp of ["fixed", "unique"] as const) {
  test(`writeFileAtomic (${temp} temp) writes the bytes with the mode and leaves no temp file`, () => {
    const d = tempDir();
    const path = join(d, "s.json");
    writeFileSync(path, "old", { mode: 0o644 });
    writeFileAtomic(path, '{"a":1}\n', { mode: 0o600, temp });
    expect(readFileSync(path, "utf8")).toBe('{"a":1}\n');
    expect(modeOf(path)).toBe(0o600);
    expect(readdirSync(d)).toEqual(["s.json"]);
  });
}

test("writeFileAtomic sets the mode on a leftover fixed temp file that was wider", () => {
  const d = tempDir();
  const path = join(d, "s.json");
  writeFileSync(`${path}.tmp`, "stale", { mode: 0o666 });
  writeFileAtomic(path, "new", { mode: 0o600, temp: "fixed" });
  expect(modeOf(path)).toBe(0o600);
  expect(readdirSync(d)).toEqual(["s.json"]);
});

test("writeFileAtomic leaves the original intact when the write throws", () => {
  const d = tempDir();
  const path = join(d, "s.json");
  writeFileSync(path, "original");
  mkdirSync(`${path}.tmp`);
  expect(() => writeFileAtomic(path, "new", { mode: 0o600, temp: "fixed" })).toThrow();
  expect(readFileSync(path, "utf8")).toBe("original");
});

test("writeFileAtomic throws when the folder is missing and creates nothing", () => {
  const d = tempDir();
  expect(() => writeFileAtomic(join(d, "no", "s.json"), "x", { mode: 0o600, temp: "unique" })).toThrow();
  expect(readdirSync(d)).toEqual([]);
});

test("readText reads UTF-8 and throws the file system's error for a missing file", () => {
  const d = tempDir();
  const path = join(d, "t.json");
  writeFileSync(path, "héllo");
  expect(readText(path)).toBe("héllo");
  let code: unknown;
  try {
    readText(join(d, "missing.json"));
  } catch (err: unknown) {
    code = (err as { code?: unknown }).code;
  }
  expect(code).toBe("ENOENT");
});

test("the start of a file is read up to the limit; a pipe that nobody writes to gives nothing; what is missing has no time", async () => {
  const d = tempDir();
  const path = join(d, "t");
  writeFileSync(path, "one two");
  Bun.spawnSync(["mkfifo", join(d, "pipe")]);
  expect(await Promise.all([readTextStart(path, 3), readTextStart(path, 99), readTextStart(join(d, "pipe"), 9)])).toStrictEqual(["one", "one two", ""]);
  expect(await readTextStart(join(d, "none"), 9).catch((err: unknown) => (err as { code?: unknown }).code)).toBe("ENOENT");
  expect([changedAt(path), changedAt(join(d, "none"))]).toStrictEqual([statSync(path).mtimeMs, undefined]);
});

test("pathExists and isDirectory: file, folder, missing, broken link", () => {
  const d = tempDir();
  const file = join(d, "f");
  writeFileSync(file, "x");
  symlinkSync(join(d, "gone"), join(d, "link"));
  expect(pathExists(file)).toBe(true);
  expect(pathExists(d)).toBe(true);
  expect(pathExists(join(d, "missing"))).toBe(false);
  expect(pathExists(join(d, "link"))).toBe(false);
  expect(isDirectory(d)).toBe(true);
  expect(isDirectory(file)).toBe(false);
  expect(isDirectory(join(d, "missing"))).toBe(false);
});

test("ensureDir creates parents with the mode; enforceMode also fixes an existing folder", () => {
  const d = tempDir();
  const deep = join(d, "a", "b");
  ensureDir(deep, { mode: 0o700 });
  expect(modeOf(deep)).toBe(0o700);
  const wide = join(d, "wide");
  mkdirSync(wide, { mode: 0o755 });
  ensureDir(wide, { mode: 0o700 });
  expect(modeOf(wide)).toBe(0o755 & ~process.umask());
  ensureDir(wide, { mode: 0o700, enforceMode: true });
  expect(modeOf(wide)).toBe(0o700);
});

test("ensureDir without a mode gets the umask default", () => {
  const d = tempDir();
  const plain = join(d, "plain");
  ensureDir(plain);
  expect(modeOf(plain)).toBe(0o777 & ~process.umask());
  ensureDir(plain);
});

test("moveFile renames and throws when the source is missing", () => {
  const d = tempDir();
  writeFileSync(join(d, "a"), "x");
  moveFile(join(d, "a"), join(d, "a.bad-1"));
  expect(readdirSync(d)).toEqual(["a.bad-1"]);
  expect(() => moveFile(join(d, "a"), join(d, "b"))).toThrow();
});

test("pathEntry names what stands at the path itself and does not follow a link; realPath does", () => {
  const d = realPath(tempDir())!;
  mkdirSync(join(d, "folder"));
  writeFileSync(join(d, "file"), "x");
  symlinkSync(join(d, "folder"), join(d, "link"));
  symlinkSync(join(d, "gone"), join(d, "dangling"));
  expect(["folder", "file", "link", "dangling"].map((n) => pathEntry(join(d, n))?.kind)).toEqual(["folder", "file", "link", "link"]);
  expect(pathEntry(join(d, "folder"))?.ino).toBe(statSync(join(d, "folder")).ino);
  expect([pathEntry(join(d, "none")), pathEntry(join(d, "file", "below"))]).toStrictEqual([undefined, undefined]);
  expect(realPath(join(d, "link"))).toBe(join(d, "folder"));
  expect([realPath(join(d, "dangling")), realPath(join(d, "none"))]).toStrictEqual([undefined, undefined]);
});

test("removing a folder takes what is in it, does not follow links, and a missing one is no error", () => {
  const root = tempDir();
  mkdirSync(join(root, "gone", "deep"), { recursive: true });
  mkdirSync(join(root, "kept"));
  writeFileSync(join(root, "kept", "file"), "kept");
  symlinkSync(join(root, "kept"), join(root, "gone", "link"));
  removeFolder(join(root, "gone"));
  removeFolder(join(root, "gone"));
  expect(existsSync(join(root, "gone"))).toBe(false);
  expect(readFileSync(join(root, "kept", "file"), "utf8")).toBe("kept");
});

test.if(process.getuid?.() !== 0)("removing a folder also takes folders that were closed to everyone", () => {
  const root = tempDir();
  mkdirSync(join(root, "gone", "closed", "deep"), { recursive: true });
  chmodSync(join(root, "gone", "closed"), 0);
  removeFolder(join(root, "gone"));
  expect(readdirSync(root)).toEqual([]);
});

test("a path is checked without opening anything", () => {
  const d = realPath(tempDir())!;
  mkdirSync(join(d, "folder"));
  symlinkSync(join(d, "folder"), join(d, "link"));
  const child = `
    import { openSync } from "node:fs";
    import { pathEntry, realPath } from ${JSON.stringify(join(import.meta.dir, "files.ts"))};
    const [path] = process.argv.slice(-1);
    try { for (;;) openSync("/dev/null", "r"); } catch (err) { if (err.code !== "EMFILE") throw err; }
    process.stdout.write(JSON.stringify([realPath(path), pathEntry(path).kind]));`;
  const { stdout, stderr } = Bun.spawnSync(["sh", "-c", 'ulimit -n 256 && exec "$@"', "sh", process.execPath, "-e", child, join(d, "link")]);
  expect({ out: stdout.toString(), err: stderr.toString() }).toStrictEqual({ out: JSON.stringify([join(d, "folder"), "link"]), err: "" });
});

test("a path written through the data volume becomes the usual one only when both are the same thing", () => {
  const d = realPath(tempDir())!;
  symlinkSync("/", join(d, "volume"));
  mkdirSync(join(d, "other", "only-here"), { recursive: true });
  expect(usualPath(join(d, "volume") + d, join(d, "volume"))).toBe(d);
  for (const path of [join(d, "other", "only-here"), join(d, "none", "x"), d]) expect(usualPath(path, join(d, path.includes("none") ? "none" : "other"))).toBe(path);
});
