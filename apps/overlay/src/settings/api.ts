import { type MonthMark, type TurnEntry, type TurnsView, UsageDaysReply, type UsageQuery, type UsageReply, withMark } from "@agentic/contracts";
import { createDaemonClient, parseReply, type DaemonClient, type Sent } from "@agentic/daemon-client";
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

export type SaveResult = LoadResult | { kind: "invalid"; issues: string[] } | { kind: "conflict"; view: SettingsView };

export function clientOf(deps: SettingsApiDeps): DaemonClient {
  return createDaemonClient({ fetchFn: deps.fetchFn, baseUrl: deps.baseUrl, token: deps.token });
}

export function timeoutOf(deps: SettingsApiDeps): { timeoutMs?: number } {
  return deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs };
}

export function reached(sent: Sent): Response | null {
  return sent.kind === "response" ? sent.response : null;
}

function isView(x: unknown): x is SettingsView {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o["settings"] === "object" && typeof o["status"] === "object" && typeof o["catalog"] === "object";
}

export async function refusalBody(res: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function toView(res: Response): Promise<LoadResult> {
  try {
    const body: unknown = await res.json();
    if (!isView(body)) return { kind: "unreachable" };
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

export async function settingsView(deps: SettingsApiDeps): Promise<SettingsView | undefined> {
  const loaded = await loadSettings(deps);
  return loaded.kind === "ok" ? loaded.view : undefined;
}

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
    const listed = (await refusalBody(res))["issues"];
    const issues = Array.isArray(listed) ? listed.filter((i): i is string => typeof i === "string") : [];
    return { kind: "invalid", issues: issues.length ? issues : ["The engine rejected these settings."] };
  }
  if (!res.ok) return { kind: "unreachable" };
  return toView(res);
}

export const MAX_WRITES = 3;

export type UpdateResult = SaveResult | { kind: "unchanged"; view: SettingsView };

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

export async function openLogs(deps: SettingsApiDeps): Promise<boolean> {
  return reached(await clientOf(deps).send("settings.open", { body: { what: "logs" } }, timeoutOf(deps)))?.ok === true;
}

export type KeyResult = LoadResult | { kind: "not-stored"; detail: string };

export async function storeKey(deps: SettingsApiDeps, provider: string, value: string, address?: string): Promise<KeyResult> {
  const res = reached(await clientOf(deps).send("settings.key", { body: { provider, value, ...(address !== undefined ? { address } : {}) } }, timeoutOf(deps)));
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.status === 422 || res.status === 400 || res.status === 409) {
    const { detail, error } = await refusalBody(res);
    return { kind: "not-stored", detail: typeof detail === "string" ? detail : typeof error === "string" ? error : "not stored" };
  }
  if (!res.ok) return { kind: "unreachable" };
  return toView(res);
}

export type KeyRemovalResult = LoadResult | { kind: "refused"; error: string; detail: string | undefined };

const KEY_REMOVE_TIMEOUT_MS = 60_000;

export async function deleteKey(deps: SettingsApiDeps, provider: string, address?: string): Promise<KeyRemovalResult> {
  const res = reached(await clientOf(deps).send("settings.key-remove", { body: { provider, ...(address !== undefined ? { address } : {}) } }, { timeoutMs: deps.timeoutMs ?? KEY_REMOVE_TIMEOUT_MS }));
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.ok) return toView(res);
  const { detail, error } = await refusalBody(res);
  return { kind: "refused", error: typeof error === "string" ? error : "", detail: typeof detail === "string" ? detail : undefined };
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
    const { detail } = await refusalBody(res);
    return { kind: "refused", detail: typeof detail === "string" ? detail : "refused" };
  }
  if (!res.ok) return { kind: "unreachable" };
  try {
    const body: unknown = await res.json();
    return isVoiceModelsView(body) ? { kind: "ok", view: body } : { kind: "unreachable" };
  } catch {
    return { kind: "unreachable" };
  }
}

export async function loadVoiceModels(deps: SettingsApiDeps): Promise<VoiceModelsResult> {
  return toVoiceModels(reached(await clientOf(deps).send("settings.voice-models", undefined, timeoutOf(deps))));
}

export async function requestVoiceDownload(deps: SettingsApiDeps, model: string): Promise<VoiceModelsResult> {
  return toVoiceModels(reached(await clientOf(deps).send("settings.voice-models-download", { body: { model } }, timeoutOf(deps))));
}

export async function removeVoiceModel(deps: SettingsApiDeps, model: string): Promise<VoiceModelsResult> {
  return toVoiceModels(reached(await clientOf(deps).send("settings.voice-models-remove", { body: { model } }, timeoutOf(deps))));
}

export async function stopVoiceModel(deps: SettingsApiDeps, model: string): Promise<VoiceModelsResult> {
  return toVoiceModels(reached(await clientOf(deps).send("settings.voice-models-stop", { body: { model } }, timeoutOf(deps))));
}

export type EngineModelsResult =
  | { kind: "ok"; view: EngineModelsView }
  | { kind: "unauthorized" }
  | { kind: "unreachable" }
  | { kind: "refused"; detail: string };

