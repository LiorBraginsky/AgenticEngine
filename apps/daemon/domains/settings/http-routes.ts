/**
 * Settings HTTP surface: GET /settings and PUT /settings, POST /settings/key, and the voice
 * model library (GET /settings/voice-models, POST /settings/voice-models/download).
 *
 * The kernel router checks access before any handler here runs (route table in
 * @agentic/contracts): Host is the loopback address and bound port, an Origin, when present, is
 * on the overlay allowlist, and the bearer per-install token is required on every route (settings
 * reveal which providers and endpoints the user has; that is private). The CORS preflight
 * carries no credentials and is answered for allowlisted origins only.
 *
 * Secret VALUES never pass through here: the response reports only whether each key
 * is present in the Keychain.
 */
import { createSurfaceRouter, registerSecret, type HttpSurfaceBinding, type TimedEntry, type TokenVerifier } from "@agentic/kernel";
import { type ModelRole, parseBaseUrl, roleTarget } from "../models/index.js";
import { compatSecretName, secretNameForProvider, type ApiKeyName, type SetResult } from "../secrets/index.js";
import { resolveTts, ENGINE_SERVER, LOCAL_SERVERS, PROVIDERS, REPLY_LANGUAGES, VOICE_HELPERS, VOICE_MODELS, PRESENCE_MODES, CHARACTERS, THEMES, PILL_POSITIONS, PILL_STYLES } from "./catalog.js";
import { PERMISSION_LEVELS, type EngineSettings } from "./schema.js";
import { settingsToEnv, type LayerResult } from "./env-layer.js";
import type { SettingsStore } from "./store.js";
import { voiceModelsInUse, type VoiceModelLibrary } from "./voice-models.js";
import { listLocalModels, type FetchFn } from "./local-models.js";
import { listRemoteModels } from "./remote-models.js";
import { engineModelsRoutes } from "./engine-models-routes.js";
import type { EngineModelLibrary } from "./engine-models.js";

export type KeyState = "present" | "missing" | "denied" | "unavailable";

export interface SettingsHttpDeps {
  settings: SettingsStore;
  tokenStore: TokenVerifier;
  /** Keychain status of one key; never its value. */
  keyStatus: (name: ApiKeyName) => KeyState;
  /** What the boot-time settings layer did (env wins over settings). */
  bootLayer: LayerResult;
  /** The settings the running engine uses now (saved settings apply live). */
  appliedSettings: () => EngineSettings;
  /** The env the model layer reads (for "running now"). */
  env: Record<string, string | undefined>;
  /**
   * Write one provider key to the Keychain (SecretStore.set: value via stdin, read back).
   * Absent: key entry is off and POST /settings/key answers 404.
   */
  setKey?: (name: ApiKeyName, value: string) => Promise<SetResult>;
  /** Called after a key was stored, so a model that was missing it can use it at once. */
  onKeyStored?: () => void;
  /** Voice model library (installed state, downloads). Absent: the routes answer 404. */
  voiceModels?: VoiceModelLibrary;
  /** The agent and brain model answering now ("mock": the offline test agent, brain null). */
  whoAnswers?: () => { agent: string; brain: string | null };
  /** The last turns: which model heard, answered and spoke each (no content). */
  recentTurns?: () => readonly TimedEntry[];
  /** Voice as running (the environment can turn it on over the saved setting). */
  voiceEnabled?: () => boolean;
  /** The models Engine runs itself; absent: those routes answer 404. */
  engineModels?: EngineModelLibrary;
  /** fetch for GET /settings/remote-models (the catalogue's https servers only); tests inject one. */
  remoteFetch?: FetchFn;
  /** fetch for GET /settings/local-models (loopback endpoints only); tests inject one. */
  localFetch?: FetchFn;
}

const MAX_BODY_BYTES = 64 * 1024;
const ROLES: readonly ModelRole[] = ["brain", "fast", "memory"];

const KEY_PATH = "/settings/key";
const MODELS_PATH = "/settings/voice-models";
const DOWNLOAD_PATH = "/settings/voice-models/download";
const REMOVE_PATH = "/settings/voice-models/remove";

const methodNotAllowed = (): Response => Response.json({ error: "method_not_allowed" }, { status: 405 });
const notFound = (): Response => Response.json({ error: "not_found" }, { status: 404 });

