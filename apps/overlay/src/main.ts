/**
 * Overlay renderer — wires the panel DOM to the DOM-free seam.
 *
 * Origin notes (Branch A, confirmed 2026-05-31):
 *   dev:  WKWebView sends Origin: http://localhost:1420  (allowed by a dev daemon only)
 *   prod: WKWebView sends Origin: tauri://localhost      (allowlisted)
 * JS CANNOT and MUST NOT attempt to set Origin — WKWebView sets it.
 * Per-install token rides Sec-WebSocket-Protocol (spec §3.2, ADR-0003 p.5
 * un-deferred); read Rust-side at boot via invoke("read_auth_token").
 */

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
/** How long the "Engine isn't running" card (with its Restart button) stays up. */
const OFFLINE_CARD_MS = 12_000;
import { createPalette } from "./palette/palette.js";
import { createDaemonFeed } from "./conversation/daemon-feed.js";
import { forgetFact } from "./memory/memory-write.js";
import { ritualMarkers } from "./rituals/feed-markers.js";
import { mountVoice, type MountedVoice } from "./voice/mount.js"; // voice:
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
import { EV_ONBOARDING_DONE, EV_OPEN_QUICK_SETUP } from "./onboarding/onboarding.js";
import { choiceFromPayload, openMainWay, parseMainWay, EV_USAGE_CHOSEN, persistUsage, writeEngineUsage } from "./onboarding/usage.js";
import { createSerial, loadSettings, requestVoiceDownload } from "./settings/api.js";
import { choiceDownloads } from "./onboarding/language.js";
import { applyTheme, icon } from "./ui/ds.js";
import { noteEvent } from "./lifecycle/note-event.js";
import { EV_APPEARANCE_PREF, getAppearance, parseAppearance, setAppearance, type AppearancePref } from "./appearance/prefs.js";
import { readEngineAppearance, writeEnginePill } from "./appearance/engine.js";
import { ProactivePoller } from "./proactive/poller.js";
import { EV_PROACTIVE_ACTION, EV_PROACTIVE_ACTION_DONE, EV_PROACTIVE_CLOSED, EV_PROACTIVE_DROP, EV_PROACTIVE_REFUSED, EV_PROACTIVE_SHOWN, EV_SHOW_PROACTIVE } from "./proactive/events.js";
import { ProactiveAction, type OutboxItem } from "./proactive/api.js";
import { createRitualsApi } from "./rituals/api.js";
import { createRitualsPanel } from "./rituals/panel.js";
import { createPaletteMemory } from "./palette/memory-view.js";
import { openLink } from "./connectors/connectors-api.js";

// Demo-1 fix (Step 6): tray liveness is driven ENTIRELY by the Rust-side TCP
// health poll (lib.rs, single source) — independent of this webview and the
// agent ConnectionManager below.

// ---------------------------------------------------------------------------
// Per-install auth token — read once at boot via Rust command (spec §3.2, B1).
// The token is install-stable; reading once satisfies every reconnect (A1 approach).
// ---------------------------------------------------------------------------
const authToken = await readAuthToken();

// ---------------------------------------------------------------------------
// Real WebSocket factory — adapts browser WebSocket to the seam's WebSocketLike.
// Uses the protocols (array) form: DOM WebSocket(url, protocols?) — array-only
// form is the ONLY way to carry Sec-WebSocket-Protocol in a WKWebView context
// (headers cannot be set by JS; see plan item 7-A and ADR-0003 p.5).
// ---------------------------------------------------------------------------
const factory: WebSocketFactory = (url, protocols) => {
  const s = new WebSocket(url, protocols);
  return {
    send: (d) => s.send(d),
    close: () => s.close(),
    addEventListener: (t, cb) =>
      s.addEventListener(t, (e) => cb({ data: (e as MessageEvent).data })),
  };
};

// CM-02: one persistent connection for the overlay's lifetime. Opened on activation.
const connection = new ConnectionManager(factory, authToken);
connection.connect();

// ---------------------------------------------------------------------------
// DOM references — guarded lookups (NIT: no unchecked casts)
// ---------------------------------------------------------------------------
function getElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Required DOM element #${id} not found`);
  return el as T;
}

// ── The palette (Raycast-style command window) ─────────────────────────────
// Search field + live-filtered commands; answers to questions asked here show inline
// (chat view). Picker and MCP App cards still go to the widget window (top right).
let presencePref = getPresencePref(localStorage);
// voice: the quick-voice pill (second hotkey). Set at the end of this module; declared here
// because the presence code below reaches it (a later `let` would be in its dead zone).
const quickRef: { current?: QuickVoice } = {};

