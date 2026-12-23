import { invoke } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createCornerOrb, EV_ORB_STATE, ORB_LABEL } from "./palette/corner-orb.js";
import { LogicalPosition } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { activeMonitor } from "./lifecycle/active-monitor.js";
import { logicalWorkArea } from "./voice/quick-voice.js";
import { emitTo, listen } from "@tauri-apps/api/event";
import type { WebSocketFactory } from "./ws/types.js";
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
import { forgetFact } from "./memory/memory-write.js";
import { ritualMarkers } from "./rituals/feed-markers.js";
import { mountVoice, type MountedVoice } from "./voice/mount.js";
import { engineVoiceOn } from "./voice/auto-enable.js";
import { mountQuickVoice, type QuickVoice } from "./voice/quick-voice-mount.js";
import { initialPresence, presenceView, reducePresence, type PresenceEvent } from "./presence/state.js";
import { isContent, type RenderMode } from "./widgets/dismiss-policy.js";
import { answerInline, outcomeInline, shownInPill } from "./palette/routing.js";
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";
import { getPresencePref, hasLocalPresence, parsePresencePref, setPresencePref, type PresencePref } from "./presence/prefs.js";
import { EV_PRESENCE, EV_PRESENCE_LEVEL, EV_PRESENCE_PREF, parsePresenceEvent, parsePresenceLevel } from "./presence/events.js";
import { createLevelDriver, rafClock } from "./presence/level.js";
import { PresenceSync, readEnginePresence, writeEnginePresence } from "./presence/engine-sync.js";
import { EV_CONVERSATION_RESET } from "./widgets/conversation.js";
import { EV_ONBOARDING_DONE } from "./onboarding/onboarding.js";
import { choiceFromPayload, openMainWay, parseMainWay, EV_USAGE_CHOSEN, persistUsage, writeEngineUsage } from "./onboarding/usage.js";
import { createSerial, loadSettings, requestVoiceDownload } from "./settings/api.js";
import { choiceDownloads } from "./onboarding/language.js";
import { applyTheme, icon } from "./ui/ds.js";
import { noteEvent } from "./lifecycle/note-event.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, setAppearance, type AppearancePref } from "./appearance/prefs.js";
import { readEngineAppearance, writeEnginePill } from "./appearance/engine.js";
import { canShowCard, ProactivePoller } from "./proactive/poller.js";
import { EV_PROACTIVE_ACTION, EV_PROACTIVE_ACTION_DONE, EV_PROACTIVE_CLOSED, EV_PROACTIVE_DROP, EV_PROACTIVE_REFUSED, EV_PROACTIVE_SHOWN, EV_SHOW_PROACTIVE } from "./proactive/events.js";
import { ProactiveAction, type OutboxItem } from "./proactive/api.js";
import { createRitualsApi } from "./rituals/api.js";
import { createRitualsPanel } from "./rituals/panel.js";
import { createPaletteMemory } from "./palette/memory-view.js";
import { openLink } from "./connectors/connectors-api.js";

const authToken = await readAuthToken();

const factory: WebSocketFactory = (url, protocols) => {
  const s = new WebSocket(url, protocols);
  return {
    send: (d) => s.send(d),
    close: () => s.close(),
    addEventListener: (t, cb) =>
      s.addEventListener(t, (e) => cb({ data: (e as MessageEvent).data })),
  };
};

const connection = new ConnectionManager(factory, authToken);
connection.connect();

function getElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Required DOM element #${id} not found`);
  return el as T;
}

let presencePref = getPresencePref(localStorage);
const quickRef: { current?: QuickVoice } = {};