/** The settings routes, bound to the route table's ids. */
export function settingsRoutes(deps: SettingsHttpDeps): HttpSurfaceBinding<"settings"> {
  return {
    routes: {
      "settings.view": () => viewResponse(deps),
      "settings.save": (req) => saveRoute(req, deps),
      "settings.key": (req) => keyRoute(req, deps),
      "settings.voice-models": () => (deps.voiceModels ? Response.json(voiceModelsView(deps.voiceModels, deps.settings.get())) : notFound()),
      "settings.voice-models-download": (req) => downloadRoute(req, deps),
      "settings.voice-models-remove": (req) => removeRoute(req, deps),
      "settings.local-models": async (_req, { url }) => Response.json(await listLocalModels(deps.settings.get(), url.searchParams.get("endpoint") ?? "", deps.localFetch)),
      "settings.remote-models": async (_req, { url }) => Response.json(await listRemoteModels(url.searchParams.get("endpoint") ?? "", deps.remoteFetch)),
      "settings.turns": () => turnsRoute(deps),
      ...engineModelsRoutes({ ...(deps.engineModels ? { engineModels: deps.engineModels } : {}), settings: deps.settings, readJson: (r) => readJson(r) }),
    },
    // Another method on a settings path. Quirk: a switched-off key setter or voice library
    // answers 404 before the method is looked at.
    fallback: (_req, { url }) => {
      const p = url.pathname;
      if (p === KEY_PATH && !deps.setKey) return notFound();
      if ((p === MODELS_PATH || p === DOWNLOAD_PATH || p === REMOVE_PATH) && !deps.voiceModels) return notFound();
      return methodNotAllowed();
    },
  };
}

export async function handleSettingsHttp(req: Request, port: number, deps: SettingsHttpDeps): Promise<Response> {
  return createSurfaceRouter("settings", settingsRoutes(deps), deps.tokenStore).handle(req, { hostPort: port });
}

/** Read a JSON body of at most MAX_BODY_BYTES; null when it is too large or not JSON. */
export async function readJson(req: Request, maxBytes = MAX_BODY_BYTES): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const tooLarge = { ok: false as const, res: Response.json({ error: "too_large" }, { status: 413 }) };
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return tooLarge;
  // Count bytes as they arrive, so a chunked body without Content-Length is cut off too.
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (req.body) {
    const reader = req.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return tooLarge;
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, res: Response.json({ error: "bad_json" }, { status: 400 }) };
  }
}

/**
 * POST /settings/key {provider, value}: store one API key in the Keychain.
 * The value is never logged, echoed or put in an error; the reply is the settings view,
 * whose key list shows only the new state.
 */
let keyWrites: Promise<void> = Promise.resolve();

async function keyRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  if (!deps.setKey) return notFound();
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const b = read.body;
  if (typeof b !== "object" || b === null) return Response.json({ error: "bad_body" }, { status: 400 });
  const { provider, value } = b as Record<string, unknown>;
  if (typeof provider !== "string" || typeof value !== "string") {
    return Response.json({ error: "bad_body" }, { status: 400 });
  }
  // Only the keys the screen lists: the first-party vendors and the endpoints in settings.
  const listed = keysFor(deps.settings.get()).some((k) => k.provider === provider);
  const name = secretNameForProvider(provider);
  if (!listed || !name.ok) return Response.json({ error: "unknown_provider", detail: "unknown provider" }, { status: 400 });
  // One Keychain write at a time: the read-back must see this write, not a concurrent one.
  const run = keyWrites.then(() => deps.setKey?.(name.name, value) ?? Promise.resolve({ ok: false, detail: "off" } as SetResult));
  keyWrites = run.then(() => undefined, () => undefined);
  const r = await run;
  if (!r.ok) {
    // r.detail never contains the value (SecretStore contract); log the name only.
    console.error(`[settings] storing ${name.name} failed: ${r.detail}`);
    return Response.json({ error: "not_stored", detail: "the Keychain did not accept the key" }, { status: 422 });
  }
  registerSecret(value);
  console.log(`[settings] stored ${name.name} in the Keychain`);
  try {
    deps.onKeyStored?.();
  } catch (err: unknown) {
    console.error("[settings] applying the new key failed:", err instanceof Error ? err.message : String(err));
  }
  return Response.json(view(deps));
}

