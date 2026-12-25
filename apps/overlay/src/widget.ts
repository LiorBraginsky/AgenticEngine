import { listen, emit, emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { activeMonitor } from "./lifecycle/active-monitor.js";
import { makeWindowDraggable } from "./lifecycle/drag-window.js";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { ShowAppArgs } from "@agentic/protocol";
import type { ColorPickerPrimitive, ColorSwatch } from "@agentic/protocol";
import { mountApp, type MountedApp } from "./apps/app-host.js";
import { apiFromDeps } from "./apps/bridge-routing.js";
import { cardColors } from "./apps/card-colors.js";
import { followAppearance, paintWindows } from "./appearance/look.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, setAppearance, withWindowsFill, type AppearancePref } from "./appearance/prefs.js";
import type { ConnectorsApiDeps } from "./connectors/connectors-api.js";
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";
import type { RenderMode } from "./widgets/dismiss-policy.js";
import { renderColorPicker, renderConfirmation } from "./widgets/color-picker.js";
import { EV_CONVERSATION_RESET, renderConversation, type Turn } from "./widgets/conversation.js";
import { allowsMore, stopRow, stopWork } from "./conversation/go-on.js";
import { EV_CANCEL, EV_CARD_ALLOWED, EV_CLEAR, EV_RESULT, EV_RULE_NOTES, EV_RULE_NOTES_GONE, EV_SHOW, EV_SHOW_APP, EV_SHOW_LOADER, EV_SHOW_STATUS, EV_SHOW_TEXT, EV_TEXT_DISMISS, EV_VOICE_FALLBACK, EV_WIDGET_MOVED, WIDGET_LABEL } from "./widgets/events.js";
import { createFallbackCard } from "./voice/fallback.js";
import { daemonCardFeed } from "./widgets/card-feed.js";
import { invoke } from "@tauri-apps/api/core";
import { parseRestartOutcome, renderStatus } from "./widgets/status.js";
import { isDarkTheme } from "./widgets/card-chrome.js";
import type { StatusVariant } from "./widgets/status.js";
import { clampWidgetHeight } from "./lifecycle/measure-height.js";
import {
  initialPresence,
  presenceStripVisible,
  presenceView,
  reducePresence,
  type PresenceEvent,
} from "./presence/state.js";
import { mountPresence } from "./presence/render.js";
import {
  getPresencePref,
  isOnboarded,
  markMemoryAsked,
  markOnboarded,
  parsePresencePref,
  setPresencePref,
  wasMemoryAsked,
} from "./presence/prefs.js";
import { EV_PRESENCE, EV_PRESENCE_LEVEL, EV_PRESENCE_PREF, parsePresenceEvent, parsePresenceLevel } from "./presence/events.js";
import { createLevelDriver, rafClock } from "./presence/level.js";
import { EV_IS_ONBOARDING_OPEN, EV_ONBOARDING_OPEN } from "./onboarding/open-state.js";
import { EV_ONBOARDING_DONE, renderOnboarding, type OnboardingHandle } from "./onboarding/onboarding.js";
import { memoryUnanswered } from "./onboarding/memory-step.js";
import { EV_USAGE_CHOSEN, parseUsage } from "./onboarding/usage.js";
import { loadSettings, loadVoiceModels, requestVoiceDownload } from "./settings/api.js";
import { backoffCeilingMs } from "./ws/backoff.js";
import { DEFAULT_USAGE, type MainWay } from "./settings/types.js";
import { OutboxItem, postCardEvent, type CardEvent, type CardEventResult, type ProactiveAction } from "./proactive/api.js";
import { renderProactiveCard } from "./proactive/card.js";
import { isTaskItem, renderTaskNews, type TaskCardHandlers } from "./proactive/task-card.js";
import { createTasksApi } from "./tasks/api.js";
import { createEventQueue, teardownEffects } from "./proactive/order.js";
import { EV_PROACTIVE_ACTION, EV_PROACTIVE_ACTION_DONE, EV_PROACTIVE_CLOSED, EV_PROACTIVE_DROP, EV_PROACTIVE_REFUSED, EV_PROACTIVE_SHOWN, EV_SHOW_PROACTIVE } from "./proactive/events.js";
import { RuleNotice, type WindowFill, type WindowKind } from "@agentic/contracts";
import { answerRule } from "./rules/api.js";
import { createRuleNotes } from "./rules/notes.js";
import { background, noteBackgroundFailures } from "./lifecycle/background.js";
import { noteEvent } from "./lifecycle/note-event.js";

noteBackgroundFailures(() => noteEvent(invoke, "background-failed"));

let currentMode: Exclude<RenderMode, "confirmation"> | "onboarding" | "proactive" | undefined;

let activeApp: MountedApp | undefined;

let teardownContent: (() => void) | undefined;

function render(mode: NonNullable<typeof currentMode>, draw: () => (() => void) | void): void {
  clearContent();
  currentMode = mode;
  content.dataset["window"] = "cards" satisfies WindowKind;
  teardownContent = draw() ?? undefined;
  resizeToContent();
}

function clearContent(): void {
  const teardown = teardownContent;
  teardownContent = undefined;
  teardown?.();
}

async function connectorsDeps(): Promise<ConnectorsApiDeps> {
  let token = "";
  try { token = await readAuthToken(); } catch { token = ""; }
  return { fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token };
}
const appApi = apiFromDeps(connectorsDeps);

function dismissApp(): void {
  if (currentMode !== "app") return;
  clearContent();
  content.replaceChildren();
  currentMode = undefined;
  background(emit(EV_TEXT_DISMISS), "widget");
}

function requireEl(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Required DOM element #${id} not found`);
  return el;
}
const host: HTMLElement = requireEl("widget-host");
const content: HTMLElement = requireEl("widget-content");
const strip: HTMLElement = requireEl("presence-strip");

makeWindowDraggable(host, {
  async position() {
    const w = getCurrentWindow();
    const [p, sf] = await Promise.all([w.outerPosition(), w.scaleFactor()]);
    return { x: p.x / sf, y: p.y / sf };
  },
  moveTo(x, y) {
    void getCurrentWindow().setPosition(new LogicalPosition(x, y)).catch(() => {});
  },
  moved() {
    if (currentMode !== "onboarding") emitTo("main", EV_WIDGET_MOVED).catch(() => {});
  },
});

let presencePref = getPresencePref(localStorage);
const presence = mountPresence(strip, presencePref);
let presenceModel = initialPresence(Date.now());
let presenceTick: ReturnType<typeof setInterval> | undefined;
let onboarding: OnboardingHandle | undefined;

function renderPresence(): void {
  const view = presenceView(presenceModel, Date.now());
  const loaderMode = currentMode === "loader";
  strip.classList.toggle("as-card", loaderMode);
  const wasHidden = strip.hidden;
  strip.hidden = !presenceStripVisible(view, presencePref.mode === "voice-only", loaderMode);
  presence.update(view);
  if (wasHidden && !strip.hidden) presence.wake();
}
window.addEventListener("focus", () => presence.wake());

function presenceEvent(event: PresenceEvent): void {
  const before = presenceModel.state;
  presenceModel = reducePresence(presenceModel, event, Date.now());
  if (currentMode === "loader" && presenceModel.state !== "thinking") currentMode = undefined;
  renderPresence();
  if (presenceModel.state === "thinking" && presenceTick === undefined) {
    presenceTick = setInterval(renderPresence, 1000);
  } else if (presenceModel.state !== "thinking" && presenceTick !== undefined) {
    clearInterval(presenceTick);
    presenceTick = undefined;
  }
  if (before !== presenceModel.state) resizeToContent();
}

let appearance = getAppearance(localStorage);
let pickedFill: WindowFill | undefined;
function paint(): void {
  paintWindows((pickedFill === undefined ? appearance : withWindowsFill(appearance, pickedFill)).color);
  activeApp?.refreshLook();
}
function wear(stored: AppearancePref): void {
  appearance = stored;
  onboarding?.setSettings({ fill: stored.color.fills.windows });
  paint();
  if (currentMode === "onboarding") resizeToContent();
}
followAppearance(wear);
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => activeApp?.refreshLook());