applyTheme(getAppearance(localStorage).theme);
const voiceRef: { current?: MountedVoice } = {};
const ritualsApi = createRitualsApi({ fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: () => authToken.trim() });
const ritualsPanel = createRitualsPanel({
  api: ritualsApi,
  startRitual: (runId) => void startRitual(runId),
  copy: (text) => { navigator.clipboard.writeText(text).catch(() => {}); },
});
const memoryApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: authToken.trim() };
const palette = createPalette(getElement<HTMLElement>("palette-host"), {
  rituals: ritualsPanel,
  feed: createDaemonFeed(memoryApi),
  memoryActions: { undo: async (factId) => ["ok", "stale"].includes((await forgetFact(memoryApi, factId)).kind), openLink: (url) => void openLink(memoryApi, url) },
  markers: ritualMarkers(() => ritualsApi.view()),
  memory: (exit) => createPaletteMemory({ api: memoryApi, exit, hostKey: (e) => hostKey(e), markers: ritualMarkers(() => ritualsApi.view()),
    openWindow: () => { invoke("open_window", { label: "memory" }).catch(() => {}); } }),
  onAsk: (text) => void submitText(text),
  onCommand: (id) => {
    switch (id) {
      case "claude": {
        const v = voiceRef.current;
        v?.setTarget(v.target === "claude_code" ? "engine" : "claude_code");
        break;
      }
      case "settings": invoke("open_window", { label: "settings" }).catch(() => {}); break;
      case "hide": hidePanel().catch(() => {}); break;
    }
  },
  onCopy: (text) => { navigator.clipboard.writeText(text).catch(() => {}); },
  talkingToClaudeCode: () => voiceRef.current?.target === "claude_code",
  busy: () => inFlight,
});
const input = palette.input;
const mainWindow = getCurrentWindow();
const orbWindow = (): Promise<WebviewWindow | null> => WebviewWindow.getByLabel(ORB_LABEL);
const cornerOrb = createCornerOrb({
  paletteRect: async () => {
    const [pos, size, scale] = await Promise.all([mainWindow.outerPosition(), mainWindow.outerSize(), mainWindow.scaleFactor()]);
    return scale > 0 ? { x: pos.x / scale, y: pos.y / scale, width: size.width / scale } : null;
  },
  moveTo: async (x, y) => { await (await orbWindow())?.setPosition(new LogicalPosition(x, y)); },
  show: async () => {
    const w = await orbWindow();
    await w?.setAlwaysOnTop(true);
    await w?.show();
  },
  hide: async () => { await (await orbWindow())?.hide(); },
  send: (state, place) => { emitTo(ORB_LABEL, EV_ORB_STATE, { state, place }).catch(() => {}); },
  enabled: () => presencePref.mode !== "voice-only",
});

function applyPanelPresence(p: PresencePref): void {
  presencePref = p;
  emitTo(ORB_LABEL, EV_PRESENCE_PREF, p).catch(() => {});
  cornerOrb.refresh();
  quickRef.current?.setPref(p);
  palette.refresh();
}
applyPanelPresence(presencePref);

let palettePresence = initialPresence(Date.now());
let paletteTick: ReturnType<typeof setInterval> | undefined;
function paintPalettePresence(): void {
  const view = presenceView(palettePresence, Date.now());
  cornerOrb.setState(view.state);
  quickRef.current?.presence(view);
  palette.setStatus(view.label);
}
function palettePresenceEvent(event: PresenceEvent): void {
  palettePresence = reducePresence(palettePresence, event, Date.now());
  paintPalettePresence();
  if (palettePresence.state === "thinking") paletteTick ??= setInterval(paintPalettePresence, 1000);
  else if (paletteTick !== undefined) { clearInterval(paletteTick); paletteTick = undefined; }
}

const VOICE_EVENTS = new Set(["listen-start", "listen-stop", "speak-start", "speak-end"]);
void listen<unknown>(EV_PRESENCE, (event) => {
  const e = parsePresenceEvent(event.payload);
  if (e !== undefined && VOICE_EVENTS.has(e.type)) palettePresenceEvent(e);
});
const pushPaletteLevel = createLevelDriver((v) => {
  if (cornerOrb.visible) emitTo(ORB_LABEL, EV_PRESENCE_LEVEL, { level: v }).catch(() => {});
  quickRef.current?.setLevel(v);
}, rafClock);
void listen<unknown>(EV_PRESENCE_LEVEL, (event) => {
  const v = parsePresenceLevel(event.payload);
  if (v !== undefined) pushPaletteLevel(v);
});