/** POST /settings/voice-models/remove {model}: delete one downloaded model; answers the states. */
async function removeRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const lib = deps.voiceModels;
  if (!lib) return notFound();
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const b = read.body;
  const model = typeof b === "object" && b !== null ? (b as Record<string, unknown>)["model"] : undefined;
  if (typeof model !== "string") return Response.json({ error: "unknown_model", detail: "unknown voice model" }, { status: 400 });
  const r = lib.remove(model, voiceModelsInUse(deps.settings.get()));
  if (!r.ok) {
    const status = r.error === "unknown_model" ? 400 : 409;
    return Response.json({ error: r.error, detail: REMOVE_REFUSED[r.error] }, { status });
  }
  return Response.json(voiceModelsView(lib, deps.settings.get()));
}

/** POST /settings/voice-models/download {model}: queue one download; answers 202 with the states. */
async function downloadRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const lib = deps.voiceModels;
  if (!lib) return notFound();
  if (!lib.canDownload) return Response.json({ error: "downloads_off", detail: "downloads are not available on this platform" }, { status: 409 });
  const read = await readJson(req);
  if (!read.ok) return read.res;
  const b = read.body;
  const model = typeof b === "object" && b !== null ? (b as Record<string, unknown>)["model"] : undefined;
  if (typeof model !== "string" || !lib.knows(model)) {
    return Response.json({ error: "unknown_model", detail: "unknown voice model" }, { status: 400 });
  }
  lib.request(model);
  return Response.json(voiceModelsView(lib, deps.settings.get()), { status: 202 });
}

// GET /settings/local-models?endpoint=<name>: the models a loopback endpoint from settings serves
// (settingsRoutes). Only endpoint NAMES from settings are accepted, never a URL.

const REMOVE_REFUSED = {
  unknown_model: "unknown voice model",
  in_use: "this model is in use: pick another one in Voice first",
  busy: "this model is downloading",
  not_removable: "this one is built in or needed by every conversation",
} as const;

/**
 * GET /settings/turns: who answers now and the last turns (which model heard, answered and spoke
 * each). Cheap (no Keychain reads), so the Model screen can poll it while it is open.
 */
function turnsRoute(deps: SettingsHttpDeps): Response {
  const v = deps.appliedSettings().voice;
  return Response.json({
    whoAnswers: deps.whoAnswers?.() ?? null,
    voice: { enabled: deps.voiceEnabled?.() ?? v.enabled, stt: v.stt, tts: resolveTts(v.tts) },
    recentTurns: deps.recentTurns?.() ?? [],
  });
}

function voiceModelsView(lib: VoiceModelLibrary, s: EngineSettings) {
  return {
    canDownload: lib.canDownload,
    /** Ids the current settings use: the screen marks them "in use". */
    inUse: voiceModelsInUse(s),
    models: VOICE_MODELS,
    helpers: VOICE_HELPERS,
    states: lib.states(),
  };
}

export type VoiceModelsView = ReturnType<typeof voiceModelsView>;

/** Sections whose own keys are fixed names of the schema (not names the user chose, like an endpoint's). */
const LOGGED_SECTIONS = new Set(["voice", "hotkeys", "presence", "models"]);

/**
 * The names of the settings that differ ("usage", "voice.enabled", "hotkeys.voice"; other
 * sections by their own name only). Names only: values (endpoints, model ids, hotkeys) and
 * user-chosen names stay out of the log.
 */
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