// Theme: palette and pill are on --ds-* tokens, so this window takes the Appearance setting
// (System by default = follows macOS light/dark). The local copy paints the first frame; the
// Engine's copy and later saves arrive through applyAppearance below.
applyTheme(getAppearance(localStorage).theme);
// voice: set at the end of this module. While a voice session is on, the panel never hides
// (WKWebView may pause mic capture in a hidden window); Escape ends voice first. Declared before
// the palette, whose command list reads the voice target.
const voiceRef: { current?: MountedVoice } = {};
// Rituals & commitments view (spec rituals-and-commitments §7). startRitual is hoisted below.
const ritualsApi = createRitualsApi({ fetchFn: (u, i) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: () => authToken.trim() });
const ritualsPanel = createRitualsPanel({
  api: ritualsApi,
  startRitual: (runId) => void startRitual(runId),
  copy: (text) => { navigator.clipboard.writeText(text).catch(() => {/* ignore */}); },
});
const memoryApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: authToken.trim() };
const palette = createPalette(getElement<HTMLElement>("palette-host"), {
  rituals: ritualsPanel,
  feed: createDaemonFeed(memoryApi),
  // Undo of a remember under a reply: the fact-forget route ("already gone" counts as undone).
  memoryActions: { undo: async (factId) => ["ok", "stale"].includes((await forgetFact(memoryApi, factId)).kind), openLink: (url) => void openLink(memoryApi, url) },
  markers: ritualMarkers(() => ritualsApi.view()),
  // Memory opens inside the palette (palette/memory-view.ts), no window of its own.
  // Its keys go through hostKey first, as the field's do (voice's Esc, the auto-close cancel).
  memory: (exit) => createPaletteMemory({ api: memoryApi, exit, hostKey: (e) => hostKey(e), markers: ritualMarkers(() => ritualsApi.view()) }),
  onAsk: (text) => void submitText(text),
  onCommand: (id) => {
    switch (id) {
      case "claude": {
        const v = voiceRef.current;
        v?.setTarget(v.target === "claude_code" ? "engine" : "claude_code");
        break;
      }
      case "settings": invoke("open_window", { label: "settings" }).catch(() => {/* ignore */}); break;
      case "hide": hidePanel().catch(() => {/* ignore */}); break;
    }
  },
  onCopy: (text) => { navigator.clipboard.writeText(text).catch(() => {/* ignore */}); },
  talkingToClaudeCode: () => voiceRef.current?.target === "claude_code",
  busy: () => inFlight,
});
const input = palette.input;
// The palette's orb hangs over its top corner, past the frame, in a window of its own (orb.html).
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
  send: (state) => { emitTo(ORB_LABEL, EV_ORB_STATE, { state }).catch(() => {/* ignore */}); },
  enabled: () => presencePref.mode !== "voice-only",
});

function applyPanelPresence(p: PresencePref): void {
  presencePref = p;
  emitTo(ORB_LABEL, EV_PRESENCE_PREF, p).catch(() => {/* ignore */});
  if (cornerOrb.visible) cornerOrb.show(); // a look with no orb hides it
  quickRef.current?.setPref(p);
  palette.refresh();
}
applyPanelPresence(presencePref);

// Palette presence + status line: the same state machine as the widget (presence/state.ts).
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

// Voice drives the palette's presence too: listening/speaking states and the live level.
// Turn events (request-sent, content-shown, ...) are this window's own; it already applies
// them, so only the voice ones are taken from the shared presence events.
const VOICE_EVENTS = new Set(["listen-start", "listen-stop", "speak-start", "speak-end"]);
void listen<unknown>(EV_PRESENCE, (event) => {
  const e = parsePresenceEvent(event.payload);
  if (e !== undefined && VOICE_EVENTS.has(e.type)) palettePresenceEvent(e);
});
const pushPaletteLevel = createLevelDriver((v) => {
  if (cornerOrb.visible) emitTo(ORB_LABEL, EV_PRESENCE_LEVEL, { level: v }).catch(() => {/* ignore */});
  quickRef.current?.setLevel(v);
}, rafClock);
void listen<unknown>(EV_PRESENCE_LEVEL, (event) => {
  const v = parsePresenceLevel(event.payload);
  if (v !== undefined) pushPaletteLevel(v);
});

// Onboarding's "Choose how I think…" (widget window): open Settings on the quick-setup card.
void listen(EV_OPEN_QUICK_SETUP, () => {
  invoke("open_window", { label: "settings", section: "quick-setup" }).catch(() => {/* ignore */});
});

// Shown/hidden state of this window. Answers go inline when the palette is up, else to the widget.
// The window starts hidden; the first focus (hotkey) marks it visible.
let paletteVisible = false;
let hiddenAt = 0;
function markPaletteHidden(): void {
  paletteVisible = false;
  hiddenAt = Date.now();
  cornerOrb.hide();
  palette.hidden(); // Memory's poll stops until the palette is shown again
  closeScheduler.paletteHidden();
}
// The global hotkey hides the window from Rust (a toggle); it tells us so routing stays right.
void listen("panel-hidden", () => {
  // voice: the global hotkey hides the window from Rust; a hidden webview may pause capture, so
  // a voice session ends with it.
  if (voiceRef.current?.active === true) voiceRef.current.stop(); // keeps a standing error label
  markPaletteHidden();
  quickRef.current?.paletteHidden();
});
/** Like Raycast's "pop to root": after this long hidden, the palette reopens on the command list. */
const POP_TO_ROOT_MS = 90_000;

// The Engine's settings hold the presence (GET/PUT /settings); localStorage is the fast
// copy we paint from at boot. PresenceSync owns the ordering rules (engine-sync.ts).
const settingsApi = { fetchFn: (u: string, i?: RequestInit) => fetch(u, i), baseUrl: DAEMON_HTTP_BASE, token: authToken.trim() };
// Presence and usage both read-modify-write the whole settings object: one at a time.
const settingsWrite = createSerial();
const presenceSync = new PresenceSync({
  read: () => readEnginePresence(settingsApi),
  write: (p) => settingsWrite(() => writeEnginePresence(settingsApi, p)),
  local: () => presencePref,
  hadLocalChoice: hasLocalPresence(localStorage),
  applyFromEngine: (p) => {
    applyPanelPresence(setPresencePref(localStorage, p));
    emitTo(WIDGET_LABEL, EV_PRESENCE_PREF, p).catch(() => {/* ignore */});
  },
});

