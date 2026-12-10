/**
 * First-run onboarding (redesign v1, board R-ONB), shown once in the widget window:
 *   1. hello,
 *   2. how do you want to use me (ONB-04): keyboard / voice only / both → which hotkeys,
 *   3. how should I look (orb / Ember / Bit / voice only, ADR-0023),
 *   4. how I think (opens Settings) and where memory lives.
 * DOM-only, built from the ds primitives: the caller persists the result and hides the window.
 * textContent only, never innerHTML.
 */
import { mountPresence } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { CHARACTERS, MODE_LABELS } from "../presence/presets.js";
import { acceleratorKeys } from "../hotkeys/accelerator.js";
import { DEFAULT_HOTKEYS, type HotkeyId, type UsageMode } from "../settings/types.js";
import { button, dsRoot, group, icon, keycaps, row, type IconName } from "../ui/ds.js";
import { hotkeysFor, USAGE_LABELS } from "./usage.js";

export interface OnboardingResult {
  pref: PresencePref;
  /** Only when the user picked a mode: skipping or never touching the step changes nothing. */
  usage?: UsageMode;
}

export interface OnboardingInit {
  presence: PresencePref;
  /**
   * The mode shown first (default "keyboard", as on the board) until setSettings brings the
   * Engine's. Voice is never turned on by a default: only a click, or Continue on a mode the
   * Engine already has, counts as a pick.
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

const MODES: readonly { usage: UsageMode; icon: IconName; blurb: string }[] = [
  { usage: "keyboard", icon: "keyboard", blurb: "Command window: type, pick, read" },
  { usage: "voice", icon: "mic", blurb: "Small pill top-right, just talk" },
  { usage: "both", icon: "typeTalk", blurb: "Two shortcuts: window and voice" },
];

const SHORTCUT_LABELS: Readonly<Record<HotkeyId, string>> = { palette: "Open Engine", voice: "Talk to Engine" };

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
function radioGroup<T extends string, I extends { value: T; node: HTMLButtonElement }>(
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
    g.appendChild(node);
  });
  return g;
}

export interface OnboardingHandle {
  /** The presence changed elsewhere (panel ⌘., Settings): show it as the current pick. */
  setPref(pref: PresencePref): void;
  /** The Engine's settings arrived: its hotkeys, and its mode unless the user already picked one. */
  /**
   * `usage` is the mode to show. `stored` (default true) says it is the Engine's stored value, so
   * Continue may accept it; false for a display-only mapping (voice off shown as Keyboard).
   */
  setSettings(s: { usage?: UsageMode; stored?: boolean; hotkeys?: Readonly<Record<HotkeyId, string>> }): void;
  /** The picks as they stand now (e.g. when a request ends onboarding early). */
  result(): OnboardingResult;
}

export function renderOnboarding(host: HTMLElement, init: OnboardingInit, cb: OnboardingCallbacks): OnboardingHandle {
  let step = 0;
  let pref = init.presence;
  let usage = init.usage ?? "keyboard";
  let usagePicked = false;
  /** Whether the shown mode is the Engine's real one (then Continue may accept it). */
  let usageKnown = false;
  let hotkeys = init.hotkeys ?? DEFAULT_HOTKEYS;
  /** After a radio pick by keyboard, put focus back on the picked radio once redrawn. */
  let refocus: string | undefined;
  const result = (): OnboardingResult => (usagePicked ? { pref, usage } : { pref });

  const hello = (body: HTMLElement): void => {
    const hero = el("div", "ob-hero");
    mountPresence(hero, pref, "lg").update({ state: "attention", label: "", elapsedMs: 0 });
    body.append(hero, el("h1", "ob-title ob-center", "Hi, I'm Engine"));
    const text = el("p", "ob-text ob-center", "I live on top of everything.");
    text.append(document.createElement("br"), "Ask, and I answer right here.");
    body.appendChild(text);
  };

  const mode = (body: HTMLElement): void => {
    body.append(el("h1", "ob-title", "How do you want to use me?"), el("p", "ob-text", "You can change this later in Settings."));
    const items = MODES.map((m) => {
      const b = el("button", "ob-mode");
      b.type = "button";
      b.dataset["usage"] = m.usage;
      const text = el("span", "ob-mode-text");
      text.append(el("span", "ob-mode-name", USAGE_LABELS[m.usage]), el("span", "ob-mode-blurb", m.blurb));
      b.append(icon(m.icon, 18), text);
      if (m.usage === usage) b.appendChild(icon("check", 16));
      return { value: m.usage, node: b };
    });
    body.appendChild(
      radioGroup("ob-modes", "How do you want to use me?", items, usage, ({ value }) => {
        usage = value;
        usagePicked = true;
        refocus = `.ob-mode[data-usage="${value}"]`;
        draw();
      }),
    );
    const rows = hotkeysFor(usage).map((id) => row({ label: SHORTCUT_LABELS[id], control: keycaps(acceleratorKeys(hotkeys[id])) }));
    const shortcuts = group({}, rows);
    shortcuts.classList.add("ob-shortcuts");
    body.appendChild(shortcuts);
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
        else {
          // Continue on the mode step accepts the shown mode, but only the Engine's real one:
          // a default the Engine never had must not be written (it could turn voice on).
          if (step === 1 && usageKnown) usagePicked = true;
          step += 1;
          draw();
        }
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
      if (s.hotkeys !== undefined) hotkeys = { ...DEFAULT_HOTKEYS, ...s.hotkeys };
      if (s.usage !== undefined && !usagePicked) {
        usage = s.usage;
        usageKnown = s.stored ?? true;
      }
      // Only the mode step shows these: other steps pick them up when it is drawn. Keep
      // keyboard focus on the radio that had it.
      if (step !== 1) return;
      const focused = host.querySelector<HTMLElement>(".ob-mode:focus");
      if (focused !== null) refocus = `.ob-mode[data-usage="${usage}"]`;
      draw();
    },
    result,
  };
}
