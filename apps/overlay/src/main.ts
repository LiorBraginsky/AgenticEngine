import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createCornerOrb, ORB_LABEL } from "./palette/corner-orb.js";
import { makePaletteDraggable, paletteRect } from "./palette/palette-window.js";
import { orbWindowLink } from "./palette/orb-pose.js";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo, listen } from "@tauri-apps/api/event";
import { browserSocket } from "./ws/browser-socket.js";
import type { ToolCallContext } from "./ws/session-client.js";
import { ConnectionManager } from "./ws/connection-manager.js";
import type { AppPayload, ColorSwatch } from "@agentic/protocol";
import { HideScheduler } from "./lifecycle/hide-scheduler.js";
import { CLOSE_AFTER_REPLY_MS, closesWindow } from "./lifecycle/close-on-request.js";
import { createHeldClose } from "./lifecycle/held-close.js";
import { statusForEndReason } from "./lifecycle/session-end-reason.js";
import { OFFLINE_TITLE, type StatusVariant } from "./widgets/status.js";
const OFFLINE_CARD_MS = 12_000;
import { createPalette } from "./palette/palette.js";
import { createDaemonFeed } from "./conversation/daemon-feed.js";
import { controlsNow, stopWork, untilFree } from "./conversation/go-on.js";
import { forgetFact } from "./memory/memory-write.js";
import { joinMarkers } from "./conversation/feed-markers.js";
import { ritualMarkers } from "./rituals/feed-markers.js";
import { mountVoice, type MountedVoice } from "./voice/mount.js";
import { engineVoiceOn } from "./voice/auto-enable.js";
import { mountQuickVoice, type QuickVoice } from "./voice/quick-voice-mount.js";
import { turnVoiceOn } from "./voice/voice-off.js";
import { downloadSize, downloadWords } from "./voice/voice-missing.js";
import { initialPresence, presenceView, reducePresence, type PresenceEvent } from "./presence/state.js";
import { isContent, isPassing, type RenderMode } from "./widgets/dismiss-policy.js";
import { answerInline, outcomeInline, shownInPill } from "./palette/routing.js";
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";
import { getPresencePref, hasLocalPresence, parsePresencePref, setPresencePref, type PresencePref } from "./presence/prefs.js";
import { EV_PRESENCE, EV_PRESENCE_LEVEL, EV_PRESENCE_PREF, parsePresenceEvent, parsePresenceLevel } from "./presence/events.js";
import { createLevelDriver, createLevelRoute, rafClock } from "./presence/level.js";
import { PresenceSync, readEnginePresence, writeEnginePresence } from "./presence/engine-sync.js";
import { EV_CONVERSATION_RESET } from "./widgets/conversation.js";
import { EV_CANCEL, EV_CARD_ALLOWED, EV_OPEN_MODELS, EV_RESULT, EV_SHOW, EV_SHOW_APP, EV_SHOW_LOADER, EV_SHOW_STATUS, EV_SHOW_TEXT, EV_TEXT_DISMISS, modelsSection, type ModelsSection, WIDGET_LABEL } from "./widgets/events.js";
import { createWidgetWindow } from "./widgets/window.js";
import { EV_ONBOARDING_DONE } from "./onboarding/onboarding.js";
import { watchOnboardingOpen } from "./onboarding/open-state.js";
import { saveChosenUsage } from "./onboarding/usage-saver.js";
import { createSerial, goOnThisMonth } from "./settings/api.js";
import { applyTheme, icon } from "./ui/ds.js";
import { noteEvent } from "./lifecycle/note-event.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, setAppearance, type AppearancePref } from "./appearance/prefs.js";
import { paintWindows } from "./appearance/look.js";
import { readEngineAppearance, writeEnginePill } from "./appearance/engine.js";
import { cardAction } from "./proactive/card-action.js";
import { createTell } from "./proactive/tell.js";
import { createProactiveHost, type ProactiveHost } from "./proactive/host.js";
import { mountRuleNotes } from "./rules/host.js";
import { createRitualsApi } from "./rituals/api.js";
import { createRitualsPanel } from "./rituals/panel.js";
import { tasksInPalette } from "./tasks/main-side.js";
import { mountModelSwitch } from "./palette/model-switch.js";
import { createPaletteMemory } from "./palette/memory-view.js";
import { openLink } from "./connectors/connectors-api.js";
import { background, noteBackgroundFailures } from "./lifecycle/background.js";

