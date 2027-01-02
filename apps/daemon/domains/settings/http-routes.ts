import { createSurfaceRouter, readJsonBody, registerSecret, type HttpSurfaceBinding, type TimedEntry, type TokenVerifier } from "@agentic/kernel";
import { KeyRemoveRequest, KeyRequest, type SpeechState, type UsageQuery, type UsageReply, type VoiceFallbackView } from "@agentic/contracts";
import { CHAT_CONNECTIONS, type ModelRole, parseBaseUrl, roleTarget, serverSecretName } from "../models/index.js";
import { providerForSecretName, type ApiKeyName, type KeyRemoval, type SetResult } from "../secrets/index.js";
import { voicePlan, ENGINE_SERVER, LOCAL_SERVERS, providersFor, REPLY_LANGUAGES, VOICE_MODELS, PRESENCE_MODES, CHARACTERS, THEMES, PILL_POSITIONS } from "./catalog.js";
import { PERMISSION_LEVELS, type EngineSettings } from "./schema.js";
import { boundTo, isSameServer } from "./server-keys.js";
import { settingsToEnv, type LayerResult } from "./env-layer.js";
import type { SettingsStore } from "./store.js";
import { voiceModelsInUse, type VoiceModelLibrary } from "./voice-models.js";
import { listLocalModels, type FetchFn } from "./local-models.js";
import { listProviderModels, listRemoteModels } from "./remote-models.js";
import { engineModelsRoutes } from "./engine-models-routes.js";
import type { EngineModelLibrary } from "./engine-models.js";
import type { RuleBook } from "./rules.js";
import type { SettingChanges } from "./changes.js";
import { rulesRoutes } from "./rules-routes.js";
import { openPlaceRoute, type OpenFolder } from "./open-place.js";
import { voiceServicesRoutes, type VoiceServicesDeps } from "./voice-services-routes.js";

export type KeyState = "present" | "missing" | "denied" | "unavailable";

export interface SettingsHttpDeps extends VoiceServicesDeps {
  settings: SettingsStore;
  tokenStore: TokenVerifier;
  keyStatus: (name: ApiKeyName) => KeyState;
  signedIn?: () => boolean;
  bootLayer: LayerResult;
  appliedSettings: () => EngineSettings;
  env: Record<string, string | undefined>;
  setKey?: (name: ApiKeyName, value: string) => Promise<SetResult>;
  removeKey?: (name: ApiKeyName) => Promise<KeyRemoval>;
  keyInEnv?: (name: ApiKeyName) => boolean;
  onKeysChanged?: () => void;
  voiceModels?: VoiceModelLibrary;
  whoAnswers?: () => { agent: string; brain: string | null };
  recentTurns?: () => readonly TimedEntry[];
  speechModels?: () => SpeechState;
  voiceEnabled?: () => boolean;
  voiceHealth?: () => { fallbacks: VoiceFallbackView[]; loaded: string[] };
  retryVoice?: (model: string) => boolean;
  usage?: (from: number, by?: UsageQuery["by"]) => UsageReply | undefined;
  engineModels?: EngineModelLibrary;
  rules?: RuleBook;
  changes?: SettingChanges;
  remoteFetch?: FetchFn;
  localFetch?: FetchFn;
  logsDir?: string;
  openFolder?: OpenFolder;
}

const MAX_BODY_BYTES = 64 * 1024;
const ROLES: readonly ModelRole[] = ["brain", "fast", "memory"];

const SERVER_KEY = "compat:";
const KEY_PATH = "/settings/key";
const KEY_REMOVE_PATH = "/settings/key/remove";
const MODELS_PATH = "/settings/voice-models";
const DOWNLOAD_PATH = "/settings/voice-models/download";
const REMOVE_PATH = "/settings/voice-models/remove";
const STOP_PATH = "/settings/voice-models/stop";

const methodNotAllowed = (): Response => Response.json({ error: "method_not_allowed" }, { status: 405 });
const notFound = (): Response => Response.json({ error: "not_found" }, { status: 404 });