let paletteVisible = false;
let hiddenAt = 0;
function markPaletteHidden(): void {
  paletteVisible = false;
  hiddenAt = Date.now();
  cornerOrb.hide();
  palette.hidden();
  closeScheduler.paletteHidden();
}
void listen("panel-hidden", () => {
  if (voiceRef.current?.active === true) voiceRef.current.stop();
  markPaletteHidden();
  quickRef.current?.paletteHidden();
});
const POP_TO_ROOT_MS = 90_000;

const settingsApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: authToken.trim() };
const settingsWrite = createSerial();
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

let usageGeneration = 0;
const warnNotSaved = (): void => {
  console.warn("onboarding: main way, shortcuts and voice models were not saved");
  noteEvent(invoke, "onboarding-picks-not-saved");
};
let usageStored: Promise<unknown> = Promise.resolve();
void listen<unknown>(EV_USAGE_CHOSEN, (event) => {
  const choice = choiceFromPayload(event.payload);
  if (choice === undefined) return;
  const generation = ++usageGeneration;
  usageStored = persistUsage(
    {
      write: (c) =>
        settingsWrite(() => (generation === usageGeneration ? writeEngineUsage(settingsApi, c) : Promise.resolve("refused" as const))),
      apply: () => { invoke("apply_hotkeys").catch(() => {}); },
      download: (voice) => {
        void (async () => {
          const now = await loadSettings(settingsApi);
          if (now.kind !== "ok") return;
          for (const m of choiceDownloads(now.view.settings, voice)) await requestVoiceDownload(settingsApi, m);
        })();
      },
      wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    },
    choice,
  ).then(
    (saved) => { if (!saved && generation === usageGeneration) warnNotSaved(); },
    () => { if (generation === usageGeneration) warnNotSaved(); },
  );
});

void listen<unknown>(EV_PRESENCE_PREF, (event) => {
  const p = parsePresencePref(event.payload);
  const fromEngine = (event.payload as { source?: unknown } | null)?.source === "engine";
  if (fromEngine) {
    presenceSync.engineSaved(p);
  } else {
    applyPanelPresence(p);
    void presenceSync.choose(p);
  }
});
void presenceSync.pull();

async function hidePanel(): Promise<void> {
  if (voiceRef.current?.active === true) return;
  markPaletteHidden();
  await invoke("hide_panel");
  quickRef.current?.paletteHidden();
}

const WIDGET_LABEL = "widget";
const EV_SHOW = "show-picker";
const EV_RESULT = "picker-result";
const EV_CANCEL = "picker-cancel";
const EV_SHOW_TEXT = "show-text";
const EV_TEXT_DISMISS = "text-dismiss";
const EV_SHOW_LOADER = "show-loader";
const EV_SHOW_STATUS = "show-status";
const EV_SHOW_APP = "show-app";

let activeCtx: ToolCallContext | undefined;
let pickerSettled = false;

let lastRenderKind: Exclude<RenderMode, "confirmation"> | undefined;

const WIDGET_WIDTH_LOGICAL = 360;
const WIDGET_Y_LOGICAL = 24;
const WIDGET_MARGIN_RIGHT = 12;
const WIDGET_X_FALLBACK = 24;

async function widgetPlace(): Promise<{ x: number; y: number }> {
  const underPill = await quickRef.current?.widgetTop().catch(() => undefined);
  const monitor = await (underPill !== undefined || quickRef.current?.isPill === true ? currentMonitor() : activeMonitor()).catch(() => null);
  if (monitor === null) return { x: WIDGET_X_FALLBACK, y: underPill ?? WIDGET_Y_LOGICAL };
  const a = logicalWorkArea(monitor);
  return {
    x: Math.round(a.left + a.width - WIDGET_WIDTH_LOGICAL - WIDGET_MARGIN_RIGHT),
    y: Math.round(underPill ?? a.top + WIDGET_Y_LOGICAL),
  };
}

