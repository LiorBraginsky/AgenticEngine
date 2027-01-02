import type { TaskAnswer, TaskCard, TaskMode, TaskRow } from "@agentic/contracts";
import { button, el, freeText } from "../ui/ds.js";
import { answerButtons, cardWords, lineText } from "./words.js";

export const SETTLE_MS = 500;

export interface TaskCardView {
  el: HTMLElement;
  foot: HTMLElement;
  title: HTMLElement;
  settle(): void;
  say(text: string): void;
  release(): void;
}

export interface TaskCardOptions {
  task: TaskRow;
  card: TaskCard;
  mode: TaskMode;
  note?: string;
  followsAnswer?: boolean;
  onOpen?(): void;
  now(): number;
  onAnswer(answer: TaskAnswer): void;
}

const TRUNCATED = "Only the beginning is shown.";

function exactText({ text, truncated }: { text: string; truncated: boolean }): Node[] {
  return [el("pre", "tk-code", [text]), ...(truncated ? [el("p", "tk-note", [TRUNCATED])] : [])];
}

export function renderTaskCard({ task, card, mode, note, followsAnswer, onOpen, now, onAnswer }: TaskCardOptions): TaskCardView {
  const words = cardWords(card.ask, card.answers, mode, task.model);
  let shownAt = now();
  let sent = false;
  let isEarly = false;
  const isDeaf = (): boolean => now() - shownAt < SETTLE_MS;

  const said = el("p", "tk-said", [note ?? ""]);
  said.setAttribute("role", "status");
  said.hidden = note === undefined;

  const buttons = answerButtons(card.ask, card.answers).map(({ answer, label }, i, all) => {
    const b = button(label, {
      ...(i === all.length - 1 && answer !== "deny" ? { kind: "primary" as const } : {}),
      onClick: () => {
        if (sent) return;
        if (isDeaf() || isEarly) {
          if (followsAnswer) shownAt = now();
          isEarly = false;
          return;
        }
        setSent(true);
        onAnswer(answer);
      },
    });
    b.dataset["answer"] = answer;
    return b;
  });

  const open = onOpen ? button("Open task", { kind: "plain", onClick: onOpen }) : null;
  if (open) {
    open.classList.add("tk-open");
    open.dataset["do"] = "open";
  }

  function setSent(value: boolean): void {
    sent = value;
    if (value && buttons.some((b) => b === document.activeElement)) title.focus();
    for (const b of buttons) b.disabled = value;
  }

  const fold = el("summary", undefined, ["Show the text"]);
  fold.dataset["noDrag"] = "";
  const title = el("h2", "tk-title", [words.title]);
  title.id = "tk-card-title";
  title.tabIndex = -1;
  const root = el("section", "tk-ask", [
    ...(open ? [el("div", "tk-state", ["Needs your answer", open]), freeText(el("p", "tk-name tk-task-name", [lineText(task.title)]))] : []),
    title,
    ...words.lines.map((line) => el("p", "tk-line", [line])),
    ...(words.code ? exactText(words.code) : []),
    words.folded ? el("details", "tk-folded", [fold, ...exactText(words.folded)]) : null,
    words.forTask && !open ? el("p", "tk-note tk-for", [`For: ${lineText(task.title)}`]) : null,
    ...words.notes.map((line) => el("p", "tk-note", [line])),
  ]);
  const [no, yes] = [buttons.filter((b) => b.dataset["answer"] === "deny"), buttons.filter((b) => b.dataset["answer"] !== "deny")];
  const foot = el("div", "tk-answer", [said, el("div", "tk-buttons tk-no-yes", [...no, el("div", "tk-yes", yes)])]);
  root.setAttribute("aria-labelledby", title.id);
  foot.addEventListener("pointerdown", () => { isEarly = isDeaf(); });
  foot.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") isEarly = isDeaf() || (e.repeat && isEarly); });

  return {
    el: root,
    foot,
    title,
    settle: () => { shownAt = now(); },
    say: (text) => {
      said.textContent = text;
      said.hidden = false;
    },
    release: () => {
      setSent(false);
      shownAt = now();
    },
  };
}
