import { mountPresence, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { MODE_LABELS } from "../presence/presets.js";
import { acceleratorKeys, formatAccelerator } from "../hotkeys/accelerator.js";
import { attachRecorder } from "../hotkeys/recorder.js";
import { DEFAULT_HOTKEYS, type HotkeyId, type MainWay, type MemorySwitches, type UsageMode } from "../settings/types.js";
import type { VoiceChoice } from "./language.js";
import { createLanguageStep, type StoredVoices, type VoiceModelsApi } from "./language-step.js";
import { createMemoryStep, type MemoryAnswer } from "./memory-step.js";
import { createModelStep, type ModelStepDeps } from "./model-step.js";
import { button, dsRoot, icon, keycaps, type IconName } from "../ui/ds.js";
import { MAIN_WAY_LABELS, mainWayOf, withRecorded, type UsageChoice } from "./usage.js";

export interface OnboardingResult extends UsageChoice {
  pref: PresencePref;
  usage?: MainWay;
  hotkeys?: Partial<Record<HotkeyId, string>>;
  voice?: VoiceChoice;
  memory?: MemoryAnswer;
}

export interface OnboardingInit {
  presence: PresencePref;
  usage?: UsageMode;
  hotkeys?: Readonly<Record<HotkeyId, string>>;
  voiceModels?: VoiceModelsApi;
  thinking?: Pick<ModelStepDeps, "api">;
  only?: "memory";
}

export interface OnboardingCallbacks {
  onPrefChange?: (pref: PresencePref) => void;
  onDone: (result: OnboardingResult) => void;
  onRender?: () => void;
  onVoice?: (voice: VoiceChoice) => void;
}

export const EV_ONBOARDING_DONE = "onboarding-done";

type StepName = "hello" | "way" | "language" | "model" | "look" | "memory" | "thinking";

interface Step {
  readonly name: StepName;
  render(body: HTMLElement): void;
}

const WAYS: readonly { way: MainWay; hotkey: HotkeyId; icon: IconName; blurb: string }[] = [
  { way: "voice", hotkey: "voice", icon: "mic", blurb: "Turns voice on. Speak, and I answer out loud." },
  { way: "keyboard", hotkey: "palette", icon: "keyboard", blurb: "Opens a window. Write, and I answer there." },
];

const SHORTCUT_NAMES: Readonly<Record<HotkeyId, string>> = { palette: "Open Engine", voice: "Talk to Engine" };

interface Choice {
  readonly key: string;
  readonly pref: PresencePref;
  readonly name: string;
}

function choices(character: PresencePref["character"]): Choice[] {
  return [
    { key: "orb", pref: { mode: "orb", character }, name: MODE_LABELS.orb.name },
    { key: "voice-only", pref: { mode: "voice-only", character }, name: MODE_LABELS["voice-only"].name },
  ];
}

function keyOf(p: PresencePref): string {
  return p.mode;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function radioGroup<T extends string, I extends { value: T; node: HTMLButtonElement; container?: HTMLElement }>(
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
    g.appendChild(item.container ?? node);
  });
  return g;
}

export interface OnboardingHandle {
  setPref(pref: PresencePref): void;
  setSettings(s: {
    usage?: UsageMode;
    hotkeys?: Readonly<Record<HotkeyId, string>>;
    voice?: StoredVoices;
    memory?: MemorySwitches;
  }): void;
  result(): OnboardingResult;
  destroy(): void;
}

const HERO_STATES = ["idle", "listening", "working"] as const;
const HERO_STATE_MS = 2_000;

function mountHero(host: HTMLElement, pref: PresencePref): PresenceHandle {
  const orb = mountPresence(host, pref, "lg", HERO_STATES[0]);
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let turn = 0;
  const timer = setInterval(() => {
    turn = still.matches ? 0 : (turn + 1) % HERO_STATES.length;
    orb.update({ state: HERO_STATES[turn] ?? HERO_STATES[0], label: "", elapsedMs: 0 });
  }, HERO_STATE_MS);
  return {
    ...orb,
    destroy: () => {
      clearInterval(timer);
      orb.destroy();
    },
  };
}