export function settingsRoutes(deps: SettingsHttpDeps): HttpSurfaceBinding<"settings"> {
  return {
    routes: {
      "settings.view": () => viewResponse(deps),
      "settings.save": (req) => saveRoute(req, deps),
      "settings.key": (req) => keyRoute(req, deps),
      "settings.key-remove": (req) => keyRemoveRoute(req, deps),
      "settings.voice-models": () => (deps.voiceModels ? Response.json(voiceModelsView(deps.voiceModels, deps)) : notFound()),
      "settings.voice-models-download": (req) => downloadRoute(req, deps),
      "settings.voice-models-stop": (req) => stopRoute(req, deps),
      "settings.voice-models-remove": (req) => removeRoute(req, deps),
      ...voiceServicesRoutes(deps),
      "settings.local-models": async (_req, { url }) => Response.json(await listLocalModels(deps.settings.get(), url.searchParams.get("endpoint") ?? "", deps.localFetch)),
      "settings.remote-models": async (_req, { url }) => {
        const provider = url.searchParams.get("provider");
        return Response.json(await (provider !== null ? listProviderModels(provider, deps.remoteFetch) : listRemoteModels(url.searchParams.get("endpoint") ?? "", deps.remoteFetch)));
      },
      "settings.usage": (_req, { url }) => usageRoute(deps, url.searchParams.get("from"), url.searchParams.get("by")),
      "settings.turns": () => turnsRoute(deps),
      ...rulesRoutes({ ...(deps.rules ? { rules: deps.rules } : {}), ...(deps.changes ? { changes: deps.changes } : {}), readJson }),
      "settings.open": openPlaceRoute({ logsDir: deps.logsDir, openFolder: deps.openFolder, readJson }),
      ...engineModelsRoutes({ ...(deps.engineModels ? { engineModels: deps.engineModels } : {}), settings: deps.settings, readJson: (r) => readJson(r) }),
    },
    fallback: (_req, { url }) => {
      const p = url.pathname;
      if ((p === KEY_PATH && !deps.setKey) || (p === KEY_REMOVE_PATH && !deps.removeKey)) return notFound();
      if ((p === MODELS_PATH || p === DOWNLOAD_PATH || p === REMOVE_PATH || p === STOP_PATH) && !deps.voiceModels) return notFound();
      return methodNotAllowed();
    },
  };
}

export async function handleSettingsHttp(req: Request, port: number, deps: SettingsHttpDeps): Promise<Response> {
  return createSurfaceRouter("settings", settingsRoutes(deps), deps.tokenStore).handle(req, { hostPort: port });
}

export async function readJson(req: Request, maxBytes = MAX_BODY_BYTES): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const read = await readJsonBody(req, { maxBytes });
  if (read.ok) return read;
  return { ok: false, res: Response.json({ error: read.error }, { status: read.error === "too_large" ? 413 : 400 }) };
}

let keyWrites: Promise<void> = Promise.resolve();

function otherAddress(settings: EngineSettings, provider: string, address: string | undefined, again: string): Response | undefined {
  if (!provider.startsWith(SERVER_KEY)) return undefined;
  if (address === undefined) return Response.json({ error: "bad_body", detail: "a server's key needs the server's address" }, { status: 400 });
  const now = settings.endpoints[provider.slice(SERVER_KEY.length)]?.baseUrl ?? "";
  return isSameServer(address, now) ? undefined : Response.json({ error: "address_changed", detail: `The address of this server has changed. Check it, then ${again}.` }, { status: 409 });
}

async function keyRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  if (!deps.setKey) return notFound();
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const asked = KeyRequest.safeParse(read.body);
  if (!asked.success) return Response.json({ error: "bad_body" }, { status: 400 });
  const { provider, value, address } = asked.data;
  const settings = deps.settings.get();
  const name = deps.voiceServices?.keyName(provider) ?? keysFor(settings).find((k) => k.provider === provider)?.name;
  if (name === undefined) return Response.json({ error: "unknown_provider", detail: "unknown provider" }, { status: 400 });
  const moved = otherAddress(settings, provider, address, "paste the key again");
  if (moved !== undefined) return moved;
  const run = keyWrites.then(() => deps.setKey?.(name, value) ?? Promise.resolve({ ok: false, detail: "off" } as SetResult));
  keyWrites = run.then(() => undefined, () => undefined);
  const r = await run;
  if (!r.ok) {
    console.error(`[settings] storing ${name} failed: ${r.detail}`);
    return Response.json({ error: "not_stored", detail: "the Keychain did not accept the key" }, { status: 422 });
  }
  registerSecret(value);
  console.log(`[settings] stored ${name} in the Keychain`);
  try {
    deps.onKeysChanged?.();
  } catch (err: unknown) {
    console.error("[settings] applying the new key failed:", err instanceof Error ? err.message : String(err));
  }
  return Response.json(view(deps));
}

