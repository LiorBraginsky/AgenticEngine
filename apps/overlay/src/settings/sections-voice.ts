import { DEFAULT_SILENCE_MINUTES, SILENCE_MINUTES } from "@agentic/contracts";
import { dropdown } from "../ui/index.js";
import { choice, h, row, section, textInput, yesNo } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { permissionRow } from "./sections-permissions.js";
import type { EngineSettings, PresenceMode, SettingsView } from "./types.js";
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

const silenceLabel = (m: (typeof SILENCE_MINUTES)[number]): string => (m === "never" ? "Never" : m === 1 ? "1 minute" : `${m} minutes`);

export function listeningSection(draft: EngineSettings, cb: Callbacks): HTMLElement {
  const silence = dropdown({
    label: nameOf("microphone-silence"),
    name: "microphone-silence",
    groups: [{ options: SILENCE_MINUTES.map((m) => ({ value: String(m), label: silenceLabel(m) })) }],
    value: String(draft.voice.silenceMinutes ?? DEFAULT_SILENCE_MINUTES),
    onChange: (value) => cb.edit((d) => { d.voice.silenceMinutes = SILENCE_MINUTES.find((m) => String(m) === value); }),
  }).el;
  return section("listening", "When it listens and speaks", [row("microphone-silence", silence, "Not while Engine works or speaks.")]);
}

const SPEAK_FIRST = [
  { title: "When it does not speak", text: "Engine shows a silent card." },
  { title: "Your tasks", text: "While you talk with Engine, it also tells you how your tasks ended." },
];
const PRIVATE_PLACE = [{ title: "Without headphones", text: "Engine speaks first only where you marked the place private." }];

export function proactivitySection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const start = textInput("quiet-start", draft.proactivity.quietHours.start, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.start = v; }, false), "time");
  const end = textInput("quiet-end", draft.proactivity.quietHours.end, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.end = v; }, false), "time");
  start.setAttribute("aria-label", "Quiet hours from");
  end.setAttribute("aria-label", "Quiet hours to");
  const place = yesNo("private-place", draft.proactivity.privatePlace, (on) => cb.edit((d) => { d.proactivity.privatePlace = on; }));
  return section("proactivity", "When Engine speaks first", [
    permissionRow("speakFirst", "speak-first", "For your rituals and reminders", view.catalog.permissionLevels, draft.proactivity.speakFirst, cb, SPEAK_FIRST),
    row("quiet-hours", h("span", { className: "row quiet" }, [start, h("span", { className: "hint", text: "to" }), end]), "Engine never starts a conversation then"),
    row("private-place", place, "Needed to speak first without headphones", nameOf("private-place"), PRIVATE_PLACE),
    cb.proactive ? speakFirstNow(cb.proactive) : null,
  ]);
}