noteBackgroundFailures(() => noteEvent(invoke, "background-failed"));
const authToken = await readAuthToken();

const connection = new ConnectionManager(browserSocket, authToken);
connection.connect();

function getElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Required DOM element #${id} not found`);
  return el as T;
}

let presencePref = getPresencePref(localStorage);
let quick: QuickVoice | undefined = undefined;

applyTheme(getAppearance(localStorage).theme);
paintWindows(getAppearance(localStorage).color);
const voiceRef: { current?: MountedVoice } = {};
const ritualsApi = createRitualsApi({ fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: () => authToken.trim() });
const ritualsPanel = createRitualsPanel({
  api: ritualsApi,
  startRitual: (runId) => background(startRitual(runId), "main"),
  copy: (text) => { navigator.clipboard.writeText(text).catch(() => {}); },
});
const memoryApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: authToken.trim() };
const tasksSide = tasksInPalette(memoryApi, { palette: () => palette, visible: () => paletteVisible, show: openPaletteForCard, leave: leavePalette });
const palette = createPalette(getElement<HTMLElement>("palette-host"), {
  rituals: ritualsPanel,
  tasks: tasksSide,
  feed: createDaemonFeed(memoryApi),
  memoryActions: { undo: async (factId) => ["ok", "stale"].includes((await forgetFact(memoryApi, factId)).kind), openLink: (url) => background(openLink(memoryApi, url), "main") },
  markers: joinMarkers(ritualMarkers(() => ritualsApi.view()), tasksSide.markers),
  memory: (exit) => createPaletteMemory({ api: memoryApi, exit, hostKey: (e) => hostKey(e), markers: ritualMarkers(() => ritualsApi.view()),
    openWindow: () => openOutside("memory"), openSettings: () => openOutside("settings") }),
  onAsk: (text) => background(submitText(text), "main"),
  onCommand: (id) => {
    switch (id) {
      case "claude": {
        const v = voiceRef.current;
        v?.setTarget(v.target === "claude_code" ? "engine" : "claude_code");
        break;
      }
      case "settings": openOutside("settings"); break;
      case "model": background(modelSwitch.open(), "main"); break;
      case "hide": background(leavePalette(), "main"); break;
    }
  },
  onCopy: (text) => { navigator.clipboard.writeText(text).catch(() => {}); },
  talkingToClaudeCode: () => voiceRef.current?.target === "claude_code",
  busy: () => inFlight,
  stop: () => stopWork(memoryApi),
});
const input = palette.input;
let orbHandle: WebviewWindow | null = null;
const orbWindow = async (): Promise<WebviewWindow | null> => (orbHandle ??= await WebviewWindow.getByLabel(ORB_LABEL));
const cornerOrb = createCornerOrb({
  paletteRect,
  moveTo: async (x, y) => { await (await orbWindow())?.setPosition(new LogicalPosition(x, y)); },
  raise: async () => { await (await orbWindow())?.setAlwaysOnTop(true); },
  show: async () => { await (await orbWindow())?.show(); },
  hide: async () => { await (await orbWindow())?.hide(); },
  ...orbWindowLink(),
  enabled: () => presencePref.mode !== "voice-only",
});

makePaletteDraggable(palette, { open: () => paletteVisible, orb: cornerOrb, dropped: (at) => quick?.paletteDropped(at) });

function applyPanelPresence(p: PresencePref): void {
  presencePref = p;
  emitTo(ORB_LABEL, EV_PRESENCE_PREF, p).catch(() => {});
  cornerOrb.refresh();
  quick?.setPref(p);
  palette.refresh();
}
applyPanelPresence(presencePref);

