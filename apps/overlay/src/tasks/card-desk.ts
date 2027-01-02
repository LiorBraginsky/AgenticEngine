import type { TaskAnswer, TaskMode, TaskRow } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { restsText, type TaskAis } from "./ais.js";
import type { TasksApi } from "./api.js";
import { renderTaskCard, type TaskCardView } from "./card.js";
import type { AskingTask } from "./list.js";
import { canWait } from "./words.js";

const CHANGED = "This request changed. Please check it again.";
const NOT_SENT = "Couldn’t send your answer. Try again.";

export const cardKey = (task: AskingTask): string => `${task.id} ${task.card.n} ${task.card.hash}`;

export interface CardDeskDeps {
  api: Pick<TasksApi, "answer">;
  ais: Pick<TaskAis, "refresh" | "whyNone">;
  now(): number;
  onAnswered(task: TaskRow | undefined): void;
  onLater(task: AskingTask): void;
  onOpen?(taskId: string): void;
  refresh(): Promise<void>;
}

export type DeskCard = TaskCardView & { readonly note: string | undefined };

export interface CardDesk {
  view(task: AskingTask, mode: TaskMode): DeskCard;
  clear(): void;
}

export function createCardDesk({ api, ais, now, onAnswered, onLater, onOpen, refresh }: CardDeskDeps): CardDesk {
  let current: { key: string; mode: TaskMode; view: DeskCard } | undefined;
  let answered = false;
  const shownHash = new Map<string, string>();
  const changed = new Set<string>();

  async function send(task: AskingTask, view: TaskCardView, answer: TaskAnswer): Promise<void> {
    answered = true;
    if (canWait(task.card.ask) && answer === "deny") {
      view.release();
      onLater(task);
      return;
    }
    const result = await api.answer(task.id, { n: task.card.n, hash: task.card.hash, answer });
    if (result.kind === "failed") {
      const { ask } = task.card;
      view.say((ask.kind === "start" && ask.starts === "task" && answer !== "deny" ? await restsText(ais, task, "Not started.") : undefined) ?? NOT_SENT);
      view.release();
      return;
    }
    onAnswered(result.kind === "ok" ? result.task : undefined);
    await refresh();
    if (current?.view !== view) return;
    if (result.kind === "changed") view.say(CHANGED);
    view.release();
  }

  return {
    view(task, mode) {
      const key = cardKey(task);
      if (current?.key === key && current.mode === mode) return current.view;
      const step = `${task.id} ${task.card.n}`;
      const before = shownHash.get(step);
      if (before !== undefined && before !== task.card.hash) changed.add(key);
      shownHash.set(step, task.card.hash);
      const note = changed.has(key) ? CHANGED : undefined;
      const card = renderTaskCard({ task, card: task.card, mode, followsAnswer: answered, ...(note === undefined ? {} : { note }), ...(onOpen ? { onOpen: () => onOpen(task.id) } : {}), now, onAnswer: (answer) => background(send(task, view, answer), "tasks/card-desk") });
      const view = { ...card, note };
      current = { key, mode, view };
      return view;
    },
    clear: () => { current = undefined; },
  };
}
