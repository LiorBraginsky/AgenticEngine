/**
 * Settings HTTP client: GET/PUT /settings on the local daemon.
 * Token discipline (ADR-0013): Bearer header ONLY, never logged, never in a URL.
 */
import type { TurnEntry, TurnsView } from "@agentic/contracts";
import { createDaemonClient, type DaemonClient, type Sent } from "@agentic/daemon-client";
import type { CatalogEntry, EngineModelsView, EngineSettings, SettingsView, VoiceModelsView } from "./types.js";

export type { TurnEntry, TurnsView } from "@agentic/contracts";

export interface SettingsApiDeps {
  fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  baseUrl: string;
  token: string;
  timeoutMs?: number;
}

export type LoadResult =
  | { kind: "ok"; view: SettingsView }
  | { kind: "unauthorized" }
  | { kind: "unreachable" };

/** `conflict`: the copy the write started from is stale; `view` is what the Engine has now. */
export type SaveResult = LoadResult | { kind: "invalid"; issues: string[] } | { kind: "conflict"; view: SettingsView };

/** The one daemon client, built from these deps. */
export function clientOf(deps: SettingsApiDeps): DaemonClient {
  return createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token });
}

/** `deps.timeoutMs` when given, else the route's own timeout (ROUTE_IO); it covers the fetch only. */
export function timeoutOf(deps: SettingsApiDeps): { timeoutMs?: number } {
  return deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs };
}

/** The response, or null when the Engine was not reached (no request built, or no answer). */
export function reached(sent: Sent): Response | null {
  return sent.kind === "response" ? sent.response : null;
}

function isView(x: unknown): x is SettingsView {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o["settings"] === "object" && typeof o["status"] === "object" && typeof o["catalog"] === "object";
}

async function toView(res: Response): Promise<LoadResult> {
  try {
    const body: unknown = await res.json();
    if (!isView(body)) return { kind: "unreachable" };
    // The revision goes back out in a header: keep it only when it is a plain token.
    const { revision, ...rest } = body;
    return { kind: "ok", view: typeof revision === "string" && /^[\w-]{1,128}$/.test(revision) ? body : rest };
  } catch {
    return { kind: "unreachable" };
  }
}

export async function loadSettings(deps: SettingsApiDeps): Promise<LoadResult> {
  const res = reached(await clientOf(deps).send("settings.view", undefined, timeoutOf(deps)));
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (!res.ok) return { kind: "unreachable" };
  return toView(res);
}

/**
 * PUT the whole settings object. With `ifRevision` (the `revision` of the view the change was
 * made from) the Engine refuses the write when its settings changed since: `conflict`, with
 * the current view to redo the change on. Without it the write is unconditional.
 */
export async function saveSettings(deps: SettingsApiDeps, settings: EngineSettings, ifRevision?: string): Promise<SaveResult> {
  const res = reached(
    await clientOf(deps).send(
      "settings.save",
      { body: settings },
      { ...timeoutOf(deps), headers: ifRevision !== undefined ? { "if-match": `"${ifRevision}"` } : {} },
    ),
  );
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.status === 412) {
    const cur = await toView(res);
    return cur.kind === "ok" ? { kind: "conflict", view: cur.view } : { kind: "unreachable" };
  }
  if (res.status === 400) {
    try {
      const body = (await res.json()) as { issues?: unknown };
      const issues = Array.isArray(body.issues) ? body.issues.filter((i): i is string => typeof i === "string") : [];
      return { kind: "invalid", issues: issues.length ? issues : ["The engine rejected these settings."] };
    } catch {
      return { kind: "invalid", issues: ["The engine rejected these settings."] };
    }
  }
  if (!res.ok) return { kind: "unreachable" };
  return toView(res);
}

/** How many PUTs one change may take: the first try plus two more after a conflict. */
export const MAX_WRITES = 3;

export type UpdateResult = SaveResult | { kind: "unchanged"; view: SettingsView };

/**
 * Read-modify-write that cannot undo another writer's change: load, apply `change` to the
 * view, save with the view's revision; when the Engine says the copy was stale, apply `change`
 * again to the view it sent back. `change` returns null when there is nothing to write (the
 * result is then `unchanged`). At most MAX_WRITES PUTs; after that the last `conflict` is returned.
 */
export async function updateSettings(deps: SettingsApiDeps, change: (view: SettingsView) => EngineSettings | null): Promise<UpdateResult> {
  const loaded = await loadSettings(deps);
  if (loaded.kind !== "ok") return loaded;
  let view = loaded.view;
  for (let writes = 1; ; writes++) {
    const next = change(view);
    if (next === null) return { kind: "unchanged", view };
    const saved = await saveSettings(deps, next, view.revision);
    if (saved.kind !== "conflict" || writes >= MAX_WRITES) return saved;
    view = saved.view;
  }
}

export type KeyResult = LoadResult | { kind: "not-stored"; detail: string };