async function keyRemoveRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const { removeKey } = deps;
  if (!removeKey) return notFound();
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const asked = KeyRemoveRequest.safeParse(read.body);
  if (!asked.success) return Response.json({ error: "bad_body" }, { status: 400 });
  const { provider, address } = asked.data;
  const settings = deps.settings.get();
  const name = keysFor(settings).find((k) => k.provider === provider)?.name;
  if (name === undefined) return Response.json({ error: "unknown_provider", detail: "unknown provider" }, { status: 400 });
  const moved = otherAddress(settings, provider, address, "try again");
  if (moved !== undefined) return moved;
  const run = keyWrites.then(() => removeKey(name));
  keyWrites = run.then(() => undefined, () => undefined);
  const removal = await run;
  console.log(`[settings] deleting ${name} from the Keychain: ${removal}`);
  try {
    deps.onKeysChanged?.();
  } catch (err: unknown) {
    console.error("[settings] letting go of a deleted key failed:", err instanceof Error ? err.message : String(err));
    return Response.json({ error: "still_in_use", detail: "Engine could not let go of this key. Restart Engine." }, { status: 500 });
  }
  if (removal === "gone") return Response.json(view(deps));
  const detail = removal === "still_there" ? `The key is still in your Keychain. Try again, or delete ${name} in Keychain Access.` : "Engine couldn't check whether the key is gone.";
  return Response.json({ error: removal === "still_there" ? "not_removed" : "not_checked", detail }, { status: 422 });
}

async function removeRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const lib = deps.voiceModels;
  if (!lib) return notFound();
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const b = read.body;
  const model = typeof b === "object" && b !== null ? (b as Record<string, unknown>)["model"] : undefined;
  if (typeof model !== "string") return Response.json({ error: "unknown_model", detail: "unknown voice model" }, { status: 400 });
  const r = lib.remove(model);
  if (!r.ok) {
    const status = r.error === "unknown_model" ? 400 : 409;
    return Response.json({ error: r.error, detail: REMOVE_REFUSED[r.error] }, { status });
  }
  return Response.json(voiceModelsView(lib, deps));
}

async function stopRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const lib = deps.voiceModels;
  if (!lib) return notFound();
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const b = read.body;
  const model = typeof b === "object" && b !== null ? (b as Record<string, unknown>)["model"] : undefined;
  if (typeof model !== "string" || !lib.stop(model)) return Response.json({ error: "unknown_model", detail: "unknown voice model" }, { status: 400 });
  return Response.json(voiceModelsView(lib, deps));
}

async function downloadRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const lib = deps.voiceModels;
  if (!lib) return notFound();
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const b = read.body;
  const model = typeof b === "object" && b !== null ? (b as Record<string, unknown>)["model"] : undefined;
  if (typeof model === "string" && !lib.knows(model) && deps.retryVoice?.(model) === true) return Response.json(voiceModelsView(lib, deps), { status: 202 });
  if (typeof model !== "string" || !lib.knows(model)) {
    return Response.json({ error: "unknown_model", detail: "unknown voice model" }, { status: 400 });
  }
  if (!lib.isOffered(model)) return Response.json({ error: "not_offered", detail: "Engine no longer offers this voice. Pick another one." }, { status: 409 });
  const asked = lib.request(model);
  if (deps.retryVoice?.(model) !== true && !asked) {
    return Response.json({ error: "downloads_off", detail: "downloads are not available on this platform" }, { status: 409 });
  }
  return Response.json(voiceModelsView(lib, deps), { status: 202 });
}

