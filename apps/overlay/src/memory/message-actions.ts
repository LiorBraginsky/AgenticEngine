/**
 * message-actions — the quiet "Forget" and "Forget this whole day" controls on a History row, and
 * their confirmation in place (a question, a note on facts, Cancel, the action). No dialogs, no
 * fetch here: the controller owns the state and the calls. textContent and createElement only.
 *
 * The two controls are one tab stop (the arrow keys move between them). The question opens on a
 * line of its own below them, so the second click of a double click lands on nothing; its focus
 * starts on Cancel, and the action ignores a multi-click and any press in the first
 * CONFIRM_ARM_MS after the question showed (a repeated Enter, key auto-repeat).
 */
import type { FeedMessage } from "../conversation/feed.js";
import { formatWhen } from "../conversation/feed-view.js";

export type ForgetKind = "message" | "day";

/** How long the confirm action ignores presses after the question showed. */
export const CONFIRM_ARM_MS = 400;

/** The confirmation open on a row; `busy` once the user confirmed and the call is out. */
export interface Confirming {
  kind: ForgetKind;
  busy: boolean;
  /** When the question showed (the controller's clock). */
  askedAt: number;
}

export interface MessageActionsOpts {
  message: FeedMessage;
  confirming?: Confirming;
  now: number;
  /** The clock at the moment of a press (the guard against a repeated press). */
  clock: () => number;
  /** The feed's locale option (BCP 47); the user's own when left out. */
  locale?: string | readonly string[];
  onAsk(kind: ForgetKind): void;
  onCancel(): void;
  onConfirm(kind: ForgetKind): void;
}

/** The local calendar day of `at`: local midnight to the next local midnight (23 or 25 h on a DST change). */
export function localDayBounds(at: number): { from: number; to: number } {
  const d = new Date(at);
  return {
    from: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
    to: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(),
  };
}

/** "today", "yesterday", else "on 12 Dec" (with the year when not this year), in the feed's locale. */
export function whenSaid(at: number, now: number, locale?: string | readonly string[]): string {
  const day = localDayBounds(at).from;
  const today = localDayBounds(now).from;
  if (day === today) return "today";
  if (day === localDayBounds(today - 1).from) return "yesterday";
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  const loc = locale === undefined ? undefined : [...(typeof locale === "string" ? [locale] : locale)];
  return `on ${new Date(at).toLocaleDateString(loc, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })}`;
}

function button(cls: string, text: string, onClick: (e: MouseEvent) => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `msg-act ${cls}`;
  b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

function line(cls: string, text: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = cls;
  s.textContent = text;
  return s;
}

export function buildMessageActions(o: MessageActionsOpts): HTMLElement {
  const box = document.createElement("div");
  box.className = "msg-actions";
  const c = o.confirming;
  if (c === undefined) {
    const one = button("msg-forget", "Forget", () => o.onAsk("message"));
    const day = button("msg-forget-day", "Forget this whole day", () => o.onAsk("day"));
    one.setAttribute("aria-label", `Forget message from ${formatWhen(o.message.at, o.now, o.locale)}`);
    day.setAttribute("aria-label", `Forget everything said ${whenSaid(o.message.at, o.now, o.locale)}`);
    // One tab stop per row: Tab reaches Forget, the arrow keys move between the two.
    day.tabIndex = -1;
    box.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      (e.target === one ? day : one).focus();
    });
    box.append(one, day);
    return box;
  }
  box.classList.add("confirming");
  box.setAttribute("role", "group");
  const question = line(
    "msg-question",
    c.kind === "message" ? "Forget this message?" : `Forget everything said ${whenSaid(o.message.at, o.now, o.locale)}?`,
  );
  const note = line(
    "msg-note",
    `Facts Engine already learned from ${c.kind === "message" ? "it" : "that day"} stay. Remove them under Facts.`,
  );
  box.setAttribute("aria-label", question.textContent ?? "");
  const cancel = button("msg-cancel", "Cancel", () => o.onCancel());
  const confirm = button("msg-confirm", c.busy ? "Forgetting…" : c.kind === "message" ? "Forget" : "Forget day", (e) => {
    // A double click's second press, or Enter repeated right after asking, is not a decision.
    if (e.detail > 1 || o.clock() - c.askedAt < CONFIRM_ARM_MS) return;
    o.onConfirm(c.kind);
  });
  confirm.disabled = c.busy;
  cancel.disabled = c.busy;
  // Esc closes the question, not the window (the controller listens on the document).
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || c.busy) return;
    e.stopPropagation();
    e.preventDefault();
    o.onCancel();
  });
  const buttons = document.createElement("div");
  buttons.className = "msg-buttons";
  buttons.append(cancel, confirm);
  box.append(question, note, buttons);
  return box;
}