/**
 * Store one API key in the Keychain through the engine (POST /settings/key).
 * The value travels only in the request body: never logged, never kept by this module.
 */
export async function storeKey(deps: SettingsApiDeps, provider: string, value: string): Promise<KeyResult> {
  const res = reached(await clientOf(deps).send("settings.key", { body: { provider, value } }, timeoutOf(deps)));
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.status === 422 || res.status === 400) {
    try {
      const body = (await res.json()) as { detail?: unknown; error?: unknown };
      const detail = typeof body.detail === "string" ? body.detail : typeof body.error === "string" ? body.error : "not stored";
      return { kind: "not-stored", detail };
    } catch {
      return { kind: "not-stored", detail: "not stored" };
    }
  }
  if (!res.ok) return { kind: "unreachable" };
  return toView(res);
}

export type VoiceModelsResult =
  | { kind: "ok"; view: VoiceModelsView }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | { kind: "refused"; detail: string };

function isVoiceModelsView(x: unknown): x is VoiceModelsView {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return (
    typeof o["canDownload"] === "boolean" &&
    Array.isArray(o["inUse"]) &&
    Array.isArray(o["models"]) &&
    Array.isArray(o["helpers"]) &&
    typeof o["states"] === "object" &&
    o["states"] !== null
  );
}

async function toVoiceModels(res: Response | null): Promise<VoiceModelsResult> {
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.status === 400 || res.status === 409) {
    try {
      const body = (await res.json()) as { detail?: unknown };
      return { kind: "refused", detail: typeof body.detail === "string" ? body.detail : "refused" };
    } catch {
      return { kind: "refused", detail: "refused" };
    }
  }
  if (!res.ok) return { kind: "unreachable" };
  try {
    const body: unknown = await res.json();
    return isVoiceModelsView(body) ? { kind: "ok", view: body } : { kind: "unreachable" };
  } catch {
    return { kind: "unreachable" };
  }
}

/** GET /settings/voice-models: what is installed, downloading or missing. */
export async function loadVoiceModels(deps: SettingsApiDeps): Promise<VoiceModelsResult> {
  return toVoiceModels(reached(await clientOf(deps).send("settings.voice-models", undefined, timeoutOf(deps))));
}

/** POST /settings/voice-models/download: queue one model; the reply carries the new states. */
export async function requestVoiceDownload(deps: SettingsApiDeps, model: string): Promise<VoiceModelsResult> {
  return toVoiceModels(reached(await clientOf(deps).send("settings.voice-models-download", { body: { model } }, timeoutOf(deps))));
}

/** POST /settings/voice-models/remove: delete one unused model from this Mac; the reply carries the new states. */
export async function removeVoiceModel(deps: SettingsApiDeps, model: string): Promise<VoiceModelsResult> {
  return toVoiceModels(reached(await clientOf(deps).send("settings.voice-models-remove", { body: { model } }, timeoutOf(deps))));
}

export type EngineModelsResult =
  | { kind: "ok"; view: EngineModelsView }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | { kind: "refused"; detail: string };

function isEngineModelsView(x: unknown): x is EngineModelsView {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o["canDownload"] === "boolean" && Array.isArray(o["inUse"]) && typeof o["server"] === "string" && Array.isArray(o["models"]) && typeof o["states"] === "object" && o["states"] !== null;
}

async function toEngineModels(res: Response | null): Promise<EngineModelsResult> {
  const r = await readLibraryReply(res);
  if (r.kind !== "body") return r;
  return isEngineModelsView(r.body) ? { kind: "ok", view: r.body } : { kind: "unreachable" };
}

/** The shared reading of a library reply: refused with its detail, or the body to check. */
async function readLibraryReply(res: Response | null): Promise<{ kind: "body"; body: unknown } | { kind: "unauthorized" } | { kind: "unreachable" } | { kind: "refused"; detail: string }> {
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.status === 400 || res.status === 409) {
    try {
      const body = (await res.json()) as { detail?: unknown };
      return { kind: "refused", detail: typeof body.detail === "string" ? body.detail : "refused" };
    } catch {
      return { kind: "refused", detail: "refused" };
    }
  }
  if (!res.ok) return { kind: "unreachable" };
  try {
    return { kind: "body", body: (await res.json()) as unknown };
  } catch {
    return { kind: "unreachable" };
  }
}

/** GET /settings/engine-models: the models Engine runs itself and where each download stands. */
export async function loadEngineModels(deps: SettingsApiDeps): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models", undefined, timeoutOf(deps))));
}

/** POST /settings/engine-models/download: queue one; the reply carries the new states. */
export async function requestEngineDownload(deps: SettingsApiDeps, model: string): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models-download", { body: { model } }, timeoutOf(deps))));
}

/** POST /settings/engine-models/remove: delete one unused model; the reply carries the new states. */
export async function removeEngineModel(deps: SettingsApiDeps, model: string): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models-remove", { body: { model } }, timeoutOf(deps))));
}

