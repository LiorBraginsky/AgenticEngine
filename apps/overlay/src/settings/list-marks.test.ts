import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("every list in Settings either hides its marks or leaves room for them inside the card", () => {
  const css = readFileSync(join(import.meta.dir, "settings.css"), "utf8");
  const sources = readdirSync(import.meta.dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const lists = sources.flatMap((f) => [...readFileSync(join(import.meta.dir, f), "utf8").matchAll(/\bh\(\s*"[uo]l"(?:,\s*\{\s*className: "([\w-]+)")?/gu)].map((m) => m[1] ?? `a list without a class in ${f}`));
  expect(lists).toEqual(expect.arrayContaining(["checks", "who-log"]));
  expect(lists.filter((name) => !new RegExp(`^\\.${name} \\{[^}]*(list-style: none|padding-left: [1-9])`, "mu").test(css))).toStrictEqual([]);
});