let widgetPlaced = false;
let widgetGen = 0;
let widgetVisible = false;

let proactiveShown: { item: OutboxItem; token: number; ackTimer: ReturnType<typeof setTimeout> | undefined } | undefined;
const proactiveRef: { requeue?: (item: OutboxItem) => void } = {};

function dropProactive(): void {
  const p = proactiveShown;
  if (p === undefined) return;
  proactiveShown = undefined;
  clearTimeout(p.ackTimer);
  emitTo(WIDGET_LABEL, EV_PROACTIVE_DROP, { token: p.token }).catch(() => {});
  proactiveRef.requeue?.(p.item);
}

async function showWidgetWindow(): Promise<void> {
  const gen = widgetGen;
  const w = await WebviewWindow.getByLabel(WIDGET_LABEL);
  if (w === null || gen !== widgetGen) return;
  if (!widgetPlaced || quickRef.current?.isPill === true) {
    widgetPlaced = true;
    try {
      const at = await widgetPlace();
      if (gen !== widgetGen) return;
      await w.setPosition(new LogicalPosition(at.x, at.y));
    } catch (err) {
      if (gen === widgetGen) widgetPlaced = false;
      throw err;
    }
  }
  await w.setAlwaysOnTop(true);
  if (gen === widgetGen) await w.show();
  if (gen === widgetGen) widgetVisible = true;
}

async function hideWidgetWindow(): Promise<void> {
  widgetPlaced = false;
  widgetGen += 1;
  widgetVisible = false;
  dropProactive();
  const w = await WebviewWindow.getByLabel(WIDGET_LABEL);
  if (w === null) return;
  await w.hide();
}

function onToolCall(ctx: ToolCallContext): void {
  activeCtx = ctx;
  pickerSettled = false;
  lastRenderKind = "picker";
  hidePanel().catch(() => {});
  emitTo(WIDGET_LABEL, EV_SHOW, { picker: ctx.picker }).catch(() => {});
  showWidgetWindow().catch(() => {});
}

function onShowText(content: string): void {
  if (lastRenderKind !== "app") lastRenderKind = "text";
  hidePanel().catch(() => {});
  emitTo(WIDGET_LABEL, EV_SHOW_TEXT, { content }).catch(() => {});
  showWidgetWindow().catch(() => {});
}

function onShowApp(app: AppPayload): void {
  lastRenderKind = "app";
  hidePanel().catch(() => {});
  emitTo(WIDGET_LABEL, EV_SHOW_APP, { app }).catch(() => {});
  showWidgetWindow().catch(() => {});
}

void listen<ColorSwatch>(EV_RESULT, (event) => {
  if (activeCtx === undefined || pickerSettled) return;
  pickerSettled = true;
  activeCtx.sendResult(event.payload);
});
void listen(EV_CANCEL, () => {
  if (activeCtx === undefined || pickerSettled) return;
  pickerSettled = true;
  activeCtx.sendCancel();
  lastRenderKind = "cancelled";
  emitTo(WIDGET_LABEL, EV_SHOW_STATUS, { variant: "cancelled" satisfies StatusVariant, message: "Cancelled" }).catch(() => {});
  hideScheduler.scheduleHide(1200, () => { hideWidgetWindow().catch(() => {}); });
});

void listen(EV_TEXT_DISMISS, () => {
  if (!isContent(lastRenderKind)) return;
  hideWidgetWindow().catch(() => {});
  lastRenderKind = undefined;
  emitTo(WIDGET_LABEL, EV_CONVERSATION_RESET, {}).catch(() => {});
});

