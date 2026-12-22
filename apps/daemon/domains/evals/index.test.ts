import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as door from "./index.js";
import * as args from "./small-model/args.js";
import * as cases from "./small-model/cases.js";
import * as runner from "./small-model/runner.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("evals door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual(["CASES", "formatReport", "parseEvalArgs", "runEval"]);
  });

  test("every export is the source module's own value", () => {
    const sources = [args, cases, runner];
    expect(doorMismatches(door, sources)).toEqual([]);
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
