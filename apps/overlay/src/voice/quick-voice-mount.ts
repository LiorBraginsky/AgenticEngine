/**
 * Runs quick voice in the main window: the window size/position, the Tauri events, and one of two
 * surfaces. With an orb as the look it is the companion (companion.ts): a large orb with a bubble,
 * which tucks behind the screen edge between conversations. With no avatar (voice only) it is the
 * pill (quick-voice.ts). main.ts supplies the voice handle and the palette hooks.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import type { PresencePref } from "../presence/prefs.js";
import type { PresenceView } from "../presence/state.js";
import type { MountedVoice } from "./mount.js";
import { createPillView } from "./pill-view.js";
import { createCompanionView } from "./companion-view.js";
import { popupCompanionMenu } from "./companion-menu.js";
import { glideWindow, type Point } from "./window-glide.js";
import {
  companionMenu,
  companionOnScreen,
  companionRect,
  companionSize,
  companionStep,
  tuckedRect,
  orbStateFor,
  type CompanionEffect,
  type CompanionInput,
  type CompanionMenuEntry,
  type CompanionMenuId,
  type CompanionMode,
} from "./companion.js";
import { activeMonitor } from "../lifecycle/active-monitor.js";
import { makeWindowDraggable } from "../lifecycle/drag-window.js";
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
import {
  customFromPoint,
  customFromPointFor,
  pillRect,
  pillSize as pillRectSize,
  placeRect,
  widgetTopFor,
  widgetTopUnder,
} from "./pill-place.js";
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
  /** Shows the companion's context menu; the default is a native menu (companion-menu.ts). */
  menu?(entries: CompanionMenuEntry[], pick: (id: CompanionMenuId) => void): void;
}

/** "Show text in bubble" (the companion's menu): a look of this window only, kept in the webview. */
const BUBBLE_WORDS_KEY = "engine.ui.companion.words";
function readBubbleWords(): boolean {
  try {
    return localStorage.getItem(BUBBLE_WORDS_KEY) !== "0";
  } catch {
    return true;
  }
}
function writeBubbleWords(on: boolean): void {
  try {
    localStorage.setItem(BUBBLE_WORDS_KEY, on ? "1" : "0");
  } catch {
    /* no storage: the choice lasts until the window reloads */
  }
}

export interface QuickVoice {
  /** The main window is a voice surface (the pill or the companion), not the palette. */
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
  /** Appearance changed in Settings: a pill on screen takes its new place and style at once. */
  replace(): void;
  /** Bring the pill up and start voice, like the Talk shortcut; nothing if it is already up. */
  open(): void;
  /** The palette left the screen (Escape, a click elsewhere, its shortcut): a parked companion returns. */
  paletteHidden(): void;
}