async function startRitual(runId: string): Promise<boolean> {
  if (inFlight) return false;
  const opening = await ritualsApi.start(runId);
  if (opening === undefined || inFlight) {
    void ritualsPanel.refresh();
    return false;
  }
  void submitText(opening);
  return true;
}

const RITUALS_POLL_MS = 15_000;
setInterval(() => {
  if (paletteVisible && palette.view() === "rituals") void ritualsPanel.refresh();
}, RITUALS_POLL_MS);

let inFlight = false;

const hideScheduler = new HideScheduler();
const closeScheduler = createHeldClose({ held: () => palette.asking() });
function closeAfterReply(): void {
  const myToken = sessionToken;
  closeScheduler.scheduleHide(CLOSE_AFTER_REPLY_MS, () => {
    if (myToken !== sessionToken || voiceRef.current?.active === true) return;
    hidePanel().catch(() => {});
    if (proactiveShown === undefined) hideWidgetWindow().catch(() => {});
    lastRenderKind = undefined;
  });
}
let sessionToken = 0;

function hostKey(e: KeyboardEvent): boolean {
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
  raw: string,
  onSent?: (clientSessionId: string) => void,
  spoken = false,
): Promise<string | undefined> {
  if (inFlight) return Promise.resolve(undefined);
  const text = raw.trim();
  if (!text) return Promise.resolve(undefined);

  if (lastRenderKind !== undefined) {
    hideWidgetWindow().catch(() => {});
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
      pillVisible: quickRef.current?.isPill === true && voiceRef.current?.active === true,
      widgetKind: lastRenderKind,
    });
  if (viaPalette) palette.requestStarted(text, spoken); else palette.turnStartedElsewhere();

  let shown: string | undefined;
  let recorded = false;

  return connection.runSession(text, {
    onToolCall: (ctx) => {
      if (viaPalette) palette.handedOff();
      onToolCall(ctx);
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
      if (inPill()) return;
      onShowText(content);
    },
    onShowApp: (app) => {
      if (viaPalette) palette.handedOff();
      onShowApp(app);
    },
    onSessionStart: (clientSessionId) => {
      onSent?.(clientSessionId);
      palettePresenceEvent({ type: "request-sent" });
      if (viaPalette) return;
      if (inPill()) return;
      lastRenderKind = "loader";
      emitTo(WIDGET_LABEL, EV_SHOW_LOADER, { prompt: text }).catch(() => {});
      showWidgetWindow().catch(() => {});
    },
  })
    .then((result) => {
      const endStatus = statusForEndReason(result.reason);
      palettePresenceEvent({ type: "content-shown" });
      if (closesWindow({ reason: result.reason, spoken, voiceActive: voiceRef.current?.active === true })) {
        closeAfterReply();
      }
      if (viaPalette && !answeredInline && lastRenderKind === undefined) {
        palette.failed(endStatus?.message ?? "No answer this time. Try again.");
      }
      if (outcomeInline(route())) {
        inFlight = false;
        activeCtx = undefined;
        pickerSettled = false;
        return;
      }
      if (
        endStatus !== undefined &&
        (lastRenderKind === "loader" || lastRenderKind === undefined)
      ) {
        lastRenderKind = endStatus.variant;
        emitTo(WIDGET_LABEL, EV_SHOW_STATUS, {
          variant: endStatus.variant satisfies StatusVariant,
          message: endStatus.message,
        }).catch(() => {});
        showWidgetWindow().catch(() => {});
        hideScheduler.scheduleHide(endStatus.ms, () => {
          hideWidgetWindow().catch(() => {});
        });
        hidePanel().catch(() => {});
        inFlight = false;
        activeCtx = undefined;
        pickerSettled = false;
        return;
      }

      if (isContent(lastRenderKind)) {
        hidePanel().catch(() => {});
        inFlight = false;
        activeCtx = undefined;
        pickerSettled = false;
      } else if (lastRenderKind === "picker") {
        const myToken = sessionToken;
        hideScheduler.scheduleHide(1200, () => {
          if (myToken !== sessionToken) return;
          hidePanel().catch(() => {});
          hideWidgetWindow().catch(() => {});
          input.value = "";
          inFlight = false;
          activeCtx = undefined;
          pickerSettled = false;
          lastRenderKind = undefined;
        });
      } else {
        hidePanel().catch(() => {});
        if (lastRenderKind !== "cancelled") {
          hideWidgetWindow().catch(() => {});
          emitTo(WIDGET_LABEL, EV_PRESENCE, { type: "content-shown" }).catch(() => {});
          lastRenderKind = undefined;
        }
        inFlight = false;
        activeCtx = undefined;
        pickerSettled = false;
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
      if (outcomeInline(route())) {
      } else if (isTimeout) {
        lastRenderKind = "timeout";
        emitTo(WIDGET_LABEL, EV_SHOW_STATUS, {
          variant: "timeout" satisfies StatusVariant,
          message: "No response — the model is taking too long. Try again.",
        }).catch(() => {});
        showWidgetWindow().catch(() => {});
        hideScheduler.scheduleHide(2500, () => { hideWidgetWindow().catch(() => {}); });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        lastRenderKind = "error";
        emitTo(WIDGET_LABEL, EV_SHOW_STATUS, { variant: "error" satisfies StatusVariant, message: isOffline ? OFFLINE_TITLE : msg, offline: isOffline }).catch(() => {});
        showWidgetWindow().catch(() => {});
        hideScheduler.scheduleHide(isOffline ? OFFLINE_CARD_MS : 2000, () => { hideWidgetWindow().catch(() => {}); });
      }
      inFlight = false;
      activeCtx = undefined;
      pickerSettled = false;
    })
    .then(() => shown);
}

