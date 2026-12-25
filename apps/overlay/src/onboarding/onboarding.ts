import { defaultColor, type VoiceChoices, type WindowFill } from "@agentic/contracts";
import { mountPresence, type PresenceDeps, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { acceleratorKeys, formatAccelerator } from "../hotkeys/accelerator.js";
import type { HotkeyProblems } from "../hotkeys/notes.js";
import type { ShortcutPicks } from "./shortcut-check.js";
import { background } from "../lifecycle/background.js";
import { attachRecorder } from "../hotkeys/recorder.js";
import { DEFAULT_HOTKEYS, type HotkeyId, type MainWay, type MemorySwitches, type UsageMode } from "../settings/types.js";
import type { VoiceChoice } from "./voice-choice.js";
import { createLanguageStep } from "./language-step.js";
import { createVoiceLoad, type VoiceModelsApi } from "./voice-load.js";
import { createVoiceStatus, voiceReady } from "./voice-status.js";
import { el } from "./voice-rows.js";
import { cycleOrb } from "./orb-cycle.js";
import { LOOK_TITLE, renderLookStep } from "./look-step.js";
import { createColorStep } from "./color-step.js";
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
  readonly presenceDeps?: PresenceDeps;
  presence: PresencePref;
  usage?: UsageMode;
  hotkeys?: Readonly<Record<HotkeyId, string>>;
  voiceModels?: VoiceModelsApi;
  thinking?: Pick<ModelStepDeps, "api">;
  fill?: WindowFill;
  only?: "memory";
  checkShortcuts?: (picks: ShortcutPicks) => Promise<HotkeyProblems>;
}

export interface OnboardingCallbacks {
  onPrefChange?: (pref: PresencePref) => void;
  onFill?: (fill: WindowFill | undefined) => void;
  onDone: (result: OnboardingResult) => void;
  onRender?: () => void;
  onVoice?: (voice: VoiceChoice, way: Pick<UsageChoice, "usage" | "voiceOff">) => void;
}

export const EV_ONBOARDING_DONE = "onboarding-done";

type StepName = "hello" | "way" | "language" | "model" | "look" | "color" | "memory" | "thinking";

interface Step {
  readonly name: StepName;
  render(body: HTMLElement): void;
}

const WAYS: readonly { way: MainWay; hotkey: HotkeyId; icon: IconName; blurb: string }[] = [
  { way: "voice", hotkey: "voice", icon: "mic", blurb: "Turns voice on. Speak, and I answer out loud." },
  { way: "keyboard", hotkey: "palette", icon: "keyboard", blurb: "Opens a window. Write, and I answer there." },
];

const SHORTCUT_NAMES: Readonly<Record<HotkeyId, string>> = { palette: "Open Engine", voice: "Talk to Engine" };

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

const STAYS = [".ob-langsearch", ".ob-add", ".ob-type", ".ob-back", ".ob-next", ".ob-skip"] as const;