export function mountQuickVoice(opts: QuickVoiceOptions): QuickVoice {
  // × (and Escape) end voice; during the error moment they close the pill at once.
  const endFromPill = (): void => {
    if (mode === "closing") step({ type: "closing-elapsed" });
    else if (cmode === "closing") cstep({ type: "closing-elapsed" });
    else opts.voice()?.stop();
  };
  let pref = opts.pref;
  const view = createPillView(document.body, opts.pref, endFromPill);
  const pill = view.el;
  pill.hidden = true;
  const presence = view.presence;
  const companion = createCompanionView(document.body, opts.pref, {
    onOrbClick: () => cstep({ type: "orb-click" }),
    onOrbDoubleClick: () => cstep({ type: "orb-double-click" }),
    onMenu: () => openMenu(),
    onBubble: (shown) => {
      // The window makes room under the orb; its top-left stays, so the orb does not move.
      queue(async () => {
        if (cmode !== "shown" && cmode !== "closing") return;
        const size = companionSize(shown);
        await win.setSize(new LogicalSize(size.width, size.height));
      });
    },
  });
  companion.el.hidden = true;
  let bubbleWords = readBubbleWords();
  companion.setWords(bubbleWords);
  // The mic was closed from the orb (not from the tray): the orb's mute ends with its conversation,
  // and summoning the orb again listens. A mute set in the tray is never lifted here.
  let orbMuted = false;
  const setMic = (muted: boolean): void => {
    orbMuted = muted;
    // Through the shell, so the tray's check mark agrees (it answers with "voice-mute", which
    // mount.ts applies). A shell without the command: the mic is closed here.
    const direct = (): void => opts.voice()?.setMuted(muted);
    void invoke<unknown>("mute_voice", { muted }).then((r) => { if (typeof r !== "boolean") direct(); }, direct);
  };
  const clearOrbMute = (): void => {
    if (orbMuted) setMic(false);
  };
  let speaking = false;

  const win = getCurrentWindow();
  let mode: QuickVoiceMode = "off";
  let cmode: CompanionMode = "off";
  // Bumped when the palette hotkey shows the window: a queued hide from before must not hide it.
  let summonGen = 0;
  let lingerTimer: ReturnType<typeof setTimeout> | undefined;
  // Window moves run one after another, so a fast double press cannot interleave them.
  let chain: Promise<void> = Promise.resolve();
  const queue = (job: () => Promise<void>): void => {
    chain = chain.then(job).catch(() => {/* best effort: a failed move must not block the next */});
  };

  let layout: "palette" | "pill" | "companion" = "palette";
  const setLayoutTo = (next: "palette" | "pill" | "companion"): void => {
    // Rust must know, so the palette hotkey expands a focused pill instead of hiding it (lib.rs).
    void invoke("set_pill_mode", { on: next !== "palette" }).catch(() => {/* older shell: best effort */});
    // The companion paints only its orb and bubble: the window drops its glass and shadow for it.
    if ((next === "companion") !== (layout === "companion")) {
      void invoke("set_window_bare", { bare: next === "companion" }).catch(() => {/* older shell: best effort */});
    }
    layout = next;
    pill.hidden = next !== "pill";
    companion.el.hidden = next !== "companion";
    if (next === "palette") delete document.documentElement.dataset["layout"];
    else document.documentElement.dataset["layout"] = next;
    // A hidden orb would otherwise wait out its poll before drawing.
    if (next === "pill") presence.wake();
    if (next === "companion") companion.presence.wake();
  };
  const setLayout = (pillOn: boolean): void => setLayoutTo(pillOn ? "pill" : "palette");

  // ── The companion (companion.ts) ──────────────────────────────────────────
  // Where its window is when out (logical px), and the monitor it lives on until it is closed.
  let cplaced = { x: 0, y: 0 };
  let ctucked: { x: number; y: number } | null = null;
  let home: Awaited<ReturnType<typeof currentMonitor>> = null;
  const expandPalette = async (): Promise<void> => {
    const m = await currentMonitor();
    setLayoutTo("palette");
    await win.setSize(new LogicalSize(PALETTE_WIDTH, PALETTE_HEIGHT));
    if (m !== null) {
      const p = centeredPosition(m, PALETTE_WIDTH, PALETTE_HEIGHT);
      await win.setPosition(new LogicalPosition(Math.round(p.x), Math.round(p.y)));
    }
    opts.onExpanded();
  };
  const glide = (a: Point, b: Point): Promise<void> =>
    glideWindow(a, b, (p) => win.setPosition(new LogicalPosition(p.x, p.y)));
  // What the companion's orb shows: the voice state during a conversation, else what the Engine
  // is doing in the background (the palette's presence).
  let voiceOrb: PresenceView["state"] | null = null;
  let background: PresenceView["state"] = "idle";
  const paintCompanionOrb = (): void => {
    companion.presence.update({ state: voiceOrb ?? background, label: "", elapsedMs: 0 });
  };
  const crun = (effect: CompanionEffect, from: CompanionMode): void => {
    switch (effect) {
      case "show":
        if (lingerTimer !== undefined) clearTimeout(lingerTimer);
        lingerTimer = undefined;
        opts.onCollapsed();
        // Keys must not go on into the hidden palette input.
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        queue(async () => {
          // Summoned anew: the monitor the user works on (the pointer's). Coming back from the
          // edge or from the palette: the place it had.
          const fresh = from === "off" || home === null;
          if (fresh) home = await activeMonitor();
          const size = companionSize(companion.bubble);
          if (fresh && home !== null) {
            const r = companionRect(home, opts.pill(), companion.bubble);
            cplaced = { x: r.x, y: r.y };
          }
          const edge = from === "tucked" ? ctucked : null;
          ctucked = null;
          companion.setTucked(null);
          setLayoutTo("companion");
          await win.setSize(new LogicalSize(size.width, size.height));
          // From the edge it floats back out; otherwise it appears at its place.
          if (edge !== null) await glide(edge, cplaced);
          else if (home !== null) await win.setPosition(new LogicalPosition(cplaced.x, cplaced.y));
          // show() orders the window front without activating the app, as for the pill.
          await win.show();
        });
        return;
      case "start-voice":
        // After the orb is on screen: the mic opens in a visible window.
        queue(async () => {
          if (cmode !== "shown") return; // ended while it was being shown
          const v = opts.voice();
          clearOrbMute(); // it comes back listening
          v?.start();
          // Nothing started (mute state not read yet, voice not mounted): it rests at the edge.
          if (v?.active !== true) cstep({ type: "voice-ended", error: false });
        });
        return;
      case "stop-voice":
        opts.voice()?.stop();
        return;
      case "tuck":
        if (lingerTimer !== undefined) clearTimeout(lingerTimer);
        lingerTimer = undefined;
        queue(async () => {
          if (cmode !== "tucked") return; // summoned again before this ran
          home ??= await currentMonitor();
          if (home === null) return; // no monitor: it stays where it is, mic off
          const r = tuckedRect(home, cplaced.x, cplaced.y);
          ctucked = { x: r.x, y: r.y };
          companion.setTucked(r.side); // it dims while it goes
          setLayoutTo("companion");
          await win.setSize(new LogicalSize(r.width, r.height));
          // On screen, it floats away to the edge; back from the palette, it is simply there.
          if (from === "shown" || from === "closing") await glide(cplaced, ctucked);
          else await win.setPosition(new LogicalPosition(r.x, r.y));
          await win.show(); // back from the palette, the window was hidden
        });
        return;
      case "tuck-later":
        lingerTimer = setTimeout(() => {
          lingerTimer = undefined;
          cstep({ type: "closing-elapsed" });
        }, ERROR_LINGER_MS);
        return;
      case "untuck":
        ctucked = null;
        companion.setTucked(null);
        return;
      case "toggle-mic": {
        // Closes or reopens the mic of a conversation that is on; never starts one.
        const v = opts.voice();
        if (v?.active !== true) return;
        setMic(!v.muted);
        return;
      }
      case "hush":
        opts.voice()?.hush();
        return;
      case "hide": {
        if (lingerTimer !== undefined) clearTimeout(lingerTimer);
        lingerTimer = undefined;
        const gen = summonGen;
        queue(async () => {
          if (gen === summonGen) await win.hide();
          home = null;
          ctucked = null;
          companion.setTucked(null);
          setLayoutTo("palette");
          // The palette's size and place again, while hidden (as when the pill hides).
          const m = await currentMonitor();
          await win.setSize(new LogicalSize(PALETTE_WIDTH, PALETTE_HEIGHT));
          if (m !== null) {
            const p = centeredPosition(m, PALETTE_WIDTH, PALETTE_HEIGHT);
            await win.setPosition(new LogicalPosition(Math.round(p.x), Math.round(p.y)));
          }
        });
        return;
      }
      case "expand-palette":
        if (lingerTimer !== undefined) clearTimeout(lingerTimer);
        lingerTimer = undefined;
        queue(expandPalette);
        return;
    }
  };
  function cstep(input: CompanionInput): void {
    const from = cmode;
    const next = companionStep(cmode, input);
    cmode = next.mode;
    for (const e of next.effects) crun(e, from);
  }
  const pickMenu = (id: CompanionMenuId): void => {
    switch (id) {
      case "hush": cstep({ type: "orb-double-click" }); return;
      case "mic": cstep({ type: "orb-click" }); return;
      case "tuck": cstep({ type: "tuck" }); return;
      case "hide": cstep({ type: "hide" }); return;
      case "palette":
        cstep({ type: "palette-summoned" });
        // After the window has its palette size: the shell shows and focuses it.
        queue(async () => { await invoke("open_window", { label: "main" }); });
        return;
      case "bubble":
        bubbleWords = !bubbleWords;
        writeBubbleWords(bubbleWords);
        companion.setWords(bubbleWords);
        return;
      case "settings":
        void invoke("open_window", { label: "settings" }).catch(() => {/* best effort */});
        return;
    }
  };
  const openMenu = (): void => {
    const v = opts.voice();
    const entries = companionMenu({
      mode: cmode,
      voiceActive: v?.active === true,
      muted: v?.muted === true,
      speaking,
      bubbleWords,
    });
    (opts.menu ?? popupCompanionMenu)(entries, pickMenu);
  };
  /** The Talk shortcut: to the surface that is up, else to the one the look calls for. */
  const hotkey = (): void => {
    const voiceActive = opts.voice()?.active === true;
    if (mode !== "off") step({ type: "hotkey", voiceActive });
    else if (cmode !== "off" || pref.mode !== "voice-only") cstep({ type: "hotkey", voiceActive });
    else step({ type: "hotkey", voiceActive });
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

  // Drag the pill anywhere by its background (Appearance: "+ drag, remembered"), the same way cards
  // are dragged (drag-window.ts): setPosition, already allowed for this window, so no new Tauri
  // permission. The × button never starts a drag.
  let placed = { x: 0, y: 0 };
  makeWindowDraggable(pill, {
    // Where the pill was put when shown (or last dropped): known here, no round trip.
    position: () => Promise.resolve(pill.hidden ? null : { ...placed }),
    moveTo: (x, y) => {
      // A drag ends with the pill: a late frame must not move the palette.
      if (pill.hidden) return;
      void win.setPosition(new LogicalPosition(x, y)).catch(() => {/* best effort */});
    },
    moved: (x, y) => {
      if (pill.hidden) return;
      placed = { x, y };
      // Queued behind any window move, so the last drag frame has landed before we read the monitor.
      queue(async () => {
        const m = await currentMonitor();
        if (m === null || pill.hidden) return; // no monitor: the place is not remembered
        // The style the pill on screen has (set at show), not one changed in Settings meanwhile.
        const style = pill.dataset["style"] === "compact" ? "compact" : "captions";
        const custom = customFromPoint(m, style, x, y);
        // Snap back inside the screen now (the stored place is clamped), not only on the next show.
        const r = pillRect(m, { position: "custom", custom, style });
        placed = { x: r.x, y: r.y };
        await win.setPosition(new LogicalPosition(r.x, r.y));
        opts.onDragged?.(custom);
      });
    },
  });

  // The companion is dragged the same way, by the orb or the bubble, to anywhere on screen. Dragging
  // a tucked one out brings it back, and it listens again.
  makeWindowDraggable(companion.el, {
    position: () => Promise.resolve(companion.el.hidden ? null : { ...(ctucked ?? cplaced) }),
    moveTo: (x, y) => {
      if (companion.el.hidden) return;
      void win.setPosition(new LogicalPosition(x, y)).catch(() => {/* best effort */});
    },
    moved: (x, y) => {
      if (companion.el.hidden) return;
      queue(async () => {
        const m = (await currentMonitor()) ?? home;
        if (m === null || companion.el.hidden) return; // no monitor: the place is not remembered
        home = m;
        const bare = companionSize(false);
        const custom = customFromPointFor(m, bare, x, y);
        // Snap back inside the screen now (the stored place is clamped), not only on the next show.
        const r = placeRect(m, { ...opts.pill(), position: "custom", custom }, bare);
        cplaced = { x: r.x, y: r.y };
        await win.setPosition(new LogicalPosition(r.x, r.y));
        cstep({ type: "dragged" });
        opts.onDragged?.(custom);
      });
    },
  });

  // A reloaded webview starts with no pill: make Rust agree (its flag outlives the page).
  setLayout(false);
  void listen(EV_VOICE_HOTKEY, hotkey);
  void listen(EV_PANEL_SHOWN, () => {
    summonGen += 1;
    step({ type: "palette-summoned" });
    cstep({ type: "palette-summoned" });
  });
  // Escape on a focused pill ends voice, like in the palette.
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && (mode !== "off" || cmode === "shown" || cmode === "closing")) {
      e.preventDefault();
      endFromPill();
    }
  });

  return {
    get isPill() {
      return mode !== "off" || companionOnScreen(cmode);
    },
    voiceState(state, detail, active) {
      view.setState(state, detail);
      companion.setState(state, detail);
      speaking = state === "speaking";
      voiceOrb = orbStateFor(state, active);
      paintCompanionOrb();
      if (!active) {
        clearOrbMute(); // the conversation is over: its mute does not outlive it
        step({ type: "voice-ended", error: state === "error" });
        cstep({ type: "voice-ended", error: state === "error" });
      }
    },
    presence: (view) => {
      presence.update(view);
      background = view.state;
      paintCompanionOrb();
    },
    setPref: (p) => {
      pref = p;
      presence.setPref(p);
      companion.presence.setPref(p);
    },
    caption: (ev) => {
      view.caption(ev);
      companion.caption(ev);
    },
    setLevel: (v) => {
      presence.setLevel(v);
      view.setLevel(v);
      companion.presence.setLevel(v);
    },
    open() {
      if (mode !== "pill" && cmode !== "shown") hotkey();
    },
    paletteHidden() {
      cstep({ type: "palette-hidden" });
    },
    replace() {
      queue(async () => {
        if (cmode === "shown" || cmode === "closing") {
          // Appearance moved the voice surface: the companion goes to the new place too.
          const m = (await currentMonitor()) ?? home;
          if (m === null) return;
          home = m;
          const r = companionRect(m, opts.pill(), companion.bubble);
          cplaced = { x: r.x, y: r.y };
          await win.setPosition(new LogicalPosition(r.x, r.y));
          return;
        }
        if (pill.hidden) return;
        // On the monitor the pill is on now, not the pointer's (which is over Settings).
        const m = await currentMonitor();
        if (m === null || pill.hidden) return;
        const pref = opts.pill();
        pill.dataset["style"] = pref.style;
        const r = pillRect(m, pref);
        placed = { x: r.x, y: r.y };
        await win.setSize(new LogicalSize(r.width, r.height));
        await win.setPosition(new LogicalPosition(r.x, r.y));
      });
    },
    async widgetTop() {
      if (cmode === "shown" || cmode === "closing") {
        const size = companionSize(companion.bubble);
        return home === null ? undefined : widgetTopUnder(home, { ...cplaced, ...size });
      }
      if (mode === "off") return undefined;
      const m = await currentMonitor();
      return m === null ? undefined : widgetTopFor(m, opts.pill());
    },
  };
}
