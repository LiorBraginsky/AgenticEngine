import type { MyModel } from "@agentic/contracts";
import { icon } from "../ui/ds.js";
import { CUSTOM_ENDPOINT } from "./custom-server.js";
import { myModels, problemOf, talkingRef } from "./my-models.js";
import { currentChoice, optionFor } from "./provider-setup.js";
import { parseRef } from "./refs.js";
import type { SettingsView } from "./types.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const PATH_DATA = /^[MmZzLlHhVvCcSsQqTtAaEe0-9 ,.+-]{1,8000}$/;

export interface Service {
  name: string;
  logo?: string;
  local?: true;
}

function serviceName(view: SettingsView, choice: string): string | undefined {
  const o = optionFor(view, choice);
  const way = o?.ways?.find((w) => w.choice === choice);
  return way === undefined ? o?.name : `${o?.name ?? ""} · ${way.name}`;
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

export interface ConnectedService extends Service {
  note: string;
}

export function connectedServices(view: SettingsView): ConnectedService[] {
  const keyed = view.status.keys
    .filter((k) => k.state === "present")
    .map((k) => {
      const o = optionFor(view, k.provider);
      const custom = k.provider === `compat:${CUSTOM_ENDPOINT}`;
      return { name: serviceName(view, k.provider ?? "") ?? (custom ? "Your server" : k.label), ...(o?.logo !== undefined ? { logo: o.logo } : {}), note: "Key in your Keychain" };
    });
  const seen = new Set(keyed.map((k) => k.name));
  const free: ConnectedService[] = [];
  for (const row of modelRows(view)) {
    if (row.problem !== undefined || seen.has(row.service.name)) continue;
    seen.add(row.service.name);
    free.push({ ...row.service, note: "No key needed" });
  }
  return [...keyed, ...free];
}
