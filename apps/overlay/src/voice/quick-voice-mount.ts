import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow, type Monitor } from "@tauri-apps/api/window";
import type { PresencePref } from "../presence/prefs.js";
import type { PresenceView } from "../presence/state.js";
import type { OrbPose } from "../presence/avatar/pose.js";
import type { MountedVoice } from "./mount.js";
import { createPillView } from "./pill-view.js";
import { createCompanionView } from "./companion-view.js";
import { VOICE_DISABLED } from "./auto-enable.js";
import { createLinger, type LingerDeps } from "./voice-off.js";
import { popupCompanionMenu } from "./companion-menu.js";
import { glideWindow, type Point } from "./window-glide.js";
import {
  companionMenu,
  companionOnScreen,
  companionSize,
  companionStep,
  tuckedRect,
  orbStateFor,
  orbStateNow,
  parkedSpot,
  placesOn,
  roomForBubble,
  type CompanionEffect,
  type CompanionInput,
  type CompanionMenuEntry,
  type CompanionMenuId,
  type CompanionMode,
} from "./companion.js";
import { orbAbovePalette, type CornerOrb, type OrbSpot } from "../palette/corner-orb.js";
import { activeMonitor, sameMonitor } from "../lifecycle/active-monitor.js";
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
import { createSerial } from "../settings/api.js";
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
import { background } from "../lifecycle/background.js";

const PALETTE = { width: 750, height: 474 };

export interface QuickVoiceOptions extends Pick<LingerDeps, "turnVoiceOn" | "downloadSize"> {
  voice(): MountedVoice | undefined;
  pref: PresencePref;
  onCollapsed(): void;
  onExpanded(): void;
  orb?: Pick<CornerOrb, "standIn" | "standDown" | "setState" | "pose">;
  pill(): PillPref;
  onDragged?(custom: { x: number; y: number }): void;
  menu?(entries: CompanionMenuEntry[], pick: (id: CompanionMenuId) => void): void;
}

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
  }
}

export interface QuickVoice {
  readonly isPill: boolean;
  voiceState(state: VoiceIndicatorState, detail: string | undefined, active: boolean): void;
  presence(view: PresenceView): void;
  caption(ev: CaptionEvent): void;
  setPref(pref: PresencePref): void;
  setLevel(level: number): void;
  readonly isOut: boolean;
  monitor(): Promise<Monitor | null>;
  widgetTop(): Promise<number | undefined>;
  replace(): void;
  open(): void;
  summon(): void;
  paletteDropped(at: Point): void;
  paletteHidden(): boolean;
}

