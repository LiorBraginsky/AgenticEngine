/**
 * Settings HTTP client: GET/PUT /settings on the local daemon.
 * Token discipline (ADR-0013): Bearer header ONLY, never logged, never in a URL.
 */
import type { EngineSettings, SettingsView, VoiceModelsView } from "./types.js";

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

export type SaveResult = LoadResult | { kind: "invalid"; issues: string[] };

/** One daemon call: Bearer token header, a timeout, null when unreachable. Shared by the speak-first client. */
export async function call(deps: SettingsApiDeps, init: RequestInit, path = "/settings"): Promise<Response | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), deps.timeoutMs ?? 5000);
  try {
    return await deps.fetchFn(`${deps.baseUrl}${path}`, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${deps.token}` },
      signal: ctrl.signal,
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function isView(x: unknown): x is SettingsView {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o["settings"] === "object" && typeof o["status"] === "object" && typeof o["catalog"] === "object";
}

async function toView(res: Response): Promise<LoadResult> {
  try {
    const body: unknown = await res.json();
    return isView(body) ? { kind: "ok", view: body } : { kind: "unreachable" };
  } catch {
    return { kind: "unreachable" };
  }
}

export async function loadSettings(deps: SettingsApiDeps): Promise<LoadResult> {
  const res = await call(deps, { method: "GET" });
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (!res.ok) return { kind: "unreachable" };
  return toView(res);
}

export async function saveSettings(deps: SettingsApiDeps, settings: EngineSettings): Promise<SaveResult> {
  const res = await call(deps, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(settings),
  });
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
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

export type KeyResult = LoadResult | { kind: "not-stored"; detail: string };

/**
 * Store one API key in the Keychain through the engine (POST /settings/key).
 * The value travels only in the request body: never logged, never kept by this module.
 */
export async function storeKey(deps: SettingsApiDeps, provider: string, value: string): Promise<KeyResult> {
  const res = await call(
    deps,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ provider, value }) },
    "/settings/key",
  );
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
  return toVoiceModels(await call(deps, { method: "GET" }, "/settings/voice-models"));
}

/** POST /settings/voice-models/download: queue one model; the reply carries the new states. */
export async function requestVoiceDownload(deps: SettingsApiDeps, model: string): Promise<VoiceModelsResult> {
  return toVoiceModels(
    await call(
      deps,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) },
      "/settings/voice-models/download",
    ),
  );
}

/** POST /settings/voice-models/remove: delete one unused model from this Mac; the reply carries the new states. */
export async function removeVoiceModel(deps: SettingsApiDeps, model: string): Promise<VoiceModelsResult> {
  return toVoiceModels(
    await call(
      deps,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) },
      "/settings/voice-models/remove",
    ),
  );
}

/** One line of the engine's turn trace (model ids, languages, timings; never content). */
export type TurnEntry =
  | { at: string; kind: "heard"; stt: string; lang: string }
  | { at: string; kind: "answered"; agent: string; model: string | null; ok: boolean; ms: number; error?: string }
  | { at: string; kind: "routed"; to: string }
  | { at: string; kind: "spoke"; tts: string; lang: string; fallback?: string }
  | { at: string; kind: "voice-warning"; message: string };

export interface TurnsView {
  whoAnswers: { agent: string; brain: string | null } | null;
  voice: { enabled: boolean; stt: string; tts: Record<string, string> };
  recentTurns: TurnEntry[];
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
  const res = await call(deps, { method: "GET" }, "/settings/turns");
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
