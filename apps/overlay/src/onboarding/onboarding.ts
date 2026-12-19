/**
 * First-run onboarding (redesign v1, board R-ONB), shown once in the widget window:
 *   1. hello,
 *   2. main way (ONB-04): Talk or Type, each with its shortcut, editable right there; both
 *      always work, and the main shortcut follows the main way (usage.ts swapHotkeys),
 *   3. languages and their voice models (language-step.ts): change a model, download it with
 *      progress; what is still missing downloads when the user moves on. Input stays unlocked,
 *   4. who does the thinking (model-step.ts): a grid of the ways to think, the picked one's
 *      short flow under it. Shown only when the caller gives the Engine's address,
 *   5. how should I look (orb / voice only, ADR-0023),
 *   6. where memory lives.
 * DOM-only, built from the ds primitives: the caller persists the result and hides the window.
 * textContent only, never innerHTML.
 */
import { mountPresence, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { MODE_LABELS } from "../presence/presets.js";
import { acceleratorKeys, formatAccelerator } from "../hotkeys/accelerator.js";
import { attachRecorder } from "../hotkeys/recorder.js";
import { DEFAULT_HOTKEYS, type HotkeyId, type MainWay, type UsageMode } from "../settings/types.js";
import type { VoiceChoice } from "./language.js";
import { createLanguageStep, type StoredVoices, type VoiceModelsApi } from "./language-step.js";
import { createModelStep, type ModelStepDeps } from "./model-step.js";
import { button, dsRoot, icon, keycaps, type IconName } from "../ui/ds.js";
import { MAIN_WAY_LABELS, mainWayOf, shortcutsFor, type UsageChoice } from "./usage.js";

export interface OnboardingResult extends UsageChoice {
  pref: PresencePref;
  /** Only when the user picked a main way: skipping or never touching the step changes nothing. */
  usage?: MainWay;
  /** Only the shortcuts the user changed here. */
  hotkeys?: Partial<Record<HotkeyId, string>>;
  /** Only when the user changed the languages step, or moved on from it with Continue. */
  voice?: VoiceChoice;
}

export interface OnboardingInit {
  presence: PresencePref;
  /**
   * The stored mode, shown as a main way (usage.ts mainWayOf) until setSettings brings the
   * Engine's. Only choosing a radio (click, or arrow keys as in any radio group) is a pick, and
   * only recording a shortcut changes one: Continue and Skip hand over just those, so a default
   * never turns voice on.
   */
  usage?: UsageMode;
  hotkeys?: Readonly<Record<HotkeyId, string>>;
  /** The Engine's voice-model library: the languages step lists, sizes and downloads from it. */
  voiceModels?: VoiceModelsApi;
  /** How to reach the Engine's settings: with it, the "who does the thinking" step is shown. */
  thinking?: Pick<ModelStepDeps, "api">;
}

export interface OnboardingCallbacks {
  /** Live preview: called on every presence pick. */
  onPrefChange?: (pref: PresencePref) => void;
  /** Finished or skipped, with the picks as they stand. */
  onDone: (result: OnboardingResult) => void;
  /** After every (re)draw: steps differ in height, so the window must be resized. */
  onRender?: () => void;
  /**
   * The user moved on from the languages step: its models can be stored and downloaded now,
   * before onboarding ends. The same choice is in the final result too.
   */
  onVoice?: (voice: VoiceChoice) => void;
}

/**
 * Widget → main: onboarding ended with Start or Skip; main opens the main way (the command window,
 * or the voice pill). Payload `{ way: MainWay }`. Live test 2026-12-12: it used to just close.
 */
export const EV_ONBOARDING_DONE = "onboarding-done";

/** Index of the languages step (its Continue confirms the shown models). */
const LANGUAGE_STEP = 2;
/** Index of the "who does the thinking" step, when it is shown. */
const MODEL_STEP = 3;

const WAYS: readonly { way: MainWay; hotkey: HotkeyId; icon: IconName; blurb: string }[] = [
  { way: "voice", hotkey: "voice", icon: "mic", blurb: "Small pill, just talk" },
  { way: "keyboard", hotkey: "palette", icon: "keyboard", blurb: "Command window" },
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

/**
 * A radio group of buttons: one tab stop for the radios, arrow keys move and select, wrapping
 * (WAI-ARIA radio group pattern). `onPick` redraws, so focus is restored onto the new pick
 * afterwards. An item's `container` may hold one more control (the main-way step's shortcut
 * button): that is its own tab stop, outside the arrow-key cycle.
 */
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
    // Nothing checked yet: the first radio is the group's tab stop.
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
  /** The presence changed elsewhere (Settings): show it as the current pick. */
  setPref(pref: PresencePref): void;
  /**
   * The Engine's settings arrived: its hotkeys and its mode (shown unless the user already
   * picked one).
   */
  setSettings(s: {
    usage?: UsageMode;
    hotkeys?: Readonly<Record<HotkeyId, string>>;
    /** The voice models the Engine uses now: the languages step shows them until the user picks others. */
    voice?: StoredVoices;
  }): void;
  /** The picks as they stand now (e.g. when a request ends onboarding early). */
  result(): OnboardingResult;
  /** Frees the card's presences (GPU orbs, listeners): call before clearing the card. */
  destroy(): void;
}

export function renderOnboarding(host: HTMLElement, init: OnboardingInit, cb: OnboardingCallbacks): OnboardingHandle {
  let step = 0;
  let pref = init.presence;
  /** The stored mode until the Engine's arrives; read as a main way (usage.ts mainWayOf). */
  let stored = init.usage;
  let way: MainWay | undefined; // the user's pick
  /** The Engine's shortcuts (defaults until they arrive), for the stored main way. */
  let engineKeys: Record<HotkeyId, string> = { ...DEFAULT_HOTKEYS, ...init.hotkeys };
  /** Shortcuts recorded here, by card: they stay on that card whatever the main way. */
  let edits: Partial<Record<HotkeyId, string>> = {};
  let problems: Partial<Record<HotkeyId, string>> = {};
  /** Continue on the languages step confirms its languages (their models download), even untouched. */
  let voiceConfirmed = false;
  /** After a radio pick by keyboard, put focus back on the picked radio once redrawn. */
  let refocus: string | undefined;
  const storedWay = (): MainWay => mainWayOf(stored);
  const shownWay = (): MainWay => way ?? storedWay();
  /**
   * What the shell will bind: the main shortcut follows the main way (owner 2026-12-10), then the
   * cards' own picks. main computes the same from the Engine's current settings (usage.ts
   * withChoice), so a late or missing copy here can't make it write stale keys.
   */
  const hotkeys = (): Record<HotkeyId, string> => shortcutsFor(engineKeys, storedWay(), shownWay(), edits);
  const result = (): OnboardingResult => ({
    pref,
    ...(way !== undefined ? { usage: way } : {}),
    ...(Object.keys(edits).length > 0 ? { hotkeys: { ...edits } } : {}),
    ...(voiceConfirmed || languages.touched() ? { voice: languages.choice() } : {}),
  });

  /** Presences of the step on screen; destroyed on the next draw (each holds a GPU orb). */
  const live: PresenceHandle[] = [];

  const hello = (body: HTMLElement): void => {
    const hero = el("div", "ob-hero");
    live.push(mountPresence(hero, pref, "lg", "attention"));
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
    body.append(el("h1", "ob-title", "How will you mostly use me?"), el("p", "ob-text", "Both always work. This picks the main one."));
    const current = shownWay();
    const keys = hotkeys();
    const items = WAYS.map((w) => {
      const container = el("div", "ob-way");
      container.dataset["usage"] = w.way;
      const b = el("button", "ob-mode");
      b.type = "button";
      b.dataset["usage"] = w.way;
      const name = el("span", "ob-mode-name", MAIN_WAY_LABELS[w.way]);
      if (w.way === current) name.appendChild(el("span", "ob-main", "Main"));
      const problem = problems[w.hotkey];
      // No "voice is off" note here: picking Talk turns voice on (usage.ts withChoice), and a
      // note that came and went made the cards jump.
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
        // Shown while recording only; the card's own text comes back when it ends. No redraw on
        // cancel: a click elsewhere (Continue, Skip) cancels by blur and must still land.
        onInvalid: (reason) => { blurb.textContent = reason; blurb.classList.add("ob-problem"); cb.onRender?.(); },
        onCancel: () => { blurb.textContent = blurbText; blurb.classList.toggle("ob-problem", problem !== undefined); },
      });
      container.append(b, key);
      return { value: w.way, node: b, container };
    });
    body.appendChild(
      radioGroup("ob-modes", "How will you mostly use me?", items, current, ({ value }) => {
        if (value !== current) problems = {}; // a clash in the old layout may be gone
        way = value;
        refocus = `.ob-mode[data-usage="${value}"]`;
        draw();
      }),
    );
    body.appendChild(el("p", "ob-hint", "Your main shortcut opens the main way. Click a shortcut to change it."));
  };

  const look = (body: HTMLElement): void => {
    // Changed later only in Settings (live test 2026-12-10: no look-switch hotkey).
    body.append(el("h1", "ob-title", "How should I look?"), el("p", "ob-text", "You can change this later in Settings."));
    const items = choices(pref.character).map((c) => {
      const b = el("button", "ob-choice");
      b.type = "button";
      b.dataset["choice"] = c.key;
      const preview = el("span", "ob-choice-preview");
      if (c.pref.mode === "voice-only") preview.appendChild(icon("wave", 26)); // no avatar, just the voice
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
      el("p", "ob-text", "What I remember is stored on this Mac. Open Memory from the menu bar icon to see, edit or forget anything. I only speak first if you allow it."),
    );
    // What happens next and how to come back: Start opens the main way, this shortcut reopens it.
    const talk = shownWay() === "voice";
    const open = el("p", "ob-hint ob-open");
    open.dataset["usage"] = shownWay();
    // Keycaps first, so the sentence wraps as text and never strands them on a line of their own.
    open.append(
      keycaps(acceleratorKeys(hotkeys()[talk ? "voice" : "palette"])),
      // Start begins a talk only when Talk was picked here (widget.ts); else it opens the window.
      `${talk ? " starts a talk any time." : " opens my window any time."} ${way === "voice" ? "Start begins the first one now." : talk ? "Start opens my window now." : "Start opens it now."}`,
    );
    body.appendChild(open);
  };

  let ended = false;
  const languages = createLanguageStep({
    ...(init.voiceModels !== undefined ? { api: init.voiceModels } : {}),
    redraw: (focus) => {
      if (step !== LANGUAGE_STEP) return; // a late reply after the user moved on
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
            if (step !== MODEL_STEP) return; // the Engine answered after the user moved on
            refocus = focus;
            draw();
          },
          onResize: () => cb.onRender?.(),
        });
  const steps: readonly ((body: HTMLElement) => void)[] = [
    hello,
    mode,
    (b) => languages.render(b),
    ...(model !== undefined ? [(b: HTMLElement) => model.render(b)] : []),
    look,
    think,
  ];
  const draw = (): void => {
    if (ended) return; // late settings/pref after the card was closed: draw nothing
    // Free the previous draw's presences (their GPU orbs) before building new ones.
    for (const p of live.splice(0)) p.destroy();
    const card = dsRoot("glass");
    card.classList.add("onboarding-card");
    card.dataset["step"] = String(step);

    const top = el("div", "ob-top");
    const skip = button("Skip", { kind: "plain", onClick: () => cb.onDone(result()) });
    skip.classList.add("ob-skip");
    top.appendChild(skip);

    const body = el("div", "ob-body");
    if (step !== LANGUAGE_STEP) languages.pause();
    steps[step]?.(body);

    const nav = el("div", "ob-nav");
    const dots = el("span", "ob-dots");
    dots.setAttribute("aria-label", `Step ${step + 1} of ${steps.length}`);
    for (let i = 0; i < steps.length; i++) dots.appendChild(el("span", i === step ? "ob-dot ob-dot-on" : "ob-dot"));
    nav.append(dots, el("span", "ob-spacer"));
    if (step > 0) {
      const back = button("Back", { onClick: () => { step -= 1; draw(); } });
      back.classList.add("ob-back");
      nav.appendChild(back);
    }
    const last = step === steps.length - 1;
    const next = button(last ? "Start" : "Continue", {
      kind: "primary",
      onClick: () => {
        if (step === LANGUAGE_STEP) {
          // Moving on confirms the step: its picks can be stored and its models downloaded right away.
          voiceConfirmed = true;
          cb.onVoice?.(languages.choice());
        }
        if (last) cb.onDone(result());
        else { step += 1; draw(); }
      },
    });
    next.classList.add("ob-next");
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
      // Never under an open recorder: redrawing would drop the keys it is waiting for. The next
      // draw (when it ends) shows the new values.
      if (host.querySelector(".ob-key.recording") !== null) return;
      // Only the mode step shows these: other steps pick them up when it is drawn. Keep
      // keyboard focus on the radio that had it.
      if (step !== 1) return;
      const focused = host.querySelector<HTMLElement>(".ob-mode:focus");
      if (focused !== null) refocus = `.ob-mode[data-usage="${shownWay()}"]`;
      draw();
    },
    result,
  };
}
