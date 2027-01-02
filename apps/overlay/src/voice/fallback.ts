import type { VoiceFallbackView, VoiceModelsView } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import type { VoiceModelsResult } from "../settings/api.js";
import { isGone } from "../settings/voice/load.js";
import { button, el } from "../ui/ds.js";
import { closeButton } from "../widgets/card-chrome.js";

const ON_DISK = new Set(["installed", "builtin"]);
const DONE_MS = 2_500;
const POLL_MS = 1_000;
const WATCH_MS = 5_000;

const bare = (label: string): string => label.replace(/ \([^)]*\)$/, "");

function serviceTrouble(label: string, why: string): string | undefined {
  const [who, ...rest] = why.split(" ");
  if (who !== "its" && who !== "it") return undefined;
  return `${label}${who === "its" ? "'s" : ""} ${rest.join(" ")}.`;
}

const labelOf = (view: VoiceModelsView, id: string): string => view.models.find((m) => m.id === id)?.label ?? id;

export function fallbackText(view: VoiceModelsView, f: VoiceFallbackView): { stands: string | null; reason: string } {
  const label = f.label ?? labelOf(view, f.model);
  const files = view.states[f.model]?.state;
  const trouble = f.label === undefined ? undefined : serviceTrouble(label, f.why);
  const reason = isGone(view, f.model) ? `${label} is no longer offered. Pick another voice in Settings.`
    : files !== undefined && !ON_DISK.has(files) ? `${label} is not downloaded yet.`
    : trouble !== undefined ? trouble
    : f.during === "speaking" ? `${label} stopped while speaking (${f.why}).`
    : `${label} did not load (${f.why}).`;
  return { stands: f.fallback === null ? null : labelOf(view, f.fallback), reason };
}

export interface FallbackSlots {
  slot(lang: string): HTMLElement;
  update(view: VoiceModelsView): void;
}

export function createFallbackSlots(retry: (model: string) => void, languageOf?: (lang: string) => string): FallbackSlots {
  const slots = new Map<string, HTMLElement>();
  const painted = new Map<string, string>();
  let view: VoiceModelsView | undefined;

  function paint(lang: string, slot: HTMLElement): void {
    const f = view?.fallbacks?.find((x) => x.lang === lang);
    const shown = view === undefined || f === undefined ? undefined : fallbackText(view, f);
    const now = JSON.stringify([f, shown]);
    if (painted.get(lang) === now) return;
    painted.set(lang, now);
    const focused = slot.contains(document.activeElement);
    slot.hidden = f === undefined;
    if (f === undefined || shown === undefined) {
      slot.replaceChildren();
      return;
    }
    const again = button(f.trying ? "Trying…" : "Try again", { onClick: () => { if (!f.trying) retry(f.model); } });
    again.setAttribute("aria-disabled", String(f.trying));
    slot.replaceChildren(
      el("div", "voice-fallback-text", [
        el("p", "error", [shown.stands === null ? "No voice speaks this language now" : `The ${shown.stands} speaks instead`]),
        el("p", "hint", [languageOf === undefined ? shown.reason : `${languageOf(lang)}: ${shown.reason}`]),
      ]),
      again,
    );
    again.hidden = view !== undefined && isGone(view, f.model);
    if (focused && !again.hidden) again.focus({ preventScroll: true });
  }

  return {
    slot(lang) {
      let slot = slots.get(lang);
      if (slot === undefined) {
        slot = el("div", "voice-fallback");
        slot.dataset["fallback"] = lang;
        slot.setAttribute("role", "status");
        slots.set(lang, slot);
        paint(lang, slot);
      }
      return slot;
    },
    update(next) {
      view = next;
      for (const [lang, slot] of slots) paint(lang, slot);
    },
  };
}

export interface FallbackCardDeps {
  load(): Promise<VoiceModelsResult>;
  retry(model: string): Promise<VoiceModelsResult>;
  leave(): void;
  onChange(): void;
  wait?(ms: number): Promise<void>;
}

export async function createFallbackCard(model: string, deps: FallbackCardDeps): Promise<HTMLElement | null> {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const find = (r: VoiceModelsResult): { view: VoiceModelsView; f: VoiceFallbackView | undefined } | undefined =>
    r.kind === "ok" ? { view: r.view, f: r.view.fallbacks?.find((x) => x.model === model) } : undefined;
  const first = find(await deps.load());
  if (first?.f === undefined) return null;
  const words = fallbackText(first.view, first.f);
  if (words.stands === null) return null;

  const card = el("div", "rule-note");
  card.dataset["kind"] = "voice-fallback";
  const head = el("p", "rule-note-head", [`${bare(words.stands)} speaks for now`]);
  const text = el("p", "rule-note-text", [words.reason]);
  const problem = el("p", "rule-note-problem");
  problem.hidden = true;
  const say = (words: string): void => {
    problem.textContent = words;
    problem.hidden = words === "";
    deps.onChange();
  };
  let pressed = false;
  const press = async (): Promise<void> => {
    if (pressed) return;
    pressed = true;
    again.setAttribute("aria-disabled", "true");
    say("Trying…");
    let now = find(await deps.retry(model));
    while (now?.f?.trying === true && card.isConnected) {
      await wait(POLL_MS);
      now = find(await deps.load());
    }
    if (!card.isConnected) return;
    if (now !== undefined && now.f === undefined) {
      if (now.view.loadedVoices?.includes(model) !== true) return deps.leave();
      head.textContent = `${labelOf(now.view, model)} speaks again.`;
      delete card.dataset["key"];
      text.remove();
      actions.remove();
      say("");
      await wait(DONE_MS);
      if (card.isConnected) deps.leave();
      return;
    }
    pressed = false;
    again.setAttribute("aria-disabled", "false");
    if (now?.f === undefined) return say("Engine did not answer. Try again.");
    text.textContent = fallbackText(now.view, now.f).reason;
    say("It did not work this time.");
  };
  const watch = async (): Promise<void> => {
    for (;;) {
      await wait(WATCH_MS);
      if (!card.isConnected) return;
      if (pressed) continue;
      const now = find(await deps.load());
      if (!pressed && card.isConnected && now !== undefined && now.f === undefined) return deps.leave();
    }
  };
  const again = button("Try again", { onClick: () => background(press(), "voice/fallback") });
  const actions = el("div", "rule-note-actions", [again]);
  actions.hidden = isGone(first.view, model);
  card.append(head, text, problem, actions, closeButton(deps.leave, "Close"));
  background(watch(), "voice/fallback");
  return card;
}
