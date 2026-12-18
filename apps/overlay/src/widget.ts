// apps/overlay/src/widget.ts
import { listen, emit, emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { activeMonitor } from "./lifecycle/active-monitor.js";
import { makeWindowDraggable } from "./lifecycle/drag-window.js";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { ShowAppArgs } from "@agentic/protocol";
import type { ColorPickerPrimitive, ColorSwatch } from "@agentic/protocol";
import { mountApp, type MountedApp } from "./apps/app-host.js";
import { apiFromDeps } from "./apps/bridge-routing.js";
import type { ConnectorsApiDeps } from "./connectors/connectors-api.js";
import { DAEMON_HTTP_BASE, readAuthToken } from "./daemon-auth.js";
import type { RenderMode } from "./widgets/dismiss-policy.js";
import { renderColorPicker, renderConfirmation } from "./widgets/color-picker.js";
import { EV_CONVERSATION_RESET, renderConversation, type Turn } from "./widgets/conversation.js";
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
  markOnboarded,
  parsePresencePref,
  setPresencePref,
} from "./presence/prefs.js";
import { EV_PRESENCE, EV_PRESENCE_LEVEL, EV_PRESENCE_PREF, parsePresenceEvent, parsePresenceLevel } from "./presence/events.js";
import { createLevelDriver, rafClock } from "./presence/level.js";
import { EV_ONBOARDING_DONE, EV_OPEN_QUICK_SETUP, renderOnboarding, type OnboardingHandle } from "./onboarding/onboarding.js";
import { EV_USAGE_CHOSEN, parseUsage } from "./onboarding/usage.js";
import { loadSettings, loadVoiceModels, requestVoiceDownload } from "./settings/api.js";
import { backoffCeilingMs } from "./ws/backoff.js";
import { DEFAULT_USAGE, VOICE_LANGUAGES, type MainWay } from "./settings/types.js";
import { OutboxItem, postCardEvent, type CardEvent, type CardEventResult, type ProactiveAction } from "./proactive/api.js";
import { renderProactiveCard } from "./proactive/card.js";
import { createEventQueue, teardownEffects } from "./proactive/order.js";
import { EV_PROACTIVE_ACTION, EV_PROACTIVE_ACTION_DONE, EV_PROACTIVE_CLOSED, EV_PROACTIVE_DROP, EV_PROACTIVE_REFUSED, EV_PROACTIVE_SHOWN, EV_SHOW_PROACTIVE } from "./proactive/events.js";

// Event channel names — shared contract between main.ts and widget.ts.
// (Intra-app only; NOT part of the frozen wire protocol.)
const EV_SHOW = "show-picker";           // main → widget : { picker }
const EV_RESULT = "picker-result";       // widget → main : ColorSwatch
const EV_CANCEL = "picker-cancel";       // widget → main : (no payload)
const EV_SHOW_TEXT = "show-text";        // main → widget : { content } (display-only)
const EV_TEXT_DISMISS = "text-dismiss";  // widget → main : user dismissed text card (× or Escape)
const EV_SHOW_LOADER = "show-loader";    // main → widget : { prompt? } — thinking loader
const EV_SHOW_STATUS = "show-status";    // main → widget : { variant, message }
const EV_SHOW_APP = "show-app";          // main → widget : { app } (display-only, Phase 3a D4)

// Current render mode — tracks what the widget is showing so Escape can be
// routed to the right handler (cancel picker vs dismiss text card).
// Status modes (loader, error, timeout, cancelled) are timed — they are NOT
// human-dismissed via Escape (that would require the user to hunt for Escape
// while the card auto-dismisses anyway).
let currentMode: Exclude<RenderMode, "confirmation"> | "onboarding" | "proactive" | undefined;

// The live MCP App (iframe + bridge), if any. Owned by the mounted content's teardown (below),
// so it is destroyed whenever anything else renders and on dismiss: a hidden widget never keeps
// a third-party app running.
let activeApp: MountedApp | undefined;

// Teardown of whatever render() mounted last. Every render path goes through render(), so the
// previous content is always disposed before the next one is drawn.
let teardownContent: (() => void) | undefined;

