import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as door from "./index.js";
import * as feature from "./feature.js";
import * as localSlot from "./local-slot.js";
import * as runner from "./runner.js";
import * as store from "./store.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("tasks door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual(["LocalSlot", "TaskRunner", "TaskStore", "createTasks"]);
  });

  test("every export is the source module's own value", () => {
    expect(doorMismatches(door, [feature, localSlot, runner, store])).toEqual([]);
  });

  test("no file inside the domain imports the door", () => {
    const files = readdirSync(import.meta.dir, { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(ts|tsx)$/.test(name))
      .map((name) => {
        const path = join(import.meta.dir, name);
        return { path: relative(ROOT, path).split("\\").join("/"), text: readFileSync(path, "utf8") };
      });
    expect(files.map((f) => f.path)).toContain(DOOR);
    expect(doorSelfImports(files, DOOR)).toEqual([]);
  });
});
