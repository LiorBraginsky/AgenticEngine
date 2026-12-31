import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { doorMismatches, doorSelfImports, exportNames } from "../../../../packages/e2e/src/arch/door-check.js";
import * as catalog from "./catalog.js";
import * as changes from "./changes.js";
import * as engineModels from "./engine-models.js";
import * as envLayer from "./env-layer.js";
import * as httpRoutes from "./http-routes.js";
import * as door from "./index.js";
import * as monthLimits from "./month-limits.js";
import * as rules from "./rules.js";
import * as schema from "./schema.js";
import * as store from "./store.js";
import * as voiceModels from "./voice-models.js";
import * as voiceServices from "./voice-services.js";

const ROOT = resolve(import.meta.dir, "../../../..");
const DOOR = relative(ROOT, join(import.meta.dir, "index.ts"));

describe("settings door", () => {
  test("exports exactly these run-time names", () => {
    expect(exportNames(door)).toEqual([
      "EngineModelLibrary",
      "MonthLimitsWatch",
      "RuleBook",
      "SettingChanges",
      "SettingsStore",
      "VOICE_HELPERS",
      "VOICE_MODELS",
      "VoiceConnections",
      "VoiceModelLibrary",
      "aiName",
      "applySettingsUnderEnv",
      "defaultSettings",
      "envBeforeSettings",
      "handleSettingsHttp",
      "localServerLabel",
      "namesOf",
      "newlyChosenModels",
      "noLongerChosenModels",
      "parseSettings",
      "readJson",
      "relayerSettings",
      "settingsRoutes",
      "uvDownloader",
      "uvLibraries",
      "voiceModelsNeeded",
      "voicePlan",
    ]);
  });

  test("every export is the source module's own value", () => {
    const sources = [
      catalog,
      changes,
      engineModels,
      envLayer,
      httpRoutes,
      monthLimits,
      rules,
      schema,
      store,
      voiceModels,
      voiceServices,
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