window.addEventListener("focus", () => {
  closeScheduler.cancelPending();
  if (quickRef.current?.isPill === true) return;
  paletteVisible = true;
  cornerOrb.show();
  void presenceSync.pull();
  if (!inFlight && hiddenAt !== 0 && Date.now() - hiddenAt > POP_TO_ROOT_MS) palette.popToRoot();
  palette.focus();
});

window.addEventListener("blur", () => {
  if (voiceRef.current?.active === true) return;
  if (inFlight && !paletteVisible) return;
  hidePanel().catch(() => {});
});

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
  askBrain: async (text, onSent) => {
    const deadline = Date.now() + 35_000;
    while (inFlight && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (inFlight) return undefined;
    return submitText(text, onSent, true);
  },
  onStateChange: (state, detail, active) => quickRef.current?.voiceState(state, detail, active),
  onCaption: (ev) => quickRef.current?.caption(ev),
  voiceOn: () => engineVoiceOn(settingsApi),
});
let appearance: AppearancePref = getAppearance(localStorage);
let appearanceGen = 0;
const applyAppearance = (a: AppearancePref): void => {
  appearanceGen += 1;
  appearance = setAppearance(localStorage, a);
  applyTheme(appearance.theme);
};
{
  const gen = appearanceGen;
  void readEngineAppearance(settingsApi).then((a) => {
    if (a && gen === appearanceGen) applyAppearance(a);
  });
}
void listen<unknown>(EV_APPEARANCE_PREF, (event) => {
  applyAppearance(parseAppearance(event.payload));
  quickRef.current?.replace();
});
let pillWrites: Promise<void> = Promise.resolve();
quickRef.current = mountQuickVoice({
  voice: () => voiceRef.current,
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
    pillWrites = pillWrites.then(() => writeEnginePill(settingsApi, pill)).then((stored) => {
      if (stored && gen === appearanceGen) applyAppearance(stored);
    }, () => {});
  },
});