/** PUT /settings: save the whole settings object. */
async function saveRoute(req: Request, deps: SettingsHttpDeps): Promise<Response> {
  const read = await readJson(req);
  if (!read.ok) return read.res;
  // Optional: a writer that sends the revision it read is refused when its copy is stale
  // (the check lives inside save(), in one step with the write). Without the header the
  // write is accepted as before.
  const ifRevision = parseIfMatch(req.headers.get("if-match"));
  const prev = deps.settings.get();
  const body = keepDaemonOwned(read.body, prev);
  const r = deps.settings.save(body, ifRevision === undefined ? {} : { ifRevision });
  // One line per save or refusal, key names only (never values): which writer changed what,
  // and whether two of them collided, is read from the log.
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

/**
 * Fields only the daemon writes (speak first: "Mute today", "Never for this", the ignored-cue
 * downgrade; changed through /proactive routes). A PUT of the whole settings object (the
 * overlay's presence, usage and pill writers read, change one thing, write it all back) keeps
 * the stored values, so a write that raced a daemon write cannot undo a mute.
 */
function keepDaemonOwned(body: unknown, current: EngineSettings): unknown {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return body;
  const own = { silenced: current.proactivity.silenced, mutedUntil: current.proactivity.mutedUntil };
  const p = (body as Record<string, unknown>)["proactivity"];
  if (p !== undefined && (p === null || typeof p !== "object" || Array.isArray(p))) return body; // invalid: the schema says so
  return { ...body, proactivity: { ...(p ?? {}), ...own } };
}

/** Keys worth showing: the first-party vendors plus every non-loopback endpoint. */
function keysFor(s: EngineSettings): { name: ApiKeyName; label: string; provider: string; setCommand: string }[] {
  const cmd = "bun run --cwd apps/daemon keychain-set";
  const row = (name: ApiKeyName, label: string, provider: string) => ({ name, label, provider, setCommand: `${cmd} ${provider}` });
  const keys = [
    row("ANTHROPIC_API_KEY", "Anthropic", "anthropic"),
    row("OPENAI_API_KEY", "OpenAI", "openai"),
    row("GOOGLE_API_KEY", "Google", "google"),
  ];
  for (const [name, ep] of Object.entries(s.endpoints)) {
    const u = parseBaseUrl(ep.baseUrl);
    if (u.ok && u.value.loopback) continue; // same rule as the model layer: loopback needs no key
    keys.push(row(compatSecretName(name), name, `compat:${name}`));
  }
  return keys;
}

/**
 * `If-Match: "a", W/"b"` → ["a", "b"]; quotes and the weak prefix are optional. Undefined only
 * when the header is absent. A header with no usable tag gives [], which matches nothing: a
 * writer that asked for the check is refused, never silently written unconditionally.
 */
export function parseIfMatch(header: string | null): string[] | undefined {
  if (header === null) return undefined;
  return header
    .split(",")
    .map((t) => t.trim().replace(/^W\//, "").replace(/^"(.*)"$/, "$1"))
    .filter((t) => t !== "");
}

/** The settings view as a reply; its revision is also the ETag. */
function viewResponse(deps: SettingsHttpDeps, status = 200, extra: Record<string, unknown> = {}): Response {
  const v = view(deps);
  // no-store: a webview must never answer a GET from its cache, or a writer would start from an old copy.
  return Response.json({ ...extra, ...v }, { status, headers: { etag: `"${v.revision}"`, "cache-control": "no-store" } });
}

function view(deps: SettingsHttpDeps) {
  const settings = deps.settings.get();
  // Names the environment overrides do not change what runs, so they never need a restart.
  const effective = (x: EngineSettings): string =>
    JSON.stringify(Object.entries(settingsToEnv(x)).filter(([k]) => !deps.bootLayer.overriddenByEnv.includes(k)));
  const notApplied = effective(settings) !== effective(deps.appliedSettings());
  return {
    settings,
    /** Names this settings content; send it back as If-Match on PUT /settings to refuse a stale write. */
    revision: deps.settings.revision(),
    status: {
      loadError: deps.settings.loadError,
      /** Saved settings the running engine does not use yet (they normally apply at once). */
      restartRequired: notApplied,
      overriddenByEnv: deps.bootLayer.overriddenByEnv,
      /** The agent the running daemon answers with (LLM_PROVIDER; unset means mock). */
      runningAgent: deps.env["LLM_PROVIDER"] || "mock",
      running: Object.fromEntries(
        ROLES.map((role) => {
          const t = roleTarget(role, deps.env);
          const ref = `${t.ref.provider}:${t.ref.model}${t.ref.endpoint ? `@${t.ref.endpoint}` : ""}`;
          return [role, t.configError ? { ref: null, error: t.configError } : { ref, error: null }];
        }),
      ),
      keys: keysFor(settings).map((k) => ({ ...k, state: deps.keyStatus(k.name) })),
      /** Who answers right now (the brain as built) and the last turns' trace. */
      whoAnswers: deps.whoAnswers?.() ?? null,
      recentTurns: deps.recentTurns?.() ?? [],
    },
    /** Keys can be entered on the screen (POST /settings/key). */
    keyEntry: deps.setKey !== undefined,
    catalog: {
      providers: PROVIDERS,
      // Engine's own server first, when this build bundles it.
      localServers: deps.engineModels?.canDownload === true ? [ENGINE_SERVER, ...LOCAL_SERVERS] : LOCAL_SERVERS,
      voiceModels: VOICE_MODELS,
      replyLanguages: REPLY_LANGUAGES,
      permissionLevels: PERMISSION_LEVELS,
      presenceModes: PRESENCE_MODES,
      characters: CHARACTERS,
      themes: THEMES,
      pillPositions: PILL_POSITIONS,
      pillStyles: PILL_STYLES,
    },
  };
}

export type SettingsView = ReturnType<typeof view>;
