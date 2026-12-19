/**
 * Quick setup's "On this Mac": the models other apps already have here (the catalogue's local
 * servers, each asked on its own loopback address through GET /settings/local-models), so
 * nothing is downloaded twice. Engine never reads another app's model folders.
 * DOM via createElement + textContent only.
 */
import { clientOf, timeoutOf, type SettingsApiDeps } from "./api.js";
import { h } from "./dom.js";
import type { LocalServerEntry } from "./types.js";

export type LocalModels = { reachable: true; models: string[]; skipped: number } | { reachable: false; reason: string };
export interface LocalFound {
  server: LocalServerEntry;
  result: LocalModels;
}

/** Same rule as MODEL_ID in apps/daemon/domains/models/config.ts (the overlay never imports daemon code). */
/** The server Engine runs itself (the catalogue lists it only when the build has one). */
export const ENGINE_LOCAL_SERVER = "engine";
export const USABLE_MODEL_ID = /^[A-Za-z0-9._/:-]+$/;

export async function fetchLocalModels(api: SettingsApiDeps, endpoint: string): Promise<LocalModels> {
  // The timer covers the body read too; a non-2xx reply is not read.
  const sent = await clientOf(api).send(
    "settings.local-models",
    { query: { endpoint } },
    { ...timeoutOf(api), read: (res): Promise<unknown> => (res.ok ? res.json() : Promise.resolve(undefined)) },
  );
  if (sent.kind !== "response" && sent.kind !== "unreadable") return { reachable: false, reason: "engine" };
  if (!sent.ok) return { reachable: false, reason: sent.status === 401 ? "unauthorized" : "engine" };
  if (sent.kind === "unreadable") return { reachable: false, reason: "engine" };
  const body = sent.value;
  if (typeof body === "object" && body !== null) {
    const o = body as Record<string, unknown>;
    if (o["reachable"] === true && Array.isArray(o["models"])) {
      const all = o["models"].filter((m): m is string => typeof m === "string");
      // Only ids the engine accepts in a model ref (MODEL_ID in the daemon's models/config.ts).
      const models = all.filter((m) => USABLE_MODEL_ID.test(m));
      return { reachable: true, models, skipped: all.length - models.length };
    }
    if (o["reachable"] === false) return { reachable: false, reason: typeof o["reason"] === "string" ? o["reason"] : "unreachable" };
  }
  return { reachable: false, reason: "engine" };
}

/** Ask every server at once; the answers keep the servers' order. */
export function findLocalModels(api: SettingsApiDeps, servers: readonly LocalServerEntry[]): Promise<LocalFound[]> {
  return Promise.all(servers.map(async (server) => ({ server, result: await fetchLocalModels(api, server.name) })));
}

const list = (labels: readonly string[]): string => (labels.length < 2 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} or ${labels.at(-1) ?? ""}`);

/**
 * What the screen says when no server has a usable model, or null when one has. `single` is the
 * text for one server (an older Engine that names only its own), so its wording stays as it was.
 */
export function localProblem(found: readonly LocalFound[], single: (r: Extract<LocalModels, { reachable: false }>) => string): string | null {
  const up = found.filter((f): f is LocalFound & { result: Extract<LocalModels, { reachable: true }> } => f.result.reachable);
  if (up.some((f) => f.result.models.length > 0)) return null;
  if (up.length === 0) {
    const first = found[0]?.result;
    if (found.length === 1 && first !== undefined && !first.reachable) return single(first);
    const engine = found.every((f) => !f.result.reachable && (f.result.reason === "engine" || f.result.reason === "unauthorized"));
    if (engine) return "Engine unreachable — is it running?";
    return `No model app is running on this Mac. Engine looked for ${list(found.map((f) => f.server.label))}: open one, then check again.`;
  }
  if (up.some((f) => f.result.skipped > 0)) return `${list(up.map((f) => f.server.label))} has models with names Engine can't use. Pick a model in Advanced → Model per role.`;
  return `${list(up.map((f) => f.server.label))} is running but has no models yet.`;
}

/** One list of every usable model, grouped by server when more than one has some. */
export function localModelPicker(found: readonly LocalFound[]): { select: HTMLSelectElement; picked: () => { server: string; model: string } } {
  const select = h("select", { attrs: { name: "local-model" } });
  const withModels = found.filter((f) => f.result.reachable && f.result.models.length > 0);
  for (const f of withModels) {
    if (!f.result.reachable) continue;
    const parent = withModels.length > 1 ? select.appendChild(h("optgroup", { attrs: { label: f.server.label } })) : select;
    for (const m of f.result.models) {
      const o = h("option", { text: m });
      o.value = m;
      o.dataset["server"] = f.server.name;
      parent.appendChild(o);
    }
  }
  return {
    select,
    picked: () => ({ server: select.selectedOptions[0]?.dataset["server"] ?? withModels[0]?.server.name ?? "", model: select.value }),
  };
}
