import { MAX_MY_MODELS, type MyModel } from "@agentic/contracts";
import { updateSettings, type SettingsApiDeps } from "./api.js";
import { isLoopbackUrl } from "./custom-server.js";
import { parseRef } from "./refs.js";
import { addServer, SERVER_TAKEN } from "./setup-servers.js";
import type { EngineSettings, KeyStatus, ProviderEntry, SettingsView } from "./types.js";

const LIST_FULL = `My models holds up to ${MAX_MY_MODELS}. Remove one first.`;
const GONE = "This model is no longer in your list.";
const UNREACHABLE = "Engine unreachable — is it running?";
export const BRAIN_VAR = "AGENTIC_MODEL_BRAIN";

export function defaultRef(view: SettingsView): string | null {
  const p = view.catalog.providers.find((e) => e.connection === "api-key" && e.endpoint === undefined);
  const first = p?.suggestedModels[0];
  return p === undefined || first === undefined ? null : `${p.vendor}:${first}`;
}

export const modelUnchosen = (view: SettingsView): boolean => view.settings.models.brain === null && view.status.running.brain.error !== null;

export function talkingRef(view: SettingsView, s: EngineSettings = view.settings): string | null {
  if (s.agent === "mock") return null;
  return s.models.brain ?? (modelUnchosen(view) ? null : defaultRef(view));
}

export function providerOf(view: SettingsView, ref: string): ProviderEntry | undefined {
  const r = parseRef(ref);
  return view.catalog.providers.find((p) => p.connection !== "local" && p.vendor === r?.vendor && (p.endpoint?.name ?? "") === r.endpoint);
}

function tail(ref: string): string {
  const id = parseRef(ref)?.model ?? ref;
  return (id.slice(id.lastIndexOf("/") + 1) || ref).slice(0, 200);
}

export function modelName(view: SettingsView, ref: string): string {
  return providerOf(view, ref)?.modelNames?.[parseRef(ref)?.model ?? ref] ?? tail(ref);
}

const serverName = (ref: string): string => parseRef(ref)?.endpoint ?? "";

function remoteServer(s: EngineSettings, ref: string): EngineSettings["endpoints"][string] | undefined {
  const name = serverName(ref);
  const server = Object.hasOwn(s.endpoints, name) ? s.endpoints[name] : undefined;
  return server === undefined || isLoopbackUrl(server.baseUrl) ? undefined : server;
}

const entryFor = (s: EngineSettings, ref: string, name: string): MyModel => ({ ref, name: name.slice(0, 200), ...(remoteServer(s, ref)?.tools === true ? { tools: true } : {}) });

function without(model: MyModel, mark: "tools" | "tasks" | "paused"): MyModel {
  const rest = { ...model };
  delete rest[mark];
  return rest;
}

const withTools = (model: MyModel, allowed: boolean): MyModel => (allowed ? { ...model, tools: true } : without(model, "tools"));

export const pausedText = (name: string): string => `${name} is paused. Resume it on the page Thinks first.`;

export function keyOf(view: SettingsView, ref: string): KeyStatus | undefined {
  const server = serverName(ref);
  const owner = server === "" ? providerOf(view, ref)?.keyProvider : `compat:${server}`;
  return view.status.keys.find((k) => k.provider === owner);
}

export function isOfProvider(view: SettingsView, provider: string, ref: string | null): boolean {
  if (ref === null) return false;
  const server = serverName(ref);
  return (server === "" ? keyOf(view, ref)?.provider : `compat:${server}`) === provider;
}

export function problemOf(view: SettingsView, ref: string): string | undefined {
  const server = serverName(ref);
  const known = server === "" || Object.hasOwn(view.settings.endpoints, server) || view.catalog.localServers?.some((l) => l.name === server) === true;
  if (!known) return "Not connected";
  return keyOf(view, ref)?.state === "missing" ? "No key" : undefined;
}

