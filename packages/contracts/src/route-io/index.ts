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
import { ConversationReply, FactsReply, MEMORY_TIMEOUT_MS, type ConversationQuery, type EditRequest, type ForgetRequest, type HatchView, NowReply, type NowRemoveRequest, type ThreadsReply } from "./memory.js";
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
  type KeyRemoveRequest,
  type KeyRequest,
  type OpenPlaceRequest,
  type LocalModelsQuery,
  type RemoteModelsQuery,
  type LocalModelsReply,
  VoiceSampleReply,
  VoiceServicesReply,
  VoiceServiceVoicesReply,
  type VoiceSampleQuery,
  type VoiceServiceVoicesQuery,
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
import {
  AllowedFoldersReply,
  type FolderRemoveRequest,
  TaskReply,
  TasksReply,
  TASKS_TIMEOUT_MS,
  TaskViewReply,
  type TaskAnswerRequest,
  type TaskContinueRequest,
  type TaskThinkingRequest,
  type TaskMessageRequest,
  TaskModeReply,
  type TaskModeRequest,
} from "./tasks.js";
import { RulesReply, type RuleAnswerRequest, type RuleEditRequest } from "./rules.js";
import { UsageDaysReply, UsageReply, type UsageQuery } from "./usage.js";

export * from "./appearance.js";
export * from "./connectors.js";
export * from "./memory.js";
export * from "./proactive.js";
export * from "./rituals.js";
export * from "./settings.js";
export * from "./tasks.js";
export * from "./rules.js";
export * from "./usage.js";

export type HttpRouteId = RouteIdOf<HttpSurfaceId>;

export type ReplyStatus = 200 | 201 | 202 | 204 | "2xx";

export interface RouteIo {
  readonly request: "none" | "json" | "query";
  readonly reply: Readonly<Partial<Record<ReplyStatus, z.ZodType | null>>>;
  readonly timeoutMs: number | null;
  readonly headers?: readonly string[];
  readonly client?: false;
}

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
  "memory.forget": { request: ForgetRequest; reply: undefined };
  "memory.edit": { request: EditRequest; reply: undefined };
  "memory.conversation": { request: ConversationQuery; reply: ConversationReply };
  "memory.facts": { request: undefined; reply: FactsReply };
  "memory.now": { request: undefined; reply: NowReply };
  "memory.now-remove": { request: NowRemoveRequest; reply: undefined };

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
  "settings.key-remove": { request: KeyRemoveRequest; reply: SettingsView };
  "settings.voice-models": { request: undefined; reply: VoiceModelsView };
  "settings.voice-models-download": { request: VoiceModelRequest; reply: VoiceModelsView };
  "settings.voice-models-stop": { request: VoiceModelRequest; reply: VoiceModelsView };
  "settings.voice-models-remove": { request: VoiceModelRequest; reply: VoiceModelsView };
  "settings.voice-services": { request: undefined; reply: VoiceServicesReply };
  "settings.voice-services-voices": { request: VoiceServiceVoicesQuery; reply: VoiceServiceVoicesReply };
  "settings.voice-sample": { request: VoiceSampleQuery; reply: VoiceSampleReply };
  "settings.local-models": { request: LocalModelsQuery; reply: LocalModelsReply };
  "settings.remote-models": { request: RemoteModelsQuery; reply: RemoteModelsReply };
  "settings.engine-models": { request: undefined; reply: EngineModelsView };
  "settings.engine-models-download": { request: VoiceModelRequest; reply: EngineModelsView };
  "settings.engine-models-remove": { request: VoiceModelRequest; reply: EngineModelsView };
  "settings.engine-models-add": { request: ModelCatalogAddRequest; reply: EngineModelsView };
  "settings.model-catalog": { request: ModelCatalogQuery; reply: ModelCatalogView };
  "settings.usage": { request: UsageQuery; reply: UsageDaysReply | UsageReply };
  "settings.turns": { request: undefined; reply: TurnsView };
  "settings.rules": { request: undefined; reply: RulesReply };
  "settings.rules-answer": { request: RuleAnswerRequest; reply: RulesReply };
  "settings.rules-edit": { request: RuleEditRequest; reply: RulesReply };
  "settings.open": { request: OpenPlaceRequest; reply: undefined };

  "proactive.list": { request: OutboxQuery; reply: Outbox };
  "proactive.status": { request: undefined; reply: ProactiveStatus };
  "proactive.item": { request: CardEventRequest; reply: unknown };
  "proactive.unmute": { request: EmptyRequest; reply: unknown };
  "proactive.restore": { request: RestoreRequest; reply: unknown };
  "proactive.offer": { request: unknown; reply: unknown };

  "tasks.list": { request: undefined; reply: TasksReply };
  "tasks.mode": { request: TaskModeRequest; reply: TaskModeReply };
  "tasks.folders": { request: undefined; reply: AllowedFoldersReply };
  "tasks.folders-remove": { request: FolderRemoveRequest; reply: AllowedFoldersReply };
  "tasks.view": { request: undefined; reply: TaskViewReply };
  "tasks.answer": { request: TaskAnswerRequest; reply: TaskReply };
  "tasks.stop": { request: EmptyRequest; reply: TaskReply };
  "tasks.continue": { request: TaskContinueRequest; reply: TaskReply };
  "tasks.thinking": { request: TaskThinkingRequest; reply: TaskReply };
  "tasks.message": { request: TaskMessageRequest; reply: TaskReply };
  "tasks.open-file": { request: EmptyRequest; reply: TaskReply };
}