let palettePresence = initialPresence(Date.now());
let paletteTick: ReturnType<typeof setInterval> | undefined;
function paintPalettePresence(): void {
  const view = presenceView(palettePresence, Date.now());
  quick?.presence(view);
  palette.setStatus(view.label);
}
function tickPalette(): void {
  paintPalettePresence();
  const asked = sessionToken;
  if (paletteVisible && inFlight) background(controlsNow(memoryApi).then((on) => { if (asked === sessionToken) palette.mayStop(on); }), "main");
}
function palettePresenceEvent(event: PresenceEvent): void {
  palettePresence = reducePresence(palettePresence, event, Date.now());
  paintPalettePresence();
  if (palettePresence.state === "thinking") paletteTick ??= setInterval(tickPalette, 1000);
  else if (paletteTick !== undefined) { clearInterval(paletteTick); paletteTick = undefined; }
}

const VOICE_EVENTS = new Set(["listen-start", "listen-stop", "speak-start", "speak-end"]);
background(listen<unknown>(EV_PRESENCE, (event) => {
  const e = parsePresenceEvent(event.payload);
  if (e !== undefined && VOICE_EVENTS.has(e.type)) palettePresenceEvent(e);
}), "main");
const pushPaletteLevel = createLevelDriver(createLevelRoute({
  orbVisible: () => cornerOrb.visible, toVoice: (level) => quick?.setLevel(level),
  toOrb: (level) => { emitTo(ORB_LABEL, EV_PRESENCE_LEVEL, { level }).catch(() => {}); },
}), rafClock);
background(listen<unknown>(EV_PRESENCE_LEVEL, (event) => {
  const v = parsePresenceLevel(event.payload);
  if (v !== undefined) pushPaletteLevel(v);
}, { target: "main" }), "main");

let paletteVisible = false;
let hiddenAt = 0;
function markPaletteHidden(): void {
  palette.hidden();
  paletteVisible = false;
  hiddenAt = Date.now();
  cornerOrb.hide();
  closeScheduler.paletteHidden();
}
background(listen("panel-hidden", () => {
  if (voiceRef.current?.active === true) voiceRef.current.stop();
  markPaletteHidden();
  quick?.paletteHidden();
  const unseen = () => inFlight && !paletteVisible && lastRenderKind === undefined;
  if (unseen()) background(controlsNow(memoryApi).then((on) => { if (on && unseen()) showLoader(undefined, true); }), "main");
}), "main");
const POP_TO_ROOT_MS = 90_000;

const settingsApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: authToken.trim() };
const settingsWrite = createSerial();
const modelSwitch = mountModelSwitch({ api: settingsApi, palette, write: settingsWrite, openSettings: () => openOutside("settings") });
const presenceSync = new PresenceSync({
  read: () => readEnginePresence(settingsApi),
  write: (p) => settingsWrite(() => writeEnginePresence(settingsApi, p)),
  local: () => presencePref,
  hadLocalChoice: hasLocalPresence(localStorage),
  applyFromEngine: (p) => {
    applyPanelPresence(setPresencePref(localStorage, p));
    emitTo(WIDGET_LABEL, EV_PRESENCE_PREF, p).catch(() => {});
  },
});

saveChosenUsage(settingsApi, settingsWrite);
background(listen<unknown>(EV_PRESENCE_PREF, (event) => {
  const p = parsePresencePref(event.payload);
  const fromEngine = (event.payload as { source?: unknown } | null)?.source === "engine";
  if (fromEngine) {
    presenceSync.engineSaved(p);
  } else {
    applyPanelPresence(p);
    background(presenceSync.choose(p), "main");
  }
}, { target: "main" }), "main");
background(presenceSync.pull(), "main");

async function hidePanel(): Promise<void> {
  if (quick?.isPill === true) return;
  if (voiceRef.current?.active === true) return;
  markPaletteHidden();
  if (quick?.paletteHidden() !== true) await invoke("hide_panel");
}
async function leavePalette(): Promise<void> {
  if (quick?.isPill === true) return;
  if (voiceRef.current?.active === true) quick?.open();
  else await hidePanel().catch(() => {});
}
const openOutside = (label: "settings" | "memory", section?: ModelsSection): void => background(leavePalette().then(() => invoke("open_window", { label, ...(section !== undefined ? { section } : {}) })), "main");