export function myModels(view: SettingsView): MyModel[] {
  const stored = view.settings.myModels ?? [];
  const now = talkingRef(view);
  if (now === null || stored.some((m) => m.ref === now)) return [...stored];
  if (view.settings.models.brain === null && problemOf(view, now) !== undefined) return [...stored];
  return [entryFor(view.settings, now, modelName(view, now)), ...stored];
}

export function pickOwn(view: SettingsView, isOurs: (ref: string) => boolean): MyModel | undefined {
  const mine = myModels(view).filter((m) => isOurs(m.ref));
  const now = talkingRef(view);
  return mine.find((m) => m.ref === now) ?? mine.find((m) => m.paused !== true) ?? mine[0];
}

export const isChosen = (view: SettingsView): boolean => talkingRef(view) !== null && myModels(view).length > 0;

export function useModels(next: EngineSettings, models: EngineSettings["models"], before: SettingsView, names: ReadonlyMap<string, string>): string | undefined {
  const named = models.brain === null && modelUnchosen(before) ? defaultRef(before) : null;
  next.models = named === null ? models : { ...models, brain: named, fast: named };
  const ref = talkingRef(before, next);
  const list = myModels(before);
  if (ref === null) return undefined;
  const entry = entryFor(next, ref, names.get(parseRef(ref)?.model ?? "") ?? modelName(before, ref));
  const at = list.findIndex((m) => m.ref === ref);
  if (list[at]?.paused === true) return pausedText(entry.name);
  if (at >= 0) list[at] = { ...entry, ...(list[at]?.tasks === false ? { tasks: false } : {}) };
  else list.push(entry);
  return keep(next, list);
}

function keep(next: EngineSettings, list: MyModel[]): string | undefined {
  if (list.length > MAX_MY_MODELS) return LIST_FULL;
  next.myModels = list;
  return undefined;
}

export function toolsLocked(s: EngineSettings, server: string): boolean {
  const ep = s.endpoints[server];
  if (ep === undefined || ep.tools === true || isLoopbackUrl(ep.baseUrl)) return false;
  const list = s.myModels ?? [];
  return serverName(s.models.brain ?? "") !== server || (list.length >= MAX_MY_MODELS && !list.some((m) => m.ref === s.models.brain));
}

export function forgetTools(s: EngineSettings, server: string): void {
  if (s.myModels === undefined) return;
  s.myModels = s.myModels.map((m) => (serverName(m.ref) === server ? withTools(m, false) : m));
}

export function setServer(next: EngineSettings, before: SettingsView, name: string, server: EngineSettings["endpoints"][string]): void {
  const had = next.endpoints[name];
  const moved = had?.baseUrl !== server.baseUrl;
  const talking = talkingRef(before);
  const inUse = talking !== null && serverName(talking) === name;
  keep(next, myModels(before));
  next.endpoints[name] = inUse ? { ...server, tools: !moved && had?.tools === true } : server;
  if (moved) forgetTools(next, name);
}

export function setTools(s: EngineSettings, server: string, on: boolean): void {
  const ep = s.endpoints[server];
  if (ep === undefined) return;
  ep.tools = on;
  if (!on) return forgetTools(s, server);
  const ref = s.models.brain;
  if (ref === null || serverName(ref) !== server) return;
  const list = s.myModels ?? [];
  if (list.some((m) => m.ref === ref)) s.myModels = list.map((m) => (m.ref === ref ? { ...m, tools: true } : m));
  else keep(s, [...list, { ref, name: tail(ref), tools: true }]);
}

export function renameServer(s: EngineSettings, from: string, to: string): void {
  if (s.myModels === undefined) return;
  forgetTools(s, to);
  const renamed = s.myModels.map((m) => (serverName(m.ref) === from ? { ...m, ref: `${m.ref.slice(0, m.ref.lastIndexOf("@"))}@${to}` } : m));
  const moved = new Set(s.myModels.filter((m) => serverName(m.ref) === from).map((m) => m.ref.slice(0, m.ref.lastIndexOf("@"))));
  s.myModels = renamed.filter((_, at) => {
    const was = s.myModels?.[at]?.ref ?? "";
    return serverName(was) !== to || !moved.has(was.slice(0, was.lastIndexOf("@")));
  });
}

