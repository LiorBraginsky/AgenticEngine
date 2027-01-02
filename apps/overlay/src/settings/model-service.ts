import type { MyModel } from "@agentic/contracts";
import { icon, letterMark, type IconName } from "../ui/index.js";
import { CUSTOM_ENDPOINT, isLoopbackUrl } from "./custom-server.js";
import { keyOf, myModels, problemOf, providerOf, talkingRef } from "./my-models.js";
import { pageInfo } from "./page-list.js";
import { currentChoice, localServersOf, optionFor, setupOptions, type SetupOption } from "./provider-setup.js";
import { parseRef } from "./refs.js";
import { serverOf } from "./setup-servers.js";
import type { PageItem } from "./tabs.js";
import type { KeyState, KeyStatus, SettingsView } from "./types.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const WAY = " · ";
const TITLE_MARK = 34;
export const LOCAL = "local";
const LOCAL_NAME = "Local";
export const OWN_SERVER = "Your own server";
const ADD_SERVER = "Add your own server";
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]{1,8000}$/;

export interface Service {
  name: string;
  logo?: string;
  local?: true;
  mark?: IconName;
}

function serviceName(view: SettingsView, choice: string): string | undefined {
  const o = optionFor(view, choice);
  const way = o?.ways?.find((w) => w.choice === choice);
  return way === undefined ? o?.name : `${o?.name ?? ""}${WAY}${way.name}`;
}

export function serviceOf(view: SettingsView, ref: string): Service {
  const choice = currentChoice({ agent: "llm", models: { brain: ref, fast: null, memory: null } }, view.catalog.providers, view.catalog.localServers);
  const server = parseRef(ref)?.endpoint ?? "";
  if (choice === "local") return { name: view.catalog.localServers?.find((l) => l.name === server)?.label ?? LOCAL_NAME, local: true };
  if (choice === CUSTOM_ENDPOINT) return { name: OWN_SERVER };
  const option = optionFor(view, choice);
  return { name: (choice === null ? undefined : serviceName(view, choice)) ?? (server || (parseRef(ref)?.vendor ?? "")), ...(option?.logo !== undefined ? { logo: option.logo } : {}) };
}

function drawnMark(s: Service, size: number): Element | undefined {
  if (s.local === true) return icon("laptop", size);
  if (s.mark !== undefined) return icon(s.mark, size);
  if (s.name === OWN_SERVER) return icon("plug", size);
  if (s.logo === undefined || !PATH_DATA.test(s.logo)) return undefined;
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: String(size), height: String(size), "aria-hidden": "true" })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", s.logo);
  path.setAttribute("fill", "currentColor");
  svg.appendChild(path);
  return svg;
}

export const serviceMark = (s: Service, size: number): Element => drawnMark(s, size) ?? letterMark(s.name, size);
export const serviceIcon = (s: Service, size: number): Element => drawnMark(s, size) ?? icon("plug", size);

export interface ModelRow extends MyModel {
  service: Service;
  inUse: boolean;
  problem?: string;
}

export function modelRows(view: SettingsView): ModelRow[] {
  const now = talkingRef(view);
  return myModels(view).map((m) => {
    const problem = problemOf(view, m.ref);
    return { ...m, service: serviceOf(view, m.ref), inUse: m.ref === now, ...(problem !== undefined ? { problem } : {}) };
  });
}

export const usesLocal = (view: SettingsView): boolean => modelRows(view).some((m) => m.service.local === true);

export const brandOf = (name: string): string => name.split(WAY)[0] ?? name;

export function connectedBy(view: SettingsView, ref: string): string {
  const { name, local } = serviceOf(view, ref);
  const server = view.settings.endpoints[parseRef(ref)?.endpoint ?? ""];
  if (local === true || (server !== undefined && isLoopbackUrl(server.baseUrl))) return (name === LOCAL_NAME ? name : `${name}, local`);
  const brand = brandOf(name);
  if (providerOf(view, ref)?.connection === "sign-in") return `${brand}, in your subscription`;
  return keyOf(view, ref)?.state === "present" ? `${brand}, with your API key` : name;
}

export interface ServiceRow extends Service {
  id: string;
  key?: KeyStatus;
}

export const KEY_PROBLEMS: Readonly<Record<KeyState, string | undefined>> = {
  present: undefined,
  missing: "No key",
  denied: "Keychain denied access",
  unavailable: "Keychain unavailable",
};

const KEYED = "compat:";
const KEYLESS = "server ";
export const NEW_SERVER = "new-server";

export function serverPageId(view: SettingsView, name: string): string {
  if (name === CUSTOM_ENDPOINT) return CUSTOM_ENDPOINT;
  return `${optionFor(view, KEYED + name) === undefined ? KEYED : KEYLESS}${name}`;
}

export function serverNameOf(view: SettingsView, id: string): string | undefined {
  if (id === CUSTOM_ENDPOINT) return CUSTOM_ENDPOINT;
  const way = [KEYED, KEYLESS].find((w) => id.startsWith(w));
  return way === undefined || (way === KEYED && optionFor(view, id) !== undefined) ? undefined : id.slice(way.length);
}

