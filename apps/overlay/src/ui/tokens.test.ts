import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((path) => /\.(?:css|ts)$/.test(path) && !/\.test(?:-util)?\.ts$/.test(path));
const code = files.map((path) => readFileSync(join(SRC, path), "utf8")).join("\n");
const names = (pattern: RegExp): string[] => [...new Set([...code.matchAll(pattern)].map((m) => m[1] ?? ""))].sort();

const TOKEN = "--(?:ds|ui|state)-[a-z0-9-]+";
const defined = names(new RegExp(`(${TOKEN})["']?\\??:`, "g"));
const used = names(new RegExp(`var\\(\\s*(${TOKEN})`, "g"));

test("every design token a style reads has a value somewhere", () => {
  expect(used.length).toBeGreaterThan(30);
  expect(used.filter((name) => !defined.includes(name))).toEqual([]);
});

test("every design token is read by a style, so a dead one cannot stay", () => {
  expect(defined.filter((name) => !used.includes(name))).toEqual([]);
});

test("a density only gives other values to tokens that the normal one has", () => {
  const css = (path: string): string => readFileSync(join(import.meta.dir, path), "utf8");
  const [normal, roomy] = ["tokens.css", "theme/roomy.css"].map((path) => [...css(path).matchAll(/^\s+([a-z-][\w-]*):/gm)].map((m) => m[1] ?? ""));
  expect(roomy?.length).toBeGreaterThan(10);
  expect(roomy?.filter((name) => !normal?.includes(name))).toEqual([]);
});