function isEngineModelsView(x: unknown): x is EngineModelsView {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o["canDownload"] === "boolean" && Array.isArray(o["inUse"]) && typeof o["server"] === "string" && Array.isArray(o["models"]) && typeof o["states"] === "object" && o["states"] !== null && ["undefined", "number"].includes(typeof o["usedBytes"]);
}

async function toEngineModels(res: Response | null): Promise<EngineModelsResult> {
  const r = await readLibraryReply(res);
  if (r.kind !== "body") return r;
  return isEngineModelsView(r.body) ? { kind: "ok", view: r.body } : { kind: "unreachable" };
}

async function readLibraryReply(res: Response | null): Promise<{ kind: "body"; body: unknown } | { kind: "unauthorized" } | { kind: "unreachable" } | { kind: "refused"; detail: string }> {
  if (res === null) return { kind: "unreachable" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.status === 400 || res.status === 409) {
    const { detail } = await refusalBody(res);
    return { kind: "refused", detail: typeof detail === "string" ? detail : "refused" };
  }
  if (!res.ok) return { kind: "unreachable" };
  try {
    return { kind: "body", body: (await res.json()) as unknown };
  } catch {
    return { kind: "unreachable" };
  }
}

export async function loadEngineModels(deps: SettingsApiDeps): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models", undefined, timeoutOf(deps))));
}

export async function requestEngineDownload(deps: SettingsApiDeps, model: string): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models-download", { body: { model } }, timeoutOf(deps))));
}

export async function removeEngineModel(deps: SettingsApiDeps, model: string): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models-remove", { body: { model } }, timeoutOf(deps))));
}

export async function addCatalogModel(deps: SettingsApiDeps, repo: string, licence: string): Promise<EngineModelsResult> {
  return toEngineModels(reached(await clientOf(deps).send("settings.engine-models-add", { body: { repo, licence } }, { timeoutMs: 15_000 })));
}

export type CatalogResult = { kind: "ok"; results: CatalogEntry[] } | { kind: "unreachable" };

const isCatalogEntry = (x: unknown): x is CatalogEntry => {
  if (typeof x !== "object" || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o["repo"] === "string" && typeof o["publisher"] === "string" && typeof o["downloads"] === "number" && typeof o["licence"] === "string";
};

export async function searchCatalog(deps: SettingsApiDeps, q: string): Promise<CatalogResult> {
  const r = await readLibraryReply(reached(await clientOf(deps).send("settings.model-catalog", { query: { q } }, { timeoutMs: 15_000 })));
  if (r.kind !== "body" || typeof r.body !== "object" || r.body === null) return { kind: "unreachable" };
  const rows = (r.body as { results?: unknown }).results;
  return Array.isArray(rows) ? { kind: "ok", results: rows.filter(isCatalogEntry) } : { kind: "unreachable" };
}

export type TurnsResult = { kind: "ok"; view: TurnsView } | { kind: "unauthorized" } | { kind: "unreachable" };

const str = (v: unknown): v is string => typeof v === "string";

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
    ...(str(o["revision"]) ? { revision: o["revision"] } : {}),
    whoAnswers,
    voice: { enabled: voice["enabled"] === true, stt: voice["stt"], tts },
    recentTurns: o["recentTurns"].map(parseTurn).filter((t): t is TurnEntry => t !== null),
  };
}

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

export type UsageResult = { kind: "ok"; usage: UsageReply } | { kind: "off" } | { kind: "unreachable" };

export type UsageDaysResult = { kind: "ok"; usage: UsageDaysReply } | Exclude<UsageResult, { kind: "ok" }>;

export async function loadUsageDays(deps: SettingsApiDeps, from: number): Promise<UsageDaysResult> {
  const read = await usageReply(deps, { from: String(from), by: "day" });
  if (read.kind !== "ok") return read;
  const days = UsageDaysReply.safeParse(read.usage);
  return days.success ? { kind: "ok", usage: days.data } : { kind: "unreachable" };
}

export const loadUsage = (deps: SettingsApiDeps, from?: number): Promise<UsageResult> => usageReply(deps, from === undefined ? {} : { from: String(from) });

async function usageReply(deps: SettingsApiDeps, query: UsageQuery): Promise<UsageResult> {
  const res = reached(await clientOf(deps).send("settings.usage", { query }, { timeoutMs: 15_000, ...timeoutOf(deps) }));
  if (res?.status === 503) return { kind: "off" };
  if (!res?.ok) return { kind: "unreachable" };
  const read = parseReply("settings.usage", res.status, await refusalBody(res));
  return read.ok ? { kind: "ok", usage: read.data as UsageReply } : { kind: "unreachable" };
}

export function createSerial(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.catch(() => undefined);
    return run;
  };
}

export async function goOnThisMonth(api: SettingsApiDeps, { month, usd }: MonthMark): Promise<boolean> {
  const { kind } = await updateSettings(api, ({ settings }) =>
    (settings.limits === undefined ? null : { ...settings, limits: { ...settings.limits, goOn: withMark(settings.limits.goOn, { month, usd }) } }));
  return kind === "ok" || kind === "unchanged";
}