let activeCtx: ToolCallContext | undefined;
let pickerSettled = false;

let lastRenderKind: Exclude<RenderMode, "confirmation"> | undefined;

const widgetWindow = createWidgetWindow({ quick: () => quick, onHide: () => { proactive?.drop(); if (isPassing(lastRenderKind)) lastRenderKind = undefined; }, held: () => ruleNotes.inWidget() });
let proactive: ProactiveHost | undefined = undefined;
const onboardingOpen = watchOnboardingOpen(WIDGET_LABEL);
const ruleNotes = mountRuleNotes({ api: settingsApi, palette: palette.root, paletteOpen: () => paletteVisible, widget: widgetWindow, widgetInUse: () => (lastRenderKind !== undefined && lastRenderKind !== "cancelled") || proactive?.showing === true });

function onToolCall(ctx: ToolCallContext, fromPalette: boolean): void {
  activeCtx = ctx;
  pickerSettled = false;
  lastRenderKind = "picker";
  background(fromPalette ? leavePalette() : hidePanel(), "main");
  emitTo(WIDGET_LABEL, EV_SHOW, { picker: ctx.picker }).catch(() => {});
  widgetWindow.show().catch(() => {});
}

function onShowText(content: string, fromPalette: boolean): void {
  if (lastRenderKind !== "app") lastRenderKind = "text";
  background(fromPalette ? leavePalette() : hidePanel(), "main");
  emitTo(WIDGET_LABEL, EV_SHOW_TEXT, { content }).catch(() => {});
  widgetWindow.show().catch(() => {});
}

function onShowApp(app: AppPayload, fromPalette: boolean): void {
  lastRenderKind = "app";
  background(fromPalette ? leavePalette() : hidePanel(), "main");
  emitTo(WIDGET_LABEL, EV_SHOW_APP, { app }).catch(() => {});
  widgetWindow.show().catch(() => {});
}

background(listen<ColorSwatch>(EV_RESULT, (event) => {
  if (activeCtx === undefined || pickerSettled) return;
  pickerSettled = true;
  activeCtx.sendResult(event.payload);
}), "main");
background(listen(EV_CANCEL, () => {
  if (activeCtx === undefined || pickerSettled) return;
  pickerSettled = true;
  activeCtx.sendCancel();
  lastRenderKind = "cancelled";
  emitTo(WIDGET_LABEL, EV_SHOW_STATUS, { variant: "cancelled" satisfies StatusVariant, message: "Cancelled" }).catch(() => {});
  hideScheduler.scheduleHide(1200, () => { widgetWindow.hide().catch(() => {}); });
}), "main");

background(listen<unknown>(EV_OPEN_MODELS, (e) => { hideScheduler.cancelPending(); widgetWindow.hide().catch(() => {}); openOutside("settings", modelsSection(e.payload)); }), "main");
background(listen(EV_TEXT_DISMISS, () => {
  if (!isContent(lastRenderKind)) return;
  widgetWindow.hide().catch(() => {});
  lastRenderKind = undefined;
  emitTo(WIDGET_LABEL, EV_CONVERSATION_RESET, {}).catch(() => {});
}), "main");

async function startRitual(runId: string): Promise<boolean> {
  if (inFlight) return false;
  const opening = await ritualsApi.start(runId);
  if (opening === undefined || inFlight) {
    background(ritualsPanel.refresh(), "main");
    return false;
  }
  background(submitText(opening), "main");
  return true;
}

const RITUALS_POLL_MS = 15_000;
setInterval(() => {
  if (paletteVisible && palette.view() === "rituals") background(ritualsPanel.refresh(), "main");
}, RITUALS_POLL_MS);

let inFlight = false;
function turnSettled(): void {
  inFlight = false;
  activeCtx = undefined;
  pickerSettled = false;
}
function showLoader(prompt: string | undefined, goesOn: boolean): void {
  lastRenderKind = "loader";
  emitTo(WIDGET_LABEL, EV_SHOW_LOADER, { prompt, goesOn }).catch(() => {});
  widgetWindow.show().catch(() => {});
}

