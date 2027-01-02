import { loadTurns, type SettingsApiDeps, type TurnEntry, type TurnsView } from "./api.js";
import { LANGUAGE_PACKS } from "../onboarding/language.js";
import { icon, letterMark } from "../ui/index.js";
import { block, h } from "./dom.js";
import { background } from "../lifecycle/background.js";
import { serviceMark, serviceOf } from "./model-service.js";
import { nameIn } from "./service-offer.js";
import type { ProviderEntry, SettingsView } from "./types.js";

export interface WhoPanelDeps {
  api: SettingsApiDeps;
  labelFor?: (id: string) => string | undefined;
  view?: () => SettingsView | undefined;
  now?: () => Date;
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
  anthropic: "Claude",
  openai: "ChatGPT",
  chatgpt: "ChatGPT plan",
  "openai-compat": "local / custom server",
};

export function vendorName(vendor: string, providers: readonly ProviderEntry[] = []): string {
  const entry = providers.find((p) => p.vendor === vendor);
  return entry?.name ?? VENDORS[vendor] ?? entry?.label ?? vendor;
}

const MARK = 20;
const NO_MODEL = "Offline test agent";

export interface TurnLine {
  title: string;
  sub: string;
  isBad: boolean;
  mark: () => Element;
  took?: string;
}

export function alarmText(who: TurnsView["whoAnswers"]): string | undefined {
  if (who === null) return undefined;
  if (who.agent === "mock") return `${NO_MODEL}: no model answers you.`;
  if (who.brain === null || who.brain.startsWith("unconfigured")) return who.brain ?? "No model answers you. Choose one in Models.";
  return undefined;
}

export function modelTitle(ref: string | null, view?: SettingsView): string {
  if (ref === null) return "Unknown model";
  return view === undefined ? ref.slice(ref.indexOf(":") + 1) : nameIn(view, ref);
}

const inLanguage = (lang: string): string => {
  const pack = Object.entries(LANGUAGE_PACKS).find(([id]) => id === lang)?.[1];
  return ` in ${pack?.english ?? lang}`;
};

export function turnLine(e: TurnEntry, labelFor: (id: string) => string | undefined, view?: SettingsView): TurnLine {
  const label = (id: string): string => labelFor(id) ?? id;
  const voiceMark = (id: string) => (): Element => (labelFor(id) === undefined ? letterMark(id, MARK) : icon("laptop", MARK));
  const warning = (): Element => icon("info", MARK);
  switch (e.kind) {
    case "heard":
      return { title: label(e.stt), sub: `Heard you${inLanguage(e.lang)}`, isBad: false, mark: voiceMark(e.stt) };
    case "answered": {
      const took = `${(e.ms / 1000).toFixed(1)} s`;
      if (e.agent === "mock") return { title: NO_MODEL, sub: "Answered you without a model", isBad: true, mark: warning, took };
      const { model } = e;
      return {
        title: modelTitle(model, view), sub: e.ok ? "Answered you" : `Failed to answer: ${e.error ?? "error"}`, isBad: !e.ok, took,
        mark: () => (model === null || view === undefined ? letterMark(modelTitle(model), MARK) : serviceMark(serviceOf(view, model), MARK)),
      };
    }
    case "routed":
      return { title: "Claude Code", sub: "Got what you asked", isBad: false, mark: () => letterMark("Claude Code", MARK) };
    case "spoke":
      return e.fallback
        ? { title: label(e.fallback), sub: `Spoke${inLanguage(e.lang)} instead of ${label(e.tts)}, which did not load`, isBad: true, mark: voiceMark(e.fallback) }
        : { title: label(e.tts), sub: `Spoke${inLanguage(e.lang)}`, isBad: false, mark: voiceMark(e.tts) };
    case "voice-warning":
      return { title: "Voice problem", sub: e.message, isBad: true, mark: warning };
  }
}

export function dayOf(at: string, now: Date): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "Earlier";
  if (d.toDateString() === now.toDateString()) return "Today";
  const before = new Date(now);
  before.setDate(before.getDate() - 1);
  return d.toDateString() === before.toDateString() ? "Yesterday" : d.toLocaleDateString("en-US", { day: "numeric", month: "long" });
}

function timeOf(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const row = (e: TurnEntry, { title, sub, isBad, mark, took }: TurnLine): HTMLElement => h("li", { className: "field" }, [
  h("span", { className: "al-mark" }, [mark()]),
  h("span", { className: "field-text" }, [h("span", { className: "field-label", text: title }), h("span", { className: isBad ? "hint error" : "hint", text: sub })]),
  h("span", { className: "al-when", text: [timeOf(e.at), took ?? ""].filter((t) => t !== "").join(", ") }),
]);

export function mountWhoPanel(el: HTMLElement, deps: WhoPanelDeps): WhoPanel {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const pollMs = deps.pollMs ?? 3000;
  const isVisible = deps.isVisible ?? (() => document.visibilityState === "visible" && el.offsetParent !== null);
  const labelFor = (id: string): string | undefined => deps.labelFor?.(id);
  let timer: unknown = null;
  let destroyed = false;
  let seq = 0;
  let applied = 0;
  let shown = "";

  function days(turns: readonly TurnEntry[], view: SettingsView | undefined, now: Date): HTMLElement[] {
    const byDay = new Map<string, HTMLElement[]>();
    for (const e of turns) {
      const day = dayOf(e.at, now);
      byDay.set(day, [...(byDay.get(day) ?? []), row(e, turnLine(e, labelFor, view))]);
    }
    return [...byDay].map(([day, rows]) => block(day, [h("ul", { className: "al-rows" }, rows)]));
  }

  function render({ whoAnswers, recentTurns }: TurnsView): void {
    const view = deps.view?.();
    const running = view?.status.running;
    const memory = running?.memory.error ?? null;
    const alarms = [alarmText(whoAnswers), memory === null || memory === running?.brain.error ? undefined : `Memory: ${memory}`].filter((t) => t !== undefined);
    const now = (deps.now ?? (() => new Date()))();
    const lines = recentTurns.map((e) => [dayOf(e.at, now), e, turnLine(e, labelFor, view)]);
    const key = JSON.stringify([view === undefined, alarms, lines]);
    if (key === shown) return;
    shown = key;
    el.replaceChildren(
      ...alarms.map((text) => h("p", { className: "al-alarm", attrs: { role: "status" }, text })),
      ...(recentTurns.length === 0 ? [h("p", { className: "hint", text: "No turns yet. Talk or type to Engine, and each turn shows here." })] : days(recentTurns, view, now)),
      h("p", { className: "hint", text: "Older turns are in turns.log: General, Show logs." }),
    );
  }

  function fail(text: string): void {
    shown = "";
    el.replaceChildren(h("p", { className: "error", attrs: { role: "status" }, text }));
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
    if (r.kind === "ok") render(r.view);
    else fail(r.kind === "unauthorized" ? "The engine did not accept this app's token." : "Engine unreachable — is it running?");
    schedule();
  }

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