const conversation = daemonCardFeed(connectorsDeps);
const drawConversation = (turns: readonly Turn[]): void => renderConversation(content, turns, () => { background(emit(EV_TEXT_DISMISS), "widget"); });

const WIDGET_WIDTH_LOGICAL = 360;
const ONBOARDING_WIDTH_LOGICAL = 496;
const ONBOARDING_TOP = 0.18;
function wearGlass(on: boolean): Promise<unknown> {
  if (on === (host.dataset["glass"] !== undefined)) return Promise.resolve();
  if (on) host.dataset["glass"] = "";
  else delete host.dataset["glass"];
  return invoke("set_window_bare", { bare: !on }).catch(() => {});
}
const widgetWidth = (): number => (currentMode === "onboarding" ? ONBOARDING_WIDTH_LOGICAL : WIDGET_WIDTH_LOGICAL);

function resizeToContent(): void {
  requestAnimationFrame(() => {
    const TEXT_CARD_CHROME_PX = 58;
    const HOST_SHELL_PX = host.dataset["glass"] === undefined ? 24 : 0;

    const contentEl = content.querySelector<HTMLElement>(".text-reply-content");
    const stepEl = content.querySelector<HTMLElement>(".ob-body");
    const stripPx = (strip.hidden ? 0 : Math.ceil(strip.getBoundingClientRect().height) + 8) + Math.ceil(requireEl("rule-notes-root").getBoundingClientRect().height);

    let fullContent: number;
    if (contentEl !== null) {
      contentEl.style.maxHeight = "";
      fullContent = contentEl.scrollHeight + TEXT_CARD_CHROME_PX + HOST_SHELL_PX + stripPx;
    } else {
      const scrolledAway = stepEl?.classList.contains("ob-scrolls") === true ? stepEl.scrollHeight - stepEl.clientHeight : 0;
      fullContent = host.scrollHeight + HOST_SHELL_PX + scrolledAway;
    }

    const screenH = window.screen.availHeight || window.innerHeight || 800;
    const h = clampWidgetHeight(fullContent, screenH, currentMode === "onboarding" ? 1 - ONBOARDING_TOP : undefined);
    background(getCurrentWindow().setSize(new LogicalSize(widgetWidth(), h)), "widget");

    if (contentEl !== null && fullContent > h) {
      const scrollArea = h - TEXT_CARD_CHROME_PX - HOST_SHELL_PX - stripPx;
      contentEl.style.maxHeight = `${Math.max(scrollArea, 0)}px`;
    }
    if (stepEl !== null) {
      stepEl.style.maxHeight = fullContent > h ? `${stepEl.scrollHeight - (fullContent - h)}px` : "";
      const scrolled = stepEl.classList.contains("ob-scrolls");
      stepEl.classList.toggle("ob-scrolls", fullContent > h);
      const { activeElement } = document;
      if (!scrolled && fullContent > h && activeElement !== null && stepEl.contains(activeElement)) activeElement.scrollIntoView({ block: "nearest" });
    }
  });
}

