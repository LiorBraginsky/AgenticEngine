/**
 * Dev-only UI gallery (ui-gallery.html): renders one overlay state with fake data so the
 * look can be checked in a browser and screenshotted without Tauri or the daemon.
 *   ?view=panel&look=orb|voice-only&text=…&ask=1&answer=0&keys=ArrowDown,cmdk&theme=light|dark
 *   ?view=companion&state=…&tucked=left|right&theme=light|dark
 *   ?view=pill&look=…&state=listening|hearing|thinking|speaking|loading|muted|error&detail=…&theme=light|dark
 *   ?view=ds&theme=light|dark|system   (redesign v1 tokens + base components)
 *   ?view=avatar&state=…&mood=…&level=0..1&sizes=140,76,32,22&theme=light|dark   (presence/avatar/gallery.ts)
 *   ?view=widget&theme=light|dark|system&state=thinking|working|listening|speaking|attention|answer|conversation|app|approval|error|cards|onboarding-0..5 (languages step: &langs=uk,ru adds languages, &dl=none|mixed|done sets the download states, &add=1 lists the languages to add, &models=1 opens Choose models, &change=stt|en|… a row's menu, &browse=1 its whole catalogue; thinking step: &think=local|anthropic|openai opens that tile's flow)
 *     (cards = answer, approval, app and error stacked, as board R-WGT; onboarding also takes &usage=keyboard|voice|both)
 */
import { mountPresence } from "./presence/render.js";
import { BUSY_AFTER_MS, initialPresence, presenceView, reducePresence, type PresenceEvent } from "./presence/state.js";
import type { PresencePref } from "./presence/prefs.js";
import { renderConversation, type Turn } from "./widgets/conversation.js";
import { OFFLINE_TITLE, renderStatus } from "./widgets/status.js";
import { parseVoiceLanguage } from "./onboarding/language.js";
import type { VoiceModelsApi } from "./onboarding/language-step.js";
import type { ModelState, VoiceModelsView } from "./settings/types.js";
import type { SettingsApiDeps } from "./settings/api.js";
import { renderOnboarding } from "./onboarding/onboarding.js";
import { parseUsage } from "./onboarding/usage.js";
import { mountApp } from "./apps/app-host.js";
import { createPalette } from "./palette/palette.js";
import type { CaptionEvent } from "./voice/captions.js";
import { createPillView, WAVE_BARS } from "./voice/pill-view.js";
import { createCompanionView } from "./voice/companion-view.js";
import { cornerOrbPlace, ORB_WINDOW } from "./palette/corner-orb.js";
import { companionSize } from "./voice/companion.js";
import type { VoiceIndicatorState } from "./voice/voice-controller.js";
import { mountDsGallery } from "./ui/ds-gallery.js";
import { mountAvatarGallery } from "./presence/avatar/gallery.js";
import { applyTheme } from "./ui/ds.js";
import { isDarkTheme } from "./widgets/card-chrome.js";
import { ShowAppArgs, type AppPayload } from "@agentic/protocol";
// The approval card exactly as the daemon builds it (shared builder + the same wire check, fake input).
import { approvalCardArgs, VOICE_HELPERS, VOICE_MODELS } from "@agentic/contracts";

const params = new URLSearchParams(location.search);
const root = document.getElementById("gallery-root");
if (root === null) throw new Error("#gallery-root missing");

