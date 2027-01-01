import { defaultColor, type VoiceChoices, type WindowFill } from "@agentic/contracts";
import { mountPresence, type PresenceDeps, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import type { HotkeyId, MemorySwitches } from "../settings/types.js";
import type { ConfirmedPicks } from "./shortcut-check.js";
import { createShortcutsStep, type WatchShortcuts } from "./shortcuts-step.js";
import { createLanguageStep } from "./language-step.js";
import { createVoiceLoad, type VoiceModelsApi } from "./voice-load.js";
import { createVoiceStatus, voiceReady } from "./voice-status.js";
import { el } from "./voice-rows.js";
import { cycleOrb } from "./orb-cycle.js";
import { LOOK_TITLE, renderLookStep } from "./look-step.js";
import { createColorStep } from "./color-step.js";
import { createMemoryStep } from "./memory-step.js";
import { createModelStep, type ModelStepDeps } from "./model-step.js";
import { button, dsRoot } from "../ui/ds.js";
import type { UsageChoice } from "./usage.js";
import type { VoiceChoice } from "./voice-choice.js";

export interface OnboardingResult extends UsageChoice {
  pref: PresencePref;
}

export interface OnboardingInit {
  readonly presenceDeps?: PresenceDeps;
  presence: PresencePref;
  hotkeys?: Readonly<Record<HotkeyId, string>>;
  voiceModels?: VoiceModelsApi;
  thinking?: Pick<ModelStepDeps, "api">;
  fill?: WindowFill;
  only?: "memory";
  watchShortcuts?: WatchShortcuts;
}

export interface OnboardingCallbacks {
  onPrefChange?: (pref: PresencePref) => void;
  onFill?: (fill: WindowFill | undefined) => void;
  onDone: (result: OnboardingResult) => void;
  onRender?: () => void;
  onLanguages?: (confirmed: ConfirmedPicks) => void;
}

export const EV_ONBOARDING_DONE = "onboarding-done";

type StepName = "hello" | "language" | "model" | "look" | "color" | "shortcuts" | "memory" | "thinking";

interface Step {
  readonly name: StepName;
  render(body: HTMLElement): void;
}

function radioGroup<T extends string, I extends { value: T; node: HTMLButtonElement }>(
  cls: string,
  label: string,
  items: readonly I[],
  current: T | undefined,
  onPick: (item: I) => void,
): HTMLElement {
  const g = el("div", cls);
  g.setAttribute("role", "radiogroup");
  g.setAttribute("aria-label", label);
  items.forEach((item, i) => {
    const { node } = item;
    const on = item.value === current;
    node.setAttribute("role", "radio");
    node.setAttribute("aria-checked", String(on));
    node.tabIndex = on || (current === undefined && i === 0) ? 0 : -1;
    node.addEventListener("click", () => onPick(item));
    node.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
      if (d === 0) return;
      e.preventDefault();
      const next = items[(i + d + items.length) % items.length];
      if (next !== undefined) onPick(next);
    });
    g.appendChild(node);
  });
  return g;
}

const STAYS = [".ob-langsearch", ".ob-add", ".ob-back", ".ob-next", ".ob-skip"] as const;

export interface OnboardingHandle {
  setPref(pref: PresencePref): void;
  setSettings(s: {
    hotkeys?: Readonly<Record<HotkeyId, string>>;
    voice?: VoiceChoices;
    memory?: MemorySwitches;
    fill?: WindowFill;
  }): void;
  result(): OnboardingResult;
  destroy(): void;
}

function mountHero(host: HTMLElement, pref: PresencePref, deps?: PresenceDeps): PresenceHandle {
  const orb = mountPresence(host, pref, "lg", "idle", { ...deps, gentle: true });
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const stopCycle = cycleOrb((state) => orb.update({ state: still.matches ? "idle" : state, label: "", elapsedMs: 0 }));
  return {
    ...orb,
    destroy: () => {
      stopCycle();
      orb.destroy();
    },
  };
}

