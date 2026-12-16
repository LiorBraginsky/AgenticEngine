/** The door checks, on fixtures. */
import { describe, expect, test } from "bun:test";
import { doorMismatches, doorSelfImports, exportNames } from "./door-check.js";

describe("door checks", () => {
  test("exportNames lists run-time names, sorted", () => {
    expect(exportNames({ b: 1, a: 2, C: 3 })).toEqual(["C", "a", "b"]);
  });

  test("doorMismatches flags a copied value and a name no source has", () => {
    const fn = (): number => 1;
    const source = { fn, obj: { x: 1 } };
    expect(doorMismatches({ fn, obj: source.obj }, [source])).toEqual([]);
    expect(doorMismatches({ fn, obj: { x: 1 }, extra: 0 }, [source])).toEqual([
      "extra: no source module exports it",
      "obj: not the source module's value",
    ]);
  });

  test("doorSelfImports flags non-test files that import the door, in any form", () => {
    const door = "d/a/index.ts";
    const files = [
      { path: door, text: `export { x } from "./x.js";` },
      { path: "d/a/x.ts", text: `export const x = 1;` },
      { path: "d/a/static.ts", text: `import { x } from "./index.js"; export const y = x;` },
      { path: "d/a/sub/typed.ts", text: `import type { x } from "../index.js"; export type Y = typeof x;` },
      { path: "d/a/dynamic.ts", text: `export const load = () => import("./index.js");` },
      { path: "d/a/folder.ts", text: `export * from ".";` },
      { path: "d/a/door.test.ts", text: `import { x } from "./index.js";` },
    ];
    expect(doorSelfImports(files, door)).toEqual([
      "d/a/dynamic.ts -> d/a/index.ts",
      "d/a/folder.ts -> d/a/index.ts",
      "d/a/static.ts -> d/a/index.ts",
      "d/a/sub/typed.ts -> d/a/index.ts",
    ]);
  });
});
