/**
 * GET /settings/engine-models, POST …/download {model}, POST …/remove {model}: the models Engine
 * runs itself (engine-models.ts). Answer the view; a route with no library answers 404.
 */
import { ENGINE_MODELS, ENGINE_SERVER } from "./catalog.js";
import { EngineModelLibrary, engineModelsInUse } from "./engine-models.js";
import type { EngineSettings } from "./schema.js";

export interface EngineModelsDeps {
  engineModels?: EngineModelLibrary;
  settings: { get(): EngineSettings };
  readJson: (req: Request) => Promise<{ ok: true; body: unknown } | { ok: false; res: Response }>;
}

const notFound = (): Response => Response.json({ error: "not_found" }, { status: 404 });
const unknownModel = (): Response => Response.json({ error: "unknown_model", detail: "unknown model" }, { status: 400 });

const REMOVE_REFUSED = {
  unknown_model: "unknown model",
  in_use: "this model is in use: pick another one first",
  busy: "this model is downloading",
} as const;

export function engineModelsView(lib: EngineModelLibrary, s: EngineSettings) {
  return { canDownload: lib.canDownload, inUse: [...engineModelsInUse(s)], server: ENGINE_SERVER.name, models: ENGINE_MODELS, states: lib.states() };
}

async function modelOf(req: Request, deps: EngineModelsDeps): Promise<{ ok: true; model: string } | { ok: false; res: Response }> {
  const read = await deps.readJson(req);
  if (!read.ok) return read;
  const b = read.body;
  const model = typeof b === "object" && b !== null ? (b as Record<string, unknown>)["model"] : undefined;
  return typeof model === "string" && deps.engineModels?.knows(model) === true ? { ok: true, model } : { ok: false, res: unknownModel() };
}

export function engineModelsRoutes(deps: EngineModelsDeps) {
  return {
    "settings.engine-models": (): Response => (deps.engineModels ? Response.json(engineModelsView(deps.engineModels, deps.settings.get())) : notFound()),
    "settings.engine-models-download": async (req: Request): Promise<Response> => {
      const lib = deps.engineModels;
      if (!lib) return notFound();
      if (!lib.canDownload) return Response.json({ error: "downloads_off", detail: "this build has no local model server" }, { status: 409 });
      const m = await modelOf(req, deps);
      if (!m.ok) return m.res;
      lib.request(m.model);
      return Response.json(engineModelsView(lib, deps.settings.get()), { status: 202 });
    },
    "settings.engine-models-remove": async (req: Request): Promise<Response> => {
      const lib = deps.engineModels;
      if (!lib) return notFound();
      const m = await modelOf(req, deps);
      if (!m.ok) return m.res;
      const r = lib.remove(m.model, engineModelsInUse(deps.settings.get()));
      if (!r.ok) return Response.json({ error: r.error, detail: REMOVE_REFUSED[r.error] }, { status: r.error === "unknown_model" ? 400 : 409 });
      return Response.json(engineModelsView(lib, deps.settings.get()));
    },
  };
}