/** Dispose the current content, switch mode, draw the new content, and fit the window to it. */
function render(mode: NonNullable<typeof currentMode>, draw: () => (() => void) | void): void {
  clearContent();
  currentMode = mode;
  teardownContent = draw() ?? undefined;
  resizeToContent();
}

/** Dispose the current content (if any) without drawing anything new. */
function clearContent(): void {
  const teardown = teardownContent;
  teardownContent = undefined;
  teardown?.();
}

// Daemon access for the app bridge (tools/call, open-link). The token is read Rust-side on first
// use (shared read_auth_token reader) and only ever rides the Authorization header. A failed read
// sends an empty token, which the daemon answers 401 (the app sees an honest error result).
async function connectorsDeps(): Promise<ConnectorsApiDeps> {
  let token = "";
  try { token = await readAuthToken(); } catch { token = ""; }
  return { fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token };
}
const appApi = apiFromDeps(connectorsDeps);

/** × / Escape / app-requested teardown on the app card: same conversation dismiss as text. */
function dismissApp(): void {
  if (currentMode !== "app") return;
  clearContent();
  content.replaceChildren();
  currentMode = undefined;
  void emit(EV_TEXT_DISMISS);
}

function requireEl(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Required DOM element #${id} not found`);
  return el;
}
// #widget-host is the measured shell; cards render into #widget-content; the
// presence strip (ADR-0023) sits above them.
const host: HTMLElement = requireEl("widget-host");
const content: HTMLElement = requireEl("widget-content");
const strip: HTMLElement = requireEl("presence-strip");

// Drag the card (or onboarding) by its background. Main places the card only when it shows it from
// hidden, so a dragged card stays where it was left until it is hidden.
makeWindowDraggable(host, {
  async position() {
    const w = getCurrentWindow();
    const [p, sf] = await Promise.all([w.outerPosition(), w.scaleFactor()]);
    return { x: p.x / sf, y: p.y / sf };
  },
  moveTo(x, y) {
    void getCurrentWindow().setPosition(new LogicalPosition(x, y)).catch(() => {/* best effort */});
  },
});

// ── Presence ────────────────────────────────────────────────────────────────
// The widget derives presence from the events it already gets (loader → thinking,
// content → idle, status → settled). Voice (or any window) can drive it directly
// with EV_PRESENCE: { type: "listen-start" | "speak-start" | ... }.
let presencePref = getPresencePref(localStorage);
const presence = mountPresence(strip, presencePref);
let presenceModel = initialPresence(Date.now());
let presenceTick: ReturnType<typeof setInterval> | undefined;
let onboarding: OnboardingHandle | undefined;

function renderPresence(): void {
  const view = presenceView(presenceModel, Date.now());
  const loaderMode = currentMode === "loader";
  strip.classList.toggle("as-card", loaderMode);
  // Show or hide the strip before the update, so a waiting GPU orb sees it on screen.
  const wasHidden = strip.hidden;
  strip.hidden = !presenceStripVisible(view, presencePref.mode === "voice-only", loaderMode);
  presence.update(view);
  // Just shown: like the palette and pill, a GPU orb that gave up gets one more try.
  if (wasHidden && !strip.hidden) presence.wake();
}
window.addEventListener("focus", () => presence.wake());

function presenceEvent(event: PresenceEvent): void {
  const before = presenceModel.state;
  presenceModel = reducePresence(presenceModel, event, Date.now());
  // A turn that ended without a reply leaves loader mode: nothing is being waited for.
  if (currentMode === "loader" && presenceModel.state !== "thinking") currentMode = undefined;
  renderPresence();
  if (presenceModel.state === "thinking" && presenceTick === undefined) {
    // 1 s tick only while thinking, to move "Thinking…" → "Still working · 0:42".
    presenceTick = setInterval(renderPresence, 1000);
  } else if (presenceModel.state !== "thinking" && presenceTick !== undefined) {
    clearInterval(presenceTick);
    presenceTick = undefined;
  }
  if (before !== presenceModel.state) resizeToContent();
}

const conversation = daemonCardFeed(connectorsDeps); // the one conversation from the daemon, plus this turn live
const drawConversation = (turns: readonly Turn[]): void => renderConversation(content, turns, () => { void emit(EV_TEXT_DISMISS); });

