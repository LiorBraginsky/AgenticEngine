import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((path) => /\.(?:css|ts)$/.test(path) && !/\.test(?:-util)?\.ts$/.test(path));
const code = files.map((path) => readFileSync(join(SRC, path), "utf8")).join("\n");
const names = (pattern: RegExp): string[] => [...new Set([...code.matchAll(pattern)].map((m) => m[1] ?? ""))].sort();

const set = names(/(?<!var\(\s*)(--[a-z][\w-]*)["']?\??\s*[:,]/g);
const read = names(/var\(\s*(--[a-z][\w-]*)/g);
const readWithoutFallback = names(/var\(\s*(--[a-z][\w-]*)\s*\)/g);

test("every variable a style reads has a value somewhere, or a fallback", () => {
  expect(readWithoutFallback.length).toBeGreaterThan(30);
  expect(readWithoutFallback.filter((name) => !set.includes(name))).toEqual([]);
});

test("every design token is read by a style, so a dead one cannot stay", () => {
  expect(set.filter((name) => /^--(?:ds|ui|state)-/.test(name) && !read.includes(name))).toEqual([]);
});

test("a density only gives other values to tokens that the normal one has", () => {
  const tokensIn = (path: string): string[] => [...readFileSync(join(import.meta.dir, path), "utf8").matchAll(/(?<=[{;]\s*)([a-z-][\w-]*)\s*:/g)].map((m) => m[1] ?? "");
  const normal = [...tokensIn("tokens.css"), ...tokensIn("theme/scale.css")];
  const roomy = tokensIn("theme/roomy.css");
  expect(roomy.length).toBeGreaterThan(10);
  expect(roomy.filter((name) => !normal.includes(name))).toEqual([]);
});