export interface OnboardingHandle {
  setPref(pref: PresencePref): void;
  setSettings(s: {
    usage?: UsageMode;
    hotkeys?: Readonly<Record<HotkeyId, string>>;
    voice?: VoiceChoices;
    voiceOn?: boolean;
    memory?: MemorySwitches;
    fill?: WindowFill;
  }): void;
  result(): OnboardingResult;
  opens(): MainWay;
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
  let stored = init.usage;
  let way: MainWay | undefined;
  let engineKeys: Record<HotkeyId, string> = { ...DEFAULT_HOTKEYS, ...init.hotkeys };
  let edits: Partial<Record<HotkeyId, string>> = {};
  let problems: Partial<Record<HotkeyId, string>> = {};
  let voiceConfirmed = false;
  let voiceWasOn: boolean | undefined;
  let talkSent = false;
  let refocus: string | undefined;
  let typeFirst = false;
  const storedWay = (): MainWay => mainWayOf(stored);
  const shownWay = (): MainWay => way ?? storedWay();
  const hotkeys = (): Record<HotkeyId, string> => withRecorded(engineKeys, edits);
  const undoTalk = (): Pick<UsageChoice, "voiceOff"> => (talkSent && way === "keyboard" && voiceWasOn !== true ? { voiceOff: true } : {});
  const result = (): OnboardingResult => ({
    pref,
    ...(way !== undefined ? { usage: way } : {}),
    ...undoTalk(),
    ...(Object.keys(edits).length > 0 ? { hotkeys: { ...edits } } : {}),
    ...(voiceConfirmed || languages.touched() ? { voice: languages.choice() } : {}),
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
    const talk = shownWay() === "voice";
    if (talk) status.render(body, bandOrb());
    body.append(
      el(talk ? "h2" : "h1", talk ? "ob-subtitle" : "ob-title", "Your memory stays yours"),
      el("p", "ob-text", "What I remember is stored on this Mac. Open Memory from the menu bar icon to see what I know and to edit or delete any fact. I only speak first if you allow it."),
    );
    const id: HotkeyId = talk ? "voice" : "palette";
    const shortcut = hotkeys()[id];
    const open = el("p", "ob-hint ob-open");
    if (!talk) {
      open.append(keycaps(acceleratorKeys(shortcut)), " opens my window any time. Start opens it now.");
      body.appendChild(open);
    }
    if (init.checkShortcuts === undefined) return;
    const { usage, voiceOff, hotkeys: picked } = result();
    background(init.checkShortcuts({ ...(usage && { usage }), ...(voiceOff && { voiceOff }), ...(picked && { hotkeys: picked }) }).then((problems) => {
      const problem = problems[id];
      if (problem?.accelerator !== shortcut || !body.isConnected) return;
      open.dataset["problem"] = "";
      open.replaceChildren(
        keycaps(acceleratorKeys(shortcut)),
        ` ${problem.taken ? "is used by another app or by macOS" : "can't be used as a shortcut"}. Pick another in Settings → General, or choose Open Engine in the menu bar.`,
      );
      if (!open.isConnected) body.appendChild(open);
      cb.onRender?.();
    }), "onboarding");
  };

  let ended = false;
  const load = init.voiceModels === undefined ? undefined : createVoiceLoad({
    api: init.voiceModels,
    waiting: () => shownWay() === "voice" && !isVoiceReady(),
    onChange: () => {
      if (at("language")) languages.update();
      if (at("thinking")) {
        status.update();
        holdStart();
        cb.onRender?.();
      }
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
  const isVoiceReady = (): boolean => voiceReady({ load, models: languages.models });
  const status = createVoiceStatus({
    load,
    voice: languages.voice,
    models: languages.models,
    shortcut: () => formatAccelerator(hotkeys().voice),
    startOpens: () => (way === "voice" ? "Start begins our first talk now." : "Start opens my window now."),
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
    { name: "language", render: (b) => { load?.watch(); languages.render(b, bandOrb()); } },
    ...(model !== undefined ? [{ name: "model" as const, render: (b: HTMLElement) => model.render(b) }] : []),
    { name: "look", render: look },
    { name: "color", render: dress },
    askMemory,
    { name: "thinking", render: think },
  ];
  const at = (name: StepName): boolean => steps[step]?.name === name;
  const holdStart = (): void => {
    const held = at("thinking") && way === "voice" && !isVoiceReady();
    const next = host.querySelector<HTMLButtonElement>(".ob-next");
    const type = host.querySelector<HTMLButtonElement>(".ob-type");
    if (next !== null) {
      next.disabled = held;
      next.title = held ? "Waiting for my voice to be on this Mac" : "";
    }
    if (type === null) return;
    const focused = document.activeElement === type;
    type.hidden = !held;
    if (focused && !held) next?.focus();
  };
  const focusedNow = (): string | undefined => {
    const part = host.querySelector<HTMLElement>(".ob-get:focus")?.dataset["part"];
    return part === undefined ? STAYS.find((sel) => host.querySelector(`${sel}:focus`) !== null) : `.ob-get[data-part="${part}"]`;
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
    if (at("thinking")) {
      const type = button("Type for now", { kind: "plain", onClick: () => {
        typeFirst = true;
        cb.onDone(result());
      } });
      type.classList.add("ob-type");
      nav.appendChild(type);
    }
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
          talkSent ||= way === "voice";
          cb.onVoice?.(languages.choice(), way === "voice" || talkSent ? { ...(way !== undefined ? { usage: way } : {}), ...undoTalk() } : {});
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
    if (at("thinking")) {
      load?.watch();
      holdStart();
    }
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
      dropOrb();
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
      if (s.fill !== undefined) color.setStored(s.fill);
      if (s.voiceOn !== undefined && !talkSent) voiceWasOn = s.voiceOn;
      if (s.memory !== undefined) {
        memory.setStored(s.memory);
        if (at("memory")) draw();
      }
      if (host.querySelector(".ob-key.recording") !== null) return;
      if (at("language") && s.voice !== undefined) {
        refocus = focusedNow();
        draw();
      }
      if (at("thinking")) {
        refocus = focusedNow();
        draw();
      }
      if (!at("way")) return;
      const focused = host.querySelector<HTMLElement>(".ob-mode:focus");
      if (focused !== null) refocus = `.ob-mode[data-usage="${shownWay()}"]`;
      draw();
    },
    result,
    opens: () => (way === "voice" && !typeFirst && isVoiceReady() ? "voice" : "keyboard"),
  };
}