// Width must match tauri.conf.json width:360 and main.ts WIDGET_WIDTH_LOGICAL.
// Height-only resize keeps computeWidgetX() (right-anchor) correct without
// recomputation — the × close button stays on-screen (ADR-0006 2026-05-31).
const WIDGET_WIDTH_LOGICAL = 360;
// First-run onboarding is wider (owner 2026-12-14: the languages step lists models with their
// downloads). It is centred, not right-anchored, and the width goes back when it ends.
const ONBOARDING_WIDTH_LOGICAL = 520;
const widgetWidth = (): number => (currentMode === "onboarding" ? ONBOARDING_WIDTH_LOGICAL : WIDGET_WIDTH_LOGICAL);

/**
 * Resize the widget window to fit its current content (gotcha #44, Task 4.3).
 * Schedules inside requestAnimationFrame so the DOM has already painted.
 *
 * Measurement strategy (circular-vh fix):
 *   vh units inside the webview are relative to the WINDOW height, not the
 *   screen. A CSS max-height:65vh would lock to the initial 200px window, so
 *   the inner content clips to ~50px and host.scrollHeight under-measures —
 *   the window never grows (regression, Chunk 4 review).
 *
 *   Instead we measure the FULL natural height of the inner .text-reply-content
 *   via its own scrollHeight (which returns the scrollable height even when
 *   overflow:auto is set — it is NOT capped by a CSS max-height because we
 *   removed that rule). We add the card chrome (40px top-pad + 18px bot-pad = 58px)
 *   and the host shell padding (12px × 2 = 24px). For non-text cards (loader,
 *   status, picker) .text-reply-content is absent and we fall back to
 *   host.scrollHeight + 24 (same as before, unaffected).
 *
 *   After computing fullContent we clamp against screen.availHeight
 *   (SCREEN-stable, not window-relative) via clampWidgetHeight.
 *
 *   When the content exceeds the clamped ceiling we apply a px max-height to
 *   .text-reply-content so overflow-y:auto engages scrolling. The px value =
 *   clamped window height − card chrome − host shell padding, i.e. the exact
 *   space available for the scrollable content area.
 *
 * Width stays fixed at WIDGET_WIDTH_LOGICAL (360) — right-anchor invariant.
 * Uses window.screen.availHeight (logical pixels on macOS with DPI handled by
 * WebKit) with a fallback chain for rare environments where it is 0.
 */
function resizeToContent(): void {
  requestAnimationFrame(() => {
    // Card chrome constants (must match widget.css):
    //   .text-reply-card: padding-top:44px (header row) + padding-bottom:14px = 58px
    //   #widget-host:     padding 12px top + 12px bottom = 24px
    const TEXT_CARD_CHROME_PX = 58; // .text-reply-card inner padding (top 44 + bottom 14)
    const HOST_SHELL_PX = 24;       // #widget-host padding (12 × 2)

    const contentEl = content.querySelector<HTMLElement>(".text-reply-content");
    // Presence strip above the cards: its height + 8px margin (#presence-strip in widget.css).
    const stripPx = strip.hidden ? 0 : Math.ceil(strip.getBoundingClientRect().height) + 8;

    let fullContent: number;
    if (contentEl !== null) {
      // Clear any previously applied JS-driven px cap so we see the FULL
      // natural height before deciding whether a cap is needed.
      contentEl.style.maxHeight = "";
      // scrollHeight always returns the full scrollable height regardless of
      // overflow:auto — it is NOT capped by the absence of a CSS max-height.
      fullContent = contentEl.scrollHeight + TEXT_CARD_CHROME_PX + HOST_SHELL_PX + stripPx;
    } else {
      // Loader / status / picker / confirmation — no inner scroll container.
      // host.scrollHeight correctly reflects their natural height.
      fullContent = host.scrollHeight + HOST_SHELL_PX;
    }

    const screenH = window.screen.availHeight || window.innerHeight || 800;
    const h = clampWidgetHeight(fullContent, screenH);
    void getCurrentWindow().setSize(new LogicalSize(widgetWidth(), h));

    // If the content is taller than the clamped window, engage scrolling by
    // setting a px max-height on the inner element = available scroll area.
    // This is screen-stable (no circular dependency on window height).
    if (contentEl !== null && fullContent > h) {
      const scrollArea = h - TEXT_CARD_CHROME_PX - HOST_SHELL_PX - stripPx;
      contentEl.style.maxHeight = `${Math.max(scrollArea, 0)}px`;
    }
  });
}

