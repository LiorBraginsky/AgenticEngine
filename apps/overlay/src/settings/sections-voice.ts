import { choice, h, row, section, textInput, yesNo } from "./dom.js";
import { nameOf, type SettingId } from "./index-of-settings.js";
import type { EngineSettings, Permission, PresenceMode, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";
import { speakFirstNow } from "./speak-first-now.js";

const PRESENCE_LABELS: Record<PresenceMode, string> = {
  orb: "Orb",
  "voice-only": "Voice only",
  character: "Character",
};

export function presenceRow(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const options = view.catalog.presenceModes.filter((m) => m !== "character").map((m): { value: PresenceMode; label: string } => ({ value: m, label: PRESENCE_LABELS[m] }));
  const stored = draft.presence.mode;
  if (!options.some((o) => o.value === stored)) {
    options.push({ value: stored, label: PRESENCE_LABELS[stored] });
  }
  const mode = choice("presence-mode", "How Engine appears", options, stored, (v) => cb.edit((d) => { d.presence.mode = v; }));
  const note = stored === "character" ? "Character was removed and shows as the orb." : "Voice only shows the words without the orb.";
  return row("presence", mode, note);
}

const PERMISSION_LABELS: Record<Permission, string> = { never: "Never", once: "Ask each time", armed: "On my triggers" };

export function proactivitySection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const levels = view.catalog.permissionLevels.map((l) => ({ value: l, label: PERMISSION_LABELS[l] }));
  const permission = (key: "prepare" | "speakFirst", id: SettingId, hint: string, offered = levels, shown = draft.proactivity[key]): HTMLElement =>
    row(id, choice(key, nameOf(id), offered, shown, (v) => cb.edit((d) => { d.proactivity[key] = v; })), hint);
  const start = textInput("quiet-start", draft.proactivity.quietHours.start, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.start = v; }, false), "time");
  const end = textInput("quiet-end", draft.proactivity.quietHours.end, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.end = v; }, false), "time");
  start.setAttribute("aria-label", "Quiet hours from");
  end.setAttribute("aria-label", "Quiet hours to");
  const place = yesNo("private-place", draft.proactivity.privatePlace, (on) => cb.edit((d) => { d.proactivity.privatePlace = on; }));
  return section("proactivity", "When Engine speaks first", [
    permission("speakFirst", "speak-first", "For your rituals and reminders. Otherwise Engine shows a silent card. While you talk with Engine, it also tells you how your tasks ended."),
    row("quiet-hours", h("span", { className: "row quiet" }, [start, h("span", { className: "hint", text: "to" }), end]), "Engine never starts a conversation in these hours."),
    row("private-place", place, "Without headphones, Engine speaks first only where you marked the place private."),
    permission("prepare", "prepare", "Only when you set a trigger.", levels.filter((l) => l.value !== "once"), draft.proactivity.prepare === "armed" ? "armed" : "never"),
    cb.proactive ? speakFirstNow(cb.proactive) : null,
  ]);
}