export type RequestOf<Id extends HttpRouteId> = RouteTypes[Id]["request"];
export type ReplyOf<Id extends HttpRouteId> = RouteTypes[Id]["reply"];

const unchecked = z.unknown();

type Kind = RouteIo["request"];
type Io<R extends Kind> = RouteIo & { readonly request: R };

const conn = <R extends Kind = "none">(reply: RouteIo["reply"], request: R = "none" as R, timeoutMs = CONNECTORS_TIMEOUT_MS): Io<NoInfer<R>> => ({ request, reply, timeoutMs });
const settings = <R extends Kind = "none">(reply: RouteIo["reply"], request: R = "none" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: SETTINGS_TIMEOUT_MS });
const memory = <R extends Kind = "none">(reply: RouteIo["reply"], request: R = "none" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: MEMORY_TIMEOUT_MS });
const rituals = <R extends Kind = "json">(reply: RouteIo["reply"], request: R = "json" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: null });
const proactive = <R extends Kind = "json">(reply: RouteIo["reply"], request: R = "json" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: PROACTIVE_TIMEOUT_MS });
const tasks = <R extends Kind = "json">(reply: RouteIo["reply"], request: R = "json" as R): Io<NoInfer<R>> => ({ request, reply, timeoutMs: TASKS_TIMEOUT_MS });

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
  "memory.forget": memory({ 204: null }, "json"),
  "memory.edit": memory({ 204: null }, "json"),
  "memory.conversation": memory({ 200: ConversationReply }, "query"),
  "memory.facts": memory({ 200: FactsReply }),
  "memory.now": memory({ 200: NowReply }),
  "memory.now-remove": memory({ 204: null }, "json"),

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
  "settings.key-remove": settings({ "2xx": SettingsViewReply }, "json"),
  "settings.voice-models": settings({ "2xx": VoiceModelsReply }),
  "settings.voice-models-download": settings({ "2xx": VoiceModelsReply }, "json"),
  "settings.voice-models-stop": settings({ "2xx": VoiceModelsReply }, "json"),
  "settings.voice-models-remove": settings({ "2xx": VoiceModelsReply }, "json"),
  "settings.voice-services": settings({ 200: VoiceServicesReply }),
  "settings.voice-services-voices": settings({ 200: VoiceServiceVoicesReply }, "query"),
  "settings.voice-sample": settings({ 200: VoiceSampleReply }, "query"),
  "settings.local-models": settings({ "2xx": unchecked }, "query"),
  "settings.remote-models": settings({ "2xx": unchecked }, "query"),
  "settings.engine-models": settings({ "2xx": EngineModelsReply }),
  "settings.engine-models-download": settings({ "2xx": EngineModelsReply }, "json"),
  "settings.engine-models-remove": settings({ "2xx": EngineModelsReply }, "json"),
  "settings.engine-models-add": settings({ "2xx": EngineModelsReply }, "json"),
  "settings.model-catalog": settings({ "2xx": ModelCatalogReply }, "query"),
  "settings.usage": settings({ 200: z.union([UsageDaysReply, UsageReply]) }, "query"),
  "settings.turns": settings({ "2xx": unchecked }),
  "settings.rules": settings({ 200: RulesReply }),
  "settings.rules-answer": settings({ 200: RulesReply }, "json"),
  "settings.rules-edit": settings({ 200: RulesReply }, "json"),
  "settings.open": settings({ 204: null }, "json"),

  "proactive.list": proactive({ "2xx": Outbox }, "query"),
  "proactive.status": proactive({ "2xx": ProactiveStatus }, "none"),
  "proactive.item": proactive({ "2xx": unchecked }),
  "proactive.unmute": proactive({ "2xx": unchecked }),
  "proactive.restore": proactive({ "2xx": unchecked }),
  "proactive.offer": { request: "json", reply: { 202: unchecked }, timeoutMs: null, client: false },

  "tasks.list": tasks({ 200: TasksReply }, "none"),
  "tasks.mode": tasks({ 200: TaskModeReply }),
  "tasks.folders": tasks({ 200: AllowedFoldersReply }, "none"),
  "tasks.folders-remove": tasks({ 200: AllowedFoldersReply }),
  "tasks.view": tasks({ 200: TaskViewReply }, "none"),
  "tasks.answer": tasks({ 200: TaskReply }),
  "tasks.stop": tasks({ 200: TaskReply }),
  "tasks.continue": tasks({ 200: TaskReply }),
  "tasks.thinking": tasks({ 200: TaskReply }),
  "tasks.message": tasks({ 200: TaskReply }),
  "tasks.open-file": tasks({ 200: TaskReply }),
} as const satisfies Record<HttpRouteId, RouteIo>);

export function replySchema(io: RouteIo, status: number): z.ZodType | null | undefined {
  const exact = io.reply[status as ReplyStatus];
  if (exact !== undefined) return exact;
  return status >= 200 && status < 300 ? io.reply["2xx"] : undefined;
}

export type ReplyCheck = { ok: true; data: unknown } | { ok: false; error: string };

export function checkReply(id: HttpRouteId, status: number, body: unknown): ReplyCheck {
  const schema = replySchema(ROUTE_IO[id], status);
  if (schema === undefined) return { ok: false, error: `${id}: status ${status} is not a success` };
  if (schema === null) return { ok: true, data: undefined };
  const parsed = schema.safeParse(body);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, error: `${id}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`).join("; ")}` };
}