void listen<{ picker: ColorPickerPrimitive }>(EV_SHOW, (event) => {
  finishOnboardingIfOpen();
  render("picker", () => {
    presenceEvent({ type: "content-shown" });
    // C2: focus the document so Escape keydown is received.
    // The widget window is declared focus:false in tauri.conf.json (so it doesn't
    // steal focus from the user's running app), but we need keyboard events for
    // Escape-to-cancel. Focusing the body here gives us keydown without blocking
    // the pick flow — the user must click a swatch anyway to pick.
    document.body.focus();

    renderColorPicker(content, event.payload.picker, {
      onPick: (picked: ColorSwatch) => {
        // C1: show confirmation card before emitting the result.
        // main.ts has moved hideWidgetWindow() to the linger timer (~1200ms),
        // so this card remains visible until the window hides.
        renderConfirmation(content, picked);
        resizeToContent();
        void emit(EV_RESULT, picked);
      },
      onCancel: () => { void emit(EV_CANCEL); },
    });
  });
});

// Display-only text reply, shown as the conversation so far (user prompt + answers).
// × and Escape close the card; the conversation itself goes on (main.ts).
void listen<{ content: string }>(EV_SHOW_TEXT, (event) => {
  finishOnboardingIfOpen();
  const turns = conversation.textShown(String(event.payload.content));
  // Phase 3a D4: the daemon sends show_app BEFORE the turn's show_text. When an app card is
  // live, the text reply joins it (above the app) instead of replacing it.
  if (currentMode === "app" && activeApp !== undefined) {
    activeApp.setText(String(event.payload.content));
    presenceEvent({ type: "content-shown" });
    resizeToContent();
    return;
  }
  render("text", () => {
    // Focus the body so Escape keydown is received (mirrors the picker path above).
    document.body.focus();
    drawConversation(turns);
    presenceEvent({ type: "content-shown" });
  });
  // The daemon stored the turn before it answered: its earlier turns join the card.
  void conversation.refresh().then((t) => { if (t !== undefined && currentMode === "text") { drawConversation(t); resizeToContent(); } });
});

// Thinking state — shown from onSessionStart until content/status arrives. The
// presence strip is the card ("Thinking…", then "Still working · 0:42": busy, not error).
// "until-replaced" — no timer here; main.ts manages the lifecycle.
void listen<{ prompt?: unknown }>(EV_SHOW_LOADER, (event) => {
  finishOnboardingIfOpen();
  render("loader", () => {
    conversation.requestSent(event.payload?.prompt);
    content.replaceChildren();
    presenceEvent({ type: "request-sent" });
  });
});

// The card was closed, or a ritual started a fresh thread: the next card re-reads the daemon.
void listen(EV_CONVERSATION_RESET, () => {
  conversation.reset();
  presenceEvent({ type: "settled" });
});

// Presence driven from outside (voice: listen/speak; proactivity: attention).
void listen<unknown>(EV_PRESENCE, (event) => {
  const parsed = parsePresenceEvent(event.payload);
  if (parsed !== undefined) presenceEvent(parsed);
});

// Live audio level (voice: mic while listening, playback while speaking). Smoothed per
// animation frame; the loop runs only while there is a level to show.
const pushLevel = createLevelDriver((v) => presence.setLevel(v), rafClock);
void listen<unknown>(EV_PRESENCE_LEVEL, (event) => {
  const v = parsePresenceLevel(event.payload);
  if (v !== undefined) pushLevel(v);
});

// Presence choice changed elsewhere (the settings window).
void listen<unknown>(EV_PRESENCE_PREF, (event) => {
  presencePref = parsePresencePref(event.payload);
  presence.setPref(presencePref);
  // Keep an open onboarding card in step with Settings, so Start saves what is shown.
  if (currentMode === "onboarding") onboarding?.setPref(presencePref);
  renderPresence();
  resizeToContent();
});

