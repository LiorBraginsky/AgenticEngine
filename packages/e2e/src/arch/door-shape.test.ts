/** Every domain door holds named re-exports from its own domain and nothing else. */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { doorShapeProblems } from "./door-shape.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOMAINS = "apps/daemon/domains";

describe("door shape", () => {
  test("flags export *, local code and re-exports from outside the domain", () => {
    const text = [
      `export { a } from "./a.js";`,
      `export type { B } from "./sub/b.js";`,
      `export * from "./c.js";`,
      `export * as d from "./d.js";`,
      `export const e = 1;`,
      `import { f } from "./f.js";`,
      `export { g } from "../other/g.js";`,
      `export { h } from "some-package";`,
      `export { f };`,
    ].join("\n");
    expect(doorShapeProblems("d/index.ts", text).map((line) => line.split(": ")[0])).toEqual([
      "d/index.ts:3",
      "d/index.ts:4",
      "d/index.ts:5",
      "d/index.ts:6",
      "d/index.ts:7",
      "d/index.ts:8",
      "d/index.ts:9",
    ]);
  });

  test("every domain door has that shape", () => {
    const doors = readdirSync(join(ROOT, DOMAINS))
      .map((name) => `${DOMAINS}/${name}/index.ts`)
      .filter((path) => existsSync(join(ROOT, path)))
      .sort();
    expect(doors.length).toBeGreaterThanOrEqual(11);
    expect(doors.flatMap((path) => doorShapeProblems(path, readFileSync(join(ROOT, path), "utf8")))).toEqual([]);
  });
});
