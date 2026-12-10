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
