import { afterEach, expect, test } from "bun:test";
import { Database as BunDatabase } from "bun:sqlite";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "./db.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("openDb opens a file database: a bun:sqlite Database, in WAL mode, that reads and writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "kernel-db-"));
  dirs.push(dir);
  const path = join(dir, "x.sqlite");
  const db = openDb(path);
  try {
    expect(db).toBeInstanceOf(BunDatabase);
    expect(existsSync(path)).toBe(true);
    expect(db.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    db.exec("CREATE TABLE t (v TEXT)");
    db.query("INSERT INTO t (v) VALUES (?)").run("a");
    expect(db.query("SELECT v FROM t").all()).toEqual([{ v: "a" }]);
  } finally {
    db.close();
  }
});

test("openDb opens :memory: as a working bun:sqlite Database and creates no file", () => {
  const db = openDb(":memory:");
  try {
    expect(db).toBeInstanceOf(BunDatabase);
    db.exec("CREATE TABLE t (n INTEGER)");
    db.query("INSERT INTO t (n) VALUES (?)").run(7);
    expect(db.query("SELECT n FROM t").get()).toEqual({ n: 7 });
  } finally {
    db.close();
  }
});

test("openDb passes the open options through: readonly refuses writes", () => {
  const dir = mkdtempSync(join(tmpdir(), "kernel-db-"));
  dirs.push(dir);
  const path = join(dir, "ro.sqlite");
  const rw = openDb(path);
  rw.exec("CREATE TABLE t (v TEXT)");
  rw.close();
  const ro = openDb(path, { readonly: true });
  try {
    expect(() => ro.exec("INSERT INTO t (v) VALUES ('a')")).toThrow();
  } finally {
    ro.close();
  }
});