export const isKeylessServer = (view: SettingsView, id: string): boolean => serverNameOf(view, id) !== undefined && !view.status.keys.some((k) => k.provider === id);

const isServerOfService = (view: SettingsView, name: string): boolean => view.catalog.providers.some((p) => p.endpoint?.name === name && p.endpoint.baseUrl === view.settings.endpoints[name]?.baseUrl);
const isServerOnMac = (view: SettingsView, name: string): boolean => localServersOf(view).some((l) => l.name === name) && isLoopbackUrl(view.settings.endpoints[name]?.baseUrl ?? "");
const ownServers = (view: SettingsView): string[] => Object.keys(view.settings.endpoints).filter((name) => !isServerOfService(view, name) && !isServerOnMac(view, name));

export const macServers = (view: SettingsView): { id: string; name: string; address: string }[] => Object.entries(view.settings.endpoints)
  .filter(([name]) => isServerOnMac(view, name)).map(([name, { baseUrl }]) => ({ id: serverPageId(view, name), name: serverLabel(view, name), address: baseUrl }));

const serverLabel = (view: SettingsView, name: string): string => localServersOf(view).find((l) => l.name === name)?.label ?? name;
const keyWay = (view: SettingsView, option: SetupOption | undefined): string | undefined => option?.ways?.find((w) => view.status.keys.some((k) => k.provider === w.choice))?.choice;

const serverOfRef = (view: SettingsView, ref: string): string => {
  const name = parseRef(ref)?.endpoint ?? "";
  return Object.hasOwn(view.settings.endpoints, name) ? serverPageId(view, name) : "";
};

export const pageOf = (view: SettingsView, { ref }: Pick<MyModel, "ref">): string => {
  const choice = currentChoice({ agent: "llm", models: { brain: ref, fast: null, memory: null } }, view.catalog.providers, view.catalog.localServers);
  return choice === null ? (keyOf(view, ref)?.provider ?? serverOfRef(view, ref)) : (keyWay(view, optionFor(view, choice)) ?? choice);
};

export function serviceAt(view: SettingsView, id: string): Service {
  if (id === LOCAL) return { name: LOCAL_NAME, local: true };
  if (id === CUSTOM_ENDPOINT) return { name: OWN_SERVER };
  if (id === NEW_SERVER) return { name: ADD_SERVER, mark: "plug" };
  const option = optionFor(view, id);
  const name = option?.name ?? view.status.keys.find((k) => k.provider === id)?.label ?? serverLabel(view, serverNameOf(view, id) ?? id);
  return { name, ...(option?.logo !== undefined ? { logo: option.logo } : {}) };
}

export const itemOf = (id: string, service: Service): PageItem => ({ id, label: service.name, mark: () => serviceMark(service, TITLE_MARK) });
export const serviceItem = (view: SettingsView, id: string, service = serviceAt(view, id)): PageItem => itemOf(id, service);

export const sentItem = (view: SettingsView, id: string, service = serviceAt(view, id)): PageItem => ({ ...serviceItem(view, id, service), label: `What ${service.name} gets` });
export const keyItem = (view: SettingsView, id: string, service = serviceAt(view, id)): PageItem => ({ ...serviceItem(view, id, service), label: pageInfo("service-key").label });

export function serviceRows(view: SettingsView): ServiceRow[] {
  const rows = new Map<string, ServiceRow>();
  const own = ownServers(view).map((name) => serverPageId(view, name));
  for (const key of view.status.keys) {
    const id = key.provider === `compat:${CUSTOM_ENDPOINT}` ? CUSTOM_ENDPOINT : key.provider;
    if (key.state !== "missing" || id === CUSTOM_ENDPOINT || own.includes(id)) rows.set(id, { ...serviceAt(view, id), id, key });
  }
  for (const row of modelRows(view)) {
    if (row.problem !== undefined || row.service.local === true) continue;
    const id = pageOf(view, row);
    if (id !== "" && !rows.has(id)) rows.set(id, { ...serviceAt(view, id), id });
  }
  for (const id of own) if (!rows.has(id)) rows.set(id, { ...serviceAt(view, id), id });
  return [...rows.values()];
}

export interface ConnectRow extends Service {
  id: string;
  note: string;
}

export function connectRows(view: SettingsView): ConnectRow[] {
  const connected = new Set(serviceRows(view).map((r) => r.id));
  return setupOptions(view).filter((o) => o.choice !== LOCAL).map((o): ConnectRow => {
    const id = keyWay(view, o) ?? o.choice;
    const usable = (o.ways ?? []).filter((w) => !w.disabled).map((w) => w.name);
    const note = serverOf(id, view) !== undefined ? "One key, many models" : o.ways === undefined ? o.note : usable.join(" or ");
    return { ...serviceAt(view, id), id, note };
  }).filter((r) => !connected.has(r.id));
}