const hideScheduler = new HideScheduler();
const closeScheduler = createHeldClose({ held: () => palette.asking() });
function closeAfterReply(): void {
  const myToken = sessionToken;
  closeScheduler.scheduleHide(CLOSE_AFTER_REPLY_MS, () => {
    if (myToken !== sessionToken || voiceRef.current?.active === true) return;
    hidePanel().catch(() => {});
    if (proactive?.showing !== true && !onboardingOpen()) widgetWindow.hide().catch(() => {});
    lastRenderKind = undefined;
  });
}
let sessionToken = 0;

function hostKey(e: KeyboardEvent): boolean {
  if (e.key === "Escape" && inFlight) background(stopWork(memoryApi), "main");
  if (e.key === "Escape" && voiceRef.current?.active === true) {
    voiceRef.current.stop();
    e.preventDefault();
    return true;
  }
  closeScheduler.cancelPending();
  return false;
}
input.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.isComposing) return;
  if (!hostKey(e) && palette.handleKey(e)) e.preventDefault();
});
document.addEventListener("pointerdown", () => closeScheduler.cancelPending());

function submitText(
  raw: string | undefined,
  onSent?: (clientSessionId: string) => void,
  spoken = false, trigger: "user" | "external" = "user",
): Promise<string | undefined> {
  if (inFlight) return Promise.resolve(undefined);
  const text = raw?.trim();
  if (text === "") return Promise.resolve(undefined);

  if (lastRenderKind !== undefined) {
    widgetWindow.hide().catch(() => {});
    lastRenderKind = undefined;
  }

  hideScheduler.cancelPending();
  closeScheduler.cancelPending();
  sessionToken += 1;

  inFlight = true;
  let viaPalette = paletteVisible;
  let answeredInline = false;
  const route = () => ({ viaPalette, paletteVisible, widgetKind: lastRenderKind, answeredInline });
  const inPill = () =>
    shownInPill({
      spoken,
      pillVisible: quick?.isPill === true && voiceRef.current?.active === true,
      widgetKind: lastRenderKind,
    });
  if (viaPalette) palette.requestStarted(text, spoken || text === undefined); else palette.turnStartedElsewhere();

  let shown: string | undefined;
  let recorded = false;

  return connection.runSession(text, {
    trigger,
    onToolCall: (ctx) => {
      if (viaPalette) palette.handedOff();
      onToolCall(ctx, viaPalette);
    },
    onShowText: (content) => {
      shown = content;
      if (viaPalette) {
        palette.answer(content);
        palettePresenceEvent({ type: "content-shown" });
        if (answerInline(route())) {
          answeredInline = true;
          return;
        }
      } else {
        const inChat = palette.record(recorded ? undefined : text, content, spoken && paletteVisible && lastRenderKind === undefined);
        recorded = true;
        if (inChat) { viaPalette = answeredInline = true; return; }
      }
      if (inPill()) { answeredInline ||= viaPalette; return; }
      onShowText(content, viaPalette);
    },
    onShowApp: (app) => {
      if (viaPalette) palette.handedOff();
      onShowApp(app, viaPalette);
    },
    onSessionStart: (clientSessionId) => {
      onSent?.(clientSessionId);
      palettePresenceEvent({ type: "request-sent" });
      if (viaPalette) return;
      if (inPill()) return;
      showLoader(text, text === undefined);
    },
  })
    .then((result) => {
      const endStatus = statusForEndReason(result.reason);
      palettePresenceEvent({ type: "content-shown" });
      if (closesWindow({ reason: result.reason, spoken, voiceActive: voiceRef.current?.active === true })) {
        closeAfterReply();
      }
      if (viaPalette && !answeredInline && lastRenderKind === undefined) {
        const fixIn = endStatus?.fixIn;
        palette.failed(endStatus?.message ?? "No answer this time. Try again.", fixIn && (() => openOutside("settings", fixIn)));
      }
      if (outcomeInline(route())) {
        turnSettled();
        return;
      }
      if (
        endStatus !== undefined &&
        (lastRenderKind === "loader" || lastRenderKind === undefined)
      ) {
        lastRenderKind = endStatus.variant;
        emitTo(WIDGET_LABEL, EV_SHOW_STATUS, endStatus).catch(() => {});
        widgetWindow.show().catch(() => {});
        hideScheduler.scheduleHide(endStatus.ms, () => { widgetWindow.hide().catch(() => {}); });
        hidePanel().catch(() => {});
        turnSettled();
        return;
      }

      if (isContent(lastRenderKind)) {
        hidePanel().catch(() => {});
        turnSettled();
      } else if (lastRenderKind === "picker") {
        const myToken = sessionToken;
        hideScheduler.scheduleHide(1200, () => {
          if (myToken !== sessionToken) return;
          hidePanel().catch(() => {});
          widgetWindow.hide().catch(() => {});
          input.value = "";
          turnSettled();
          lastRenderKind = undefined;
        });
      } else {
        hidePanel().catch(() => {});
        if (lastRenderKind !== "cancelled") {
          if (proactive?.showing !== true && !onboardingOpen()) widgetWindow.hide().catch(() => {});
          emitTo(WIDGET_LABEL, EV_PRESENCE, { type: "content-shown" }).catch(() => {});
          lastRenderKind = undefined;
        }
        turnSettled();
      }
    })
    .catch((err: unknown) => {
      palettePresenceEvent({ type: "settled" });
      const isTimeout =
        (err instanceof Error && err.name === "HandshakeTimeoutError") ||
        (err instanceof Error && /timed out/i.test(err.message));

      const isOffline = err instanceof Error && err.name === "NoConnectionError";

      const inlineMessage = isTimeout
        ? "No response — the model is taking too long. Try again."
        : isOffline ? `${OFFLINE_TITLE}. I'll reconnect on my own.`
        : err instanceof Error ? err.message : String(err);
      if (viaPalette && !answeredInline && lastRenderKind === undefined) palette.failed(inlineMessage);
      if (!outcomeInline(route())) {
        if (isTimeout) {
          lastRenderKind = "timeout";
          emitTo(WIDGET_LABEL, EV_SHOW_STATUS, {
            variant: "timeout" satisfies StatusVariant,
            message: "No response — the model is taking too long. Try again.",
          }).catch(() => {});
          widgetWindow.show().catch(() => {});
          hideScheduler.scheduleHide(2500, () => { widgetWindow.hide().catch(() => {}); });
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          lastRenderKind = "error";
          emitTo(WIDGET_LABEL, EV_SHOW_STATUS, { variant: "error" satisfies StatusVariant, message: isOffline ? OFFLINE_TITLE : msg, offline: isOffline }).catch(() => {});
          widgetWindow.show().catch(() => {});
          hideScheduler.scheduleHide(isOffline ? OFFLINE_CARD_MS : 2000, () => { widgetWindow.hide().catch(() => {}); });
        }
      }
      turnSettled();
    })
    .then(() => { background(ruleNotes.check(), "main"); return shown; });
}

