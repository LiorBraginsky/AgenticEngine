import { whyNoTasks, type SettingsView } from "@agentic/contracts";
import { buildRef, parseRef } from "../settings/refs.js";

export interface AiChoice {
  ref: string;
  label: string;
}

export function otherAis({ settings, status, catalog }: Pick<SettingsView, "settings" | "status" | "catalog">): AiChoice[] {
  const present = new Set(status.keys.filter((k) => k.state === "present").map((k) => k.provider));
  const now = parseRef(settings.models.brain);
  const own = catalog.providers.find((p) => p.vendor === now?.vendor && (p.endpoint?.name ?? "") === now.endpoint);
  const missing = status.keys.some((k) => k.provider === (own?.keyProvider ?? own?.vendor) && k.state !== "present");
  const main = settings.models.brain === null || now === null || missing ? [] : [{ ref: settings.models.brain, label: own === undefined ? now.model : `${now.model} · ${own.name ?? own.label}` }];
  const keyed = catalog.providers.flatMap((p) => {
    const connected = p.connection !== "local" && p.comingSoon !== true && present.has(p.keyProvider ?? p.vendor);
    if (!connected || (p.endpoint !== undefined && settings.endpoints[p.endpoint.name] === undefined)) return [];
    return p.suggestedModels.map((model) => ({ ref: buildRef({ vendor: p.vendor, model, endpoint: p.endpoint?.name ?? "" }), label: `${model} · ${p.name ?? p.label}` }));
  });
  return [...main, ...keyed.filter((c) => c.ref !== settings.models.brain)].filter((c) => whyNoTasks(settings.myModels?.find((m) => m.ref === c.ref)) === undefined);
}
