/**
 * GET /settings/engine-models, POST …/download {model}, POST …/remove {model}: the models Engine
 * runs itself (engine-models.ts). Answer the view; a route with no library answers 404.
 */
import { ENGINE_SERVER } from "./catalog.js";
import { EngineModelLibrary, engineModelsInUse } from "./engine-models.js";
import { pickHubFile, searchHub, type FetchFn } from "./hub-catalog.js";
import type { EngineSettings } from "./schema.js";

export interface EngineModelsDeps {
  engineModels?: EngineModelLibrary;
  settings: { get(): EngineSettings };
  readJson: (req: Request) => Promise<{ ok: true; body: unknown } | { ok: false; res: Response }>;
  /** The catalogue's reach to the Hub; tests inject a fake. */
  hubFetch?: FetchFn;
}

const LICENCE = /^[a-z0-9][a-z0-9.+-]{0,39}$/;
const ADD_REFUSED = {
  not_allowed: [400, "This repository is not in the catalogue."],
  unreachable: [502, "The catalogue could not be reached. Check the connection and try again."],
  no_file: [409, "This repository has no single model file Engine can run."],
} as const;

const notFound = (): Response => Response.json({ error: "not_found" }, { status: 404 });
const unknownModel = (): Response => Response.json({ error: "unknown_model", detail: "unknown model" }, { status: 400 });

const REMOVE_REFUSED = {
  unknown_model: "unknown model",
  in_use: "this model is in use: pick another one first",
  busy: "this model is downloading",
} as const;

export function engineModelsView(lib: EngineModelLibrary, s: EngineSettings) {
  return { canDownload: lib.canDownload, inUse: [...engineModelsInUse(s)], server: ENGINE_SERVER.name, models: lib.catalogue(), states: lib.states() };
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
    "settings.model-catalog": async (req: Request): Promise<Response> => {
      if (!deps.engineModels?.canDownload) return notFound();
      const q = new URL(req.url).searchParams.get("q") ?? "";
      const results = await searchHub(deps.hubFetch ?? ((u, i) => fetch(u, i)), q);
      if (results === null) return Response.json({ error: "unreachable", detail: ADD_REFUSED.unreachable[1] }, { status: 502 });
      return Response.json({ results });
    },
    "settings.engine-models-add": async (req: Request): Promise<Response> => {
      const lib = deps.engineModels;
      if (!lib) return notFound();
      if (!lib.canDownload) return Response.json({ error: "downloads_off", detail: "this build has no local model server" }, { status: 409 });
      const read = await deps.readJson(req);
      if (!read.ok) return read.res;
      const b = typeof read.body === "object" && read.body !== null ? (read.body as Record<string, unknown>) : {};
      const repo = typeof b["repo"] === "string" ? b["repo"] : "";
      const licence = typeof b["licence"] === "string" && LICENCE.test(b["licence"]) ? b["licence"] : "";
      const pick = await pickHubFile(deps.hubFetch ?? ((u, i) => fetch(u, i)), repo, licence);
      if (!pick.ok) {
        const [status, detail] = ADD_REFUSED[pick.reason];
        return Response.json({ error: pick.reason, detail }, { status });
      }
      lib.add(pick.model);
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