window.addEventListener("focus", () => {
  closeScheduler.cancelPending();
  if (quick?.isPill === true) return;
  paletteVisible = true;
  cornerOrb.show();
  background(presenceSync.pull(), "main");
  if (!inFlight && hiddenAt !== 0 && Date.now() - hiddenAt > POP_TO_ROOT_MS) palette.popToRoot();
  palette.focus();
});

window.addEventListener("blur", () => {
  if (voiceRef.current?.active === true) return background(getCurrentWindow().isVisible().then((on) => (on ? leavePalette() : undefined)), "main");
  if (inFlight && !paletteVisible) return;
  hidePanel().catch(() => {});
});

background(listen(EV_CARD_ALLOWED, () => background(untilFree(() => inFlight).then((free) => (free ? submitText(undefined, undefined, voiceRef.current?.active === true) : undefined)), "main")), "main");
const voiceButton = document.createElement("button");
voiceButton.id = "voice-toggle";
voiceButton.type = "button";
voiceButton.title = "Voice (Alt+V)";
voiceButton.setAttribute("aria-label", "Voice");
voiceButton.setAttribute("aria-pressed", "false");
voiceButton.tabIndex = -1;
voiceButton.appendChild(icon("mic", 17));
palette.micSlot.appendChild(voiceButton);
const voiceLabel = document.createElement("span");
voiceLabel.id = "voice-state";
voiceLabel.setAttribute("aria-live", "polite");
voiceLabel.textContent = "off";
palette.statusSlot.appendChild(voiceLabel);
voiceRef.current = mountVoice({
  button: voiceButton,
  label: voiceLabel,
  token: authToken,
  askBrain: async (text, onSent, asked) => {
    return (await untilFree(() => inFlight)) ? submitText(text, onSent, true, asked === true ? "external" : "user") : undefined;
  },
  onStateChange: (state, detail, active) => quick?.voiceState(state, detail, active),
  onCaption: (ev) => quick?.caption(ev),
  onLevel: pushPaletteLevel, voiceOn: () => engineVoiceOn(settingsApi), downloadWords: () => downloadWords(settingsApi), onFallback: (model) => background(ruleNotes.voiceFallback(model), "main"),
});
let appearance: AppearancePref = getAppearance(localStorage);
let appearanceGen = 0;
const applyAppearance = (a: AppearancePref): void => {
  appearanceGen += 1;
  appearance = setAppearance(localStorage, a);
  applyTheme(appearance.theme);
  paintWindows(appearance.color);
};
background(readEngineAppearance(settingsApi).then((a) => {
  if (a && appearanceGen === 0) applyAppearance(a);
}), "main");
background(listen<unknown>(EV_APPEARANCE_PREF, (event) => {
  applyAppearance(parseAppearance(event.payload));
  quick?.replace();
}), "main");
const pillWrites = createSerial();
quick = mountQuickVoice({
  voice: () => voiceRef.current, turnVoiceOn: () => settingsWrite(() => turnVoiceOn(settingsApi)), downloadSize: () => downloadSize(settingsApi),
  pref: presencePref,
  orb: cornerOrb,
  onCollapsed: () => {
    cornerOrb.hide();
    if (paletteVisible) markPaletteHidden();
  },
  onExpanded: () => {
    paletteVisible = true;
    cornerOrb.show();
    palette.focus();
  },
  pill: () => appearance.pill,
  onDragged: (custom) => {
    const pill = { ...appearance.pill, position: "custom" as const, custom };
    applyAppearance({ ...appearance, pill });
    const gen = appearanceGen;
    void pillWrites(async () => {
      const stored = await writeEnginePill(settingsApi, pill);
      if (stored && gen === appearanceGen) applyAppearance(stored);
    }).catch(() => {});
  },
});

