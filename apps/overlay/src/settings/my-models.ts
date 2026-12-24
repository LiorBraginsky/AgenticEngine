import { MAX_MY_MODELS, type MyModel } from "@agentic/contracts";
import { updateSettings, type SettingsApiDeps } from "./api.js";
import { isLoopbackUrl } from "./custom-server.js";
import { parseRef } from "./refs.js";
import { addServer, SERVER_TAKEN } from "./setup-servers.js";
import type { EngineSettings, ProviderEntry, SettingsView } from "./types.js";

const LIST_FULL = `My models holds up to ${MAX_MY_MODELS}. Remove one first.`;
const UNREACHABLE = "Engine unreachable — is it running?";
const BRAIN_VAR = "AGENTIC_MODEL_BRAIN";

export function defaultRef(view: SettingsView): string | null {
  const p = view.catalog.providers.find((e) => e.connection === "api-key" && e.endpoint === undefined);
  const first = p?.suggestedModels[0];
  return p === undefined || first === undefined ? null : `${p.vendor}:${first}`;
}

export function talkingRef(view: SettingsView, s: EngineSettings = view.settings): string | null {
  return s.agent === "mock" ? null : (s.models.brain ?? defaultRef(view));
}

export function providerOf(view: SettingsView, ref: string): ProviderEntry | undefined {
  const r = parseRef(ref);
  return view.catalog.providers.find((p) => p.connection !== "local" && p.vendor === r?.vendor && (p.endpoint?.name ?? "") === r.endpoint);
}

export function modelName(view: SettingsView, ref: string): string {
  const id = parseRef(ref)?.model ?? ref;
  return providerOf(view, ref)?.modelNames?.[id] ?? (id.slice(id.lastIndexOf("/") + 1) || ref);
}

const serverName = (ref: string): string => parseRef(ref)?.endpoint ?? "";

function remoteServer(s: EngineSettings, ref: string): EngineSettings["endpoints"][string] | undefined {
  const name = serverName(ref);
  const server = Object.hasOwn(s.endpoints, name) ? s.endpoints[name] : undefined;
  return server === undefined || isLoopbackUrl(server.baseUrl) ? undefined : server;
}

const entryFor = (s: EngineSettings, ref: string, name: string): MyModel => ({ ref, name: name.slice(0, 200), ...(remoteServer(s, ref)?.tools === true ? { tools: true } : {}) });

export function problemOf(view: SettingsView, ref: string): string | undefined {
  const server = serverName(ref);
  const known = server === "" || Object.hasOwn(view.settings.endpoints, server) || view.catalog.localServers?.some((l) => l.name === server) === true;
  if (!known) return "Not connected";
  const owner = server === "" ? providerOf(view, ref)?.keyProvider : `compat:${server}`;
  return view.status.keys.some((k) => k.provider === owner && k.state === "missing") ? "No key" : undefined;
}

export function myModels(view: SettingsView): MyModel[] {
  const stored = view.settings.myModels ?? [];
  const now = talkingRef(view);
  if (now === null || stored.some((m) => m.ref === now)) return [...stored];
  if (view.settings.models.brain === null && problemOf(view, now) !== undefined) return [...stored];
  return [entryFor(view.settings, now, modelName(view, now)), ...stored];
}

export function useModels(next: EngineSettings, models: EngineSettings["models"], before: SettingsView, names: ReadonlyMap<string, string>): void {
  next.models = models;
  const ref = talkingRef(before, next);
  const list = myModels(before);
  if (ref === null) return;
  const entry = entryFor(next, ref, names.get(parseRef(ref)?.model ?? "") ?? modelName(before, ref));
  const at = list.findIndex((m) => m.ref === ref);
  if (at >= 0) list[at] = entry;
  else list.push(entry);
  next.myModels = list.slice(-MAX_MY_MODELS);
}

export function forgetTools(s: EngineSettings, server: string): void {
  if (s.myModels === undefined) return;
  s.myModels = s.myModels.map((m) => (serverName(m.ref) === server ? { ref: m.ref, name: m.name } : m));
}

export function setServer(next: EngineSettings, before: SettingsView, name: string, server: EngineSettings["endpoints"][string]): void {
  const moved = next.endpoints[name]?.baseUrl !== server.baseUrl;
  next.myModels = myModels(before).slice(0, MAX_MY_MODELS);
  next.endpoints[name] = server;
  if (moved) forgetTools(next, name);
}