// Timed status card — error, timeout, or cancelled.
// main.ts drives the dismiss timer via HideScheduler (not here).
// offline: no socket to the Engine; the card offers Restart Engine (Rust restart_daemon).
void listen<{ variant: StatusVariant; message: string; offline?: boolean }>(EV_SHOW_STATUS, (event) => {
  const { variant, message } = event.payload;
  const offline = event.payload.offline === true
    ? { restart: async () => parseRestartOutcome(await invoke<unknown>("restart_daemon")), onLayoutChange: resizeToContent }
    : undefined;
  finishOnboardingIfOpen();
  render(variant, () => {
    renderStatus(content, variant, message, offline);
    presenceEvent({ type: "settled" });
  });
});

// MCP App card (Phase 3a D4). The payload crosses a window boundary, so it is re-validated.
void listen<unknown>(EV_SHOW_APP, (event) => {
  const parsed = ShowAppArgs.safeParse(event.payload);
  if (!parsed.success) return;
  finishOnboardingIfOpen();
  render("app", () => {
    document.body.focus();
    const app = mountApp(content, parsed.data.app, {
      api: appApi,
      onDismiss: dismissApp,
      onLayoutChange: resizeToContent,
      screenHeight: () => window.screen.availHeight || window.innerHeight || 800,
      prefersDark: () => isDarkTheme(),
    });
    activeApp = app;
    presenceEvent({ type: "content-shown" });
    return () => {
      app.destroy();
      if (activeApp === app) activeApp = undefined;
    };
  });
});

// Speak-first card (spec proactivity-speak-first). Shown only when main saw the window free; a
// turn that starts meanwhile draws over it (the teardown tells main the card is gone).
/**
 * Card events go to the daemon in order, per item (proactive/order.ts).
 */
const cardEvent = createEventQueue<CardEvent, CardEventResult>(async (id, ev) => postCardEvent(await connectorsDeps(), id, ev), "failed");
/** True while closeProactive tears the card down; any other teardown is a turn drawing over it. */
let closingByUser = false;
/** The card's action is running (its turn may draw over the card). */
let actionRunning = false;
/** × / Escape / Mute / Never / its action: the card is done. */
function closeProactive(): void {
  if (currentMode !== "proactive") return;
  closingByUser = true;
  clearContent();
  closingByUser = false;
  currentMode = undefined;
  content.replaceChildren();
  presenceEvent({ type: "settled" });
}
/** The card's action runs in main (the palette owns conversations); its answer comes back here. */
let actionReq = 0;
const actionWaits = new Map<number, (ok: boolean) => void>();
const ACTION_WAIT_MS = 15_000;
void listen<unknown>(EV_PROACTIVE_ACTION_DONE, (event) => {
  const p = event.payload as { req?: unknown; ok?: unknown } | null;
  if (typeof p?.req !== "number") return;
  actionWaits.get(p.req)?.(p.ok === true);
  actionWaits.delete(p.req);
});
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
/** main's showings it took back before they arrived: a late show for one of them is ignored. */
const droppedProactive = new Set<number>();
/** The showing on screen now (main's token), if any. */
let proactiveOnScreen: { token: number; id: string } | undefined;
void listen<unknown>(EV_SHOW_PROACTIVE, (event) => {
  const payload = event.payload as { item?: unknown; token?: unknown } | null;
  const token = typeof payload?.token === "number" ? payload.token : -1;
  if (droppedProactive.delete(token)) return;
  const parsed = OutboxItem.safeParse(payload?.item);
  if (!parsed.success) {
    void emitTo("main", EV_PROACTIVE_CLOSED, { token });
    return;
  }
  const item = parsed.data;
  // Never end first-run onboarding for a card: main shows it later.
  if (currentMode === "onboarding") {
    void emitTo("main", EV_PROACTIVE_REFUSED, { token });
    return;
  }
  render("proactive", () => {
    renderProactiveCard(content, item, {
      event: (ev) => cardEvent(item.id, ev),
      action: async (a) => {
        // A started ritual's turn may draw over the card before the answer comes back: that is
        // not "taken away", so the card must not come back.
        actionRunning = true;
        try {
          return await runProactiveAction(a);
        } finally {
          actionRunning = false;
        }
      },
      close: closeProactive,
      onLayoutChange: resizeToContent,
    });
    proactiveOnScreen = { token, id: item.id };
    presenceEvent({ type: "attention" });
    // On screen: main stops waiting, and the daemon may now say the sentence (cue first).
    void emitTo("main", EV_PROACTIVE_SHOWN, { token });
    void cardEvent(item.id, "shown");
    return () => {
      proactiveOnScreen = undefined;
      // Drawn over by a turn (not the user's close): nothing may be said for it now, and main
      // shows it again when the window is free.
      const { withdraw, requeue } = teardownEffects({ closingByUser, actionRunning });
      if (withdraw) void cardEvent(item.id, "withdrawn");
      void emitTo("main", EV_PROACTIVE_CLOSED, { token, requeue });
    };
  });
});
// main took the card back (a turn hid the window, or it never heard "shown"). If it is on screen,
// it goes, and the daemon must not speak it now ("withdrawn" puts a pending sentence back to wait,
// without counting as the user's answer); main shows it again later. If it has not arrived yet,
// it is ignored when it does.
void listen<unknown>(EV_PROACTIVE_DROP, (event) => {
  const token = (event.payload as { token?: unknown } | null)?.token;
  if (typeof token !== "number") return;
  if (proactiveOnScreen?.token === token && currentMode === "proactive") {
    const id = proactiveOnScreen.id;
    void cardEvent(id, "withdrawn");
    closeProactive();
  } else if (proactiveOnScreen?.token !== token) {
    droppedProactive.add(token);
  }
});