export function renderOnboarding(host: HTMLElement, init: OnboardingInit, cb: OnboardingCallbacks): OnboardingHandle {
  let step = 0;
  let pref = init.presence;
  let stored = init.usage;
  let way: MainWay | undefined;
  let engineKeys: Record<HotkeyId, string> = { ...DEFAULT_HOTKEYS, ...init.hotkeys };
  let edits: Partial<Record<HotkeyId, string>> = {};
  let problems: Partial<Record<HotkeyId, string>> = {};
  let voiceConfirmed = false;
  let refocus: string | undefined;
  const storedWay = (): MainWay => mainWayOf(stored);
  const shownWay = (): MainWay => way ?? storedWay();
  const hotkeys = (): Record<HotkeyId, string> => withRecorded(engineKeys, edits);
  const result = (): OnboardingResult => ({
    pref,
    ...(way !== undefined ? { usage: way } : {}),
    ...(Object.keys(edits).length > 0 ? { hotkeys: { ...edits } } : {}),
    ...(voiceConfirmed || languages.touched() ? { voice: languages.choice() } : {}),
    ...(memory.answer() !== undefined ? { memory: memory.answer() } : {}),
  });

  const live: PresenceHandle[] = [];

  const hello = (body: HTMLElement): void => {
    const hero = el("div", "ob-hero");
    live.push(mountHero(hero, pref));
    body.append(hero, el("h1", "ob-title ob-center", "Hi, I'm Engine"));
    const text = el("p", "ob-text ob-center", "I live on top of everything.");
    text.append(document.createElement("br"), "Ask, and I answer right here.");
    body.appendChild(text);
  };

  const record = (id: HotkeyId, acc: string): void => {
    const other: HotkeyId = id === "voice" ? "palette" : "voice";
    if (acc === hotkeys()[other]) {
      problems[id] = `${formatAccelerator(acc)} is already ${SHORTCUT_NAMES[other]}.`;
    } else {
      delete problems[id];
      edits = { ...edits, [id]: acc };
    }
    refocus = `.ob-key[data-hotkey="${id}"]`;
    draw();
  };

  const mode = (body: HTMLElement): void => {
    body.append(el("h1", "ob-title", "How will you mostly use me?"), el("p", "ob-text", "Pick what to start with. You can use the other one too."));
    const current = shownWay();
    const keys = hotkeys();
    const items = WAYS.map((w) => {
      const container = el("div", "ob-way");
      container.dataset["usage"] = w.way;
      const b = el("button", "ob-mode");
      b.type = "button";
      b.dataset["usage"] = w.way;
      const name = el("span", "ob-mode-name", MAIN_WAY_LABELS[w.way]);
      const problem = problems[w.hotkey];
      const blurbText = problem ?? w.blurb;
      const blurb = el("span", problem !== undefined ? "ob-mode-blurb ob-problem" : "ob-mode-blurb", blurbText);
      const text = el("span", "ob-mode-text");
      text.append(name, blurb);
      b.append(icon(w.icon, 18), text);
      const key = el("button", "ob-key");
      key.type = "button";
      key.dataset["hotkey"] = w.hotkey;
      key.setAttribute("aria-label", `${SHORTCUT_NAMES[w.hotkey]} shortcut, now ${formatAccelerator(keys[w.hotkey])}. Click to change.`);
      key.appendChild(keycaps(acceleratorKeys(keys[w.hotkey])));
      attachRecorder(key, {
        allowBare: w.hotkey === "voice",
        recordingText: "Press keys… (Esc)",
        onRecorded: (acc) => record(w.hotkey, acc),
        onInvalid: (reason) => { blurb.textContent = reason; blurb.classList.add("ob-problem"); cb.onRender?.(); },
        onCancel: () => { blurb.textContent = blurbText; blurb.classList.toggle("ob-problem", problem !== undefined); },
      });
      container.append(b, key);
      return { value: w.way, node: b, container };
    });
    body.appendChild(
      radioGroup("ob-modes", "How will you mostly use me?", items, current, ({ value }) => {
        if (value !== current) problems = {};
        way = value;
        refocus = `.ob-mode[data-usage="${value}"]`;
        draw();
      }),
    );
    body.appendChild(el("p", "ob-hint", "Each has its own shortcut. Click a shortcut to change it."));
  };

  const look = (body: HTMLElement): void => {
    body.append(el("h1", "ob-title", "How should I look?"), el("p", "ob-text", "You can change this later in Settings."));
    const items = choices(pref.character).map((c) => {
      const b = el("button", "ob-choice");
      b.type = "button";
      b.dataset["choice"] = c.key;
      const preview = el("span", "ob-choice-preview");
      if (c.pref.mode === "voice-only") preview.appendChild(icon("wave", 26));
      else live.push(mountPresence(preview, c.pref, "sm"));
      b.append(preview, el("span", "ob-choice-name", c.name));
      return { value: c.key, node: b, pref: c.pref };
    });
    body.appendChild(
      radioGroup("ob-choices", "How should I look?", items, keyOf(pref), (picked) => {
        pref = picked.pref;
        cb.onPrefChange?.(pref);
        refocus = `.ob-choice[data-choice="${picked.value}"]`;
        draw();
      }),
    );
  };

  const think = (body: HTMLElement): void => {
    body.append(
      el("h1", "ob-title", "Your memory stays yours"),
      el("p", "ob-text", "What I remember is stored on this Mac. Open Memory from the menu bar icon to see what I know and to edit or delete any fact. I only speak first if you allow it."),
    );
    const talk = shownWay() === "voice";
    const open = el("p", "ob-hint ob-open");
    open.dataset["usage"] = shownWay();
    open.append(
      keycaps(acceleratorKeys(hotkeys()[talk ? "voice" : "palette"])),
      `${talk ? " starts a talk any time." : " opens my window any time."} ${way === "voice" ? "Start begins the first one now." : talk ? "Start opens my window now." : "Start opens it now."}`,
    );
    body.appendChild(open);
  };

  let ended = false;
  const languages = createLanguageStep({
    ...(init.voiceModels !== undefined ? { api: init.voiceModels } : {}),
    redraw: (focus) => {
      if (!at("language")) return;
      refocus = focus;
      draw();
    },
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
            step += 1;
            refocus = ".ob-next";
            draw();
          },
          onResize: () => cb.onRender?.(),
        });
  const memory = createMemoryStep();
  const askMemory: Step = { name: "memory", render: (b) => memory.render(b) };
  const steps: readonly Step[] = init.only === "memory" ? [askMemory] : [
    { name: "hello", render: hello },
    { name: "way", render: mode },
    { name: "language", render: (b) => languages.render(b) },
    ...(model !== undefined ? [{ name: "model" as const, render: (b: HTMLElement) => model.render(b) }] : []),
    { name: "look", render: look },
    askMemory,
    { name: "thinking", render: think },
  ];
  const at = (name: StepName): boolean => steps[step]?.name === name;
  const draw = (): void => {
    if (ended) return;
    for (const p of live.splice(0)) p.destroy();
    const card = dsRoot("glass");
    card.classList.add("onboarding-card");
    card.dataset["step"] = String(step);

    const top = el("div", "ob-top");
    const skip = button("Skip", { kind: "plain", onClick: () => cb.onDone(result()) });
    skip.classList.add("ob-skip");
    top.appendChild(skip);

    const body = el("div", "ob-body");
    if (!at("language")) languages.pause();
    steps[step]?.render(body);

    const nav = el("div", "ob-nav");
    const dots = el("span", "ob-dots");
    dots.setAttribute("aria-label", `Step ${step + 1} of ${steps.length}`);
    for (let i = 0; i < steps.length; i++) dots.appendChild(el("span", i === step ? "ob-dot ob-dot-on" : "ob-dot"));
    nav.append(...(steps.length > 1 ? [dots] : []), el("span", "ob-spacer"));
    if (step > 0) {
      const back = button("Back", { onClick: () => {
        if (at("model") && model?.back() === true) return;
        step -= 1;
        draw();
      } });
      back.classList.add("ob-back");
      nav.appendChild(back);
    }
    const last = step === steps.length - 1;
    const next = button(init.only !== undefined ? "Done" : last ? "Start" : "Continue", {
      kind: "primary",
      onClick: () => {
        if (at("language")) {
          voiceConfirmed = true;
          cb.onVoice?.(languages.choice());
        }
        if (at("model") && model?.next() === true) return;
        if (at("memory")) memory.confirm();
        if (last) cb.onDone(result());
        else { step += 1; draw(); }
      },
    });
    next.classList.add("ob-next");
    if (at("model")) next.disabled = model?.canNext() === false;
    nav.appendChild(next);

    card.append(top, body, nav);
    host.replaceChildren(card);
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
      languages.pause();
      model?.destroy();
      for (const p of live.splice(0)) p.destroy();
    },
    setPref(p: PresencePref): void {
      pref = p;
      draw();
    },
    setSettings(s): void {
      if (s.hotkeys !== undefined) engineKeys = { ...DEFAULT_HOTKEYS, ...s.hotkeys };
      if (s.usage !== undefined) stored = s.usage;
      if (s.voice !== undefined) languages.setStored(s.voice);
      if (s.memory !== undefined) {
        memory.setStored(s.memory);
        if (at("memory")) draw();
      }
      if (host.querySelector(".ob-key.recording") !== null) return;
      if (!at("way")) return;
      const focused = host.querySelector<HTMLElement>(".ob-mode:focus");
      if (focused !== null) refocus = `.ob-mode[data-usage="${shownWay()}"]`;
      draw();
    },
    result,
  };
}
