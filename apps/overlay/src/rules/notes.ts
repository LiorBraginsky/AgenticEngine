import type { RuleAnswerRequest, RuleNotice } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, el } from "../ui/ds.js";
import { closeButton } from "../widgets/card-chrome.js";
import { REFUSAL_TEXT, type RulesResult } from "./api.js";

export const SAVED_NOTE_MS = 10_000;
export const DONE_NOTE_MS = 2_500;

type Answer = RuleAnswerRequest["answer"];

export interface RuleNotesDeps {
  answer(body: RuleAnswerRequest): Promise<RulesResult>;
  onChange?(): void;
  onEmpty?(): void;
  timers?: { set(run: () => void, ms: number): unknown; clear(timer: unknown): void };
}

export interface RuleNotes {
  readonly element: HTMLElement;
  add(notices: readonly RuleNotice[]): void;
  addCard(key: string, build: (leave: () => void) => Promise<HTMLElement | null>): Promise<boolean>;
  readonly empty: boolean;
}

const HEAD: Record<RuleNotice["kind"], string> = { saved: "Saved as a rule", ask: "Save this rule?", failed: "I couldn't save that rule." };
const BUTTONS: Record<RuleNotice["kind"], readonly { label: string; answer: Answer; primary?: true }[]> = {
  saved: [{ label: "Undo", answer: "remove" }, { label: "Only this time", answer: "remove" }],
  ask: [{ label: "Don't save", answer: "remove" }, { label: "Save", answer: "save", primary: true }],
  failed: [{ label: "Try again", answer: "save" }],
};
const DONE: Record<Answer, string> = { save: "Rule saved.", remove: "Rule removed." };

export function createRuleNotes(deps: RuleNotesDeps): RuleNotes {
  const timers = deps.timers ?? { set: (run, ms) => setTimeout(run, ms), clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) };
  const element = el("div", "rule-notes");
  element.setAttribute("role", "status");
  element.hidden = true;

  function changed(): void {
    element.hidden = element.childElementCount === 0;
    deps.onChange?.();
    if (element.hidden) deps.onEmpty?.();
  }

  function note(n: RuleNotice): HTMLElement {
    const card = el("div", "rule-note");
    card.dataset["kind"] = n.kind;
    const head = el("p", "rule-note-head", [HEAD[n.kind]]);
    const text = el("p", "rule-note-text", [n.text]);
    const problem = el("p", "rule-note-problem");
    problem.hidden = true;
    const actions = el("div", "rule-note-actions");
    let timer: unknown;
    let stayMs = n.kind === "saved" ? SAVED_NOTE_MS : undefined;
    let pointed = false;
    let focused = false;
    let busy = false;

    const leave = (): void => {
      timers.clear(timer);
      if (card.parentElement === null) return;
      card.remove();
      changed();
    };
    const count = (): void => {
      timers.clear(timer);
      if (stayMs !== undefined && !pointed && !focused && !busy) timer = timers.set(leave, stayMs);
    };
    const finish = (message: string): void => {
      head.textContent = message;
      problem.hidden = true;
      actions.remove();
      stayMs = DONE_NOTE_MS;
      pointed = false;
      focused = false;
    };
    const press = async (answer: Answer): Promise<void> => {
      if (busy) return;
      busy = true;
      for (const b of buttons) b.disabled = true;
      count();
      const r = await deps.answer({ id: n.id, answer });
      busy = false;
      if (r.kind === "ok") finish(n.kind === "ask" && answer === "remove" ? "Not saved." : DONE[answer]);
      else if (r.reason !== "failed") finish(REFUSAL_TEXT[r.reason]);
      else {
        for (const b of buttons) b.disabled = false;
        problem.textContent = REFUSAL_TEXT.failed;
        problem.hidden = false;
      }
      count();
      deps.onChange?.();
    };
    const buttons = BUTTONS[n.kind].map((b) =>
      button(b.label, { ...(b.primary ? { kind: "primary" as const } : {}), onClick: () => background(press(b.answer), "rules/notes") }));
    actions.append(...buttons);
    const close = closeButton(() => {
      if (n.kind === "ask" && !busy && actions.parentElement !== null) background(deps.answer({ id: n.id, answer: "remove" }).then(() => undefined), "rules/notes");
      leave();
    }, "Close");
    card.append(head, text, problem, actions, close);
    card.addEventListener("mouseenter", () => { pointed = true; count(); });
    card.addEventListener("mouseleave", () => { pointed = false; count(); });
    card.addEventListener("focusin", () => { focused = true; count(); });
    card.addEventListener("focusout", () => { focused = false; count(); });
    count();
    return card;
  }

  return {
    element,
    get empty() { return element.childElementCount === 0; },
    add(notices) {
      if (notices.length === 0) return;
      element.append(...notices.map(note));
      changed();
    },
    async addCard(key, build) {
      const card = await build(() => {
        if (card === null || card.parentElement === null) return;
        card.remove();
        changed();
      });
      if (card === null) return false;
      if ([...element.children].some((c) => (c as HTMLElement).dataset["key"] === key)) return true;
      card.dataset["key"] = key;
      element.append(card);
      changed();
      return true;
    },
  };
}
