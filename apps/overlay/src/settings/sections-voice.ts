import { choice, h, row, section, setting, textInput, yesNo } from "./dom.js";
import { button } from "../ui/ds.js";
import { nameOf, type SettingId } from "./index-of-settings.js";
import type { EngineSettings, Permission, PresenceMode, SettingsView } from "./types.js";
import type { Callbacks } from "./ui-types.js";
import { background } from "../lifecycle/background.js";

const PRESENCE_LABELS: Record<PresenceMode, string> = {
  orb: "Orb",
  "voice-only": "Voice only",
  character: "Character",
};

export function presenceSection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const options = view.catalog.presenceModes.filter((m) => m !== "character").map((m): { value: PresenceMode; label: string } => ({ value: m, label: PRESENCE_LABELS[m] }));
  const stored = draft.presence.mode;
  if (!options.some((o) => o.value === stored)) {
    options.push({ value: stored, label: PRESENCE_LABELS[stored] });
  }
  const mode = choice("presence-mode", "How Engine appears", options, stored, (v) => cb.edit((d) => { d.presence.mode = v; }));
  const note = stored === "character" ? "Character was removed and shows as the orb." : "Voice only shows nothing on the screen.";
  return section("presence", "Presence", [row("presence", mode, note)]);
}

const PERMISSION_LABELS: Record<Permission, string> = { never: "Never", once: "Ask each time", armed: "On my triggers" };
const PERMISSIONS: { key: "prepare" | "speakFirst"; setting: SettingId; hint: string }[] = [
  { key: "prepare", setting: "prepare", hint: "Only when you set a trigger." },
  { key: "speakFirst", setting: "speak-first", hint: "Only for your rituals and reminders. Otherwise Engine shows a silent card." },
];

export function proactivitySection(view: SettingsView, draft: EngineSettings, cb: Callbacks): HTMLElement {
  const rows = PERMISSIONS.map((p) =>
    row(
      p.setting,
      choice(p.key, nameOf(p.setting), view.catalog.permissionLevels.map((l) => ({ value: l, label: PERMISSION_LABELS[l] })), draft.proactivity[p.key], (v) =>
        cb.edit((d) => { d.proactivity[p.key] = v; }),
      ),
      p.hint,
    ),
  );
  const start = textInput("quiet-start", draft.proactivity.quietHours.start, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.start = v; }, false), "time");
  const end = textInput("quiet-end", draft.proactivity.quietHours.end, (v) =>
    cb.edit((d) => { d.proactivity.quietHours.end = v; }, false), "time");
  start.setAttribute("aria-label", "Quiet hours from");
  end.setAttribute("aria-label", "Quiet hours to");
  const place = yesNo("private-place", draft.proactivity.privatePlace, (on) => cb.edit((d) => { d.proactivity.privatePlace = on; }));
  return section("proactivity", "What Engine does on its own", [
    ...rows,
    row("quiet-hours", h("span", { className: "row quiet" }, [start, h("span", { className: "hint", text: "to" }), end]), "Engine never speaks first in these hours. No setting overrides that."),
    row("private-place", place, "Without headphones, Engine speaks first only where you marked the place private."),
    speakFirstStatus(cb),
  ]);
}

const CHECK_MARK: Record<"clear" | "blocked" | "unknown", string> = { clear: "✓", blocked: "✕", unknown: "?" };
const CHECK_NOTE: Record<"clear" | "blocked" | "unknown", string> = { clear: "OK now", blocked: "Not now", unknown: "Can't check on this Mac yet" };

function speakFirstStatus(cb: Callbacks): HTMLElement | null {
  const api = cb.proactive;
  if (!api) return null;
  const box = setting("speak-first-now", h("div", { className: "speak-first-status", attrs: { "data-proactive-status": "" } }, [h("span", { className: "hint", text: "Checking…" })]));
  const act = (run: () => Promise<boolean>) => () =>
    background(run().then((ok) => {
      if (!ok) {
        box.querySelector("[data-proactive-error]")?.remove();
        box.append(h("p", { className: "hint", attrs: { "data-proactive-error": "" }, text: "Not saved: Engine is not reachable." }));
        return;
      }
      background(fill(), "settings/sections-voice");
      api.reload();
    }), "settings/sections-voice");
  const fill = async (): Promise<void> => {
    const s = await api.status();
    if (s === null) {
      box.replaceChildren(h("span", { className: "hint", text: "Can't reach Engine to check." }));
      return;
    }
    const kids: (Node | null)[] = [h("div", { className: "field-label", text: nameOf("speak-first-now") })];
    if (s.mutedUntil !== null) {
      const unmute = button("Unmute", { onClick: act(() => api.unmute()) });
      unmute.dataset["action"] = "unmute";
      kids.push(h("div", { className: "row" }, [h("span", { className: "hint", text: "Muted for today." }), unmute]));
    }
    kids.push(
      h("ul", { className: "checks" }, s.checks.map((c) =>
        h("li", { attrs: { "data-check": c.id, "data-state": c.state } }, [
          h("span", { className: `check-mark check-${c.state}`, text: CHECK_MARK[c.state] }),
          h("span", { text: ` ${c.label}` }),
          h("span", { className: "hint", text: ` · ${CHECK_NOTE[c.state]}` }),
        ]))),
    );
    if (s.silenced.length > 0) {
      kids.push(h("div", { className: "field-label", text: "Never speaks first for" }));
      for (const t of s.silenced) {
        const restore = button("Restore", { onClick: act(() => api.restore(t.key)) });
        restore.dataset["action"] = "restore";
        kids.push(h("div", { className: "row", attrs: { "data-silenced": t.key } }, [
          h("span", { text: t.label || t.key }),
          h("span", { className: "hint", text: t.why === "ignored" ? " (ignored twice)" : "" }),
          restore,
        ]));
      }
    }
    box.replaceChildren(...kids.filter((k): k is Node => k !== null));
  };
  background(fill(), "settings/sections-voice");
  return box;
}