// Onboarding's main-way and language steps (ONB-04, widget window): store the main way, any
// hotkey the user changed there and the languages step's voice models (the Engine downloads
// chosen models on save), then let the shell re-read the hotkeys. First run may end before the daemon is
// up, so persistUsage retries. A newer pick retires an older retry loop. Retries are short (persistUsage caps the wait at 4 s),
// so a Settings save cannot realistically land between the daemon coming up and the write.
let usageGeneration = 0;
/** Not silent: the picks are lost (Engine refused them, or never came up). No values logged. */
const warnNotSaved = (): void => {
  console.warn("onboarding: main way, shortcuts and voice models were not saved");
  noteEvent(invoke, "onboarding-picks-not-saved");
};
/** The newest onboarding picks' write (persistUsage), settled once it is stored or given up. */
let usageStored: Promise<unknown> = Promise.resolve();
void listen<unknown>(EV_USAGE_CHOSEN, (event) => {
  const choice = choiceFromPayload(event.payload);
  if (choice === undefined) return;
  const generation = ++usageGeneration;
  usageStored = persistUsage(
    {
      // Checked when the queued write runs, not when it is queued.
      write: (c) =>
        settingsWrite(() => (generation === usageGeneration ? writeEngineUsage(settingsApi, c) : Promise.resolve("refused" as const))),
      apply: () => { invoke("apply_hotkeys").catch(() => {/* an older shell: hotkeys apply at next start */}); },
      // The chosen voice models: queued now, so voice is ready when the user first talks.
      // Refused off macOS (no downloader) or for an unknown id: nothing to do then.
      download: (voice) => {
        void (async () => {
          // After the write: the models the settings name now for the listed languages.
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

// The widget (onboarding) or the settings window changed the choice. The settings window
// tags its event source:"engine" (already stored there), so it is not pushed back.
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
  if (voiceRef.current?.active === true) return; // voice:
  markPaletteHidden();
  await invoke("hide_panel");
  quickRef.current?.paletteHidden();
}

// ── Widget window (top-right zone, ADR-0006) ───────────────────────────────
// The widget lives in a separate Tauri window ("widget"). main.ts owns the WS
// session; it relays the picker to the widget over Tauri events and routes the
// user's choice/cancel back to the seam's sendResult/sendCancel.
const WIDGET_LABEL = "widget";
const EV_SHOW = "show-picker";
const EV_RESULT = "picker-result";
const EV_CANCEL = "picker-cancel";
const EV_SHOW_TEXT = "show-text";       // main → widget : { content } (display-only)
const EV_TEXT_DISMISS = "text-dismiss"; // widget → main : user dismissed the text card
const EV_SHOW_LOADER = "show-loader";   // main → widget : { prompt } — thinking state (chunk 3)
const EV_SHOW_STATUS = "show-status";   // main → widget : { variant, message } (chunk 3)
const EV_SHOW_APP = "show-app";         // main → widget : { app } — MCP App card (Phase 3a D4)

// Only one picker is live at a time in v0 (single in-flight session, 6.5a guard).
let activeCtx: ToolCallContext | undefined;
let pickerSettled = false;

// Tracks what the widget last rendered, so the teardown timer hides the
// ephemeral picker confirmation but NEVER the persistent text answer.
// Status modes (loader, error, timeout, cancelled) are set here so the
// persist-content path is not confused with a real text answer.
// "app" (Phase 3a D4) is content like "text": an MCP App card, possibly with the turn's text
// reply inside it. It persists until dismissed and is never auto-hidden.
let lastRenderKind: Exclude<RenderMode, "confirmation"> | undefined;

// Widget window dimensions — must match tauri.conf.json width:360.
const WIDGET_WIDTH_LOGICAL = 360;
const WIDGET_Y_LOGICAL = 24;
const WIDGET_MARGIN_RIGHT = 12; // gap from the right edge of the work area
// Fallback x used only when monitor detection fails (rare degraded path).
// Top-left inset is always on-screen; preferable to an off-screen position.
const WIDGET_X_FALLBACK = 24;

/**
 * C2 — runtime right-anchor: where the widget goes, never off-screen. The work area excludes the
 * macOS menu bar and Dock; its origin is used, so secondary monitors (non-zero virtual origin)
 * place correctly. The monitor is the one the user works on (the pointer's, live test
 * 2026-12-10), or the pill's while the quick-voice pill is up, so the card sits under it.
 * Falls back to a top-left inset if no monitor can be read (safety net).
 */
async function widgetPlace(): Promise<{ x: number; y: number }> {
  // While the quick-voice pill is in the top-right corner, the card goes under it.
  const [underPill, monitor] = await Promise.all([
    quickRef.current?.widgetTop().catch(() => undefined),
    (quickRef.current?.isPill === true ? currentMonitor() : activeMonitor()).catch(() => null),
  ]);
  // Defensive: keep the window visible at a best-effort position.
  if (monitor === null) return { x: WIDGET_X_FALLBACK, y: underPill ?? WIDGET_Y_LOGICAL };
  const a = logicalWorkArea(monitor);
  return {
    x: Math.round(a.left + a.width - WIDGET_WIDTH_LOGICAL - WIDGET_MARGIN_RIGHT),
    y: Math.round(underPill ?? a.top + WIDGET_Y_LOGICAL),
  };
}

// The card is placed when it is shown from hidden: a turn shows it several times (loader, answer,
// status), and it must neither jump to the monitor the pointer has moved to meanwhile nor undo the
// user's drag (widget.ts). Cleared when main hides it. While the quick-voice pill is up the card
// always follows it (the pill may have appeared mid-turn).
let widgetPlaced = false;
// Bumped on every hide: a show still awaiting its placement when the card is hidden must not mark
// the next showing as placed (or show the card again).
let widgetGen = 0;
/** The widget window is on screen (shown by main and not hidden since). */
let widgetVisible = false;

/**
 * Speak first (spec proactivity-speak-first): the card main sent to the widget. `token` pairs the
 * widget's shown / closed replies with this showing (the same item may be shown again later).
 */
let proactiveShown: { item: OutboxItem; token: number; ackTimer: ReturnType<typeof setTimeout> | undefined } | undefined;
/** Set once the poller exists: a card taken off screen without the user is shown again later. */
const proactiveRef: { requeue?: (item: OutboxItem) => void } = {};

/** Take the card away without the user (a turn's hide, no ack): the widget drops it, main retries it later. */
function dropProactive(): void {
  const p = proactiveShown;
  if (p === undefined) return;
  proactiveShown = undefined;
  clearTimeout(p.ackTimer);
  emitTo(WIDGET_LABEL, EV_PROACTIVE_DROP, { token: p.token }).catch(() => {/* ignore */});
  proactiveRef.requeue?.(p.item);
}

async function showWidgetWindow(): Promise<void> {
  const w = await WebviewWindow.getByLabel(WIDGET_LABEL);
  if (w === null) return;
  const gen = widgetGen;
  if (!widgetPlaced || quickRef.current?.isPill === true) {
    // Claimed before the awaits, so the turn's next show (often right behind) does not place again.
    widgetPlaced = true;
    try {
      const at = await widgetPlace();
      if (gen !== widgetGen) return; // hidden meanwhile
      await w.setPosition(new LogicalPosition(at.x, at.y));
    } catch (err) {
      if (gen === widgetGen) widgetPlaced = false; // the next show tries again
      throw err;
    }
  }
  await w.setAlwaysOnTop(true);
  await w.show();
  widgetVisible = true;
}

async function hideWidgetWindow(): Promise<void> {
  widgetPlaced = false;
  widgetGen += 1;
  widgetVisible = false;
  // Every hide path, a turn's included: a card still on the widget goes with it and comes back later.
  dropProactive();
  const w = await WebviewWindow.getByLabel(WIDGET_LABEL);
  if (w === null) return;
  await w.hide();
}

function onToolCall(ctx: ToolCallContext): void {
  activeCtx = ctx;
  pickerSettled = false;
  lastRenderKind = "picker";
  // Hide the input window so the picker is the only surface (input already
  // hides on submit in main flow; this guards the click-away/Escape-less path).
  hidePanel().catch(() => {/* ignore */});
  emitTo(WIDGET_LABEL, EV_SHOW, { picker: ctx.picker }).catch(() => {/* ignore */});
  showWidgetWindow().catch(() => {/* ignore */});
}

/**
 * Display-only handler for show_text replies (C3-2).
 * Mirrors the onToolCall show path (hidePanel + emitTo + showWidgetWindow)
 * minus result/cancel wiring (display-only: no tool_result ever sent).
 * Text answers are CONTENT — they persist until human-dismissed (Escape / new
 * request / ×). The teardown timer is NOT invoked for text (see .then() branch).
 */
function onShowText(content: string): void {
  // Phase 3a D4: show_app precedes show_text in a turn. When the app card is up, the widget
  // places the text inside it, so the render kind stays "app".
  if (lastRenderKind !== "app") lastRenderKind = "text";
  hidePanel().catch(() => {/* ignore */});
  emitTo(WIDGET_LABEL, EV_SHOW_TEXT, { content }).catch(() => {/* ignore */});
  showWidgetWindow().catch(() => {/* ignore */});
}

/**
 * Display-only handler for show_app (Phase 3a D4). The widget window hosts the app in a
 * sandboxed iframe; any following show_text joins the same card. No tool_result is ever sent.
 */
function onShowApp(app: AppPayload): void {
  lastRenderKind = "app";
  hidePanel().catch(() => {/* ignore */});
  emitTo(WIDGET_LABEL, EV_SHOW_APP, { app }).catch(() => {/* ignore */});
  showWidgetWindow().catch(() => {/* ignore */});
}

// Cross-window result/cancel — registered once.
void listen<ColorSwatch>(EV_RESULT, (event) => {
  if (activeCtx === undefined || pickerSettled) return;
  pickerSettled = true;
  activeCtx.sendResult(event.payload);
  // C1: do NOT hide the widget here — the confirmation card (rendered in
  // widget.ts onPick before this event arrives) must remain visible during
  // the linger window. hideWidgetWindow() is called in the linger timer below.
});
void listen(EV_CANCEL, () => {
  if (activeCtx === undefined || pickerSettled) return;
  pickerSettled = true;
  activeCtx.sendCancel();
  // Chunk 3: symmetric confirm-then-dismiss for cancel (mirrors picker's confirmation).
  // Show a brief "Cancelled" card in the widget zone, then auto-dismiss after 1200ms.
  lastRenderKind = "cancelled";
  emitTo(WIDGET_LABEL, EV_SHOW_STATUS, { variant: "cancelled" satisfies StatusVariant, message: "Cancelled" }).catch(() => {/* ignore */});
  hideScheduler.scheduleHide(1200, () => { hideWidgetWindow().catch(() => {/* ignore */}); });
});

// Text card dismiss — fired by widget.ts on × click or Escape (when mode=text).
// Engine is one ongoing conversation: closing the card only puts the card away. The thread, the
// socket and the palette's chat stay; the next card starts clean (it shows what is new).
void listen(EV_TEXT_DISMISS, () => {
  if (!isContent(lastRenderKind)) return;
  hideWidgetWindow().catch(() => {/* ignore */});
  lastRenderKind = undefined;
  emitTo(WIDGET_LABEL, EV_CONVERSATION_RESET, {}).catch(() => {/* ignore */});
});

/**
 * Start a due ritual (spec rituals-and-commitments §3): a labelled block inside the one
 * conversation. The daemon binds the run to it; the opening is sent as a normal turn (the user
 * pressed Start). Nothing is cleared. Not while an answer is on its way.
 */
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

// While the rituals view is on screen it stays fresh (drafts land in the background).
const RITUALS_POLL_MS = 15_000;
setInterval(() => {
  if (paletteVisible && palette.view() === "rituals") void ritualsPanel.refresh();
}, RITUALS_POLL_MS);

// ---------------------------------------------------------------------------
// In-flight guard — prevents double-Enter opening a second session (6.5a)
// ---------------------------------------------------------------------------
let inFlight = false;

// ---------------------------------------------------------------------------
// Session-scoped hide timer (gotcha #33).
// A monotonic token stamps each submit; the picker-teardown callback checks it
// and no-ops if a newer session has already started. HideScheduler also
// cancels any pending handle on scheduleHide/cancelPending for belt-and-suspenders.
// ---------------------------------------------------------------------------
const hideScheduler = new HideScheduler();
// A typed "close" (session_end closed_by_request): its own timer, so no other hide replaces it.
// Held back while a Forget question is open in Memory; it happens once the question is gone.
const closeScheduler = createHeldClose({ held: () => palette.asking() });
/** Hides the palette and the answer card once the goodbye was readable. The conversation is kept, as with the palette's Escape. */
function closeAfterReply(): void {
  const myToken = sessionToken;
  closeScheduler.scheduleHide(CLOSE_AFTER_REPLY_MS, () => {
    // A newer turn, or a voice session started meanwhile: leave the window alone.
    if (myToken !== sessionToken || voiceRef.current?.active === true) return;
    hidePanel().catch(() => {/* ignore */});
    // A proactive card that took the widget meanwhile is not this turn's answer: it stays.
    if (proactiveShown === undefined) hideWidgetWindow().catch(() => {/* ignore */});
    lastRenderKind = undefined;
  });
}
let sessionToken = 0; // monotonic; incremented per submit

// ---------------------------------------------------------------------------
// Keyboard: the palette owns the keys (↑↓ ↵ ⇥ ⌘K Esc ⌘,); Enter/Tab on a
// question calls submitText via palette.onAsk.
// ---------------------------------------------------------------------------
/** Before the palette's own keys, in the field and in Memory (memory-view.ts); true when used. */
function hostKey(e: KeyboardEvent): boolean {
  // voice: Escape ends a voice session first; the next Escape steps back as usual.
  if (e.key === "Escape" && voiceRef.current?.active === true) {
    voiceRef.current.stop();
    e.preventDefault();
    return true;
  }
  closeScheduler.cancelPending(); // the user is typing again: do not hide the window under them
  return false;
}
input.addEventListener("keydown", (e: KeyboardEvent) => {
  // Enter that confirms an IME composition (e.g. accents, CJK) is not a submit.
  if (e.isComposing) return;
  if (!hostKey(e) && palette.handleKey(e)) e.preventDefault();
});
// A click anywhere in the palette counts like a key: the user is still here.
document.addEventListener("pointerdown", () => closeScheduler.cancelPending());

/**
 * Send one question to the Engine (the palette and voice call this). Resolves once the turn has
 * settled, with that turn's show_text content (undefined for a picker, error, timeout, or a
 * guarded re-submit), so voice can speak it.
 */
function submitText(
  raw: string,
  onSent?: (clientSessionId: string) => void,
  spoken = false,
): Promise<string | undefined> {
  // Guard: ignore re-submit while a round-trip is in progress (6.5a).
  if (inFlight) return Promise.resolve(undefined);
  const text = raw.trim();
  if (!text) return Promise.resolve(undefined);

  // A new request replaces any persistent answer (content dismiss-on-new-request).
  if (lastRenderKind !== undefined) {
    hideWidgetWindow().catch(() => {});
    lastRenderKind = undefined;
  }

  // #33: cancel any pending prior-session hide timer and bump the session
  // token so stale in-flight callbacks know they are superseded.
  hideScheduler.cancelPending();
  closeScheduler.cancelPending();
  sessionToken += 1;

  // Lock against re-submit (6.5a). Loader is shown via onSessionStart below.
  inFlight = true;
  const viaPalette = paletteVisible;
  let answeredInline = false;
  const route = () => ({ viaPalette, paletteVisible, widgetKind: lastRenderKind, answeredInline });
  // A spoken turn while the quick-voice pill is up: the pill's captions are the only surface.
  const inPill = () =>
    shownInPill({
      spoken,
      // Only while voice still runs: in the pill's error linger the answer would not be spoken.
      pillVisible: quickRef.current?.isPill === true && voiceRef.current?.active === true,
      widgetKind: lastRenderKind,
    });
  // Asked from the palette: the prompt and thinking state show inline there right away, so a
  // failure before the session starts (daemon down) still has a place to show.
  if (viaPalette) palette.requestStarted(text);

  // voice: remember this turn's show_text so the voice path can speak it.
  let shown: string | undefined;
  // A turn not asked from the palette (the voice pill, a card) is still part of the one
  // conversation: its prompt and answers are recorded in the palette's chat.
  let recorded = false;

  return connection.runSession(text, {
    // No thread id: the daemon continues its one conversation.
    onToolCall: (ctx) => {
      if (viaPalette) palette.handedOff();
      onToolCall(ctx);
    },
    onShowText: (content) => {
      shown = content;
      // Inline in the palette when it is up; otherwise the widget card (and the palette
      // still records it, so the chat is complete when it is summoned again).
      if (viaPalette) {
        palette.answer(content);
        palettePresenceEvent({ type: "content-shown" });
        if (answerInline(route())) {
          answeredInline = true;
          return;
        }
      } else {
        palette.record(recorded ? undefined : text, content);
        recorded = true;
      }
      if (inPill()) return; // the pill speaks it and shows it as captions
      onShowText(content);
    },
    onShowApp: (app) => {
      if (viaPalette) palette.handedOff();
      onShowApp(app);
    },
    onSessionStart: (clientSessionId) => {
      onSent?.(clientSessionId); // voice: the daemon follows this reply's text while it streams
      palettePresenceEvent({ type: "request-sent" });
      // Asked from the palette: the thinking state and the answer show inline there.
      if (viaPalette) return;
      // A spoken turn in the pill: its captions say what Engine does, no thinking card under it.
      if (inPill()) return;
      // Chunk 3: show the thinking loader in the widget zone immediately after
      // session_start is sent — before any content arrives.
      // Loader is "until-replaced" (not timed) — it is replaced by the first
      // onToolCall / onShowText / error / cancel, never by a timer.
      lastRenderKind = "loader";
      // The prompt rides along so the widget can show it in the conversation view.
      emitTo(WIDGET_LABEL, EV_SHOW_LOADER, { prompt: text }).catch(() => {/* ignore */});
      showWidgetWindow().catch(() => {/* ignore */});
    },
  })
    .then((result) => {
      // 6.5b SUCCESS: branch on what the widget rendered.
      // Status is shown in the widget zone (chunk 3) — #status in the main window
      // has been removed (Nit A: vestigial element gone).

      // ── D1 (chunk 4): wire-level error/timeout card ────────────────────
      // The daemon emits session_end{reason:"error"|"timeout"} on provider
      // failures (formatErrorEnd strips detail). runSession resolves (not
      // rejects) for all reason values — the .catch() path only fires on
      // transport-level failures. So D1 lives here, not in .catch().
      // Guard: only intercept when the widget is showing a loader or nothing
      // (if text/picker is already rendered, a race-condition session_end
      // must not override real content).
      const endStatus = statusForEndReason(result.reason);
      palettePresenceEvent({ type: "content-shown" });
      // The user asked Engine to close, in typed text: the goodbye shows through the branches
      // below as any reply does, then the window hides (the one timer that hides an answer).
      if (closesWindow({ reason: result.reason, spoken, voiceActive: voiceRef.current?.active === true })) {
        closeAfterReply();
      }
      // Palette turn whose answer (or error) is shown inline: only release the latches.
      // A palette turn with no answer: record the outcome in the chat (shown now or on next summon).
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
        }).catch(() => {/* ignore */});
        showWidgetWindow().catch(() => {/* ignore */});
        hideScheduler.scheduleHide(endStatus.ms, () => {
          hideWidgetWindow().catch(() => {/* ignore */});
        });
        hidePanel().catch(() => {/* ignore */});
        inFlight = false;
        activeCtx = undefined;
        pickerSettled = false;
        return;
      }

      // ── Fix 2 (review hardening): single-owner cancel dismiss ──────────
      //
      // Exactly THREE paths reach .then():
      //   "text"      — content persists (no hide ever). Release latches only.
      //   "app"       — MCP App card (Phase 3a D4): content, same as "text".
      //   "picker"    — ephemeral confirmation. Schedule the 1200ms teardown.
      //   "cancelled" — EV_CANCEL handler ALREADY owns the 1200ms timed dismiss.
      //                 Release latches immediately; do NOT schedule a second hide.
      //   "loader"    — session ended before any content (edge case). Hide immediately.
      //   undefined   — defensive fallback; behave like loader.
      //
      // INVARIANT (content-persist): No timer in this .then() ever auto-hides
      // a text answer or an app card, except closeAfterReply above (the user asked to close). "text" and "app" are the ONLY content render
      // kinds; no other path may set lastRenderKind to either before this branch.

      if (isContent(lastRenderKind)) {
        // Content persists. Only release the input/session latches.
        // lastRenderKind stays "text"/"app" so dismiss handlers (Escape/×/new-request)
        // know a card is live and can hide the widget on demand.
        hidePanel().catch(() => {});
        inFlight = false;
        activeCtx = undefined;
        pickerSettled = false;
      } else if (lastRenderKind === "picker") {
        // Picker confirmation stays ephemeral (~1200ms, ADR-0006 2026-06-01).
        // #33: capture the token at schedule time; the callback is a no-op if a
        // newer session started before the 1200ms elapsed (belt-and-suspenders
        // alongside HideScheduler's own cancelPending).
        const myToken = sessionToken;
        hideScheduler.scheduleHide(1200, () => {
          if (myToken !== sessionToken) return; // superseded — abort
          hidePanel().catch(() => {/* ignore hide errors */});
          hideWidgetWindow().catch(() => {/* ignore */});
          input.value = "";
          inFlight = false;
          activeCtx = undefined;
          pickerSettled = false;
          lastRenderKind = undefined;
        });
      } else {
        // "cancelled": EV_CANCEL already scheduled the 1200ms hide — release
        //              latches here so a new request is not blocked, but do NOT
        //              schedule another hide (that would cancel the EV_CANCEL one).
        // "loader" / undefined: session ended before content — hide immediately.
        hidePanel().catch(() => {});
        if (lastRenderKind !== "cancelled") {
          // No cancel card is showing — tear down immediately, and end the widget's
          // "thinking" presence (otherwise its busy clock keeps ticking while hidden).
          hideWidgetWindow().catch(() => {/* ignore */});
          // content-shown (not settled): ends thinking but keeps voice speaking/listening.
          emitTo(WIDGET_LABEL, EV_PRESENCE, { type: "content-shown" }).catch(() => {/* ignore */});
          lastRenderKind = undefined;
        }
        // For "cancelled": keep lastRenderKind so the EV_CANCEL hide callback
        // can identify what it's dismissing; it clears the window at 1200ms.
        inFlight = false;
        activeCtx = undefined;
        pickerSettled = false;
      }
    })
    .catch((err: unknown) => {
      palettePresenceEvent({ type: "settled" });
      // 6.5c FAILURE: classify the rejection and show a timed status card in
      // the widget zone (chunk 3 — moves status out of the hidden main window).
      //
      // Handshake-timeout (gotcha #42): discriminated by err.name === "HandshakeTimeoutError"
      // (set in session-client.ts), with a /timed out/i message fallback for safety.
      // Timeout renders a friendly "taking too long" card (~2500ms) — never the raw message.
      // Any other error renders the "error" card with the message (~2000ms).
      //
      // A palette turn never showed the widget, so the card paths show it explicitly.
      const isTimeout =
        (err instanceof Error && err.name === "HandshakeTimeoutError") ||
        (err instanceof Error && /timed out/i.test(err.message));

      // No socket to the Engine: the card says so and offers Restart Engine (WP6 error card).
      const isOffline = err instanceof Error && err.name === "NoConnectionError";

      const inlineMessage = isTimeout
        ? "No response — the model is taking too long. Try again."
        : isOffline ? `${OFFLINE_TITLE}. I'll reconnect on my own.`
        : err instanceof Error ? err.message : String(err);
      if (viaPalette && !answeredInline && lastRenderKind === undefined) palette.failed(inlineMessage);
      if (outcomeInline(route())) {
        // Shown inline in the palette; no widget card.
      } else if (isTimeout) {
        lastRenderKind = "timeout";
        emitTo(WIDGET_LABEL, EV_SHOW_STATUS, {
          variant: "timeout" satisfies StatusVariant,
          message: "No response — the model is taking too long. Try again.",
        }).catch(() => {/* ignore */});
        showWidgetWindow().catch(() => {/* ignore */});
        hideScheduler.scheduleHide(2500, () => { hideWidgetWindow().catch(() => {/* ignore */}); });
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        lastRenderKind = "error";
        emitTo(WIDGET_LABEL, EV_SHOW_STATUS, { variant: "error" satisfies StatusVariant, message: isOffline ? OFFLINE_TITLE : msg, offline: isOffline }).catch(() => {/* ignore */});
        showWidgetWindow().catch(() => {/* ignore */});
        // The offline card has a button: give the user time to reach it.
        hideScheduler.scheduleHide(isOffline ? OFFLINE_CARD_MS : 2000, () => { hideWidgetWindow().catch(() => {/* ignore */}); });
      }
      inFlight = false;
      activeCtx = undefined;
      pickerSettled = false;
    })
    .then(() => shown);
}

// ---------------------------------------------------------------------------
// On window focus (hotkey reveals the window): clear input + re-focus.
// Uses the pure DOM focus event — no Tauri event system needed,
// avoiding the need for core:event:* permissions.
//
// #34 clear-on-open — two-part coverage:
//   (a) This focus handler clears input.value when not in-flight (primary path).
//   (b) #33 fix (hideScheduler + sessionToken) eliminates the stale-timer re-show
//       path that could have bypassed this guard — a cancelled timer never fires,
//       so there is no re-show event that would skip the clear. Together they make
//       #34 robust: the input is always empty when the user sees the panel again.
//   NOTE: No idle-timer clear — clearing on open is the only trigger (OUT per spec).
// ---------------------------------------------------------------------------
window.addEventListener("focus", () => {
  closeScheduler.cancelPending(); // summoned again: a pending close-after-goodbye must not hide it
  // voice: a click on the quick-voice pill focuses this window, but the palette is not on screen.
  if (quickRef.current?.isPill === true) return;
  paletteVisible = true;
  cornerOrb.show(); // also on a later focus: the orb is ordered in front of the palette again
  void presenceSync.pull();
  // Raycast-style "pop to root": after a while away, open on the command list.
  if (!inFlight && hiddenAt !== 0 && Date.now() - hiddenAt > POP_TO_ROOT_MS) palette.popToRoot();
  palette.focus();
});

// ---------------------------------------------------------------------------
// Blur-dismiss for the `main` input window (deferred input_blur_dismiss
// follow-up, chunk 2 Task 2.4). The main window is a normal focusable window;
// losing focus / click-outside hides it. Pure-DOM — no lib.rs change needed
// (the symmetric `focus` listener above already proves DOM events work here).
// This is for the INPUT window ONLY — the click-through `widget` window is NOT
// dismissed on outside clicks (ADR-0006 2026-05-31).
// Guarded by inFlight so a widget interaction mid-round-trip does not tear down
// the session (the widget window is focus:false per tauri.conf.json so normal
// usage will not trigger blur; the guard is defense-in-depth).
// ---------------------------------------------------------------------------
window.addEventListener("blur", () => {
  if (voiceRef.current?.active === true) return; // voice: keep the panel (and the mic) alive
  // Like a launcher, clicking away hides the palette even mid-turn; the answer then goes to the
  // widget card (routing.ts). Only a turn not shown in the palette keeps the old guard.
  if (inFlight && !paletteVisible) return;
  hidePanel().catch(() => {/* ignore */});
});

// ---------------------------------------------------------------------------
// voice: in-app voice (spec voice-in-app-v1). Logic lives in src/voice/; main.ts only supplies
// a mic button in the palette's #voice-slot, a state word in its footer, and the brain path (the
// same submitText as typed text, so answers, memory and widgets behave identically).
// ---------------------------------------------------------------------------
const voiceButton = document.createElement("button");
voiceButton.id = "voice-toggle";
voiceButton.type = "button";
voiceButton.title = "Voice (Alt+V)";
voiceButton.setAttribute("aria-label", "Voice");
voiceButton.setAttribute("aria-pressed", "false");
voiceButton.tabIndex = -1;
voiceButton.appendChild(icon("mic", 17)); // monochrome line icon in the field (board R-PAL)
palette.micSlot.appendChild(voiceButton); // #voice-slot at the right end of the search bar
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
    // A typed turn or a picker's 1200 ms linger may still hold the in-flight latch: wait for it
    // (bounded by the handshake timeout) instead of dropping the spoken turn.
    const deadline = Date.now() + 35_000;
    while (inFlight && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (inFlight) return undefined;
    input.value = text;
    return submitText(text, onSent, true);
  },
  onStateChange: (state, detail, active) => quickRef.current?.voiceState(state, detail, active),
  onCaption: (ev) => quickRef.current?.caption(ev),
  // Every voice start (mic button, Alt+V, Talk shortcut): is voice on in the Engine? Off: the
  // start says so and connects nothing; it never turns voice on (voice/auto-enable.ts).
  voiceOn: () => engineVoiceOn(settingsApi),
});
// Appearance (pill place and style): the local copy is read each time the pill appears. The
// Engine's copy wins at boot; the settings window announces every save. Latest wins: a reply
// from the Engine is applied only if nothing changed locally since it was asked for.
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
  // A pill on screen moves to the place just picked in Settings (not only the next time it opens).
  quickRef.current?.replace();
});
// Pill writes go to the Engine one after another, so an older drag can't land after a newer one.
let pillWrites: Promise<void> = Promise.resolve();
// voice: second global hotkey (lib.rs, default PageUp): voice conversation in a top-right pill, no palette.
quickRef.current = mountQuickVoice({
  voice: () => voiceRef.current,
  pref: presencePref,
  onCollapsed: () => {
    if (paletteVisible) markPaletteHidden();
  },
  onExpanded: () => {
    paletteVisible = true;
    cornerOrb.show();
    palette.focus();
  },
  pill: () => appearance.pill,
  // A dragged pill stays where it was put: remembered locally at once, then in the Engine.
  onDragged: (custom) => {
    const pill = { ...appearance.pill, position: "custom" as const, custom };
    applyAppearance({ ...appearance, pill });
    const gen = appearanceGen;
    pillWrites = pillWrites.then(() => writeEnginePill(settingsApi, pill)).then((stored) => {
      if (stored && gen === appearanceGen) applyAppearance(stored);
    }, () => {/* Engine unreachable: the local copy keeps the place */});
  },
});