background(listen(EV_CLEAR, () => {
  if (currentMode === "onboarding") return;
  clearContent();
  content.replaceChildren();
  currentMode = undefined;
  presenceEvent({ type: "settled" });
  resizeToContent();
}), "widget");

const ruleNotes = createRuleNotes({
  answer: async (body) => answerRule(await connectorsDeps(), body),
  onChange: resizeToContent,
  onEmpty: () => background(emitTo("main", EV_RULE_NOTES_GONE, { onboarding: currentMode === "onboarding" }), "widget"),
});
requireEl("rule-notes-root").append(ruleNotes.element);
background(listen<{ notices?: unknown }>(EV_RULE_NOTES, (event) => {
  const parsed = RuleNotice.array().safeParse(event.payload?.notices);
  if (parsed.success) ruleNotes.add(parsed.data);
}), "widget");
background(listen<{ model?: unknown }>(EV_VOICE_FALLBACK, (event) => {
  const model = event.payload?.model;
  if (typeof model !== "string") return;
  background(ruleNotes.addCard(model, (leave) => createFallbackCard(model, {
    load: async () => loadVoiceModels(await connectorsDeps()),
    retry: async (m) => requestVoiceDownload(await connectorsDeps(), m),
    leave,
    onChange: resizeToContent,
  })).then((added) => {
    if (!added && ruleNotes.empty) background(emitTo("main", EV_RULE_NOTES_GONE, { onboarding: currentMode === "onboarding" }), "widget");
  }), "widget");
}), "widget");

background(listen<{ picker: ColorPickerPrimitive }>(EV_SHOW, (event) => {
  finishOnboardingIfOpen();
  render("picker", () => {
    presenceEvent({ type: "content-shown" });
    document.body.focus();

    renderColorPicker(content, event.payload.picker, {
      onPick: (picked: ColorSwatch) => {
        renderConfirmation(content, picked);
        resizeToContent();
        background(emit(EV_RESULT, picked), "widget");
      },
      onCancel: () => { background(emit(EV_CANCEL), "widget"); },
    });
  });
}), "widget");

