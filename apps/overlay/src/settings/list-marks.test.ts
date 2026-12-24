import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("every list in Settings sets its own padding, so its marks never hang over the edge of the card", () => {
  const css = readFileSync(join(import.meta.dir, "settings.css"), "utf8");
  const sources = readdirSync(import.meta.dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
  const lists = sources.flatMap((f) => [...readFileSync(join(import.meta.dir, f), "utf8").matchAll(/h\("[uo]l"(?:, \{ className: "([\w-]+)")?/gu)].map((m) => m[1] ?? `a list without a class in ${f}`));
  expect(lists).toContain("checks");
  expect(lists.filter((name) => !new RegExp(`^\\.${name} \\{[^}]*padding`, "mu").test(css))).toStrictEqual([]);
});