const PROACTIVE_ACK_MS = 5000;
let proactiveToken = 0;
async function showProactive(token: number, item: OutboxItem): Promise<void> {
  try {
    await showWidgetWindow();
  } catch {
  }
  if (proactiveShown?.token !== token) return;
  if (!widgetVisible) {
    proactiveShown = undefined;
    proactivePoller.requeue(item);
    return;
  }
  proactiveShown.ackTimer = setTimeout(() => {
    if (proactiveShown?.token !== token) return;
    dropProactive();
    if (lastRenderKind === undefined) hideWidgetWindow().catch(() => {});
  }, PROACTIVE_ACK_MS);
  emitTo(WIDGET_LABEL, EV_SHOW_PROACTIVE, { item, token }).catch(() => {});
}
const proactivePoller = new ProactivePoller({
  api: settingsApi,
  canShow: () => canShowCard({ turnRunning: inFlight, paletteOpen: paletteVisible, cardShown: proactiveShown !== undefined, widgetHasContent: lastRenderKind !== undefined, widgetVisible }),
  show: (item) => {
    const token = ++proactiveToken;
    lastRenderKind = undefined;
    proactiveShown = { item, token, ackTimer: undefined };
    void showProactive(token, item);
  },
});
proactiveRef.requeue = (item) => proactivePoller.requeue(item);
const proactiveTokenOf = (payload: unknown): unknown => (payload as { token?: unknown } | null)?.token;
void listen<unknown>(EV_PROACTIVE_SHOWN, (event) => {
  if (proactiveShown === undefined || proactiveShown.token !== proactiveTokenOf(event.payload)) return;
  clearTimeout(proactiveShown.ackTimer);
  proactiveShown.ackTimer = undefined;
});
void listen<unknown>(EV_PROACTIVE_REFUSED, (event) => {
  if (proactiveShown === undefined || proactiveShown.token !== proactiveTokenOf(event.payload)) return;
  clearTimeout(proactiveShown.ackTimer);
  proactivePoller.requeue(proactiveShown.item);
  proactiveShown = undefined;
});
proactivePoller.start();
void listen<unknown>(EV_PROACTIVE_CLOSED, (event) => {
  if (proactiveShown === undefined || proactiveShown.token !== proactiveTokenOf(event.payload)) return;
  const { item } = proactiveShown;
  clearTimeout(proactiveShown.ackTimer);
  proactiveShown = undefined;
  if ((event.payload as { requeue?: unknown } | null)?.requeue === true) proactivePoller.requeue(item);
  if (lastRenderKind === undefined) hideWidgetWindow().catch(() => {});
  proactivePoller.drain();
});

async function openPaletteForCard(): Promise<boolean> {
  if (quickRef.current?.isPill === true) return false;
  hiddenAt = 0;
  try {
    await invoke("open_window", { label: "main" });
  } catch {
    return false;
  }
  paletteVisible = true;
  cornerOrb.show();
  return true;
}
async function runCardAction(action: ProactiveAction): Promise<boolean> {
  if (action.kind === "open_commitments") {
    if (!(await openPaletteForCard())) return false;
    palette.openRituals();
    return true;
  }
  if (inFlight) return false;
  await openPaletteForCard();
  return startRitual(action.runId);
}
void listen<unknown>(EV_ONBOARDING_DONE, (event) => {
  const way = parseMainWay((event.payload as { way?: unknown } | null)?.way);
  if (way === undefined) return;
  noteEvent(invoke, way === "voice" ? "onboarding-done-talk" : "onboarding-done-type");
  openMainWay(way, usageStored, { voice: () => quickRef.current?.open(), keyboard: () => void openPaletteForCard() });
});
void listen<unknown>(EV_PROACTIVE_ACTION, (event) => {
  const p = event.payload as { req?: unknown; action?: unknown } | null;
  const req = p?.req;
  if (typeof req !== "number") return;
  const reply = (ok: boolean): void => void emitTo(WIDGET_LABEL, EV_PROACTIVE_ACTION_DONE, { req, ok }).catch(() => {});
  const parsed = ProactiveAction.safeParse(p?.action);
  if (!parsed.success) return reply(false);
  runCardAction(parsed.data).then(reply, () => reply(false));
});
