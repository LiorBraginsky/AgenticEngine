import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveDataDir } from "./data-dir.js";

interface Case { case: string; AGENTIC_DATA_DIR: string | null; HOME: string | null; folder: string }
const CASES = JSON.parse(readFileSync(join(import.meta.dir, "../../../../apps/overlay/src-tauri/fixtures/data-dir.json"), "utf8")) as Case[];
const VARS = ["AGENTIC_DATA_DIR", "HOME"] as const;
let saved: (string | undefined)[] = [];

function setVar(name: string, value: string | null | undefined): void {
  if (value === null || value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeEach(() => { saved = VARS.map((v) => process.env[v]); });
afterEach(() => { VARS.forEach((v, i) => setVar(v, saved[i])); });

for (const c of CASES) {
  test(`the data folder, by the cases the Tauri shell's test reads too: ${c.case}`, () => {
    for (const v of VARS) setVar(v, c[v]);
    expect(resolveDataDir()).toBe(c.folder);
  });
}

test("the shared cases cover both the override and the default", () => {
  expect(CASES.some((c) => c.AGENTIC_DATA_DIR !== null)).toBe(true);
  expect(CASES.some((c) => c.AGENTIC_DATA_DIR === null)).toBe(true);
});

test("an empty override is the same as no override", () => {
  setVar("AGENTIC_DATA_DIR", "");
  setVar("HOME", "/home/u");
  expect(resolveDataDir()).toBe("/home/u/.agentic-engine");
});