const REMOVE_REFUSED = {
  unknown_model: "unknown voice model",
  busy: "this model is downloading",
  not_removable: "this one is built in or needed by every conversation",
} as const;

function turnsRoute(deps: SettingsHttpDeps): Response {
  const v = deps.appliedSettings().voice;
  const plan = voicePlan(v);
  const speaking = deps.voiceServices?.speaking();
  return Response.json({
    revision: deps.settings.revision(),
    whoAnswers: deps.whoAnswers?.() ?? null,
    voice: { enabled: deps.voiceEnabled?.() ?? v.enabled, stt: deps.voiceServices?.hearing()?.label ?? plan.stt, tts: Object.fromEntries(Object.entries(plan.tts).map(([l, model]) => [l, speaking?.speaks(l) ? speaking.label : model])) },
    recentTurns: deps.recentTurns?.() ?? [],
  });
}

function usageRoute(deps: SettingsHttpDeps, from: string | null, by: string | null): Response {
  if (from !== null && !/^\d{1,15}$/.test(from)) return Response.json({ error: "bad_from" }, { status: 400 });
  if (by !== null && by !== "day") return Response.json({ error: "bad_by" }, { status: 400 });
  const usage = by === null ? deps.usage?.(Number(from ?? 0)) : deps.usage?.(Number(from ?? 0), by);
  return usage === undefined ? Response.json({ error: "unavailable" }, { status: 503 }) : Response.json(usage);
}

function voiceModelsView(lib: VoiceModelLibrary, deps: Pick<SettingsHttpDeps, "settings" | "speechModels" | "voiceHealth">) {
  const health = deps.voiceHealth?.() ?? { fallbacks: [], loaded: [] };
  return {
    canDownload: lib.canDownload,
    inUse: voiceModelsInUse(deps.settings.get()),
    models: VOICE_MODELS,
    helpers: lib.helpers(),
    states: lib.states(),
    usedBytes: lib.usedBytes(),
    fallbacks: health.fallbacks,
    loadedVoices: health.loaded,
    ...(deps.speechModels ? { speech: deps.speechModels() } : {}),
  };
}

export type VoiceModelsView = ReturnType<typeof voiceModelsView>;

const LOGGED_SECTIONS = new Set(["voice", "hotkeys", "presence", "models"]);

export function changedSettingKeys(prev: EngineSettings, next: EngineSettings): string[] {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const isSection = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const a = prev as unknown as Record<string, unknown>;
  const b = next as unknown as Record<string, unknown>;
  const out: string[] = [];
  for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const x = a[key];
    const y = b[key];
    if (same(x, y)) continue;
    if (LOGGED_SECTIONS.has(key) && isSection(x) && isSection(y)) {
      for (const sub of [...new Set([...Object.keys(x), ...Object.keys(y)])].sort()) {
        if (!same(x[sub], y[sub])) out.push(`${key}.${sub}`);
      }
    } else out.push(key);
  }
  return out;
}

async function saveRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const ifRevision = parseIfMatch(req.headers.get("if-match"));
  const prev = deps.settings.get();
  const body = keepDaemonOwned(read.body, prev);
  const r = deps.settings.save(body, ifRevision === undefined ? {} : { ifRevision });
  if (!r.ok && r.conflict) {
    console.log("[settings] save refused: the writer's copy was stale (412)");
    return viewResponse(deps, 412, { error: "conflict" });
  }
  if (!r.ok) {
    console.log(`[settings] save refused: invalid (${r.issues.length} issue(s))`);
    return Response.json({ error: "invalid", issues: r.issues }, { status: 400 });
  }
  const changed = changedSettingKeys(prev, r.settings);
  console.log(`[settings] saved: ${changed.length > 0 ? changed.join(", ") : "no change"}`);
  return viewResponse(deps);
}