// ---------------------------------------------------------------------------
// Speak first, with permission (ADR-0022, spec proactivity-speak-first). The daemon decides
// between a spoken sentence and a silent card; this window polls its outbox and shows the card in
// the widget window when nothing else is there. The daemon speaks only after this poll picked
// the item up, so the card (the visual cue) always comes first.
// ---------------------------------------------------------------------------
/** No "shown" from the widget in this time (still loading, an event lost): try the card again later. */
const PROACTIVE_ACK_MS = 5000;
let proactiveToken = 0;
/** Show the card's showing to the widget once the window is really on screen (the cue comes first). */
async function showProactive(token: number, item: OutboxItem): Promise<void> {
  try {
    await showWidgetWindow();
  } catch {
    /* handled below: not visible */
  }
  if (proactiveShown?.token !== token) return; // taken back meanwhile (a hide dropped and requeued it)
  if (!widgetVisible) {
    proactiveShown = undefined;
    proactivePoller.requeue(item);
    return;
  }
  proactiveShown.ackTimer = setTimeout(() => {
    if (proactiveShown?.token !== token) return;
    dropProactive();
    // The card owns the window (lastRenderKind was cleared when it took it): hide it again.
    if (lastRenderKind === undefined) hideWidgetWindow().catch(() => {/* ignore */});
  }, PROACTIVE_ACK_MS);
  emitTo(WIDGET_LABEL, EV_SHOW_PROACTIVE, { item, token }).catch(() => {/* the ack timer retries it */});
}
const proactivePoller = new ProactivePoller({
  api: settingsApi,
  // Free: no turn running, no card already out, and nothing else on screen in the widget (a timed
  // status card that already went away leaves lastRenderKind set, so the window state decides).
  canShow: () => !inFlight && proactiveShown === undefined && (lastRenderKind === undefined || !widgetVisible),
  show: (item) => {
    const token = ++proactiveToken;
    // The card takes the window: a stale status kind of a card already gone must not keep it open
    // after this card closes.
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
// The widget is busy with first-run onboarding: keep the card for a later poll.
void listen<unknown>(EV_PROACTIVE_REFUSED, (event) => {
  if (proactiveShown === undefined || proactiveShown.token !== proactiveTokenOf(event.payload)) return;
  clearTimeout(proactiveShown.ackTimer);
  proactivePoller.requeue(proactiveShown.item);
  proactiveShown = undefined;
});
proactivePoller.start();
// The card closed: by the user (×, Mute, Never, its action) or because a turn drew over it
// (requeue: shown again when the window is free). Only the current showing counts.
void listen<unknown>(EV_PROACTIVE_CLOSED, (event) => {
  if (proactiveShown === undefined || proactiveShown.token !== proactiveTokenOf(event.payload)) return;
  const { item } = proactiveShown;
  clearTimeout(proactiveShown.ackTimer);
  proactiveShown = undefined;
  if ((event.payload as { requeue?: unknown } | null)?.requeue === true) proactivePoller.requeue(item);
  if (lastRenderKind === undefined) hideWidgetWindow().catch(() => {/* ignore */});
  proactivePoller.drain();
});

/** Bring up the palette from a card (Tauri shows and focuses it; this webview may not focus itself). */
async function openPaletteForCard(): Promise<boolean> {
  if (quickRef.current?.isPill === true) return false; // the window is the voice pill right now
  hiddenAt = 0; // opened on purpose: no "pop to root" over the view the card asked for
  try {
    await invoke("open_window", { label: "main" });
  } catch {
    return false;
  }
  paletteVisible = true;
  cornerOrb.show();
  return true;
}
/**
 * The card's action (spec rituals-and-commitments §3, proactivity-speak-first D1): a ritual starts
 * in the palette through startRitual (inside the one conversation); "Open" shows the rituals
 * view. False when it could not start; the card then says so and stays.
 */
async function runCardAction(action: ProactiveAction): Promise<boolean> {
  if (action.kind === "open_commitments") {
    if (!(await openPaletteForCard())) return false;
    palette.openRituals();
    return true;
  }
  if (inFlight) return false;
  await openPaletteForCard(); // a failed open still starts it: the answer goes to the widget
  return startRitual(action.runId);
}
// Onboarding ended with Start or Skip (live test 2026-12-12: it just closed): open the main way.
// Talk brings the pill up and starts voice once the picks are stored: picking Talk stores voice
// on, and a start never turns it on by itself (usage.ts openMainWay, voice/auto-enable.ts).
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
  const reply = (ok: boolean): void => void emitTo(WIDGET_LABEL, EV_PROACTIVE_ACTION_DONE, { req, ok }).catch(() => {/* the widget times out */});
  const parsed = ProactiveAction.safeParse(p?.action);
  if (!parsed.success) return reply(false);
  runCardAction(parsed.data).then(reply, () => reply(false));
});