export function setTools(s: EngineSettings, server: string, on: boolean): void {
  const ep = s.endpoints[server];
  if (ep === undefined) return;
  ep.tools = on;
  if (!on) forgetTools(s, server);
  else if (s.myModels !== undefined) s.myModels = s.myModels.map((m) => (m.ref === s.models.brain && serverName(m.ref) === server ? { ...m, tools: true } : m));
}

export function renameServer(s: EngineSettings, from: string, to: string): void {
  if (s.myModels === undefined) return;
  s.myModels = s.myModels.map((m) => (serverName(m.ref) === from ? { ...m, ref: `${m.ref.slice(0, m.ref.lastIndexOf("@"))}@${to}` } : m));
}

export function asksForTools(view: SettingsView): { server: string; on: boolean } | undefined {
  const ref = talkingRef(view);
  const server = ref === null ? undefined : remoteServer(view.settings, ref);
  if (ref === null || server === undefined) return undefined;
  if (providerOf(view, ref)?.suggestedModels.includes(parseRef(ref)?.model ?? "") === true) return undefined;
  return { server: serverName(ref), on: server.tools === true };
}

export type ListChange = { kind: "ok"; view: SettingsView } | { kind: "failed"; text: string };

async function change(api: SettingsApiDeps, edit: (next: EngineSettings, latest: SettingsView) => string | undefined): Promise<ListChange> {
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
  const local = latest.catalog.localServers?.find((l) => l.name === serverName(ref));
  const missing = local !== undefined && !Object.hasOwn(next.endpoints, local.name) ? local : undefined;
  return addServer(next, missing) ? undefined : SERVER_TAKEN;
}

export function switchModel(api: SettingsApiDeps, ref: string): Promise<ListChange> {
  return change(api, (next, latest) => {
    const list = myModels(latest);
    const entry = list.find((m) => m.ref === ref);
    if (entry === undefined) return "This model is no longer in your list.";
    if (ref === talkingRef(latest)) return undefined;
    const refused = connect(next, latest, ref);
    if (refused !== undefined) return refused;
    const server = remoteServer(next, ref);
    if (server !== undefined && (server.tools === true) !== (entry.tools === true)) server.tools = entry.tools === true;
    const brain = ref === defaultRef(latest) ? null : ref;
    next.agent = "llm";
    next.models = { brain, fast: brain, memory: next.models.memory };
    next.myModels = list.slice(0, MAX_MY_MODELS);
    return undefined;
  });
}

export function listModel(api: SettingsApiDeps, model: MyModel, on: boolean): Promise<ListChange> {
  return change(api, (next, latest) => {
    const list = myModels(latest);
    const has = list.some((m) => m.ref === model.ref);
    if (!on && model.ref === talkingRef(latest)) return "The model in use can't be removed. Switch to another one first.";
    if (on && !has && list.length >= MAX_MY_MODELS) return LIST_FULL;
    if (on !== has) next.myModels = on ? [...list, { ref: model.ref, name: model.name.slice(0, 200) }] : list.filter((m) => m.ref !== model.ref);
    return undefined;
  });
}

export function chooseMemoryModel(api: SettingsApiDeps, ref: string | null): Promise<ListChange> {
  return change(api, (next, latest) => {
    const refused = ref === null ? undefined : connect(next, latest, ref);
    if (refused === undefined) next.models.memory = ref;
    return refused;
  });
}

export function allowTools(api: SettingsApiDeps, ref: string, on: boolean): Promise<ListChange> {
  return change(api, (next, latest) => {
    if (talkingRef(latest) !== ref) return "The model in use has changed. Look again.";
    next.myModels = myModels(latest);
    setTools(next, serverName(ref), on);
    return undefined;
  });
}

export function switchNote(view: SettingsView): string | undefined {
  if (view.status.overriddenByEnv.includes(BRAIN_VAR)) return `${BRAIN_VAR} is set on this Mac, so it decides which model answers.`;
  if (view.status.restartRequired) return "Engine could not switch yet: quit it from the menu bar icon and open it again.";
  return view.settings.agent === "mock" ? undefined : (view.status.running.brain.error ?? undefined);
}
