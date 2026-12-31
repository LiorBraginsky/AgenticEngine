import { loadTurns, type SettingsApiDeps, type TurnEntry, type TurnsView } from "./api.js";
import { button } from "../ui/ds.js";
import { field, h, heading } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { background } from "../lifecycle/background.js";
import type { ProviderEntry } from "./types.js";

type Providers = readonly ProviderEntry[];

export interface WhoPanelDeps {
  api: SettingsApiDeps;
  labelFor?: (id: string) => string | undefined;
  providers?: () => Providers;
  pollMs?: number;
  isVisible?: () => boolean;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface WhoPanel {
  refresh(): Promise<void>;
  destroy(): void;
}

const VENDORS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  chatgpt: "ChatGPT plan",
  "openai-compat": "local / custom server",
};

export function vendorName(vendor: string, providers: Providers = []): string {
  const entry = providers.find((p) => p.vendor === vendor);
  return VENDORS[vendor] ?? entry?.name ?? entry?.label ?? vendor;
}

export function brainLabel(ref: string | null, providers?: Providers): string {
  if (ref === null) return "?";
  const i = ref.indexOf(":");
  if (i < 0) return ref;
  const vendor = ref.slice(0, i);
  const rest = ref.slice(i + 1);
  return `${rest} (${vendorName(vendor, providers)})`;
}

export function answererText(who: TurnsView["whoAnswers"], providers?: Providers): { text: string; alarm: boolean } {
  if (!who) return { text: "Unknown (an older engine)", alarm: false };
  if (who.agent === "mock") return { text: "Offline test agent: no model answers you. Connect one in Settings → Models.", alarm: true };
  if (who.brain === null || who.brain.startsWith("unconfigured")) return { text: who.brain ?? "No model configured", alarm: true };
  return { text: brainLabel(who.brain, providers), alarm: false };
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function entryText(e: TurnEntry, label: (id: string) => string, providers?: Providers): { text: string; bad: boolean } {
  switch (e.kind) {
    case "heard":
      return { text: `Heard by ${label(e.stt)} (${e.lang})`, bad: false };
    case "answered":
      if (e.agent === "mock") return { text: "Answered by the OFFLINE TEST AGENT (no model)", bad: true };
      return { text: `Answered by ${brainLabel(e.model, providers)} in ${(e.ms / 1000).toFixed(1)} s${e.ok ? "" : ` — failed (${e.error ?? "error"})`}`, bad: !e.ok };
    case "routed":
      return { text: "Sent to Claude Code", bad: false };
    case "spoke":
      return e.fallback
        ? { text: `Spoken by ${label(e.fallback)} instead of ${label(e.tts)} (it failed to load) (${e.lang})`, bad: true }
        : { text: `Spoken by ${label(e.tts)} (${e.lang})`, bad: false };
    case "voice-warning":
      return { text: `Voice problem: ${e.message}`, bad: true };
  }
}

export function mountWhoPanel(el: HTMLElement, deps: WhoPanelDeps): WhoPanel {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const pollMs = deps.pollMs ?? 3000;
  const isVisible = deps.isVisible ?? (() => document.visibilityState === "visible" && el.offsetParent !== null);
  const label = (id: string): string => deps.labelFor?.(id) ?? id;
  let timer: unknown = null;
  let destroyed = false;
  let seq = 0;
  let applied = 0;

  const now = h("div");
  const log = h("div", { attrs: { id: "who-log" } });
  log.hidden = true;
  const toggleLog = button("Show log", { onClick: () => {
    log.hidden = !log.hidden;
    toggleLog.textContent = log.hidden ? "Show log" : "Hide log";
    toggleLog.setAttribute("aria-expanded", String(!log.hidden));
  } });
  toggleLog.setAttribute("aria-expanded", "false");
  toggleLog.setAttribute("aria-controls", log.id);
  const logRow = field("Latest turns", toggleLog, "Which model answered and how long it took. Never what you said.");
  el.replaceChildren(heading(nameOf("activity-log")), h("div", { className: "card-body" }, [now, logRow, log]));

  function render(view: TurnsView | null, note: string): void {
    const body: Node[] = [];
    const turns: Node[] = [];
    if (note) body.push(h("p", { className: "error", attrs: { role: "status" }, text: note }));
    if (view) {
      const providers = deps.providers?.();
      const who = answererText(view.whoAnswers, providers);
      const tts = [...new Set(Object.values(view.voice.tts))];
      const row = (k: string, v: string, cls = "who-v"): HTMLElement =>
        h("li", {}, [h("span", { className: "who-k", text: k }), h("span", { className: cls, text: v })]);
      body.push(
        h("ul", { className: "who-now", attrs: { "data-who": view.whoAnswers?.agent ?? "unknown" } }, [
          row("Thinks", who.text, who.alarm ? "who-v who-alarm" : "who-v"),
          view.voice.enabled ? row("Hears", label(view.voice.stt)) : row("Voice", "off"),
          view.voice.enabled ? row("Speaks", tts.map(label).join(", ")) : null,
        ]),
      );
      if (view.recentTurns.length) {
        turns.push(
          h(
            "ul",
            { className: "who-log", attrs: { "data-who-log": "" } },
            view.recentTurns.map((e) => {
              const t = entryText(e, label, providers);
              return h("li", { className: t.bad ? "who-bad" : "" }, [h("time", { text: hhmm(e.at) }), h("span", { text: t.text })]);
            }),
          ),
        );
      } else {
        turns.push(h("p", { className: "hint", text: "No turns yet. Talk or type to Engine; each turn shows here." }));
      }
      turns.push(h("p", { className: "hint", text: "Full log: logs/turns.log in Engine's data folder (models and timings only, never what you said)." }));
    }
    now.replaceChildren(...body);
    log.replaceChildren(...turns);
    logRow.hidden = view === null;
  }

  function schedule(): void {
    if (destroyed || timer !== null) return;
    timer = setTimer(() => {
      timer = null;
      if (isVisible()) background(refresh(), "settings/who-panel");
      else schedule();
    }, pollMs);
  }

  async function refresh(): Promise<void> {
    if (destroyed) return;
    const n = ++seq;
    const r = await loadTurns(deps.api);
    if (destroyed || n < applied) return;
    applied = n;
    if (r.kind === "ok") render(r.view, "");
    else render(null, r.kind === "unauthorized" ? "The engine did not accept this app's token." : "Engine unreachable — is it running?");
    schedule();
  }

  render(null, "");
  return {
    refresh,
    destroy() {
      destroyed = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      el.replaceChildren();
    },
  };
}
