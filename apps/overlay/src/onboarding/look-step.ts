import { demoVoice } from "../presence/demo-voice.js";
import { mountPresence, type PresenceDeps } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { LOOKS, lookOf, withLook, type LookId } from "../presence/presets.js";
import { cycleOrb, type CycleState } from "./orb-cycle.js";

export const LOOK_TITLE = "How should I look?";

export interface LookItem {
  readonly value: LookId;
  readonly node: HTMLButtonElement;
}
type MakeRadios = (items: readonly LookItem[], current: LookId, onPick: (item: LookItem) => void) => HTMLElement;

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
const BARS = 24;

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
  const items = LOOKS.map(({ id, name }) => {
    const node = el("button", "ob-choice", name);
    node.type = "button";
    node.dataset["choice"] = id;
    return { value: id, node };
  });
  let pref = initial;
  const choices = makeRadios(items, lookOf(initial), ({ value, node }) => {
    pref = withLook(pref, value);
    select();
    node.focus();
    onPick(pref);
  });
  choices.style.setProperty("--ob-count", String(items.length));
  const select = (): void => {
    const look = lookOf(pref);
    stage.dataset["look"] = pref.mode;
    if (pref.mode === "orb") orb.setPref(pref);
    caption.textContent = LOOKS.find(({ id }) => id === look)?.says ?? "";
    items.forEach(({ value, node }, i) => {
      node.setAttribute("aria-checked", String(value === look));
      node.tabIndex = value === look ? 0 : -1;
      if (value === look) choices.style.setProperty("--ob-at", String(i));
    });
  };
  select();
  body.append(stage, el("h1", "ob-title ob-center", LOOK_TITLE), caption, choices, el("p", "ob-hint ob-center", "You can change this later in Settings."));

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return orb;
  const stopCycle = cycleOrb(show);
  const stopVoice = demoVoice(() => stage.dataset["state"] === "listening", orb.setLevel);
  return {
    destroy: () => {
      stopCycle();
      stopVoice();
      orb.destroy();
    },
  };
}