background(listen<{ content: string }>(EV_SHOW_TEXT, (event) => {
  finishOnboardingIfOpen();
  const turns = conversation.textShown(String(event.payload.content));
  if (currentMode === "app" && activeApp !== undefined) {
    activeApp.setText(String(event.payload.content));
    presenceEvent({ type: "content-shown" });
    resizeToContent();
    return;
  }
  render("text", () => {
    document.body.focus();
    drawConversation(turns);
    presenceEvent({ type: "content-shown" });
  });
  background(conversation.refresh().then((t) => { if (t !== undefined && currentMode === "text") { drawConversation(t); resizeToContent(); } }), "widget");
}), "widget");

background(listen<{ prompt?: unknown; goesOn?: unknown }>(EV_SHOW_LOADER, (event) => {
  finishOnboardingIfOpen();
  render("loader", () => {
    conversation.requestSent(event.payload?.prompt);
    content.replaceChildren(...(event.payload?.goesOn === true ? [stopRow(() => background(connectorsDeps().then(stopWork), "widget"))] : []));
    presenceEvent({ type: "request-sent" });
  });
}), "widget");

background(listen(EV_CONVERSATION_RESET, () => {
  conversation.reset();
  presenceEvent({ type: "settled" });
}), "widget");

background(listen<unknown>(EV_PRESENCE, (event) => {
  const parsed = parsePresenceEvent(event.payload);
  if (parsed !== undefined) presenceEvent(parsed);
}), "widget");

const pushLevel = createLevelDriver((v) => presence.setLevel(v), rafClock);
background(listen<unknown>(EV_PRESENCE_LEVEL, (event) => {
  const v = parsePresenceLevel(event.payload);
  if (v !== undefined) pushLevel(v);
}, { target: WIDGET_LABEL }), "widget");

background(listen<unknown>(EV_PRESENCE_PREF, (event) => {
  presencePref = parsePresencePref(event.payload);
  presence.setPref(presencePref);
  if (currentMode === "onboarding") onboarding?.setPref(presencePref);
  renderPresence();
  resizeToContent();
}), "widget");

background(listen<{ variant: StatusVariant; message: string; offline?: boolean }>(EV_SHOW_STATUS, (event) => {
  const { variant, message } = event.payload;
  const offline = event.payload.offline === true
    ? { restart: async () => parseRestartOutcome(await invoke<unknown>("restart_daemon")), onLayoutChange: resizeToContent }
    : undefined;
  finishOnboardingIfOpen();
  render(variant, () => {
    renderStatus(content, variant, message, offline);
    presenceEvent({ type: "settled" });
  });
}), "widget");

background(listen<unknown>(EV_SHOW_APP, (event) => {
  const parsed = ShowAppArgs.safeParse(event.payload);
  if (!parsed.success) return;
  finishOnboardingIfOpen();
  render("app", () => {
    document.body.focus();
    const app = mountApp(content, parsed.data.app, {
      api: appApi,
      onDismiss: dismissApp,
      onAnswered: (tool) => {
        dismissApp();
        if (allowsMore(tool)) background(emit(EV_CARD_ALLOWED), "widget");
      },
      onLayoutChange: resizeToContent,
      screenHeight: () => window.screen.availHeight || window.innerHeight || 800,
      prefersDark: () => isDarkTheme(),
      cardColors: () => cardColors(appearance.color, isDarkTheme()),
    });
    activeApp = app;
    presenceEvent({ type: "content-shown" });
    return () => {
      app.destroy();
      if (activeApp === app) activeApp = undefined;
    };
  });
}), "widget");