proactive = createProactiveHost({
  api: settingsApi,
  widget: widgetWindow,
  turnRunning: () => inFlight,
  paletteOpen: () => paletteVisible,
  contentShown: () => lastRenderKind !== undefined,
  forgetContent: () => { lastRenderKind = undefined; },
  arrived: tasksSide.arrived,
  seen: tasksSide.seen,
  run: cardAction({ busy: () => inFlight, openPalette: openPaletteForCard, openRituals: () => palette.openRituals(), goOn: (over) => settingsWrite(() => goOnThisMonth(settingsApi, over)), openLimits: () => invoke("open_window", { label: "settings", section: "limits" }).then(() => true, () => false), openTask: tasksSide.open, startRitual, tell: createTell({ voiceOn: () => engineVoiceOn(settingsApi), voice: () => voiceRef.current, openVoice: () => quick?.open(), busy: () => inFlight, openPalette: openPaletteForCard, submit: (text) => background(submitText(text, undefined, false, "external"), "main") }) }),
});
proactive.start();

async function openPaletteForCard(): Promise<boolean> {
  quick?.summon();
  hiddenAt = 0;
  const opened = await invoke("open_window", { label: "main" }).then(() => true, () => false);
  if (!opened || quick?.isPill === true) return false;
  paletteVisible = true;
  cornerOrb.show();
  return true;
}
background(listen(EV_ONBOARDING_DONE, () => {
  noteEvent(invoke, "onboarding-done");
  background(openPaletteForCard(), "main");
}), "main");