function allowedAt(s: EngineSettings, ref: string, model: string | undefined, baseUrl: string): boolean {
  const here = (s.myModels ?? []).filter((m) => parseRef(m.ref)?.model === model && remoteServer(s, m.ref)?.baseUrl === baseUrl);
  return (here.find((m) => m.ref === ref) ?? here.find((m) => m.tools === true))?.tools === true;
}

export function mergeTools(out: EngineSettings, base: EngineSettings, draft: EngineSettings, latest: EngineSettings): void {
  out.myModels = out.myModels?.map((m) => {
    const server = remoteServer(out, m.ref);
    if (server === undefined) return m;
    const [was, now, stored] = [base, draft, latest].map((s) => allowedAt(s, m.ref, parseRef(m.ref)?.model, server.baseUrl));
    const allowed = was === now ? stored : now;
    return allowed === (m.tools === true) ? m : withTools(m, allowed === true);
  });
  if (out.myModels === undefined) delete out.myModels;
  limitTools(out);
}

function limitTools(s: EngineSettings): void {
  const server = s.models.brain === null ? undefined : remoteServer(s, s.models.brain);
  const allowed = s.myModels?.find((m) => m.ref === s.models.brain)?.tools === true;
  if (server !== undefined && allowed !== (server.tools === true)) server.tools = allowed;
}

export function asksForTools(view: SettingsView): { server: string; on: boolean } | undefined {
  const ref = talkingRef(view);
  const server = ref === null ? undefined : remoteServer(view.settings, ref);
  if (ref === null || server === undefined) return undefined;
  if (providerOf(view, ref)?.suggestedModels.includes(parseRef(ref)?.model ?? "") === true) return undefined;
  return { server: serverName(ref), on: server.tools === true };
}

export type Edit = (next: EngineSettings, latest: SettingsView) => string | undefined;
export type ListChange = { kind: "ok"; view: SettingsView } | { kind: "failed"; text: string };

export async function change(api: SettingsApiDeps, edit: Edit): Promise<ListChange> {
  let refused: string | undefined;
  const r = await updateSettings(api, (latest) => {
    const next = structuredClone(latest.settings);
    refused = edit(next, latest);
    return refused !== undefined || JSON.stringify(next) === JSON.stringify(latest.settings) ? null : next;
  });
  if (refused !== undefined) return { kind: "failed", text: refused };
  if (r.kind === "ok" || r.kind === "unchanged") return { kind: "ok", view: r.view };
  if (r.kind === "invalid") return { kind: "failed", text: r.issues.join("; ") };
  if (r.kind === "conflict") return { kind: "failed", text: "Settings kept changing elsewhere. Try again." };
  return { kind: "failed", text: r.kind === "unauthorized" ? "The engine did not accept this app's token." : UNREACHABLE };
}

function connect(next: EngineSettings, latest: SettingsView, ref: string): string | undefined {
  const problem = problemOf(latest, ref);
  if (problem !== undefined) return `${modelName(latest, ref)}: ${problem.toLowerCase()}. Connect its service again first.`;
  if (myModels(latest).find((m) => m.ref === ref)?.paused === true) return pausedText(modelName(latest, ref));
  const local = latest.catalog.localServers?.find((l) => l.name === serverName(ref));
  const missing = local !== undefined && !Object.hasOwn(next.endpoints, local.name) ? local : undefined;
  return addServer(next, missing) ? undefined : SERVER_TAKEN;
}

export function talkWith(next: EngineSettings, latest: SettingsView, entry: MyModel): string | undefined {
  const refused = connect(next, latest, entry.ref);
  if (refused !== undefined) return refused;
  const server = remoteServer(next, entry.ref);
  if (server !== undefined && (server.tools === true) !== (entry.tools === true)) server.tools = entry.tools === true;
  const brain = entry.ref === defaultRef(latest) && !modelUnchosen(latest) ? null : entry.ref;
  next.agent = "llm";
  next.models = { brain, fast: brain, memory: next.models.memory };
  const list = myModels(latest);
  return keep(next, list.some((m) => m.ref === entry.ref) ? list : [...list, entry]);
}

