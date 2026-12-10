/**
 * First-run onboarding (3 short steps) shown once in the widget window:
 *   1. who the Engine is + how to call it,
 *   2. pick a presence (orb / Ember / Bit / voice only, ADR-0023),
 *   3. where memory lives and how to forget.
 * DOM-only: the caller persists the result (prefs.ts) and hides the window.
 * textContent only, never innerHTML.
 */
import { mountPresence, type PresenceHandle } from "../presence/render.js";
import type { PresencePref } from "../presence/prefs.js";
import { CHARACTERS, MODE_LABELS } from "../presence/presets.js";

export interface OnboardingCallbacks {
  /** Live preview: called on every presence pick. */
  onPrefChange?: (pref: PresencePref) => void;
  /** Finished or skipped. `pref` is the final pick. */
  onDone: (pref: PresencePref) => void;
  /** After every (re)draw: steps differ in height, so the window must be resized. */
  onRender?: () => void;
  /** Last step's "Choose how Engine thinks": finish and open Settings at its quick setup. */
  onSetupThinking?: (pref: PresencePref) => void;
}

/** Widget → main: open Settings on its quick-setup card (only main may open windows). */
export const EV_OPEN_QUICK_SETUP = "open-quick-setup";

export const ONBOARDING_STEPS = 3;

interface Choice {
  readonly key: string;
  readonly pref: PresencePref;
  readonly name: string;
  readonly blurb: string;
}

function choices(character: PresencePref["character"]): Choice[] {
  return [
    { key: "orb", pref: { mode: "orb", character }, ...MODE_LABELS.orb },
    { key: "ember", pref: { mode: "character", character: "ember" }, name: CHARACTERS.ember.name, blurb: CHARACTERS.ember.blurb },
    { key: "bit", pref: { mode: "character", character: "bit" }, name: CHARACTERS.bit.name, blurb: CHARACTERS.bit.blurb },
    { key: "voice-only", pref: { mode: "voice-only", character }, ...MODE_LABELS["voice-only"] },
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

function kbd(text: string): HTMLElement {
  return el("kbd", "kbd", text);
}

export interface OnboardingHandle {
  /** The presence changed elsewhere (panel ⌘., Settings): show it as the current pick. */
  setPref(pref: PresencePref): void;
}

export function renderOnboarding(host: HTMLElement, initial: PresencePref, cb: OnboardingCallbacks): OnboardingHandle {
  let step = 0;
  let pref = initial;
  let hero: PresenceHandle | undefined;

  const draw = (): void => {
    host.replaceChildren();
    const card = el("div", "color-picker-widget onboarding-card");
    card.dataset.step = String(step);

    const top = el("div", "onboarding-top");
    const dots = el("div", "onboarding-dots");
    for (let i = 0; i < ONBOARDING_STEPS; i++) {
      dots.appendChild(el("span", i === step ? "dot dot-on" : "dot"));
    }
    const skip = el("button", "ob-skip", "Skip");
    skip.addEventListener("click", () => cb.onDone(pref));
    top.appendChild(dots);
    top.appendChild(skip);
    card.appendChild(top);

    const heroSlot = el("div", "onboarding-hero");
    card.appendChild(heroSlot);
    hero = mountPresence(heroSlot, pref, "lg");
    hero.update({ state: step === 0 ? "attention" : "idle", label: "", elapsedMs: 0 });

    const body = el("div", "onboarding-body");
    if (step === 0) {
      body.appendChild(el("h1", "ob-title", "Hi, I'm Engine."));
      body.appendChild(el("p", "ob-text", "Your assistant that lives on top of everything. Call me, ask, and I answer right here."));
      const how = el("p", "ob-text ob-how");
      how.appendChild(document.createTextNode("Call me anytime with "));
      how.appendChild(kbd("⌘"));
      how.appendChild(kbd("⇧"));
      how.appendChild(kbd("Space"));
      body.appendChild(how);
    } else if (step === 1) {
      body.appendChild(el("h1", "ob-title", "How should I look?"));
      body.appendChild(el("p", "ob-text", "Pick one. You can hide me or switch anytime."));
      const grid = el("div", "ob-choices");
      grid.setAttribute("role", "radiogroup");
      for (const c of choices(pref.character)) {
        const btn = el("button", "ob-choice");
        btn.dataset.choice = c.key;
        btn.setAttribute("role", "radio");
        btn.setAttribute("aria-checked", String(keyOf(pref) === c.key));
        if (keyOf(pref) === c.key) btn.classList.add("selected");
        const preview = el("div", "ob-choice-preview");
        mountPresence(preview, c.pref, "sm");
        btn.appendChild(preview);
        btn.appendChild(el("span", "ob-choice-name", c.name));
        btn.appendChild(el("span", "ob-choice-blurb", c.blurb));
        btn.addEventListener("click", () => {
          pref = c.pref;
          cb.onPrefChange?.(pref);
          draw();
        });
        grid.appendChild(btn);
      }
      body.appendChild(grid);
      const tip = el("p", "ob-text ob-tip");
      tip.appendChild(document.createTextNode("Quick switch: "));
      tip.appendChild(kbd("⌘"));
      tip.appendChild(kbd("."));
      tip.appendChild(document.createTextNode(" in the input bar"));
      body.appendChild(tip);
    } else {
      body.appendChild(el("h1", "ob-title", "Your memory stays yours."));
      body.appendChild(el("p", "ob-text", "What I remember is stored on this Mac. Open Memory from the menu bar icon to see, edit or forget anything."));
      body.appendChild(el("p", "ob-text", "I only speak first if you allow it."));
    }
    if (step === ONBOARDING_STEPS - 1 && cb.onSetupThinking !== undefined) {
      const setup = el("button", "ob-setup", "Choose how I think (on this Mac or with a key) →");
      const onSetup = cb.onSetupThinking;
      setup.addEventListener("click", () => onSetup(pref));
      body.appendChild(setup);
    }
    card.appendChild(body);

    const nav = el("div", "onboarding-nav");
    if (step > 0) {
      const back = el("button", "ob-btn ob-back", "Back");
      back.addEventListener("click", () => { step -= 1; draw(); });
      nav.appendChild(back);
    }
    const last = step === ONBOARDING_STEPS - 1;
    const next = el("button", "ob-btn ob-next", last ? "Start" : "Next");
    next.addEventListener("click", () => {
      if (last) cb.onDone(pref);
      else { step += 1; draw(); }
    });
    nav.appendChild(next);
    card.appendChild(nav);

    host.appendChild(card);
    cb.onRender?.();
  };

  draw();
  return {
    setPref(p: PresencePref): void {
      pref = p;
      draw();
    },
  };
}
