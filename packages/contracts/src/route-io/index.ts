/**
 * What each HTTP route takes and answers, for the overlay's daemon client: per route id of the
 * route table (../http-routes.ts), the request kind, the reply schema per success status, extra
 * request headers and the client timeout. The schemas are exactly as strict as the overlay's
 * checks today (a later change tightens them to the daemon's real replies); the TS types in
 * `RouteTypes` carry the full shape where a schema is looser (`z.unknown()` or a shallow check).
 *
 * The daemon keeps its own declarations and request validation; this is the client side.
 */
import { z } from "zod";
import type { HttpSurfaceId, RouteIdOf } from "../http-routes.js";
import {
  AppCallReply,
  CATALOG_ADD_TIMEOUT_MS,
  CatalogReply,
  CHECK_TIMEOUT_MS,
  APP_CALL_TIMEOUT_MS,
  ConnectorListReply,
  ConnectorReply,
  CONNECTORS_TIMEOUT_MS,
  ImportPreviewReply,
  ImportReply,
  OAUTH_START_TIMEOUT_MS,
  OAuthStartReply,
  type AppCallRequest,
  type CatalogAddRequest,
  type CatalogEntryView,
  type ConnectorPatch,
  type ConnectorView,
  type ImportCandidate,
  type ImportRequest,
  type NewConnector,
  type OpenLinkRequest,
} from "./connectors.js";
import { ConversationReply, FactsReply, ForgetReply, MEMORY_TIMEOUT_MS, type ConversationQuery, type EditRequest, type ForgetRequest, type HatchView, type ThreadsReply } from "./memory.js";
import {
  Outbox,
  PROACTIVE_TIMEOUT_MS,
  ProactiveStatus,
  type CardEventRequest,
  type OutboxQuery,
  type RestoreRequest,
} from "./proactive.js";
import {
  RitualStartReply,
  RitualsViewSchema,
  type CommitmentUpdateRequest,
  type EmptyRequest,
  type RitualCreateRequest,
  type RitualsView,
  type RitualStartRequest,
  type RitualUpdateRequest,
} from "./rituals.js";
import {
  SETTINGS_TIMEOUT_MS,
  SettingsViewReply,
  VoiceModelsReply,
  EngineModelsReply,
  ModelCatalogReply,
  type EngineSettings,
  type KeyRequest,
  type LocalModelsQuery,
  type LocalModelsReply,
  type RemoteModelsReply,
  type SettingsView,
  type TurnsView,
  type VoiceModelRequest,
  type EngineModelsView,
  type ModelCatalogAddRequest,
  type ModelCatalogQuery,
  type ModelCatalogView,
  type VoiceModelsView,
} from "./settings.js";

export * from "./appearance.js";
export * from "./connectors.js";
export * from "./memory.js";
export * from "./proactive.js";
export * from "./rituals.js";
export * from "./settings.js";

/** Every HTTP route id (the WebSocket paths are not called through this client). */
export type HttpRouteId = RouteIdOf<HttpSurfaceId>;

/**
 * A success status the client accepts. `"2xx"`: the overlay accepts any 2xx today and checks
 * its body with the one schema; a number: only that status counts as success.
 */
export type ReplyStatus = 200 | 201 | 202 | 204 | "2xx";

export interface RouteIo {
  /** What the request carries: nothing, a JSON body, or a query string. */
  readonly request: "none" | "json" | "query";
  /** The schema of the body per success status; `null`: no JSON body is read (204, an HTML page). */
  readonly reply: Readonly<Partial<Record<ReplyStatus, z.ZodType | null>>>;
  /** The client's timeout for this route today; `null`: the client sets none. */
  readonly timeoutMs: number | null;
  /** Extra request headers the client may send (besides Authorization and Content-Type). */
  readonly headers?: readonly string[];
  /** `false`: no overlay code calls this route; its entry is minimal. */
  readonly client?: false;
}

/** The request body or query (`undefined` for none) and the reply body of each route. */
export interface RouteTypes {
  "connectors.oauth-callback": { request: { state: string; code?: string; iss?: string; error?: string }; reply: undefined };
  "connectors.list": { request: undefined; reply: z.infer<typeof ConnectorListReply> };
  "connectors.add": { request: NewConnector; reply: { connector: ConnectorView } };
  "connectors.import": { request: ImportRequest; reply: { candidates: ImportCandidate[] } | { imported: string[]; skipped: string[] } };
  "connectors.apps-call": { request: AppCallRequest; reply: { result: unknown } };
  "connectors.open-link": { request: OpenLinkRequest; reply: undefined };
  "connectors.catalog": { request: undefined; reply: { catalog: CatalogEntryView[] } };
  "connectors.catalog-add": { request: CatalogAddRequest; reply: { connector: ConnectorView } };
  "connectors.oauth-start": { request: undefined; reply: z.infer<typeof OAuthStartReply> };
  "connectors.check": { request: undefined; reply: { connector: ConnectorView } };
  "connectors.update": { request: ConnectorPatch; reply: { connector: ConnectorView } };
  "connectors.remove": { request: undefined; reply: undefined };