const cardEvent = createEventQueue<CardEvent, CardEventResult>(async (id, ev) => postCardEvent(await connectorsDeps(), id, ev), "failed");
let closingByUser = false;
let actionRunning = false;
function closeProactive(): void {
  if (currentMode !== "proactive") return;
  closingByUser = true;
  clearContent();
  closingByUser = false;
  currentMode = undefined;
  content.replaceChildren();
  presenceEvent({ type: "settled" });
}
let actionReq = 0;
const actionWaits = new Map<number, (ok: boolean) => void>();
const ACTION_WAIT_MS = 15_000;
background(listen<unknown>(EV_PROACTIVE_ACTION_DONE, (event) => {
  const p = event.payload as { req?: unknown; ok?: unknown } | null;
  if (typeof p?.req !== "number") return;
  actionWaits.get(p.req)?.(p.ok === true);
  actionWaits.delete(p.req);
}), "widget");
function runProactiveAction(action: ProactiveAction): Promise<boolean> {
  const req = ++actionReq;
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      actionWaits.delete(req);
      resolve(false);
    }, ACTION_WAIT_MS);
    actionWaits.set(req, (ok) => {
      clearTimeout(timer);
      resolve(ok);
    });
    emitTo("main", EV_PROACTIVE_ACTION, { req, action }).catch(() => actionWaits.get(req)?.(false));
  });
}
const droppedProactive = new Set<number>();
let proactiveOnScreen: { token: number; id: string } | undefined;
background(listen<unknown>(EV_SHOW_PROACTIVE, (event) => {
  const payload = event.payload as { item?: unknown; token?: unknown } | null;
  const token = typeof payload?.token === "number" ? payload.token : -1;
  if (droppedProactive.delete(token)) return;
  const parsed = OutboxItem.safeParse(payload?.item);
  if (!parsed.success) {
    background(emitTo("main", EV_PROACTIVE_CLOSED, { token }), "widget");
    return;
  }
  const item = parsed.data;
  if (currentMode === "onboarding") {
    background(emitTo("main", EV_PROACTIVE_REFUSED, { token }), "widget");
    return;
  }
  render("proactive", () => {
    const handlers: TaskCardHandlers = {
      task: async (id) => {
        const loaded = await createTasksApi(await connectorsDeps()).view(id);
        return loaded.kind === "ok" ? loaded.reply : undefined;
      },
      openFile: async (id) => {
        actionRunning = true;
        try {
          return await createTasksApi(await connectorsDeps()).openFile(id);
        } finally {
          actionRunning = false;
        }
      },
      event: (ev) => cardEvent(item.id, ev),
      action: async (a) => {
        actionRunning = true;
        try {
          return await runProactiveAction(a);
        } finally {
          actionRunning = false;
        }
      },
      close: closeProactive,
      onLayoutChange: resizeToContent,
    };
    if (isTaskItem(item)) renderTaskNews(content, item, handlers);
    else renderProactiveCard(content, item, handlers);
    proactiveOnScreen = { token, id: item.id };
    presenceEvent({ type: "attention" });
    background(emitTo("main", EV_PROACTIVE_SHOWN, { token }), "widget");
    background(cardEvent(item.id, "shown"), "widget");
    return () => {
      proactiveOnScreen = undefined;
      const { withdraw, requeue } = teardownEffects({ closingByUser, actionRunning });
      if (withdraw) background(cardEvent(item.id, "withdrawn"), "widget");
      background(emitTo("main", EV_PROACTIVE_CLOSED, { token, requeue }), "widget");
    };
  });
}), "widget");
background(listen<unknown>(EV_PROACTIVE_DROP, (event) => {
  const token = (event.payload as { token?: unknown } | null)?.token;
  if (typeof token !== "number") return;
  if (proactiveOnScreen?.token === token && currentMode === "proactive") {
    const id = proactiveOnScreen.id;
    background(cardEvent(id, "withdrawn"), "widget");
    closeProactive();
  } else if (proactiveOnScreen?.token !== token) {
    droppedProactive.add(token);
  }
}), "widget");

document.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape") {
    if (currentMode === "text") {
      background(emit(EV_TEXT_DISMISS), "widget");
    } else if (currentMode === "app") {
      dismissApp();
    } else if (currentMode === "picker") {
      background(emit(EV_CANCEL), "widget");
    } else if (currentMode === "proactive") {
      const id = content.querySelector<HTMLElement>("[data-proactive-id]")?.dataset["proactiveId"];
      if (id !== undefined) background(cardEvent(id, "dismissed"), "widget");
      closeProactive();
    }
  }
});

function completeOnboarding(): void {
  emitTo("main", EV_ONBOARDING_OPEN, false).catch(() => {});
  presencePref = setPresencePref(localStorage, presencePref);
  markOnboarded(localStorage);
  presence.setPref(presencePref);
  background(emit(EV_PRESENCE_PREF, presencePref), "widget");
  const r = onboarding?.result();
  if (r?.fill !== undefined) {
    pickedFill = undefined;
    wear(setAppearance(localStorage, withWindowsFill(appearance, r.fill)));
    background(emit(EV_APPEARANCE_PREF, appearance), "widget");
  }
  if (r !== undefined && (r.usage !== undefined || r.hotkeys !== undefined || r.voice !== undefined || r.memory !== undefined || r.fill !== undefined)) {
    emitTo("main", EV_USAGE_CHOSEN, { usage: r.usage, voiceOff: r.voiceOff, hotkeys: r.hotkeys, voice: r.voice, memory: r.memory, fill: r.fill }).catch(() => {});
  }
}

