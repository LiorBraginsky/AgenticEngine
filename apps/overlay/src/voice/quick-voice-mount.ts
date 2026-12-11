/**
 * Runs quick voice (quick-voice.ts) in the main window: the pill DOM, the window size/position,
 * and the two Tauri events. main.ts supplies the voice handle and the palette hooks.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import type { PresencePref } from "../presence/prefs.js";
import type { PresenceView } from "../presence/state.js";
import type { MountedVoice } from "./mount.js";
import { createPillView } from "./pill-view.js";
import { activeMonitor } from "../lifecycle/active-monitor.js";
import { DRAG_SLOP } from "../lifecycle/drag-window.js";
import {
  ERROR_LINGER_MS,
  EV_PANEL_SHOWN,
  EV_VOICE_HOTKEY,
  centeredPosition,
  quickVoiceStep,
  type QuickVoiceEffect,
  type QuickVoiceInput,
  type QuickVoiceMode,
} from "./quick-voice.js";
import type { CaptionEvent } from "./captions.js";
import type { PillPref } from "../appearance/prefs.js";
import { customFromPoint, pillRect, pillSize as pillRectSize, widgetTopFor } from "./pill-place.js";
import type { VoiceIndicatorState } from "./voice-controller.js";

/** Must match the main window in tauri.conf.json. */
const PALETTE_WIDTH = 750;
const PALETTE_HEIGHT = 474;

export interface QuickVoiceOptions {
  voice(): MountedVoice | undefined;
  pref: PresencePref;
  /** The palette left the screen (it collapsed into the pill). */
  onCollapsed(): void;
  /** The pill grew back into the palette, which now has focus. */
  onExpanded(): void;
  /** Where the pill goes and how it looks (Appearance), read each time it appears. */
  pill(): PillPref;
  /** The user dragged the pill: its new place, to remember (fractions of the work area). */
  onDragged?(custom: { x: number; y: number }): void;
}

export interface QuickVoice {
  /** The pill (or its error moment) is on screen. */
  readonly isPill: boolean;
  /** Feed every voice state change here (mountVoice's onStateChange). */
  voiceState(state: VoiceIndicatorState, detail: string | undefined, active: boolean): void;
  presence(view: PresenceView): void;
  /** Feed every caption event here (mountVoice's onCaption). */
  caption(ev: CaptionEvent): void;
  setPref(pref: PresencePref): void;
  setLevel(level: number): void;
  /** Top of the widget card while the pill is up (logical px), else undefined. */
  widgetTop(): Promise<number | undefined>;
}