export function mountQuickVoice(opts: QuickVoiceOptions): QuickVoice {
  const endFromPill = (): void => {
    if (mode === "closing") step({ type: "closing-elapsed" });
    else if (cmode === "closing") cstep({ type: "closing-elapsed" });
    else opts.voice()?.stop();
  };
  let pref = opts.pref;
  const view = createPillView(document.body, opts.pref, endFromPill, (turnId) => opts.voice()?.answerSkipped(turnId));
  const pill = view.el;
  pill.hidden = true;
  const presence = view.presence;
  const companion = createCompanionView(document.body, opts.pref, {
    onOrbClick: () => cstep({ type: "orb-click" }),
    onOrbDoubleClick: () => cstep({ type: "orb-double-click" }),
    onMenu: () => openMenu(), onClose: endFromPill, onAnswer: (turnId) => opts.voice()?.answerSkipped(turnId),
    onMicOn: () => { if (opts.voice()?.active === true) setMic(false); },
    onBubble: (shown) => {
      queue(async () => {
        if (cmode !== "shown" && cmode !== "closing") return;
        const size = companionSize(shown);
        await win.setSize(new LogicalSize(size.width, size.height));
      });
    },
  });
  companion.setVisible(false);
  let bubbleWords = readBubbleWords();
  companion.setWords(bubbleWords);
  let orbMuted = false;
  const setMic = (muted: boolean): void => {
    orbMuted = muted;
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
  let summonGen = 0;
  const lingering = createLinger({ over: endFromPill, turnVoiceOn: () => opts.turnVoiceOn(), downloadSize: () => opts.downloadSize(), startVoice: () => hotkey() });
  const serial = createSerial();
  const queue = (job: () => Promise<void>): void => {
    void serial(job).catch(() => {});
  };

  let layout: "palette" | "pill" | "companion" = "palette";
  const setLayoutTo = (next: "palette" | "pill" | "companion"): Promise<unknown> => {
    let bare: Promise<unknown> = Promise.resolve();
    void invoke("set_pill_mode", { on: next !== "palette" }).catch(() => {});
    if ((next === "companion") !== (layout === "companion")) {
      bare = invoke("set_window_bare", { bare: next === "companion" }).catch(() => {});
    }
    layout = next;
    pill.hidden = next !== "pill";
    companion.setVisible(next === "companion");
    if (next === "palette") delete document.documentElement.dataset["layout"];
    else document.documentElement.dataset["layout"] = next;
    if (next === "pill") presence.wake();
    if (next === "companion") companion.presence.wake();
    return bare;
  };
  const place = async (size: { width: number; height: number }, at: Point | null): Promise<void> => {
    await win.setSize(new LogicalSize(size.width, size.height));
    if (at !== null) await win.setPosition(new LogicalPosition(Math.round(at.x), Math.round(at.y)));
  };
  let dropped: { on: Monitor; at: Point } | null = null;
  const placePalette = (m: Monitor | null): Promise<void> => {
    dropped = null;
    return place(PALETTE, m === null ? null : centeredPosition(m, PALETTE.width, PALETTE.height));
  };
  const toPalette = async (m: Monitor | null): Promise<void> => {
    companion.setVisible(false);
    try {
      await placePalette(m);
    } finally {
      await setLayoutTo("palette");
    }
  };
  const toCompanion = async (size: { width: number; height: number }, at: Point | null): Promise<void> => {
    if (layout === "companion") {
      companion.setVisible(true);
      companion.presence.wake();
      return place(size, at);
    }
    const bare = setLayoutTo("companion");
    companion.setVisible(false);
    let pose: OrbPose | undefined;
    try {
      await bare;
      await place(size, at);
      pose = await opts.orb?.pose();
    } finally {
      companion.setVisible(true);
      companion.presence.paint(pose);
    }
  };
  const showKeepingFocus = async (): Promise<void> => { if (!(await win.isVisible())) await win.show(); };
  const setLayout = (pillOn: boolean): void => background(setLayoutTo(pillOn ? "pill" : "palette"), "voice/quick-voice-mount");

  let cplaced = { x: 0, y: 0 };
  let ctucked: { x: number; y: number } | null = null;
  let home: Awaited<ReturnType<typeof currentMonitor>> = null;
  let abovePalette = false;
  let orbPlace: OrbSpot["place"] = "above";
  const back = (): void => {
    if (cmode !== "parked") opts.orb?.standDown();
  };
  const spotOnScreen = async (on: Promise<Monitor | null>): Promise<OrbSpot | null> => {
    const m = await on;
    if (m === null || cmode !== "parked") return null;
    if (dropped !== null && !sameMonitor(dropped.on, m)) dropped = null;
    const at = dropped?.at ?? centeredPosition(m, PALETTE.width, PALETTE.height);
    const p = { ...at, ...PALETTE };
    if (home !== null && !sameMonitor(m, home)) {
      home = m;
      abovePalette = true;
      const moved = placesOn(m, opts.pill());
      cplaced = moved.out;
      ctucked = ctucked && moved.tucked;
    }
    const spot = abovePalette ? orbAbovePalette(p) : parkedSpot(ctucked ?? cplaced, ctucked !== null, p);
    orbPlace = spot.place;
    return { ...spot, pose: companion.presence.pose() };
  };
  const expandPalette = async (on: Promise<Monitor | null>): Promise<void> => {
    if (cmode !== "parked") return;
    await toPalette(await on);
    if (cmode === "parked") opts.onExpanded();
  };
  const glide = (a: Point, b: Point): Promise<void> =>
    glideWindow(a, b, (p) => win.setPosition(new LogicalPosition(p.x, p.y)));
  let voiceOrb: PresenceView["state"] | null = null;
  let ambient: PresenceView["state"] = "idle";
  const paintCompanionOrb = (): void => {
    const state = orbStateNow(voiceOrb, ambient, companionOnScreen(cmode));
    companion.presence.update({ state, label: "", elapsedMs: 0 });
    opts.orb?.setState(state);
  };
  const crun = (effect: CompanionEffect, from: CompanionMode, by: CompanionInput["type"]): void => {
    switch (effect) {
      case "show":
        opts.onCollapsed();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        queue(async () => {
          const pressed = by === "orb-click" || by === "orb-double-click";
          const here = pressed && home !== null ? home : await activeMonitor();
          const fresh = from === "off" || home === null || (here !== null && !sameMonitor(here, home));
          if (fresh) home = here;
          if (fresh && home !== null) cplaced = placesOn(home, opts.pill()).out;
          const edge = !fresh && (from === "tucked" || from === "parked") ? ctucked : null;
          ctucked = null;
          companion.setTucked(null);
          await toCompanion(companionSize(companion.bubble), home === null ? null : (edge ?? cplaced));
          await showKeepingFocus();
          back();
          if (edge !== null) await glide(edge, cplaced);
        });
        return;
      case "start-voice":
        queue(async () => {
          if (cmode !== "shown") return;
          const v = opts.voice();
          clearOrbMute();
          v?.start();
          if (v?.active !== true) cstep({ type: "voice-ended", error: false });
        });
        return;
      case "stop-voice":
        opts.voice()?.stop();
        return;
      case "tuck":
        queue(async () => {
          if (cmode !== "tucked") return;
          home ??= await currentMonitor();
          if (home === null) return;
          const r = tuckedRect(home, cplaced.x, cplaced.y);
          const start = from === "parked" ? (ctucked ?? cplaced) : cplaced;
          ctucked = { x: r.x, y: r.y };
          companion.setTucked(r.side);
          await toCompanion(r, start);
          await showKeepingFocus();
          back();
          await glide(start, ctucked);
        });
        return;
      case "tuck-later":
        lingering.start(ERROR_LINGER_MS);
        return;
      case "untuck":
        ctucked = null;
        companion.setTucked(null);
        return;
      case "toggle-mic": {
        const v = opts.voice();
        if (v?.active !== true) return;
        setMic(!v.muted);
        return;
      }
      case "hush": opts.voice()?.hush(); return;
      case "hide": {
        const gen = summonGen;
        queue(async () => {
          if (gen === summonGen) {
            await win.hide();
            back();
          }
          home = null;
          ctucked = null;
          companion.setTucked(null);
          await toPalette(await currentMonitor());
        });
        return;
      }
      case "expand-palette": {
        const on = activeMonitor();
        abovePalette = false;
        dropped = null;
        const standing = opts.orb?.standIn(serial(() => spotOnScreen(on)));
        queue(async () => { await standing; await expandPalette(on); });
        return;
      }
    }
  };
  function cstep(input: CompanionInput): void {
    const from = cmode;
    const next = companionStep(cmode, input);
    cmode = next.mode;
    if (from === "closing" && cmode !== "closing") lingering.end();
    for (const e of next.effects) crun(e, from, input.type);
  }
  const pickMenu = (id: CompanionMenuId): void => {
    switch (id) {
      case "hush": cstep({ type: "orb-double-click" }); return;
      case "mic": cstep({ type: "orb-click" }); return;
      case "tuck": cstep({ type: "tuck" }); return;
      case "hide": cstep({ type: "hide" }); return;
      case "palette":
        cstep({ type: "palette-summoned" });
        queue(async () => { await invoke("open_window", { label: "main" }); });
        return;
      case "bubble":
        bubbleWords = !bubbleWords;
        writeBubbleWords(bubbleWords);
        companion.setWords(bubbleWords);
        return;
      case "settings":
        void invoke("open_window", { label: "settings" }).catch(() => {});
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
  const hotkey = (): void => {
    const voiceActive = opts.voice()?.active === true;
    if (mode !== "off") step({ type: "hotkey", voiceActive });
    else if (cmode !== "off" || pref.mode !== "voice-only") cstep({ type: "hotkey", voiceActive });
    else step({ type: "hotkey", voiceActive });
  };

  const run = (effect: QuickVoiceEffect): void => {
    switch (effect) {
      case "show-pill":
        opts.onCollapsed();
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        queue(async () => {
          const m = await activeMonitor();
          const pref = opts.pill();
          pill.dataset["style"] = pref.style;
          setLayout(true);
          const r = m !== null ? pillRect(m, pref) : { x: 0, y: 0, ...pillRectSize(pref.style) };
          placed = { x: r.x, y: r.y };
          await place(r, m === null ? null : r);
          await showKeepingFocus();
        });
        return;
      case "start-voice":
        queue(async () => {
          if (mode !== "pill") return;
          const v = opts.voice();
          v?.start();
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
          await placePalette(await currentMonitor());
        });
        return;
      }
      case "hide-pill-later":
        lingering.start(ERROR_LINGER_MS);
        return;
      case "expand-palette":
        queue(async () => {
          const m = await activeMonitor();
          setLayout(false);
          await placePalette(m);
          if (mode === "off") opts.onExpanded();
        });
        return;
    }
  };

  function step(input: QuickVoiceInput): void {
    const next = quickVoiceStep(mode, input);
    if (mode === "closing" && next.mode !== "closing") lingering.end();
    mode = next.mode;
    for (const e of next.effects) run(e);
  }

  let placed = { x: 0, y: 0 };
  makeWindowDraggable(pill, {
    position: () => Promise.resolve(pill.hidden ? null : { ...placed }),
    moveTo: (x, y) => {
      if (!pill.hidden) void win.setPosition(new LogicalPosition(x, y)).catch(() => {});
    },
    moved: (x, y) => {
      if (pill.hidden) return;
      placed = { x, y };
      queue(async () => {
        const m = await activeMonitor();
        if (m === null || pill.hidden) return;
        const style = pill.dataset["style"] === "compact" ? "compact" : "captions";
        const custom = customFromPoint(m, style, x, y);
        const r = pillRect(m, { position: "custom", custom, style });
        placed = { x: r.x, y: r.y };
        await win.setPosition(new LogicalPosition(r.x, r.y));
        opts.onDragged?.(custom);
      });
    },
  });

  makeWindowDraggable(companion.el, {
    position: () => Promise.resolve(companion.el.hidden ? null : { ...(ctucked ?? cplaced) }),
    moveTo: (x, y) => {
      if (!companion.el.hidden) void win.setPosition(new LogicalPosition(x, y)).catch(() => {});
    },
    moved: (x, y) => {
      if (companion.el.hidden) return;
      queue(async () => {
        const m = (await activeMonitor()) ?? home;
        if (m === null || companion.el.hidden) return;
        home = m;
        const bare = companionSize(false);
        const custom = customFromPointFor(m, bare, x, y);
        const r = placeRect(m, { ...opts.pill(), position: "custom", custom }, bare);
        cplaced = { x: r.x, y: r.y };
        await win.setPosition(new LogicalPosition(r.x, r.y));
        cstep({ type: "dragged" });
        opts.onDragged?.(custom);
      });
    },
  });

  const companionOut = (): boolean => cmode === "shown" || cmode === "closing" || (cmode === "parked" && ctucked === null && !abovePalette);

  setLayout(false);
  background(listen(EV_VOICE_HOTKEY, () => (lingering.asks ? endFromPill() : hotkey())), "voice/quick-voice-mount");
  const summon = (): void => {
    summonGen += 1;
    if (cmode === "parked") {
      const on = activeMonitor();
      background(opts.orb?.standIn(serial(() => spotOnScreen(on))), "voice/quick-voice-mount");
    }
    step({ type: "palette-summoned" });
    cstep({ type: "palette-summoned" });
  };
  const replaceOn = (where: () => Promise<Monitor | null>): void => {
    queue(async () => {
      const m = await where();
      if (cmode !== "off") {
        home = (cmode === "shown" || cmode === "closing" ? m : null) ?? home;
        if (home === null) return;
        const to = placesOn(home, opts.pill());
        cplaced = cmode === "closing" ? roomForBubble(home, to.out) : to.out;
        if (ctucked !== null) { ctucked = to.tucked; companion.setTucked(to.side); }
        const at = ctucked ?? cplaced;
        return cmode === "parked" ? undefined : win.setPosition(new LogicalPosition(at.x, at.y));
      }
      if (m === null || pill.hidden) return;
      const pref = opts.pill();
      pill.dataset["style"] = pref.style;
      const r = pillRect(m, pref);
      placed = { x: r.x, y: r.y };
      await place(r, r);
    });
  };
  background(listen(EV_PANEL_SHOWN, summon), "voice/quick-voice-mount");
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
      const isOff = state === "error" && detail === VOICE_DISABLED;
      if (!isOff) lingering.dropOffer();
      view.setState(state, detail);
      companion.setState(state, detail);
      speaking = state === "speaking";
      voiceOrb = orbStateFor(state, active);
      paintCompanionOrb();
      if (!active) {
        clearOrbMute();
        step({ type: "voice-ended", error: state === "error" });
        cstep({ type: "voice-ended", error: state === "error" });
        if (isOff && mode === "closing") lingering.offer(view);
        else if (isOff && cmode === "closing") {
          lingering.offer(companion);
          queue(async () => {
            if (cmode !== "closing" || home === null) return;
            cplaced = roomForBubble(home, cplaced);
            await win.setPosition(new LogicalPosition(cplaced.x, cplaced.y));
          });
        }
      }
    },
    presence: (view) => {
      presence.update(view);
      ambient = view.state;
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
      else replaceOn(activeMonitor);
    },
    summon,
    paletteDropped(at) {
      const on = activeMonitor();
      const spot = serial(async () => {
        const m = await on;
        if (cmode !== "parked" || m === null) return null;
        dropped = { on: m, at };
        abovePalette ||= orbPlace === "above";
        return spotOnScreen(on);
      });
      if (cmode === "parked") background(opts.orb?.standIn(spot), "voice/quick-voice-mount");
    },
    paletteHidden() {
      dropped = null;
      cstep({ type: "palette-hidden" });
      return cmode === "tucked";
    },
    replace: () => replaceOn(currentMonitor),
    get isOut() {
      return mode !== "off" || companionOut();
    },
    monitor: () => serial(async () => (companionOut() ? home : null) ?? currentMonitor()),
    async widgetTop() {
      if (companionOut()) {
        const size = companionSize(companion.bubble);
        return home === null ? undefined : widgetTopUnder(home, { ...cplaced, ...size });
      }
      if (mode === "off") return undefined;
      const m = await currentMonitor();
      return m === null ? undefined : widgetTopFor(m, opts.pill());
    },
  };
}