// C2: Escape-to-cancel — document-level keydown listener.
// Fires once per keypress regardless of which element has focus.
// Routes to the right dismiss event based on currentMode:
//   "picker" → EV_CANCEL (picker cancel, idempotent via pickerSettled in main.ts)
//   "text"   → EV_TEXT_DISMISS (text card dismiss, idempotent via lastRenderKind in main.ts)
//   "app"    → dismissApp(): tear down the iframe/bridge, then EV_TEXT_DISMISS (same dismiss)
//   status modes (loader/error/timeout/cancelled) → no Escape action (timed, not human-dismissed)
document.addEventListener("keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape") {
    if (currentMode === "text") {
      void emit(EV_TEXT_DISMISS);
    } else if (currentMode === "app") {
      dismissApp();
    } else if (currentMode === "picker") {
      void emit(EV_CANCEL);
    } else if (currentMode === "proactive") {
      const id = content.querySelector<HTMLElement>("[data-proactive-id]")?.dataset["proactiveId"];
      if (id !== undefined) void cardEvent(id, "dismissed");
      closeProactive();
    }
    // Status modes are timed auto-dismiss — Escape does nothing (the card goes away on its own).
  }
});

// ── First run ──────────────────────────────────────────────────────────────
// Shown once, centred, in this window (it already has show/position/size rights).
/** Save the current choice and never show onboarding again. */
function completeOnboarding(): void {
  presencePref = setPresencePref(localStorage, presencePref);
  markOnboarded(localStorage);
  presence.setPref(presencePref);
  void emit(EV_PRESENCE_PREF, presencePref);
  // Only what the user picked or changed: main owns settings writes and re-binds hotkeys.
  const r = onboarding?.result();
  if (r !== undefined && (r.usage !== undefined || r.hotkeys !== undefined || r.voice !== undefined)) {
    emitTo("main", EV_USAGE_CHOSEN, { usage: r.usage, hotkeys: r.hotkeys, voice: r.voice }).catch(() => {/* ignore */});
  }
}

/** A request arrived while onboarding was open: keep the picks, let the answer take over. */
function finishOnboardingIfOpen(): void {
  if (currentMode !== "onboarding") return;
  completeOnboarding();
  onboarding?.destroy(); // the card is about to be replaced: free its presences
}

/**
 * The Engine's hotkeys and mode, so the mode step shows the user's real shortcuts. First run may
 * show onboarding before the daemon listens: retry with backoff while onboarding is open.
 */