export function mountQuickVoice(opts: QuickVoiceOptions): QuickVoice {
  // × (and Escape) end voice; during the error moment they close the pill at once.
  const endFromPill = (): void => {
    if (mode === "closing") step({ type: "closing-elapsed" });
    else opts.voice()?.stop();
  };
  const view = createPillView(document.body, opts.pref, endFromPill);
  const pill = view.el;
  pill.hidden = true;
  const presence = view.presence;

  const win = getCurrentWindow();
  let mode: QuickVoiceMode = "off";
  // Bumped when the palette hotkey shows the window: a queued hide from before must not hide it.
  let summonGen = 0;
  let lingerTimer: ReturnType<typeof setTimeout> | undefined;
  // Window moves run one after another, so a fast double press cannot interleave them.
  let chain: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>): void => {
    chain = chain.then(job).catch(() => {/* best effort: a failed move must not block the next */});
  };

  const setLayout = (pillOn: boolean): void => {
    // Rust must know, so the palette hotkey expands a focused pill instead of hiding it (lib.rs).
    void invoke("set_pill_mode", { on: pillOn }).catch(() => {/* older shell: best effort */});
    pill.hidden = !pillOn;
    // A drag in progress ends with the pill: a late frame must not move the palette.
    if (!pillOn) cancelDrag();
    if (pillOn) document.documentElement.dataset["layout"] = "pill";
    else delete document.documentElement.dataset["layout"];
    if (pillOn) presence.wake(); // a hidden orb would otherwise wait out its poll before drawing
  };

  const run = (effect: QuickVoiceEffect): void => {
    switch (effect) {
      case "show-pill":
        if (lingerTimer !== undefined) clearTimeout(lingerTimer);
        lingerTimer = undefined;
        opts.onCollapsed();
        // Keys must not go on into the hidden palette input.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        queue(async () => {
          // The monitor the user works on (the pointer's), not the one the hidden window is on.
          const m = await activeMonitor();
          const pref = opts.pill();
          pill.dataset["style"] = pref.style;
          setLayout(true);
          const fallback = { x: 0, y: 0, ...pillRectSize(pref.style) };
          const r = m !== null ? pillRect(m, pref) : fallback;
          placed = { x: r.x, y: r.y };
          await win.setSize(new LogicalSize(r.width, r.height));
          if (m !== null) await win.setPosition(new LogicalPosition(r.x, r.y));
          // show() orders the window front without activating the app: the user's app keeps
          // the keyboard (unproven on macOS, see the PR).
          await win.show();
        });
        return;
      case "start-voice":
        // After the pill is on screen: the mic opens in a visible window.
        queue(async () => {
          if (mode !== "pill") return; // ended while the pill was being shown
          const v = opts.voice();
          v?.start();
          // Nothing started (mute state not read yet, voice not mounted): do not leave a dead pill.
          if (v?.active !== true) step({ type: "voice-ended", error: false });
        });
        return;
      case "stop-voice":
        opts.voice()?.stop();
        return;
      case "hide-pill": {
        const gen = summonGen;
        queue(async () => {
          if (gen === summonGen) await win.hide();
          setLayout(false);
          // Size and centre while hidden. Also centring here (not only in lib.rs) keeps the palette
          // centred if its hotkey lands between hide() and setSize().
          const m = await currentMonitor();
          await win.setSize(new LogicalSize(PALETTE_WIDTH, PALETTE_HEIGHT));
          if (m !== null) {
            const p = centeredPosition(m, PALETTE_WIDTH, PALETTE_HEIGHT);
            await win.setPosition(new LogicalPosition(Math.round(p.x), Math.round(p.y)));
          }
        });
        return;
      }
      case "hide-pill-later":
        lingerTimer = setTimeout(() => {
          lingerTimer = undefined;
          step({ type: "closing-elapsed" });
        }, ERROR_LINGER_MS);
        return;
      case "expand-palette":
        if (lingerTimer !== undefined) clearTimeout(lingerTimer);
        lingerTimer = undefined;
        queue(async () => {
          const m = await currentMonitor();
          setLayout(false);
          await win.setSize(new LogicalSize(PALETTE_WIDTH, PALETTE_HEIGHT));
          if (m !== null) {
            const p = centeredPosition(m, PALETTE_WIDTH, PALETTE_HEIGHT);
            await win.setPosition(new LogicalPosition(Math.round(p.x), Math.round(p.y)));
          }
          opts.onExpanded();
        });
        return;
    }
  };

  function step(input: QuickVoiceInput): void {
    const next = quickVoiceStep(mode, input);
    mode = next.mode;
    for (const e of next.effects) run(e);
  }

  // Drag the pill anywhere (Appearance: "+ drag, remembered"). The window is moved with
  // setPosition (already allowed for this window), so no new Tauri permission is needed.
  let placed = { x: 0, y: 0 };
  let drag: { id: number; sx: number; sy: number; wx: number; wy: number; moved: boolean } | null = null;
  let frame = 0;
  function cancelDrag(): void {
    drag = null;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
  }
  pill.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (e.target as Element | null)?.closest(".vp-stop")) return;
    drag = { id: e.pointerId, sx: e.screenX, sy: e.screenY, wx: placed.x, wy: placed.y, moved: false };
    try { pill.setPointerCapture(e.pointerId); } catch { /* not capturable: moves still arrive while over the pill */ }
  });
  pill.addEventListener("pointermove", (e) => {
    const d = drag;
    if (d === null || e.pointerId !== d.id) return;
    const dx = e.screenX - d.sx;
    const dy = e.screenY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    d.moved = true;
    placed = { x: Math.round(d.wx + dx), y: Math.round(d.wy + dy) };
    if (frame !== 0) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (pill.hidden) return;
      void win.setPosition(new LogicalPosition(placed.x, placed.y)).catch(() => {/* best effort */});
    });
  });
  const endDrag = (e: PointerEvent): void => {
    const d = drag;
    if (d === null || e.pointerId !== d.id) return;
    cancelDrag();
    if (!d.moved || pill.hidden) return;
    const at = placed;
    // Queued behind any window move, so the last drag frame has landed before we read the monitor.
    queue(async () => {
      const m = await currentMonitor();
      if (m === null || pill.hidden) return; // no monitor: the place is not remembered
      // The style the pill on screen has (set at show), not one changed in Settings meanwhile.
      const style = pill.dataset["style"] === "compact" ? "compact" : "captions";
      const custom = customFromPoint(m, style, at.x, at.y);
      // Snap back inside the screen now (the stored place is clamped), not only on the next show.
      const r = pillRect(m, { position: "custom", custom, style });
      placed = { x: r.x, y: r.y };
      // Always move: the last drag frame was cancelled, and this also orders it through the queue.
      await win.setPosition(new LogicalPosition(r.x, r.y));
      opts.onDragged?.(custom);
    });
  };
  pill.addEventListener("pointerup", endDrag);
  pill.addEventListener("pointercancel", endDrag);
  pill.addEventListener("lostpointercapture", endDrag);

  // A reloaded webview starts with no pill: make Rust agree (its flag outlives the page).
  setLayout(false);
  void listen(EV_VOICE_HOTKEY, () => step({ type: "hotkey", voiceActive: opts.voice()?.active === true }));
  void listen(EV_PANEL_SHOWN, () => {
    summonGen += 1;
    step({ type: "palette-summoned" });
  });
  // Escape on a focused pill ends voice, like in the palette.
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && mode !== "off") {
      e.preventDefault();
      endFromPill();
    }
  });

  return {
    get isPill() {
      return mode !== "off";
    },
    voiceState(state, detail, active) {
      view.setState(state, detail);
      if (!active) step({ type: "voice-ended", error: state === "error" });
    },
    presence: (view) => presence.update(view),
    setPref: (p) => presence.setPref(p),
    caption: (ev) => view.caption(ev),
    setLevel: (v) => {
      presence.setLevel(v);
      view.setLevel(v);
    },
    async widgetTop() {
      if (mode === "off") return undefined;
      const m = await currentMonitor();
      return m === null ? undefined : widgetTopFor(m, opts.pill());
    },
  };
}
