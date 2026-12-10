/**
 * Dev-only UI gallery (ui-gallery.html): renders one overlay state with fake data so the
 * look can be checked in a browser and screenshotted without Tauri or the daemon.
 *   ?view=panel&look=orb|ember|bit|voice-only
 *   ?view=widget&state=thinking|working|listening|speaking|attention|answer|conversation|app|error|onboarding-0..2
 */
import { mountPresence } from "./presence/render.js";
import { BUSY_AFTER_MS, initialPresence, presenceView, reducePresence, type PresenceEvent } from "./presence/state.js";
import type { PresencePref } from "./presence/prefs.js";
import { renderConversation, type Turn } from "./widgets/conversation.js";
import { renderStatus } from "./widgets/status.js";
import { renderOnboarding } from "./onboarding/onboarding.js";
import { mountApp } from "./apps/app-host.js";

const params = new URLSearchParams(location.search);
const root = document.getElementById("gallery-root");
if (root === null) throw new Error("#gallery-root missing");

function lookPref(look: string | null): PresencePref {
  switch (look) {
    case "ember": return { mode: "character", character: "ember" };
    case "bit": return { mode: "character", character: "bit" };
    case "voice-only": return { mode: "voice-only", character: "ember" };
    default: return { mode: "orb", character: "ember" };
  }
}

function el(tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

const pref = lookPref(params.get("look"));

if (params.get("view") === "panel") {
  const frame = el("div", { class: "g-panel-frame" });
  const panel = el("div", { id: "panel" });
  const bar = el("div", { id: "bar" });
  const slot = el("div", { id: "panel-presence" });
  const input = el("input", { id: "query-input", placeholder: "Ask Engine anything…" }) as HTMLInputElement;
  input.value = params.get("text") ?? "";
  bar.append(slot, input);
  const hints = el("div", { id: "hints" });
  for (const [k, t] of [["⏎", " send"], ["esc", " hide"]] as const) {
    const s = el("span");
    const kb = el("span", { class: "kbd" });
    kb.textContent = k;
    s.append(kb, document.createTextNode(t));
    hints.appendChild(s);
  }
  panel.append(bar, hints);
  frame.appendChild(panel);
  root.appendChild(frame);
  mountPresence(slot, pref);
  if (params.get("focus") === "1") input.focus();
} else {
  const frame = el("div", { class: "g-widget-frame" });
  const host = el("div", { id: "widget-host" });
  const strip = el("div", { id: "presence-strip" });
  const content = el("div", { id: "widget-content" });
  host.append(strip, content);
  frame.appendChild(host);
  root.appendChild(frame);

  const presence = mountPresence(strip, pref);
  const state = params.get("state") ?? "thinking";
  const t0 = 1_000_000;
  const show = (ev: PresenceEvent["type"] | undefined, now = t0, asCard = false): void => {
    const m = ev === undefined ? initialPresence(t0) : reducePresence(initialPresence(t0), { type: ev }, t0);
    const view = presenceView(m, now);
    presence.update(view);
    strip.classList.toggle("as-card", asCard);
    strip.hidden = !(asCard || view.state !== "idle") || (pref.mode === "voice-only" && view.label === "");
  };
  const convo: Turn[] = [
    { role: "user", text: "What's on my plate this afternoon?" },
    { role: "engine", text: "Two things: the design review at 15:00 and Ana's PR, which has been waiting since yesterday." },
    { role: "user", text: "Remind me about the PR after the review." },
    { role: "engine", text: "Done. I'll nudge you at 16:00, right after the review ends." },
  ];

  switch (state) {
    case "thinking": show("request-sent", t0 + 1_500, true); break;
    case "working": show("request-sent", t0 + BUSY_AFTER_MS + 36_000, true); break;
    case "listening": show("listen-start", t0, true); break;
    case "speaking":
      show("speak-start");
      renderConversation(content, convo.slice(0, 2), () => {});
      break;
    case "attention": show("attention", t0, true); break;
    case "answer":
      show(undefined);
      renderConversation(content, convo.slice(0, 2), () => {});
      break;
    case "conversation":
      show(undefined);
      renderConversation(content, convo, () => {});
      break;
    case "app":
      show(undefined);
      mountApp(content, {
        connector_id: "weather",
        tool_name: "forecast",
        title: "Oslo · 3-day forecast",
        html: "<!doctype html><html><body style='font:14px -apple-system,sans-serif;margin:12px'><b>Oslo</b><p>Thu 2° ☁️ · Fri -1° ❄️ · Sat 3° ⛅</p></body></html>",
        csp: { connect_domains: [], resource_domains: [] },
        tool_input: {},
        tool_result: {},
      }, {
        api: { callAppTool: async () => ({ ok: false, error: "gallery" }) as never, openLink: async () => ({ ok: false, error: "gallery" }) as never },
        onDismiss: () => {},
        onLayoutChange: () => {},
        screenHeight: () => 900,
        prefersDark: () => true,
      });
      break;
    case "error":
      show(undefined);
      renderStatus(content, "error", "Can't reach the Engine. Is the daemon running?");
      break;
    default: {
      const m = /^onboarding-(\d)$/.exec(state);
      show(undefined);
      renderOnboarding(content, pref, { onDone: () => {} });
      const steps = m === null ? 0 : Number(m[1]);
      for (let i = 0; i < steps; i++) content.querySelector<HTMLElement>(".ob-next")?.click();
    }
  }
}