  "memory.threads": { request: undefined; reply: ThreadsReply };
  "memory.thread": { request: undefined; reply: HatchView };
  "memory.forget": { request: ForgetRequest; reply: ForgetReply | undefined };
  "memory.edit": { request: EditRequest; reply: undefined };
  "memory.conversation": { request: ConversationQuery; reply: ConversationReply };
  "memory.facts": { request: undefined; reply: FactsReply };

  "rituals.view": { request: undefined; reply: RitualsView };
  "rituals.create": { request: RitualCreateRequest; reply: unknown };
  "rituals.run-start": { request: RitualStartRequest; reply: z.infer<typeof RitualStartReply> };
  "rituals.run-skip": { request: EmptyRequest; reply: unknown };
  "rituals.delete": { request: EmptyRequest; reply: unknown };
  "rituals.update": { request: RitualUpdateRequest; reply: unknown };
  "commitments.delete": { request: EmptyRequest; reply: unknown };
  "commitments.update": { request: CommitmentUpdateRequest; reply: unknown };

  "settings.view": { request: undefined; reply: SettingsView };
  "settings.save": { request: EngineSettings; reply: SettingsView };
  "settings.key": { request: KeyRequest; reply: SettingsView };
  "settings.voice-models": { request: undefined; reply: VoiceModelsView };
  "settings.voice-models-download": { request: VoiceModelRequest; reply: VoiceModelsView };
  "settings.voice-models-remove": { request: VoiceModelRequest; reply: VoiceModelsView };
  "settings.local-models": { request: LocalModelsQuery; reply: LocalModelsReply };
  "settings.remote-models": { request: LocalModelsQuery; reply: RemoteModelsReply };
  "settings.engine-models": { request: undefined; reply: EngineModelsView };
  "settings.engine-models-download": { request: VoiceModelRequest; reply: EngineModelsView };
  "settings.engine-models-remove": { request: VoiceModelRequest; reply: EngineModelsView };
  "settings.engine-models-add": { request: ModelCatalogAddRequest; reply: EngineModelsView };
  "settings.model-catalog": { request: ModelCatalogQuery; reply: ModelCatalogView };
  "settings.turns": { request: undefined; reply: TurnsView };

  "proactive.list": { request: OutboxQuery; reply: Outbox };
  "proactive.status": { request: undefined; reply: ProactiveStatus };
  "proactive.item": { request: CardEventRequest; reply: unknown };
  "proactive.unmute": { request: EmptyRequest; reply: unknown };
  "proactive.restore": { request: RestoreRequest; reply: unknown };
  "proactive.offer": { request: unknown; reply: unknown };
}

export type RequestOf<Id extends HttpRouteId> = RouteTypes[Id]["request"];
export type ReplyOf<Id extends HttpRouteId> = RouteTypes[Id]["reply"];

/** A reply the overlay reads without a check today (a bare cast, or only `res.ok`). */
const unchecked = z.unknown();

type Kind = RouteIo["request"];
/** An entry whose request kind stays a literal type, so a client can type the input of each route. */
type Io<R extends Kind> = RouteIo & { readonly request: R };

const conn = <R extends Kind = "none">(reply: RouteIo["reply"], request: R = "none" as R, timeoutMs = CONNECTORS_TIMEOUT_MS): Io<NoInfer<R>> => ({ request, reply, timeoutMs });
const settings = <R extends Kind = "none">(reply: RouteIo["reply"], request: R = "none" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: SETTINGS_TIMEOUT_MS });
const memory = <R extends Kind = "none">(reply: RouteIo["reply"], request: R = "none" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: MEMORY_TIMEOUT_MS });
const rituals = <R extends Kind = "json">(reply: RouteIo["reply"], request: R = "json" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: null });
const proactive = <R extends Kind = "json">(reply: RouteIo["reply"], request: R = "json" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: PROACTIVE_TIMEOUT_MS });

/**
 * Per HTTP route: request kind, reply schema per success status, timeout, extra headers. Notes:
 * - `connectors.import`: the overlay checks a preview reply for `confirm: false` and an import
 *   reply for `confirm: true`; one schema per status cannot say which, so the entry is the union.
 * - `connectors.oauth-start`: the overlay also requires `authorization_url` to be an http(s) URL.
 * - `settings.save`: a 412 (stale `if-match`) carries the current view, checked like a 2xx view.
 * - `settings.local-models`, `settings.remote-models` and `settings.turns`: the overlay's own parsers (provider-setup.ts
 *   `fetchLocalModels`, settings/api.ts `parseTurnsView`) drop and default fields; they stay
 *   there and these entries check nothing.
 * - `memory.threads`: the memory liveness poll calls it too, with a 2500 ms timeout of its own.
 */