export function renderOnboarding(host: HTMLElement, init: OnboardingInit, cb: OnboardingCallbacks): OnboardingHandle {
  let step = 0;
  let pref = init.presence;
  let confirmedVoice: VoiceChoice | undefined;
  let refocus: string | undefined;
  let ended = false;
  const confirmed = (): ConfirmedPicks => {
    const hotkeys = shortcuts.recorded();
    return { ...(confirmedVoice !== undefined ? { voiceOn: true, voice: confirmedVoice } : {}), ...(hotkeys !== undefined ? { hotkeys } : {}) };
  };
  const result = (): OnboardingResult => ({
    pref,
    ...confirmed(),
    ...(memory.answer() !== undefined ? { memory: memory.answer() } : {}),
    ...(color.picked() !== undefined ? { fill: color.picked() } : {}),
  });

  const live: Pick<PresenceHandle, "destroy">[] = [];

  let kept: { step: number; pref: PresencePref; place: HTMLElement; orb: PresenceHandle | undefined } | undefined;
  const bandOrb = (): HTMLElement => {
    if (kept === undefined) {
      const place = el("div", "ob-band-orb");
      place.hidden = pref.mode !== "orb";
      kept = { step, pref, place, orb: place.hidden ? undefined : mountHero(place, pref, init.presenceDeps) };
    }
    return kept.place;
  };
  const dropOrb = (): void => {
    kept?.orb?.destroy();
    kept = undefined;
  };

  const hello = (body: HTMLElement): void => {
    const hero = el("div", "ob-hero");
    live.push(mountHero(hero, pref, init.presenceDeps));
    body.append(hero, el("h1", "ob-title ob-center", "Hi, I'm Engine"));
    const text = el("p", "ob-text ob-center", "I live on top of everything.");
    text.append(document.createElement("br"), "Ask, and I answer right here.");
    body.appendChild(text);
  };

  const look = (body: HTMLElement): void => {
    live.push(renderLookStep(body, pref, (items, current, pick) => radioGroup("ob-choices", LOOK_TITLE, items, current, pick), (picked) => {
      pref = picked;
      cb.onPrefChange?.(pref);
    }, init.presenceDeps));
  };

  const color = createColorStep({
    stored: init.fill ?? defaultColor().fills.windows,
    onPick: (fill) => {
      cb.onFill?.(fill);
      cb.onRender?.();
    },
    onResize: () => cb.onRender?.(),
  });
  const dress = (body: HTMLElement): void => {
    if (pref.mode === "orb") {
      const hero = el("div", "ob-hero");
      live.push(mountPresence(hero, pref, "lg", "idle", { ...init.presenceDeps, gentle: true }));
      body.append(hero);
    }
    color.render(body);
  };

  const think = (body: HTMLElement): void => {
    status.render(body, bandOrb());
    body.append(
      el("h2", "ob-subtitle", "Your memory stays yours"),
      el("p", "ob-text", "What I remember is stored on this Mac. Open Memory from the menu bar icon to see what I know and to edit or delete any fact. I only speak first if you allow it."),
    );
  };
  const showLast = (): void => {
    status.update();
    cb.onRender?.();
  };

  const load = init.voiceModels === undefined ? undefined : createVoiceLoad({
    api: init.voiceModels,
    waiting: (): boolean => !voiceReady({ load, models: languages.models }),
    onChange: () => {
      if (at("language")) languages.update();
      if (at("thinking")) showLast();
    },
  });
  const languages = createLanguageStep({
    view: () => load?.view() ?? null,
    redraw: (focus) => {
      if (!at("language")) return;
      refocus = focus;
      draw();
    },
    onResize: () => cb.onRender?.(),
  });
  const shortcuts = createShortcutsStep({
    stored: init.hotkeys,
    watch: init.watchShortcuts,
    look: () => pref.mode,
    confirmed,
    onChange: () => {
      if (ended) return;
      if (at("shortcuts")) cb.onRender?.();
      if (at("thinking")) showLast();
    },
  });
  const status = createVoiceStatus({
    load,
    voice: languages.voice,
    models: languages.models,
    shortcut: shortcuts.voiceKeys,
  });
  const model =
    init.thinking === undefined
      ? undefined
      : createModelStep({
          api: init.thinking.api,
          redraw: (focus) => {
            if (!at("model")) return;
            refocus = focus;
            draw();
          },
          onDone: () => {
            if (!at("model")) return;
            refocus = ".ob-next";
            go(1);
          },
          onResize: () => cb.onRender?.(),
        });
  const memory = createMemoryStep();
  const askMemory: Step = { name: "memory", render: (b) => memory.render(b) };
  const steps: readonly Step[] = init.only === "memory" ? [askMemory] : [
    { name: "hello", render: hello },
    { name: "language", render: (b) => { load?.watch(); languages.render(b, bandOrb()); } },
    ...(model !== undefined ? [{ name: "model" as const, render: (b: HTMLElement) => model.render(b) }] : []),
    { name: "look", render: look },
    { name: "color", render: dress },
    { name: "shortcuts", render: (b) => shortcuts.render(b, bandOrb()) },
    askMemory,
    { name: "thinking", render: think },
  ];
  const at = (name: StepName): boolean => steps[step]?.name === name;
  const focusedNow = (): string | undefined => STAYS.find((sel) => host.querySelector(`${sel}:focus`) !== null);
  const go = (by: 1 | -1): void => {
    step += by;
    draw();
    if (at("shortcuts") || at("thinking")) shortcuts.check();
  };
  const draw = (): void => {
    if (ended) return;
    for (const p of live.splice(0)) p.destroy();
    if (kept?.step !== step || kept.pref !== pref) dropOrb();
    const card = dsRoot("glass");
    card.classList.add("onboarding-card");
    card.dataset["step"] = String(step);

    const top = el("div", "ob-top");
    const skip = button("Skip", { kind: "plain", onClick: () => cb.onDone(result()) });
    skip.classList.add("ob-skip");
    top.appendChild(skip);

    const body = el("div", "ob-body");
    steps[step]?.render(body);

    const nav = el("div", "ob-nav");
    const dots = el("span", "ob-dots");
    dots.setAttribute("aria-label", `Step ${step + 1} of ${steps.length}`);
    for (let i = 0; i < steps.length; i++) dots.appendChild(el("span", i === step ? "ob-dot ob-dot-on" : "ob-dot"));
    nav.append(...(steps.length > 1 ? [dots] : []), el("span", "ob-spacer"));
    if (step > 0) {
      const back = button("Back", { onClick: () => {
        if (at("model") && model?.back() === true) return;
        go(-1);
      } });
      back.classList.add("ob-back");
      nav.appendChild(back);
    }
    const last = step === steps.length - 1;
    const next = button(init.only !== undefined ? "Done" : last ? "Start" : "Continue", {
      kind: "primary",
      onClick: () => {
        if (at("language")) {
          confirmedVoice = languages.choice();
          cb.onLanguages?.(confirmed());
        }
        if (at("model") && model?.next() === true) return;
        if (at("memory")) memory.confirm();
        if (last) cb.onDone(result());
        else go(1);
      },
    });
    next.classList.add("ob-next");
    if (at("model")) next.disabled = model?.canNext() === false;
    nav.appendChild(next);

    card.append(top, body, nav);
    host.replaceChildren(card);
    if (at("thinking")) load?.watch();
    if (refocus !== undefined) {
      host.querySelector<HTMLElement>(refocus)?.focus();
      refocus = undefined;
    }
    cb.onRender?.();
  };

  draw();
  return {
    destroy(): void {
      ended = true;
      load?.destroy();
      shortcuts.destroy();
      dropOrb();
      model?.destroy();
      for (const p of live.splice(0)) p.destroy();
    },
    setPref(p: PresencePref): void {
      pref = p;
      draw();
    },
    setSettings(s): void {
      if (ended) return;
      if (s.hotkeys !== undefined) shortcuts.setStored(s.hotkeys);
      if (s.voice !== undefined) languages.setStored(s.voice);
      if (s.fill !== undefined) color.setStored(s.fill);
      if (s.memory !== undefined) {
        memory.setStored(s.memory);
        if (at("memory")) draw();
      }
      if (at("language") && s.voice !== undefined) {
        refocus = focusedNow();
        draw();
      }
      if (at("thinking")) showLast();
    },
    result,
  };
}