/** POST /settings/engine-models/add: one catalogue repository; the reply carries the new states. */
export async function addCatalogModel(deps: SettingsApiDeps, repo: string, licence: string): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models-add", { body: { repo, licence } }, { timeoutMs: 15_000 })));
}

export type CatalogResult = { kind: "ok"; results: CatalogEntry[] } | { kind: "unreachable" };

const isCatalogEntry = (x: unknown): x is CatalogEntry => {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o["repo"] === "string" && typeof o["publisher"] === "string" && typeof o["downloads"] === "number" && typeof o["licence"] === "string";
};

/** GET /settings/model-catalog?q=: catalogue rows; malformed rows are dropped. */
export async function searchCatalog(deps: SettingsApiDeps, q: string): Promise<CatalogResult> {
  const r = await readLibraryReply(reached(await clientOf(deps).send("settings.model-catalog", { query: { q } }, { timeoutMs: 15_000 })));
  if (r.kind !== "body" || typeof r.body !== "object" || r.body === null) return { kind: "unreachable" };
  const rows = (r.body as { results?: unknown }).results;
  return Array.isArray(rows) ? { kind: "ok", results: rows.filter(isCatalogEntry) } : { kind: "unreachable" };
}

export type TurnsResult = { kind: "ok"; view: TurnsView } | { kind: "unauthorized" } | { kind: "unreachable" };

const str = (v: unknown): v is string => typeof v === "string";

/** One trace entry, checked field by field; an unknown or malformed entry is dropped. */
function parseTurn(x: unknown): TurnEntry | null {
  if (typeof x !== "object" || x === null) return null;
  const o = x as Record<string, unknown>;
  if (!str(o["at"])) return null;
  const at = o["at"];
  switch (o["kind"]) {
    case "heard":
      return str(o["stt"]) && str(o["lang"]) ? { at, kind: "heard", stt: o["stt"], lang: o["lang"] } : null;
    case "answered": {
      const model = o["model"];
      if (!str(o["agent"]) || !(model === null || str(model)) || typeof o["ok"] !== "boolean" || typeof o["ms"] !== "number") return null;
      return { at, kind: "answered", agent: o["agent"], model, ok: o["ok"], ms: o["ms"], ...(str(o["error"]) ? { error: o["error"] } : {}) };
    }
    case "routed":
      return str(o["to"]) ? { at, kind: "routed", to: o["to"] } : null;
    case "spoke":
      return str(o["tts"]) && str(o["lang"])
        ? { at, kind: "spoke", tts: o["tts"], lang: o["lang"], ...(str(o["fallback"]) ? { fallback: o["fallback"] } : {}) }
        : null;
    case "voice-warning":
      return str(o["message"]) ? { at, kind: "voice-warning", message: o["message"] } : null;
    default:
      return null;
  }
}

/** The /settings/turns reply, checked before use (it crosses the daemon/overlay boundary). */
export function parseTurnsView(x: unknown): TurnsView | null {
  if (typeof x !== "object" || x === null) return null;
  const o = x as Record<string, unknown>;
  const v = o["voice"];
  if (typeof v !== "object" || v === null) return null;
  const voice = v as Record<string, unknown>;
  const ttsRaw = voice["tts"];
  if (!str(voice["stt"]) || typeof ttsRaw !== "object" || ttsRaw === null || !Array.isArray(o["recentTurns"])) return null;
  const tts: Record<string, string> = {};
  for (const [k, id] of Object.entries(ttsRaw)) if (str(id)) tts[k] = id;
  const w = o["whoAnswers"];
  let whoAnswers: TurnsView["whoAnswers"] = null;
  if (typeof w === "object" && w !== null) {
    const wa = w as Record<string, unknown>;
    if (str(wa["agent"]) && (wa["brain"] === null || str(wa["brain"]))) whoAnswers = { agent: wa["agent"], brain: wa["brain"] };
  }
  return {
    whoAnswers,
    voice: { enabled: voice["enabled"] === true, stt: voice["stt"], tts },
    recentTurns: o["recentTurns"].map(parseTurn).filter((t): t is TurnEntry => t !== null),
  };
}

/** GET /settings/turns: who answers now and the last turns. */
export async function loadTurns(deps: SettingsApiDeps): Promise<TurnsResult> {
  const res = reached(await clientOf(deps).send("settings.turns", undefined, timeoutOf(deps)));
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (!res.ok) return { kind: "unreachable" };
  try {
    const view = parseTurnsView((await res.json()) as unknown);
    return view ? { kind: "ok", view } : { kind: "unreachable" };
  } catch {
    return { kind: "unreachable" };
  }
}

/**
 * Run whole-settings read-modify-writes one at a time. Two writers (presence, usage) that each
 * GET then PUT the whole object would otherwise both start from the same copy, and the second
 * PUT would undo the first one's field.
 */
export function createSerial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}
