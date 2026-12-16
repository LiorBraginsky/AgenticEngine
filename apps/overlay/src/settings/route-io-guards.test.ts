/**
 * ROUTE_IO (packages/contracts) states the settings replies as zod schemas. This table proves
 * that each schema accepts exactly the bodies the overlay's own guard accepts today: every input
 * goes through the real client (loadSettings / loadVoiceModels over a fake fetch) and through
 * the schema, and both must agree.
 */
import { describe, expect, test } from "bun:test";
import { ROUTE_IO } from "@agentic/contracts";
import { loadSettings, loadVoiceModels, type SettingsApiDeps } from "./api.js";

const deps = (body: unknown): SettingsApiDeps => ({
  fetchFn: () => Promise.resolve(Response.json(body)),
  baseUrl: "http://127.0.0.1:7777",
  token: "TOK",
  timeoutMs: 1000,
});

const SCALARS: unknown[] = [null, 0, 1, "x", "", true, false];
const OBJECTISH: unknown[] = [null, {}, [], { a: 1 }, [1, 2]];

/** Each value at `key`, everything else valid; plus the key left out. */
function variants(valid: Record<string, unknown>, key: string, values: unknown[]): unknown[] {
  const out: unknown[] = values.map((v) => ({ ...valid, [key]: v }));
  const rest = { ...valid };
  delete rest[key];
  out.push(rest);
  return out;
}

const VIEW = { settings: { version: 1 }, status: { keys: [] }, catalog: { providers: [] }, revision: "r-1", keyEntry: true };
const VIEW_INPUTS: unknown[] = [
  VIEW,
  ...SCALARS,
  [],
  [VIEW],
  {},
  ...["settings", "status", "catalog"].flatMap((k) => variants(VIEW, k, [...SCALARS, ...OBJECTISH, undefined])),
  { ...VIEW, revision: "bad revision!" },
  { ...VIEW, extra: { nested: [1] } },
];

const MODELS = { canDownload: true, inUse: ["a"], models: [], helpers: [{}], states: { a: { state: "builtin" } } };
const MODELS_INPUTS: unknown[] = [
  MODELS,
  ...SCALARS,
  [],
  [MODELS],
  {},
  ...variants(MODELS, "canDownload", [...SCALARS, ...OBJECTISH]),
  ...["inUse", "models", "helpers"].flatMap((k) => variants(MODELS, k, [...SCALARS, ...OBJECTISH])),
  ...variants(MODELS, "states", [...SCALARS, ...OBJECTISH]),
  { ...MODELS, extra: 1 },
];

const schemaOf = (io: { reply: Partial<Record<string, unknown>> }) => io.reply["2xx"] as { safeParse(x: unknown): { success: boolean } };

describe("ROUTE_IO settings reply schemas accept what the overlay's guards accept", () => {
  test("settings.view, settings.save, settings.key: the settings view check", async () => {
    for (const id of ["settings.view", "settings.save", "settings.key"] as const) {
      const schema = schemaOf(ROUTE_IO[id]);
      for (const input of VIEW_INPUTS) {
        const guard = (await loadSettings(deps(input))).kind === "ok";
        expect({ input, accepted: schema.safeParse(input).success }).toEqual({ input, accepted: guard });
      }
    }
    // The table covers both outcomes.
    const outcomes = await Promise.all(VIEW_INPUTS.map(async (i) => (await loadSettings(deps(i))).kind));
    expect(new Set(outcomes)).toEqual(new Set(["ok", "unreachable"]));
  });

  test("settings.voice-models, download, remove: the voice models check", async () => {
    for (const id of ["settings.voice-models", "settings.voice-models-download", "settings.voice-models-remove"] as const) {
      const schema = schemaOf(ROUTE_IO[id]);
      for (const input of MODELS_INPUTS) {
        const guard = (await loadVoiceModels(deps(input))).kind === "ok";
        expect({ input, accepted: schema.safeParse(input).success }).toEqual({ input, accepted: guard });
      }
    }
    const outcomes = await Promise.all(MODELS_INPUTS.map(async (i) => (await loadVoiceModels(deps(i))).kind));
    expect(new Set(outcomes)).toEqual(new Set(["ok", "unreachable"]));
  });
});
