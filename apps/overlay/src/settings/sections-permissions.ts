import { segments, type TooltipPoint } from "../ui/index.js";
import { h, row } from "./dom.js";
import { nameOf, type SettingId } from "./index-of-settings.js";
import { openRow } from "./open-button.js";
import type { EngineSettings, Permission, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";

export const PERMISSION_LABELS: Record<Permission, string> = { never: "Never", once: "Ask each time", armed: "On my triggers" };

export function permissionRow(key: "prepare" | "speakFirst", id: SettingId, hint: string, offered: readonly Permission[], shown: Permission, cb: Callbacks, tip?: readonly TooltipPoint[]): HTMLElement {
  const levels = offered.map((l) => ({ value: l, label: PERMISSION_LABELS[l] }));
  const picks = segments(nameOf(id), levels, (v) => cb.edit((d) => { d.proactivity[key] = v; }), key);
  picks.show(shown);
  return row(id, picks.el, hint, nameOf(id), tip);
}

export function appsAndBackgroundSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  return h("section", { className: "card", attrs: { "data-section": "apps-and-background", "aria-label": "Connected apps and background work" } }, [
    openRow("connected-apps", { name: "connected-apps", onClick: () => cb.open?.("connectors"), hint: "Each app has its own page." }),
    permissionRow("prepare", "prepare", "Only when you set a trigger.", view.catalog.permissionLevels.filter((l) => l !== "once"), draft.proactivity.prepare === "armed" ? "armed" : "never", cb),
  ]);
}
