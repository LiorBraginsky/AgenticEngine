/**
 * First-run onboarding (redesign v1, board R-ONB), shown once in the widget window:
 *   1. hello,
 *   2. main way (ONB-04): Talk or Type, each with its shortcut, editable right there; both
 *      always work, and the main shortcut follows the main way (usage.ts swapHotkeys),
 *   3. how should I look (orb / Ember / Bit / voice only, ADR-0023),
 *   4. how I think (opens Settings) and where memory lives.
 * DOM-only, built from the ds primitives: the caller persists the result and hides the window.
 * textContent only, never innerHTML.
 */
import { mountPresence } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { CHARACTERS, MODE_LABELS } from "../presence/presets.js";
import { acceleratorKeys, formatAccelerator } from "../hotkeys/accelerator.js";
import { attachRecorder } from "../hotkeys/recorder.js";
import { DEFAULT_HOTKEYS, type HotkeyId, type MainWay, type UsageMode } from "../settings/types.js";
import { button, dsRoot, icon, keycaps, type IconName } from "../ui/ds.js";
import { MAIN_WAY_LABELS, mainWayOf, paletteNotBare, swapHotkeys, type UsageChoice } from "./usage.js";

export interface OnboardingResult extends UsageChoice {
  pref: PresencePref;
  /** Only when the user picked a main way: skipping or never touching the step changes nothing. */
  usage?: MainWay;
  /** Only the shortcuts the user changed here. */
  hotkeys?: Partial<Record<HotkeyId, string>>;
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
}

export interface OnboardingCallbacks {
  /** Live preview: called on every presence pick. */
  onPrefChange?: (pref: PresencePref) => void;
  /** Finished or skipped, with the picks as they stand. */
  onDone: (result: OnboardingResult) => void;
  /** After every (re)draw: steps differ in height, so the window must be resized. */
  onRender?: () => void;
  /** Last step's "Choose how I think": finish and open Settings at its quick setup. */
  onSetupThinking?: (result: OnboardingResult) => void;
}

/** Widget → main: open Settings on its quick-setup card (only main may open windows). */
export const EV_OPEN_QUICK_SETUP = "open-quick-setup";

export const ONBOARDING_STEPS = 4;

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
    { key: "ember", pref: { mode: "character", character: "ember" }, name: CHARACTERS.ember.name },
    { key: "bit", pref: { mode: "character", character: "bit" }, name: CHARACTERS.bit.name },
    { key: "voice-only", pref: { mode: "voice-only", character }, name: MODE_LABELS["voice-only"].name },
  ];
}

