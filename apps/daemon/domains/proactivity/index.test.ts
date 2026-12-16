/** The proactivity domain's door re-exports, by name and unchanged, what code outside the domain uses. */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as http from "./http.js";
import * as door from "./index.js";
import * as service from "./service.js";
import * as signals from "./signals.js";
import * as voicePort from "./voice-port.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("proactivity door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "Proactivity",
      "defaultSignalSource",
      "proactiveRoutes",
      "speakFirstVoice",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [
      http,
      service,
      signals,
      voicePort,
    ];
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
