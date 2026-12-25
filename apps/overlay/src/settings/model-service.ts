import type { MyModel } from "@agentic/contracts";
import { icon } from "../ui/ds.js";
import { CUSTOM_ENDPOINT, isLoopbackUrl } from "./custom-server.js";
import { keyOf, myModels, problemOf, providerOf, talkingRef } from "./my-models.js";
import { currentChoice, optionFor } from "./provider-setup.js";
import { parseRef } from "./refs.js";
import type { KeyState, KeyStatus, SettingsView } from "./types.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const WAY = " · ";
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]{1,8000}$/;

export interface Service {
  name: string;
  logo?: string;
  local?: true;
}

function serviceName(view: SettingsView, choice: string): string | undefined {
  const o = optionFor(view, choice);
  const way = o?.ways?.find((w) => w.choice === choice);
  return way === undefined ? o?.name : `${o?.name ?? ""}${WAY}${way.name}`;
}

export function serviceOf(view: SettingsView, ref: string): Service {
  const choice = currentChoice({ agent: "llm", models: { brain: ref, fast: null, memory: null } }, view.catalog.providers, view.catalog.localServers);
  const server = parseRef(ref)?.endpoint ?? "";
  if (choice === "local") return { name: view.catalog.localServers?.find((l) => l.name === server)?.label ?? "On this Mac", local: true };
  if (choice === CUSTOM_ENDPOINT) return { name: "Your server" };
  const option = optionFor(view, choice);
  return { name: (choice === null ? undefined : serviceName(view, choice)) ?? (server || (parseRef(ref)?.vendor ?? "")), ...(option?.logo !== undefined ? { logo: option.logo } : {}) };
}

export function serviceMark(s: Service, size: number): Element {
  if (s.logo === undefined || !PATH_DATA.test(s.logo)) return icon(s.local === true ? "laptop" : "plug", size);
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: String(size), height: String(size), "aria-hidden": "true" })) svg.setAttribute(k, v);
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", s.logo);
  path.setAttribute("fill", "currentColor");
  svg.appendChild(path);
  return svg;
}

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

export function connectedBy(view: SettingsView, ref: string): string {
  const { name, local } = serviceOf(view, ref);
  const server = view.settings.endpoints[parseRef(ref)?.endpoint ?? ""];
  if (local === true || (server !== undefined && isLoopbackUrl(server.baseUrl))) return `${name}, on this Mac`;
  const brand = name.split(WAY)[0] ?? name;
  if (providerOf(view, ref)?.connection === "sign-in") return `${brand}, in your subscription`;
  return keyOf(view, ref)?.state === "present" ? `${brand}, with your API key` : name;
}

export type ManagedAt = "mac-models" | "servers" | "setup";

export interface ServiceRow extends Service {
  note: string;
  key?: KeyStatus;
  managed?: ManagedAt;
  choice?: string;
}

const KEY_NOTES: Record<KeyState, string> = {
  present: "API key in the Mac Keychain",
  missing: "Not connected",
  denied: "Keychain denied access",
  unavailable: "Keychain unavailable",
};

function keylessRow(view: SettingsView, { ref, service }: ModelRow): ServiceRow {
  const provider = providerOf(view, ref);
  if (provider?.connection === "sign-in") return { ...service, note: "Your subscription", managed: "setup", choice: provider.vendor };
  const here = { ...service, note: "On this Mac, no key needed" };
  if (parseRef(ref)?.endpoint === CUSTOM_ENDPOINT) return { ...here, managed: "setup", choice: CUSTOM_ENDPOINT };
  return { ...here, managed: service.local === true ? "mac-models" : "servers" };
}

export function serviceRows(view: SettingsView): ServiceRow[] {
  const keyed = view.status.keys.map((key): ServiceRow => {
    const logo = optionFor(view, key.provider)?.logo;
    const custom = key.provider === `compat:${CUSTOM_ENDPOINT}`;
    return { name: serviceName(view, key.provider) ?? (custom ? "Your server" : key.label), ...(logo !== undefined ? { logo } : {}), note: KEY_NOTES[key.state], key };
  });
  const seen = new Set(keyed.map((r) => r.name));
  const keyless: ServiceRow[] = [];
  for (const row of modelRows(view)) {
    if (row.problem !== undefined || seen.has(row.service.name)) continue;
    seen.add(row.service.name);
    keyless.push(keylessRow(view, row));
  }
  const connected = (r: ServiceRow): boolean => r.key?.state !== "missing";
  return [...keyed.filter(connected), ...keyless, ...keyed.filter((r) => !connected(r))];
}