function finishOnboardingIfOpen(): void {
  if (currentMode !== "onboarding") return;
  completeOnboarding();
  onboarding?.destroy();
  background(wearGlass(false), "widget");
}

async function loadOnboardingSettings(): Promise<void> {
  for (let attempt = 0; attempt < 8 && currentMode === "onboarding"; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, backoffCeilingMs(attempt - 1, 500, 30_000)));
    const r = await loadSettings(await connectorsDeps());
    if (currentMode !== "onboarding") return;
    if (r.kind === "unreachable") continue;
    if (r.kind !== "ok") return;
    const { usage, hotkeys, voice, memory, appearance: stored } = r.view.settings;
    if (stored) wear(parseAppearance(stored));
    onboarding?.setSettings({
      usage: parseUsage(usage) ?? DEFAULT_USAGE,
      voice: { stt: voice.stt, voices: { ...voice.tts.languages } },
      voiceOn: voice.enabled,
      ...(hotkeys ? { hotkeys } : {}),
      ...(memory ? { memory } : {}),
    });
    return;
  }
}

async function askAboutMemoryOnce(): Promise<void> {
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, backoffCeilingMs(attempt - 1, 500, 30_000)));
    const r = await loadSettings(await connectorsDeps());
    if (r.kind === "unreachable") continue;
    if (r.kind !== "ok" || currentMode !== undefined || !memoryUnanswered(r.view.settings.memory)) return;
    return showOnboarding("memory");
  }
}

async function showOnboarding(only?: "memory"): Promise<void> {
  currentMode = "onboarding";
  content.dataset["window"] = "windows" satisfies WindowKind;
  emitTo("main", EV_ONBOARDING_OPEN, true).catch(() => {});
  onboarding?.destroy();
  const glass = wearGlass(true);
  const voiceModels = {
    load: async () => loadVoiceModels(await connectorsDeps()),
    download: async (model: string) => requestVoiceDownload(await connectorsDeps(), model),
  };
  onboarding = renderOnboarding(content, { presence: presencePref, fill: appearance.color.fills.windows, voiceModels, thinking: { api: connectorsDeps }, ...(only !== undefined ? { only } : {}) }, {
    onPrefChange: (p) => {
      presencePref = p;
      presence.setPref(p);
    },
    onFill: (fill) => {
      if (currentMode !== "onboarding") return;
      pickedFill = fill;
      paint();
    },
    onDone: () => {
      if (currentMode !== "onboarding") return;
      const way: MainWay = onboarding?.opens() ?? "keyboard";
      completeOnboarding();
      markMemoryAsked(localStorage);
      currentMode = undefined;
      onboarding?.destroy();
      content.replaceChildren();
      background(getCurrentWindow().setSize(new LogicalSize(WIDGET_WIDTH_LOGICAL, 200)), "widget");
      background(getCurrentWindow().hide().finally(() => {
        if (currentMode === "onboarding") return;
        const off = wearGlass(false);
        if (currentMode !== undefined || !ruleNotes.empty) resizeToContent();
        return off;
      }), "widget");
      if (only === undefined) emitTo("main", EV_ONBOARDING_DONE, { way }).catch(() => {});
    },
    onRender: resizeToContent,
    onVoice: (voice, way) => {
      emitTo("main", EV_USAGE_CHOSEN, { ...way, voice }).catch(() => {});
    },
  });
  background(loadOnboardingSettings(), "widget");
  const win = getCurrentWindow();
  try {
    const monitor = await activeMonitor();
    if (currentMode !== "onboarding") return;
    if (monitor !== null) {
      const sf = monitor.scaleFactor;
      const x = monitor.workArea.position.x / sf + (monitor.workArea.size.width / sf - ONBOARDING_WIDTH_LOGICAL) / 2;
      const y = monitor.workArea.position.y / sf + (monitor.workArea.size.height / sf) * ONBOARDING_TOP;
      await win.setPosition(new LogicalPosition(Math.round(x), Math.round(y)));
    }
  } catch {
  }
  await glass;
  if (currentMode !== "onboarding") return;
  await win.setAlwaysOnTop(true);
  await win.show();
}

background(listen(EV_IS_ONBOARDING_OPEN, () => {
  if (currentMode === "onboarding") emitTo("main", EV_ONBOARDING_OPEN, true).catch(() => {});
}), "widget");

renderPresence();
if (!isOnboarded(localStorage)) background(showOnboarding(), "widget");
else if (!wasMemoryAsked(localStorage)) background(askAboutMemoryOnce(), "widget");
