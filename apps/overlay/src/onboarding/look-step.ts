import { mountPresence, type PresenceDeps } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { MODE_LABELS, PRESENCE_MODES, type PresenceMode } from "../presence/presets.js";
import { cycleOrb, type CycleState } from "./orb-cycle.js";

export const LOOK_TITLE = "How should I look?";
const CAPTIONS: Readonly<Record<PresenceMode, string>> = {
  orb: "I float on your screen. Drag me anywhere.",
  "voice-only": "A small panel with your words and my answers.",
};

export interface LookItem {
  readonly value: PresenceMode;
  readonly node: HTMLButtonElement;
}
type MakeRadios = (items: readonly LookItem[], current: PresenceMode, onPick: (item: LookItem) => void) => HTMLElement;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

interface Scene {
  readonly orbWords: string;
  readonly panelWords: string;
}
const SCENES: Readonly<Record<CycleState, Scene>> = {
  idle: { orbWords: "", panelWords: "Two things today, the first at three." },
  listening: { orbWords: "What do I have today?", panelWords: "What do I have today?" },
  working: { orbWords: "Using Calendar…", panelWords: "Using Calendar…" },
};
const LEVEL_MS = 60;
const VOICE_FADE = 0.12;
const BARS = 24;

const speechLevel = (sec: number): number =>
  Math.max(0, 0.42 + 0.3 * Math.sin(sec * 7.1) * Math.sin(sec * 2.3) + 0.18 * Math.sin(sec * 13));

export function voicePanel(): { node: HTMLElement; words: HTMLElement } {
  const node = el("div", "ob-look-panel");
  const top = el("div", "ob-look-top");
  const wave = el("span", "ob-look-wave");
  for (let i = 0; i < BARS; i++) {
    const bar = el("i", "");
    bar.style.height = `${6 + ((i * 7) % 11)}px`;
    bar.style.opacity = String(0.4 + (0.6 * i) / (BARS - 1));
    bar.style.animationDuration = `${380 + ((i * 137) % 420)}ms`;
    bar.style.animationDelay = `-${(i * 211) % 700}ms`;
    wave.appendChild(bar);
  }
  const dots = el("span", "ob-look-dots");
  for (let i = 0; i < 3; i++) dots.appendChild(el("i", ""));
  top.append(wave, dots);
  const words = el("div", "ob-look-said");
  node.append(top, words);
  return { node, words };
}

export function renderLookStep(body: HTMLElement, initial: PresencePref, makeRadios: MakeRadios, onPick: (pref: PresencePref) => void, deps?: PresenceDeps): { destroy(): void } {
  const stage = el("div", "ob-look-stage");
  stage.setAttribute("aria-hidden", "true");
  const orbLayer = el("div", "ob-look-orb");
  const orb = mountPresence(orbLayer, { ...initial, mode: "orb" }, "xl", "idle", { ...deps, gentle: true });
  const orbWords = el("p", "ob-look-words");
  orbLayer.appendChild(orbWords);
  const voiceLayer = el("div", "ob-look-voice");
  const panel = voicePanel();
  voiceLayer.appendChild(panel.node);
  stage.append(orbLayer, voiceLayer);

  const show = (state: CycleState): void => {
    const scene = SCENES[state];
    stage.dataset["state"] = state;
    orb.update({ state, label: "", elapsedMs: 0 });
    orbWords.textContent = scene.orbWords;
    panel.words.textContent = scene.panelWords;
  };
  show("idle");

  const caption = el("p", "ob-text ob-center");
  caption.setAttribute("aria-live", "polite");
  const items = PRESENCE_MODES.map((mode) => {
    const node = el("button", "ob-choice", MODE_LABELS[mode].name);
    node.type = "button";
    node.dataset["choice"] = mode;
    return { value: mode, node };
  });
  const select = (mode: PresenceMode): void => {
    stage.dataset["look"] = mode;
    caption.textContent = CAPTIONS[mode];
    for (const { value, node } of items) {
      node.setAttribute("aria-checked", String(value === mode));
      node.tabIndex = value === mode ? 0 : -1;
    }
  };
  const choices = makeRadios(items, initial.mode, ({ value, node }) => {
    select(value);
    node.focus();
    onPick({ ...initial, mode: value });
  });
  select(initial.mode);
  body.append(stage, el("h1", "ob-title ob-center", LOOK_TITLE), caption, choices, el("p", "ob-hint ob-center", "You can change this later in Settings."));

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return orb;
  const stopCycle = cycleOrb(show);
  let voice = 0;
  const levels = setInterval(() => {
    const goal = stage.dataset["state"] === "listening" ? 1 : 0;
    voice += (goal - voice) * VOICE_FADE;
    if (goal === 0 && voice < 0.001) voice = 0;
    orb.setLevel(voice * speechLevel(performance.now() / 1000));
  }, LEVEL_MS);
  return {
    destroy: () => {
      stopCycle();
      clearInterval(levels);
      orb.destroy();
    },
  };
}
