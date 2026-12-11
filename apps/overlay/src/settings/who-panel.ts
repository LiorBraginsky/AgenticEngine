/**
 * "Who answers": the top of Settings → Model. Says in plain words which model answers, which
 * one hears and which voice speaks, and lists the last turns as the engine handled them (from
 * its turn trace: model ids, languages and timings only, never what was said).
 *
 * Added after the 2026-12-10 live test: the offline test agent had been answering for hours and
 * nothing on screen or in the logs said so. Polls GET /settings/turns every few seconds while the
 * card is on screen. Mounted once by settings.ts. DOM via createElement + textContent only.
 */
import { loadTurns, type SettingsApiDeps, type TurnEntry, type TurnsView } from "./api.js";
import { h } from "./dom.js";

export interface WhoPanelDeps {
  api: SettingsApiDeps;
  /** A display name for a voice model id (from the settings catalogue), when known. */
  labelFor?: (id: string) => string | undefined;
  pollMs?: number;
  /** Poll only while this is true (default: the card is laid out and the window is visible). */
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

/** "anthropic:claude-sonnet-5-5" → "claude-sonnet-5-5 (Anthropic)". */
export function brainLabel(ref: string | null): string {
  if (ref === null) return "?";
  const i = ref.indexOf(":");
  if (i < 0) return ref;
  const vendor = ref.slice(0, i);
  const rest = ref.slice(i + 1);
  return `${rest} (${VENDORS[vendor] ?? vendor})`;
}

/** Who answers, as a sentence. The offline test agent is named as what it is. */
export function answererText(who: TurnsView["whoAnswers"]): { text: string; alarm: boolean } {
  if (!who) return { text: "Unknown (an older engine)", alarm: false };
  if (who.agent === "mock") return { text: "Offline test agent: no model answers you. Pick a way to think below.", alarm: true };
  if (who.brain === null || who.brain.startsWith("unconfigured")) return { text: who.brain ?? "No model configured", alarm: true };
  return { text: brainLabel(who.brain), alarm: false };
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function entryText(e: TurnEntry, label: (id: string) => string): { text: string; bad: boolean } {
  switch (e.kind) {
    case "heard":
      return { text: `Heard by ${label(e.stt)} (${e.lang})`, bad: false };
    case "answered":
      if (e.agent === "mock") return { text: "Answered by the OFFLINE TEST AGENT (no model)", bad: true };
      return { text: `Answered by ${brainLabel(e.model)} in ${(e.ms / 1000).toFixed(1)} s${e.ok ? "" : ` — failed (${e.error ?? "error"})`}`, bad: !e.ok };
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

  function render(view: TurnsView | null, note: string): void {
    const children: (Node | null)[] = [h("h2", { className: "card-title", text: "Who answers you" })];
    const body: (Node | null)[] = [];
    if (note) body.push(h("p", { className: "error", attrs: { role: "status" }, text: note }));
    if (view) {
      const who = answererText(view.whoAnswers);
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
        body.push(
          h(
            "ul",
            { className: "who-log", attrs: { "data-who-log": "" } },
            view.recentTurns.map((e) => {
              const t = entryText(e, label);
              return h("li", { className: t.bad ? "who-bad" : "" }, [h("time", { text: hhmm(e.at) }), h("span", { text: t.text })]);
            }),
          ),
        );
      } else {
        body.push(h("p", { className: "hint", text: "No turns yet. Talk or type to Engine; each turn shows here." }));
      }
      body.push(h("p", { className: "hint", text: "Full log: ~/.agentic-engine/logs/turns.log (models and timings only, never what you said)." }));
    }
    children.push(h("div", { className: "card-body" }, body));
    el.replaceChildren(...children.filter((c): c is Node => c !== null));
  }

  function schedule(): void {
    if (destroyed || timer !== null) return;
    timer = setTimer(() => {
      timer = null;
      if (isVisible()) void refresh();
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