function keyOf(p: PresencePref): string {
  return p.mode === "character" ? p.character : p.mode;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * A radio group of buttons: one tab stop, arrow keys move and select, wrapping (WAI-ARIA radio
 * group pattern). `onPick` redraws, so focus is restored onto the new pick afterwards.
 */
function radioGroup<T extends string, I extends { value: T; node: HTMLButtonElement; container?: HTMLElement }>(
  cls: string,
  label: string,
  items: readonly I[],
  current: T,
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
    node.tabIndex = on ? 0 : -1;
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
  /** The presence changed elsewhere (panel ⌘., Settings): show it as the current pick. */
  setPref(pref: PresencePref): void;
  /**
   * The Engine's settings arrived: its hotkeys, whether voice is on, and its mode (shown unless
   * the user already picked one).
   */
  setSettings(s: { usage?: UsageMode; voiceOn?: boolean; hotkeys?: Readonly<Record<HotkeyId, string>> }): void;
  /** The picks as they stand now (e.g. when a request ends onboarding early). */
  result(): OnboardingResult;
}

export function renderOnboarding(host: HTMLElement, init: OnboardingInit, cb: OnboardingCallbacks): OnboardingHandle {
  let step = 0;
  let pref = init.presence;
  /** The stored mode until the Engine's arrives; read as a main way with voiceOn. */
  let stored = init.usage;
  let way: MainWay | undefined; // the user's pick
  /** Undefined until the Engine says. */
  let voiceOn: boolean | undefined;
  /** The Engine's shortcuts (defaults until they arrive), for the stored main way. */
  let engineKeys: Record<HotkeyId, string> = { ...DEFAULT_HOTKEYS, ...init.hotkeys };
  /** Shortcuts recorded here, as shown (for shownWay): they win over the Engine's. */
  let edits: Partial<Record<HotkeyId, string>> = {};
  const problems: Partial<Record<HotkeyId, string>> = {};
  /** After a radio pick by keyboard, put focus back on the picked radio once redrawn. */
  let refocus: string | undefined;
  const storedWay = (): MainWay => mainWayOf(stored);
  const shownWay = (): MainWay => way ?? storedWay();
  /** Another main way than the stored one: the shortcuts are shown swapped (Lior 2026-12-10). */
  const swapped = (): boolean => shownWay() !== storedWay();
  const hotkeys = (): Record<HotkeyId, string> =>
    paletteNotBare({ ...(swapped() ? swapHotkeys(engineKeys) : engineKeys), ...edits });
  /**
   * The pair as shown, whole, when it differs from the Engine's: main writes both, so a stale
   * copy of the Engine's keys can never leave the two on one key after the merge.
   */
  const result = (): OnboardingResult => {
    const shown = hotkeys();
    const differs = shown.palette !== engineKeys.palette || shown.voice !== engineKeys.voice;
    return {
      pref,
      ...(way !== undefined ? { usage: way } : {}),
      ...(differs ? { hotkeys: shown } : {}),
    };
  };

  const hello = (body: HTMLElement): void => {
    const hero = el("div", "ob-hero");
    mountPresence(hero, pref, "lg").update({ state: "attention", label: "", elapsedMs: 0 });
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
      const voiceOffNote = w.way === "voice" && voiceOn === false && current !== "voice" ? "Voice is off now. Pick Talk to turn it on." : undefined;
      const blurb = el("span", problem !== undefined ? "ob-mode-blurb ob-problem" : "ob-mode-blurb", problem ?? voiceOffNote ?? w.blurb);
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
        // Shown while recording only; the card's own text comes back when it ends.
        onInvalid: (reason) => { blurb.textContent = reason; blurb.classList.add("ob-problem"); cb.onRender?.(); },
        onCancel: () => { draw(); },
      });
      container.append(b, key);
      return { value: w.way, node: b, container };
    });
    body.appendChild(
      radioGroup("ob-modes", "How will you mostly use me?", items, current, ({ value }) => {
        // A shortcut recorded here moves with its key, like the rest (swapHotkeys).
        if (value !== current) edits = { ...(edits.voice !== undefined ? { palette: edits.voice } : {}), ...(edits.palette !== undefined ? { voice: edits.palette } : {}) };
        way = value;
        refocus = `.ob-mode[data-usage="${value}"]`;
        draw();
      }),
    );
    body.appendChild(el("p", "ob-hint", "Your main shortcut opens the main way. Click a shortcut to change it."));
  };

  const look = (body: HTMLElement): void => {
    const tip = el("p", "ob-text", "Switch anytime with ");
    tip.appendChild(keycaps(["⌘", "."], true));
    body.append(el("h1", "ob-title", "How should I look?"), tip);
    const items = choices(pref.character).map((c) => {
      const b = el("button", "ob-choice");
      b.type = "button";
      b.dataset["choice"] = c.key;
      const preview = el("span", "ob-choice-preview");
      if (c.pref.mode === "voice-only") preview.appendChild(icon("mic", 26));
      else mountPresence(preview, c.pref, "sm");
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
    if (cb.onSetupThinking !== undefined) {
      const onSetup = cb.onSetupThinking;
      const setup = button("Choose how I think (on this Mac or with a key)", { kind: "plain", onClick: () => onSetup(result()) });
      setup.classList.add("ob-setup");
      body.appendChild(setup);
    }
  };

  const draw = (): void => {
    const card = dsRoot("glass");
    card.classList.add("onboarding-card");
    card.dataset["step"] = String(step);

    const top = el("div", "ob-top");
    const skip = button("Skip", { kind: "plain", onClick: () => cb.onDone(result()) });
    skip.classList.add("ob-skip");
    top.appendChild(skip);

    const body = el("div", "ob-body");
    [hello, mode, look, think][step]?.(body);

    const nav = el("div", "ob-nav");
    const dots = el("span", "ob-dots");
    dots.setAttribute("aria-label", `Step ${step + 1} of ${ONBOARDING_STEPS}`);
    for (let i = 0; i < ONBOARDING_STEPS; i++) dots.appendChild(el("span", i === step ? "ob-dot ob-dot-on" : "ob-dot"));
    nav.append(dots, el("span", "ob-spacer"));
    if (step > 0) {
      const back = button("Back", { onClick: () => { step -= 1; draw(); } });
      back.classList.add("ob-back");
      nav.appendChild(back);
    }
    const last = step === ONBOARDING_STEPS - 1;
    const next = button(last ? "Start" : "Continue", {
      kind: "primary",
      onClick: () => {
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
    setPref(p: PresencePref): void {
      pref = p;
      draw();
    },
    setSettings(s): void {
      if (s.hotkeys !== undefined) engineKeys = { ...DEFAULT_HOTKEYS, ...s.hotkeys };
      if (s.voiceOn !== undefined) voiceOn = s.voiceOn;
      if (s.usage !== undefined) stored = s.usage;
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