function keepDaemonOwned(body: unknown, current: EngineSettings): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return body;
  const own = { silenced: current.proactivity.silenced, mutedUntil: current.proactivity.mutedUntil };
  const p = (body as Record<string, unknown>)["proactivity"];
  if (p !== undefined && (p === null || typeof p !== "object" || Array.isArray(p))) return body;
  const limits = (body as Record<string, unknown>)["limits"];
  const tasks = (body as Record<string, unknown>)["tasks"];
  const told = limits === null || typeof limits !== "object" ? {} : { limits: { ...limits, told: current.limits?.told } };
  return { ...body, ...told, planConsent: current.planConsent, tasks: tasks === null || typeof tasks !== "object" ? current.tasks : { ...current.tasks, thinking: (tasks as Record<string, unknown>)["thinking"] }, proactivity: { ...(p ?? {}), ...own } };
}

function keysFor(s: EngineSettings): { name: ApiKeyName; label: string; provider: string; setCommand: string }[] {
  const cmd = "bun run --cwd apps/daemon keychain-set";
  const row = (name: ApiKeyName, label: string) => {
    const provider = providerForSecretName(name);
    return { name, label, provider, setCommand: `${cmd} ${provider}` };
  };
  const keys = CHAT_CONNECTIONS.flatMap(({ access }) => (access.kind === "key" ? [row(access.secret, access.label)] : []));
  for (const [name, ep] of Object.entries(s.endpoints)) {
    const u = parseBaseUrl(ep.baseUrl);
    if (!u.ok || u.value.loopback) continue;
    keys.push({ ...row(serverSecretName(name, ep.baseUrl, boundTo(s, name)), name), provider: `${SERVER_KEY}${name}` });
  }
  return keys;
}

export function parseIfMatch(header: string | null): string[] | undefined {
  if (header === null) return undefined;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, "").replace(/^"(.*)"$/, "$1"))
    .filter((t) => t !== "");
}

function viewResponse(deps: SettingsHttpDeps, status = 200, extra: Record<string, unknown> = {}): Response {
  const v = view(deps);
  return Response.json({ ...extra, ...v }, { status, headers: { etag: `"${v.revision}"`, "cache-control": "no-store" } });
}

function view(deps: SettingsHttpDeps) {
  const settings = deps.settings.get();
  const effective = (x: EngineSettings): string =>
    JSON.stringify(Object.entries(settingsToEnv(x)).filter(([k]) => !deps.bootLayer.overriddenByEnv.includes(k)));
  const notApplied = effective(settings) !== effective(deps.appliedSettings());
  const shown = { ...settings };
  delete shown.serverKeys;
  return {
    settings: shown,
    revision: deps.settings.revision(),
    status: {
      loadError: deps.settings.loadError,
      restartRequired: notApplied,
      overriddenByEnv: deps.bootLayer.overriddenByEnv,
      runningAgent: deps.env["LLM_PROVIDER"] || "mock",
      running: Object.fromEntries(
        ROLES.map((role) => {
          const t = roleTarget(role, deps.env);
          const ref = `${t.ref.provider}:${t.ref.model}${t.ref.endpoint ? `@${t.ref.endpoint}` : ""}`;
          return [role, t.configError ? { ref: null, error: t.configError } : { ref, error: null }];
        }),
      ),
      keys: keysFor(settings).map((k) => {
        const state = deps.keyStatus(k.name);
        return { ...k, state, ...(state === "present" && deps.keyInEnv?.(k.name) === true ? { inEnv: true as const } : {}) };
      }),
      whoAnswers: deps.whoAnswers?.() ?? null,
      recentTurns: deps.recentTurns?.() ?? [],
    },
    keyEntry: deps.setKey !== undefined,
    catalog: {
      providers: providersFor(deps.signedIn?.() === true),
      localServers: deps.engineModels?.canDownload === true ? [ENGINE_SERVER, ...LOCAL_SERVERS] : LOCAL_SERVERS,
      voiceModels: VOICE_MODELS,
      replyLanguages: REPLY_LANGUAGES,
      permissionLevels: PERMISSION_LEVELS,
      presenceModes: PRESENCE_MODES,
      characters: CHARACTERS,
      themes: THEMES,
      pillPositions: PILL_POSITIONS,
    },
  };
}

export type SettingsView = ReturnType<typeof view>;
