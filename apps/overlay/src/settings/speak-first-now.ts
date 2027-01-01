import { background } from "../lifecycle/background.js";
import type { ProactiveStatus } from "../proactive/api.js";
import { button } from "../ui/ds.js";
import { field, h, setting } from "./dom.js";
import type { ProactiveSettingsCallbacks } from "./ui-types.js";

type Check = ProactiveStatus["checks"][number];

const CHECK_MARK: Record<Check["state"], string> = { clear: "✓", blocked: "✕", unknown: "?" };
const CHECK_NOTE: Record<Check["state"], string> = { clear: "OK now", blocked: "Not now", unknown: "Can't check on this Mac yet" };

const REASONS: Readonly<Record<string, string>> = {
  muted_today: "You muted it for today.",
  quiet_hours: "It is within quiet hours.",
  voice_open: "Voice is off, muted or busy.",
  locked: "The Mac is locked.",
  mic_in_use: "Another app uses the microphone.",
  camera_in_use: "The camera is in use.",
  screen_shared: "The screen is shared or recorded.",
  focus: "Focus or Do Not Disturb is on.",
  meeting: "A calendar meeting is on.",
  private_audio: "No headphones are on, and this place is not marked private.",
};

function whyQuiet({ level, checks }: ProactiveStatus): string | undefined {
  const check = checks.find((c) => c.state === "blocked") ?? checks.find((c) => c.state === "unknown");
  if (check === undefined) return undefined;
  if (check.state === "unknown" && check.id === "private_audio") return "Can't tell if headphones are on.";
  if (check.state === "unknown") return `Can't check on this Mac yet: ${check.label}.`;
  if (check.id === "level") return level === "once" ? "It is set to ask each time." : "Speak first is set to Never.";
  return REASONS[check.id] ?? "One of the checks says not now.";
}

const PASSING: readonly string[] = ["locked", "private_audio"];
const cannotSpeakYet = ({ checks }: ProactiveStatus): boolean => checks.some((c) => c.state === "unknown" && !PASSING.includes(c.id));

const panels = new WeakMap<ProactiveSettingsCallbacks, { element: HTMLElement; refresh(): Promise<void> }>();

export function speakFirstNow(api: ProactiveSettingsCallbacks): HTMLElement {
  const panel = panels.get(api) ?? createPanel(api);
  panels.set(api, panel);
  background(panel.refresh(), "settings/speak-first-now");
  return panel.element;
}

function createPanel(api: ProactiveSettingsCallbacks): { element: HTMLElement; refresh(): Promise<void> } {
  let latest = 0;
  const checks = h("ul", { className: "checks", attrs: { id: "speak-first-checks" } });
  checks.hidden = true;
  const why = button("See why", { onClick: () => {
    checks.hidden = !checks.hidden;
    why.setAttribute("aria-expanded", String(!checks.hidden));
  } });
  why.name = "speak-first-why";
  why.setAttribute("aria-expanded", "false");
  why.setAttribute("aria-controls", checks.id);
  const unmute = button("Unmute", { onClick: act(() => api.unmute()) });
  unmute.name = "speak-first-unmute";
  unmute.dataset["action"] = "unmute";
  const line = field("", h("span", { className: "row" }, [unmute, why]), "");
  const [title, reason] = [line.querySelector(".field-label"), line.querySelector(".hint")];
  const never = h("p", { className: "hint", attrs: { "data-cannot-speak": "" }, text: "Engine can't speak first on this Mac yet, because it can't tell if you are busy. It shows silent cards." });
  const silenced = h("div");
  const element = setting("speak-first-now", h("div", { attrs: { "data-proactive-status": "" } }, [h("p", { className: "hint", text: "Checking…" })]));

  function act(run: () => Promise<boolean>): () => void {
    return () => background(run().then((ok) => {
      element.querySelector("[data-proactive-error]")?.remove();
      if (!ok) {
        element.append(h("p", { className: "hint", attrs: { "data-proactive-error": "" }, text: "Not saved: Engine is not reachable." }));
        return;
      }
      background(refresh(), "settings/speak-first-now");
      api.reload();
    }), "settings/speak-first-now");
  }

  function silencedRow({ key, label, why: because }: ProactiveStatus["silenced"][number]): HTMLElement {
    const restore = button("Restore", { onClick: act(() => api.restore(key)) });
    restore.name = `speak-first-restore-${key}`;
    restore.dataset["action"] = "restore";
    restore.setAttribute("aria-label", `Restore: ${label || key}`);
    const el = field(label || key, restore, because === "ignored" ? "Never speaks first for this (ignored twice)." : "Never speaks first for this.");
    el.dataset["silenced"] = key;
    return el;
  }

  function show(s: ProactiveStatus): void {
    const quiet = whyQuiet(s);
    if (title) title.textContent = quiet === undefined ? "Right now Engine can speak first" : "Right now Engine stays quiet";
    if (reason) reason.textContent = quiet ?? "Every check is OK.";
    const focused = element.contains(document.activeElement);
    unmute.hidden = s.mutedUntil === null;
    never.hidden = !cannotSpeakYet(s);
    checks.replaceChildren(...s.checks.map((c) => h("li", { attrs: { "data-check": c.id, "data-state": c.state } }, [
      h("span", { className: `check-mark check-${c.state}`, text: CHECK_MARK[c.state] }),
      h("span", { text: ` ${c.label}` }),
      h("span", { className: "hint", text: ` · ${CHECK_NOTE[c.state]}` }),
    ])));
    silenced.replaceChildren(...s.silenced.map(silencedRow));
    if (!element.contains(line)) element.replaceChildren(line, never, checks, silenced);
    const active = document.activeElement;
    if (focused && (!element.contains(active) || (active === unmute && unmute.hidden))) why.focus({ preventScroll: true });
  }

  async function refresh(): Promise<void> {
    const mine = ++latest;
    const s = await api.status();
    if (mine !== latest) return;
    if (s === null) element.replaceChildren(h("p", { className: "hint", text: "Can't reach Engine to check." }));
    else show(s);
  }

  return { element, refresh };
}