async function loadOnboardingSettings(): Promise<void> {
  for (let attempt = 0; attempt < 8 && currentMode === "onboarding"; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, backoffCeilingMs(attempt - 1, 500, 30_000)));
    const r = await loadSettings(await connectorsDeps());
    if (currentMode !== "onboarding") return;
    if (r.kind === "unreachable") continue;
    if (r.kind !== "ok") return;
    const { usage, hotkeys, voice } = r.view.settings;
    // The stored main way, shortcuts and voice models, for display (a language with no voice of
    // its own speaks with the default one).
    onboarding?.setSettings({
      usage: parseUsage(usage) ?? DEFAULT_USAGE,
      voice: { stt: voice.stt, voices: Object.fromEntries(VOICE_LANGUAGES.map((l) => [l, voice.tts.languages[l] ?? voice.tts.default])) },
      ...(hotkeys ? { hotkeys } : {}),
    });
    return;
  }
}

async function showOnboarding(): Promise<void> {
  currentMode = "onboarding";
  onboarding?.destroy();
  // The languages step reads the Engine's voice-model library and starts downloads itself (the
  // same routes as Settings); which models are used is still written by main.
  const voiceModels = {
    load: async () => loadVoiceModels(await connectorsDeps()),
    download: async (model: string) => requestVoiceDownload(await connectorsDeps(), model),
  };
  onboarding = renderOnboarding(content, { presence: presencePref, voiceModels }, {
    onPrefChange: (p) => {
      presencePref = p;
      presence.setPref(p);
    },
    // presencePref, not the card's copy: Settings may have changed it meanwhile.
    onDone: () => {
      if (currentMode !== "onboarding") return;
      // Talk only when it was picked here: a stored Talk nobody touched (onboarding shown again)
      // must not open the microphone on Skip; the command window opens instead.
      const way: MainWay = onboarding?.result().usage === "voice" ? "voice" : "keyboard";
      completeOnboarding();
      currentMode = undefined;
      onboarding?.destroy();
      content.replaceChildren();
      // Back to the card width now, not at the next card (main places cards for that width).
      void getCurrentWindow().setSize(new LogicalSize(WIDGET_WIDTH_LOGICAL, 200));
      void getCurrentWindow().hide();
      // After the picks (same order in main): main opens the main way, so the first run does not
      // end on an empty screen.
      emitTo("main", EV_ONBOARDING_DONE, { way }).catch(() => {/* ignore */});
    },
    onRender: resizeToContent,
    // Store the voice models now, not at Start: the Engine downloads chosen models on save, so
    // they arrive while the user is still on the next steps. Start sends them again (no change).
    onVoice: (voice) => {
      emitTo("main", EV_USAGE_CHOSEN, { voice }).catch(() => {/* ignore */});
    },
    // Finish like Start, then main opens Settings on its quick-setup card.
    onSetupThinking: () => {
      if (currentMode !== "onboarding") return;
      completeOnboarding();
      currentMode = undefined;
      onboarding?.destroy();
      content.replaceChildren();
      // Back to the card width now, not at the next card (main places cards for that width).
      void getCurrentWindow().setSize(new LogicalSize(WIDGET_WIDTH_LOGICAL, 200));
      void getCurrentWindow().hide();
      emitTo("main", EV_OPEN_QUICK_SETUP, {}).catch(() => {/* ignore */});
    },
  });
  void loadOnboardingSettings();
  const win = getCurrentWindow();
  try {
    // The monitor the user works on (the pointer's), not the one the hidden window is on.
    const monitor = await activeMonitor();
    // A request may have taken the window over while we waited: don't move or reshow it.
    if (currentMode !== "onboarding") return;
    if (monitor !== null) {
      const sf = monitor.scaleFactor;
      const x = monitor.workArea.position.x / sf + (monitor.workArea.size.width / sf - ONBOARDING_WIDTH_LOGICAL) / 2;
      const y = monitor.workArea.position.y / sf + (monitor.workArea.size.height / sf) * 0.18;
      await win.setPosition(new LogicalPosition(Math.round(x), Math.round(y)));
    }
  } catch {
    // Keep the configured position if the monitor can't be read.
  }
  if (currentMode !== "onboarding") return;
  await win.setAlwaysOnTop(true);
  await win.show();
}

renderPresence();
if (!isOnboarded(localStorage)) void showOnboarding();