export function switchModel(api: SettingsApiDeps, ref: string): Promise<ListChange> {
  return change(api, (next, latest) => {
    const entry = myModels(latest).find((m) => m.ref === ref);
    if (entry === undefined) return GONE;
    return ref === talkingRef(latest) ? undefined : talkWith(next, latest, entry);
  });
}

export function listing(model: MyModel, on: boolean): Edit {
  return (next, latest) => {
    const list = myModels(latest);
    const has = list.some((m) => m.ref === model.ref);
    if (!on && model.ref === talkingRef(latest)) return "The model in use can't be removed. Switch to another one first.";
    if (on && !has && list.length >= MAX_MY_MODELS) return LIST_FULL;
    if (on !== has) next.myModels = on ? [...list, { ref: model.ref, name: model.name.slice(0, 200) }] : list.filter((m) => m.ref !== model.ref);
    return undefined;
  };
}

export const listModel = (api: SettingsApiDeps, model: MyModel, on: boolean): Promise<ListChange> => change(api, listing(model, on));

function marking(ref: string, mark: (model: MyModel) => MyModel): Edit {
  return (next, latest) => {
    const list = myModels(latest);
    if (!list.some((m) => m.ref === ref)) return GONE;
    return keep(next, list.map((m) => (m.ref === ref ? mark(m) : m)));
  };
}

export const mustStayOn = (view: SettingsView, ref: string): boolean => [talkingRef(view), view.settings.models.brain, view.settings.models.memory].includes(ref);

export function restsInUse(view: SettingsView, settings: EngineSettings): boolean {
  const then = { ...view, settings };
  return settings.myModels?.some((m) => m.paused === true && mustStayOn(then, m.ref)) === true;
}

export function losesKey(view: SettingsView, settings: EngineSettings): boolean {
  const jobs = (s: EngineSettings): (string | null)[] => [talkingRef(view, s), s.models.memory];
  const now = jobs(view.settings);
  const isGone = (server: string): boolean => server !== "" && !Object.hasOwn(settings.endpoints, server);
  return jobs(settings).some((ref, job) => ref !== null && ref !== now[job] && (isGone(serverName(ref)) || problemOf({ ...view, settings }, ref) !== undefined));
}

export function pausing({ ref, name }: MyModel, on: boolean): Edit {
  const mark = marking(ref, (m) => (on ? { ...m, paused: true } : without(m, "paused")));
  return (next, latest) => {
    if (on && mustStayOn(latest, ref)) return `${name} ${ref === latest.settings.models.memory ? "remembers for you" : "answers you"}, so it can't be paused. Choose another model for that first.`;
    return mark(next, latest);
  };
}

export const forTasks = ({ ref }: MyModel, on: boolean): Edit => marking(ref, (m) => (on ? without(m, "tasks") : { ...m, tasks: false }));

export const offering = (model: MyModel, on: boolean): Edit => (next, latest) =>
  (on && !myModels(latest).some((m) => m.ref === model.ref) ? listing(model, true) : forTasks(model, on))(next, latest);

export function rememberWith(next: EngineSettings, view: SettingsView, ref: string | null): void {
  if (ref === null || connect(next, view, ref) === undefined) next.models.memory = ref;
}

export function allowTools(api: SettingsApiDeps, ref: string, on: boolean): Promise<ListChange> {
  return change(api, (next, latest) => {
    if (talkingRef(latest) !== ref) return "The model in use has changed. Look again.";
    const full = keep(next, myModels(latest));
    if (on && full !== undefined) return full;
    setTools(next, serverName(ref), on);
    return undefined;
  });
}

export function switchNote(view: SettingsView): string | undefined {
  if (view.status.overriddenByEnv.includes(BRAIN_VAR)) return `${BRAIN_VAR} is set on this Mac, so it decides which model answers.`;
  if (view.status.restartRequired) return "Engine could not switch yet: quit it from the menu bar icon and open it again.";
  return view.settings.agent === "mock" ? undefined : (view.status.running.brain.error ?? undefined);
}