function lookPref(look: string | null): PresencePref {
  switch (look) {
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
const themeParam = params.get("theme");
const theme = themeParam === "light" || themeParam === "dark" ? themeParam : "system";

const WEATHER_APP: AppPayload = {
  connector_id: "weather",
  tool_name: "forecast",
  title: "Oslo · 3 days",
  html: "<!doctype html><html><body style='font:14px -apple-system,sans-serif;margin:12px'><b>Oslo</b><p>Thu 2° · Fri -1° · Sat 3°</p></body></html>",
  csp: { connect_domains: [], resource_domains: [] },
  tool_input: {},
  tool_result: {},
};

const APPROVAL_APP: AppPayload = ShowAppArgs.parse(approvalCardArgs({
  id: crypto.randomUUID(),
  connectorName: "Notion",
  toolName: "create_page",
  arguments: { title: "Weekly plan", parent: "Work" },
})).app;

const PILL_STATES: readonly VoiceIndicatorState[] = ["loading", "listening", "hearing", "thinking", "speaking", "muted", "error"];

if (params.get("view") === "ds") {
  mountDsGallery(root, theme);
} else if (params.get("view") === "avatar") {
  mountAvatarGallery(root, params);
} else if (params.get("view") === "pill") {
  // The quick-voice pill as the main window shows it (380×106, quick-voice.ts PILL_*), with the
  // captions a real conversation would give in that state. &theme=light|dark, &frames=0..1 level.
  const t = params.get("theme");
  applyTheme(t === "light" || t === "dark" ? t : "system");
  const frame = el("div", { class: "g-pill-frame" });
  root.appendChild(frame);
  const pill = createPillView(frame, pref, () => {});
  const raw = params.get("state") ?? "listening";
  const state = PILL_STATES.find((s) => s === raw) ?? "listening";
  pill.setState(state, params.get("detail") ?? undefined);
  const script: Record<string, CaptionEvent[]> = {
    hearing: [{ type: "partial", text: "what's on my plate this after…" }],
    thinking: [{ type: "user", text: "What's on my plate this afternoon?" }, { type: "activity", text: "Using Calendar…" }],
    speaking: [
      { type: "user", text: "What's on my plate this afternoon?" },
      { type: "engine", text: "Two things: the design review at 15:00" },
      { type: "engine", text: "and Ana's PR, which has been waiting since yesterday." },
    ],
    muted: [{ type: "user", text: "What's on my plate this afternoon?" }],
  };
  for (const ev of script[state] ?? []) pill.caption(ev);
  if (state === "hearing" || state === "speaking") {
    // A recorded-looking level so the wave is not flat in a still screenshot.
    for (let i = 0; i < WAVE_BARS; i++) pill.setLevel(0.5 + 0.45 * Math.sin(i * 1.7) * Math.cos(i * 0.6), i * 1000);
  }
  const presence = state === "speaking" ? "speak-start" : state === "thinking" ? "request-sent" : state === "muted" || state === "error" ? undefined : "listen-start";
  if (presence !== undefined) {
    const now = Date.now();
    pill.presence.update(presenceView(reducePresence(initialPresence(now), { type: presence }, now), now));
  }
} else if (params.get("view") === "companion") {
  // The companion as the main window shows it (companion.ts): the 140 px orb and its bubble.
  // &state= as for the pill, &tucked=left|right, &theme=light|dark.
  const t = params.get("theme");
  applyTheme(t === "light" || t === "dark" ? t : "system");
  const raw = params.get("state") ?? "listening";
  const state = PILL_STATES.find((s) => s === raw) ?? "listening";
  const frame = el("div", { class: "g-companion-frame" });
  root.appendChild(frame);
  const view = createCompanionView(frame, pref, {
    onOrbClick: () => {},
    onBubble: (shown) => { frame.style.height = `${companionSize(shown).height}px`; },
  });
  view.setState(state, params.get("detail") ?? undefined);
  const script: Record<string, CaptionEvent[]> = {
    hearing: [{ type: "partial", text: "what's on my plate this after…" }],
    thinking: [{ type: "user", text: "What's on my plate this afternoon?" }, { type: "activity", text: "Using Calendar…" }],
    speaking: [
      { type: "user", text: "What's on my plate this afternoon?" },
      { type: "engine", text: "Two things: the design review at 15:00 and Ana's PR, which has been waiting since yesterday." },
    ],
  };
  for (const ev of script[state] ?? []) view.caption(ev);
  const side = params.get("tucked");
  if (side === "left" || side === "right") view.setTucked(side);
  const presence = state === "speaking" ? "speak-start" : state === "thinking" ? "request-sent" : state === "muted" || state === "error" ? undefined : "listen-start";
  if (presence !== undefined) {
    const now = Date.now();
    view.presence.update(presenceView(reducePresence(initialPresence(now), { type: presence }, now), now));
  }
} else if (params.get("view") === "panel") {
  // The palette as main.ts builds it, with fake Engine replies.
  applyTheme(theme);
  const frame = el("div", { class: "g-panel-frame" });
  root.appendChild(frame);
  let busy = false;
  const pal = createPalette(frame, {
    onAsk: (text) => {
      busy = true;
      pal.requestStarted(text);
      pal.setStatus("Thinking…");
      if (params.get("answer") !== "0") {
        pal.answer("Here's a plan for this afternoon:\n\n1. 14:00 — finish the overlay review (45 min)\n2. 15:00 — design sync\n3. 16:00 — Ana's PR, then a short walk.\n\nWant me to block these in your calendar?");
        pal.setStatus("");
        busy = false;
      }
    },
    onCommand: () => {},
    onCopy: () => {},
    busy: () => busy,
  });
  // The corner orb as its own window draws it (orb.html), placed as corner-orb.ts places it.
  frame.style.position = "relative";
  frame.style.marginTop = "96px";
  const corner = el("div", { class: "g-corner-orb" });
  corner.style.cssText = `position:absolute;display:flex;align-items:center;justify-content:center;pointer-events:none;width:${ORB_WINDOW}px;height:${ORB_WINDOW}px;left:${cornerOrbPlace({ x: 0, y: 0, width: 750 }).x}px;top:${cornerOrbPlace({ x: 0, y: 0, width: 750 }).y}px`;
  frame.appendChild(corner);
  const pp = mountPresence(corner, pref, "lg");
  const text = params.get("text") ?? "";
  pal.input.value = text;
  pal.input.dispatchEvent(new Event("input"));
  if (params.get("ask") === "1") {
    pal.handleKey({ key: "Enter" });
    if (params.get("answer") === "0") {
      pp.update({ state: "working", label: "Still working · 0:42", elapsedMs: 42_000 });
      pal.setStatus("Still working · 0:42");
    }
  }
  for (const k of (params.get("keys") ?? "").split(",").filter(Boolean)) {
    pal.handleKey(k === "cmdk" ? { key: "k", metaKey: true } : { key: k });
  }
  pal.focus();
} else {
  applyTheme(theme);
  const state = params.get("state") ?? "thinking";
  const frame = el("div", { class: state.startsWith("onboarding") ? "g-widget-frame g-onboarding" : "g-widget-frame" });
  const host = el("div", { id: "widget-host" });
  const strip = el("div", { id: "presence-strip" });
  const content = el("div", { id: "widget-content" });
  host.append(strip, content);
  frame.appendChild(host);
  root.appendChild(frame);

  const presence = mountPresence(strip, pref);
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
      showApp(content, WEATHER_APP);
      break;
    case "approval":
      show(undefined);
      showApp(content, APPROVAL_APP);
      break;
    case "error":
      show(undefined);
      showOffline(content);
      break;
    case "cards": {
      // Board R-WGT: answer, approval, MCP app and error, one under the other.
      show(undefined);
      content.style.display = "flex";
      content.style.flexDirection = "column";
      content.style.gap = "16px";
      const slot = () => content.appendChild(el("div"));
      renderConversation(slot(), convo.slice(0, 2), () => {});
      showApp(slot(), APPROVAL_APP);
      showApp(slot(), WEATHER_APP);
      showOffline(slot());
      break;
    }
    default: {
      const m = /^onboarding-(\d)$/.exec(state);
      show(undefined);
      // Like the widget: the default until the Engine answers, unless &usage= asks for another.
      const usage = parseUsage(params.get("usage"));
      renderOnboarding(
        content,
        { presence: pref, ...(usage ? { usage } : {}), voiceModels: galleryVoiceModels(params.get("dl") ?? "mixed"), thinking: { api: () => Promise.resolve(galleryEngine()) } },
        { onDone: () => {} },
      );
      const steps = m === null ? 0 : Number(m[1]);
      for (let i = 0; i < steps; i++) content.querySelector<HTMLElement>(".ob-next")?.click();
      // The languages step: wait for the stand-in library's first answer, then add rows and open a picker.
      void Promise.resolve().then(() => {
        for (const l of (params.get("langs") ?? "").split(",")) {
          if (parseVoiceLanguage(l) === undefined) continue;
          content.querySelector<HTMLElement>(".ob-add")?.click();
          content.querySelector<HTMLElement>(`.ob-addlang[data-language="${l}"]`)?.click();
        }
        // &models=1 opens "Choose models"; &change=<row> its short menu; &browse=1 the whole
        // catalogue of that row; &add=1 the list of languages to add.
        if (params.get("models") === "1") content.querySelector<HTMLElement>(".ob-choose")?.click();
        const change = params.get("change");
        if (change !== null && /^[a-z]{2,3}$/.test(change)) content.querySelector<HTMLElement>(`.ob-vrow[data-row="${change}"] .ob-change`)?.click();
        if (params.get("browse") === "1") content.querySelector<HTMLElement>(".ob-browse")?.click();
        if (params.get("add") === "1") content.querySelector<HTMLElement>(".ob-add")?.click();
        const think = params.get("think");
        if (think !== null && /^[a-z]+$/.test(think)) content.querySelector<HTMLElement>(`.ob-prov[data-choice="${think}"]`)?.click();
      });
    }
  }
}

/** A stand-in Engine for the thinking step: no settings to show, two models on this Mac. */
function galleryEngine(): SettingsApiDeps {
  return {
    baseUrl: "http://127.0.0.1:1",
    token: "",
    fetchFn: (url) =>
      Promise.resolve(
        new URL(url).pathname === "/settings/local-models"
          ? new Response(JSON.stringify({ reachable: true, models: ["model-a:4b", "model-b:8b"] }), { status: 200 })
          : new Response("{}", { status: 503 }),
      ),
  };
}

/** A stand-in voice-model library for the languages step: the daemon's catalogue with fixed states. */
function galleryVoiceModels(dl: string): VoiceModelsApi {
  const MB = 1_000_000;
  const states: Record<string, ModelState> = {};
  for (const m of [...VOICE_MODELS, ...VOICE_HELPERS]) {
    const installed: ModelState = { state: "installed", bytes: m.sizeMb * MB };
    const builtin = "source" in m && m.source === undefined;
    states[m.id] = builtin ? { state: "builtin" } : dl === "done" ? installed : { state: "missing", bytes: 0 };
  }
  if (dl === "mixed") {
    states["parakeet-tdt-0.6b-v3"] = { state: "downloading", bytes: 1040 * MB };
    states["kokoro-en"] = { state: "installed", bytes: 345 * MB };
  }
  const view: VoiceModelsView = {
    canDownload: true,
    inUse: [],
    models: VOICE_MODELS.map(({ source, ...m }) => ({ ...m, languages: [...m.languages], ...(source ? { source: { repo: source.repo } } : {}) })),
    helpers: VOICE_HELPERS.map((h) => ({ id: h.id, label: h.label, sizeMb: h.sizeMb, license: h.license })),
    states,
  };
  return {
    load: () => Promise.resolve({ kind: "ok", view }),
    download: (id) => {
      states[id] = { state: "downloading", bytes: 0 };
      return Promise.resolve({ kind: "ok", view });
    },
    // A still picture: no polling.
    setTimer: () => null,
    clearTimer: () => {},
  };
}

function showApp(host: HTMLElement, app: AppPayload): void {
  mountApp(host, app, {
    api: { callAppTool: async () => ({ ok: false, error: "gallery" }) as never, openLink: async () => ({ ok: false, error: "gallery" }) as never },
    onDismiss: () => {},
    onLayoutChange: () => {},
    screenHeight: () => 900,
    prefersDark: () => isDarkTheme(),
  });
}

function showOffline(host: HTMLElement): void {
  renderStatus(host, "error", OFFLINE_TITLE, { restart: async () => "starting" });
}