export const ROUTE_IO = Object.freeze({
  "connectors.oauth-callback": { request: "query", reply: { 200: null }, timeoutMs: null, client: false },
  "connectors.list": conn({ 200: ConnectorListReply }),
  "connectors.add": conn({ 201: ConnectorReply }, "json"),
  "connectors.import": conn({ 200: z.union([ImportPreviewReply, ImportReply]) }, "json"),
  "connectors.apps-call": conn({ 200: AppCallReply }, "json", APP_CALL_TIMEOUT_MS),
  "connectors.open-link": conn({ 204: null }, "json"),
  "connectors.catalog": conn({ 200: CatalogReply }),
  "connectors.catalog-add": conn({ 201: ConnectorReply }, "json", CATALOG_ADD_TIMEOUT_MS),
  "connectors.oauth-start": conn({ 200: OAuthStartReply }, "none", OAUTH_START_TIMEOUT_MS),
  "connectors.check": conn({ 200: ConnectorReply }, "none", CHECK_TIMEOUT_MS),
  "connectors.update": conn({ 200: ConnectorReply }, "json"),
  "connectors.remove": conn({ 204: null }),

  "memory.threads": memory({ "2xx": unchecked }),
  "memory.thread": memory({ "2xx": unchecked }),
  "memory.forget": memory({ 200: ForgetReply, 204: null }, "json"),
  "memory.edit": memory({ 204: null }, "json"),
  "memory.conversation": memory({ 200: ConversationReply }, "query"),
  "memory.facts": memory({ 200: FactsReply }),

  "rituals.view": rituals({ "2xx": RitualsViewSchema }, "none"),
  "rituals.create": { request: "json", reply: { 200: unchecked }, timeoutMs: null, client: false },
  "rituals.run-start": rituals({ "2xx": RitualStartReply }),
  "rituals.run-skip": rituals({ "2xx": unchecked }),
  "rituals.delete": rituals({ "2xx": unchecked }),
  "rituals.update": rituals({ "2xx": unchecked }),
  "commitments.delete": rituals({ "2xx": unchecked }),
  "commitments.update": rituals({ "2xx": unchecked }),

  "settings.view": settings({ "2xx": SettingsViewReply }),
  "settings.save": { ...settings({ "2xx": SettingsViewReply }, "json"), headers: ["if-match"] },
  "settings.key": settings({ "2xx": SettingsViewReply }, "json"),
  "settings.voice-models": settings({ "2xx": VoiceModelsReply }),
  "settings.voice-models-download": settings({ "2xx": VoiceModelsReply }, "json"),
  "settings.voice-models-remove": settings({ "2xx": VoiceModelsReply }, "json"),
  "settings.local-models": settings({ "2xx": unchecked }, "query"),
  "settings.remote-models": settings({ "2xx": unchecked }, "query"),
  "settings.engine-models": settings({ "2xx": EngineModelsReply }),
  "settings.engine-models-download": settings({ "2xx": EngineModelsReply }, "json"),
  "settings.engine-models-remove": settings({ "2xx": EngineModelsReply }, "json"),
  "settings.engine-models-add": settings({ "2xx": EngineModelsReply }, "json"),
  "settings.model-catalog": settings({ "2xx": ModelCatalogReply }, "query"),
  "settings.turns": settings({ "2xx": unchecked }),

  "proactive.list": proactive({ "2xx": Outbox }, "query"),
  "proactive.status": proactive({ "2xx": ProactiveStatus }, "none"),
  "proactive.item": proactive({ "2xx": unchecked }),
  "proactive.unmute": proactive({ "2xx": unchecked }),
  "proactive.restore": proactive({ "2xx": unchecked }),
  "proactive.offer": { request: "json", reply: { 202: unchecked }, timeoutMs: null, client: false },
} as const satisfies Record<HttpRouteId, RouteIo>);

/**
 * The reply schema for `status` on a route: the exact status first, then `"2xx"`. `undefined`:
 * the client does not count this status as success; `null`: success with no JSON body to check.
 */
export function replySchema(io: RouteIo, status: number): z.ZodType | null | undefined {
  const exact = io.reply[status as ReplyStatus];
  if (exact !== undefined) return exact;
  return status >= 200 && status < 300 ? io.reply["2xx"] : undefined;
}

export type ReplyCheck = { ok: true; data: unknown } | { ok: false; error: string };

/** Check a reply of route `id` the way the client does: a success status, then its schema (none for a body-less reply). */
export function checkReply(id: HttpRouteId, status: number, body: unknown): ReplyCheck {
  const schema = replySchema(ROUTE_IO[id], status);
  if (schema === undefined) return { ok: false, error: `${id}: status ${status} is not a success` };
  if (schema === null) return { ok: true, data: undefined };
  const parsed = schema.safeParse(body);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, error: `${id}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`).join("; ")}` };
}
