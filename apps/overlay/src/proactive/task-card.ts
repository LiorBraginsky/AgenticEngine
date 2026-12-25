import type { TaskViewReply } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, el, freeText } from "../ui/ds.js";
import { closeButton } from "../widgets/card-chrome.js";
import { fileWords, helpText, lineText } from "../tasks/words.js";
import type { OutboxItem, ProactiveAction } from "./api.js";
import { cardParts, type CardHandlers } from "./card.js";

export interface TaskCardHandlers extends CardHandlers {
  task(taskId: string): Promise<TaskViewReply | undefined>;
  openFile(taskId: string): Promise<boolean>;
}

export type TaskItem = OutboxItem & { action: Extract<ProactiveAction, { kind: "open_task" }> };
export const isTaskItem = (item: OutboxItem): item is TaskItem => item.action?.kind === "open_task";

export function renderTaskNews(host: HTMLElement, item: TaskItem, h: TaskCardHandlers): void {
  const { say, note, links, why, actions } = cardParts(item, h, { why: "Why this card?", never: "Never speak first for tasks" });
  const dot = el("span", "proactive-dot");
  dot.setAttribute("aria-hidden", "true");
  const state = el("span", "proactive-kind", ["Task"]);
  const title = freeText(el("p", "proactive-title", [item.text]));
  const line = freeText(el("p", "proactive-text"));
  line.hidden = true;
  links.hidden = true;
  const more = button("⋯", { kind: "plain", onClick: () => {
    links.hidden = !links.hidden;
    if (links.hidden) why.hidden = true;
    more.setAttribute("aria-expanded", String(!links.hidden));
    h.onLayoutChange?.();
  } });
  more.classList.add("proactive-more");
  more.dataset["proactive"] = "more";
  more.setAttribute("aria-label", "More");
  more.setAttribute("aria-expanded", "false");
  const close = closeButton(() => {
    background(h.event("dismissed"), "proactive/task-card");
    h.close();
  });
  const head = el("div", "proactive-head", [el("span", "proactive-state", [dot, state]), el("span", "proactive-tools", [more, close])]);
  const card = el("div", "color-picker-widget proactive-card", [head, title, line, actions, links, why, note]);
  card.setAttribute("role", "status");
  card.dataset["proactiveId"] = item.id;
  host.replaceChildren(card);

  background(h.task(item.action.taskId).then((reply) => {
    const task = reply?.task;
    if (task === undefined || (task.status !== "done" && task.status !== "failed")) return;
    card.dataset["status"] = task.status;
    state.textContent = task.status === "done" ? "Ready" : "Didn’t finish";
    title.textContent = lineText(task.title);
    line.textContent = item.text;
    line.hidden = false;
    const help = task.status === "failed" ? helpText(task) : undefined;
    if (help !== undefined) line.after(freeText(el("p", "proactive-text", [help])));
    actions.prepend(tellButton(task.title, h, say));
    if (task.status === "done" && reply?.file !== undefined) actions.prepend(fileButton(item.action.taskId, reply.file, h, say));
    h.onLayoutChange?.();
  }), "proactive/task-card");
}

function tellButton(title: string, h: TaskCardHandlers, say: (text: string) => void): HTMLButtonElement {
  const tell = button("Tell me", { onClick: () => {
    tell.disabled = true;
    background(h.action({ kind: "tell_task", title: lineText(title) }).then((ok) => {
      if (ok) {
        background(h.event("opened"), "proactive/task-card");
        h.close();
        return;
      }
      tell.disabled = false;
      say("Engine is busy. Try again in a moment.");
    }), "proactive/task-card");
  } });
  tell.dataset["proactive"] = "tell";
  return tell;
}

function fileButton(taskId: string, { name, opens }: NonNullable<TaskViewReply["file"]>, h: TaskCardHandlers, say: (text: string) => void): HTMLButtonElement {
  const open = button(fileWords(opens), { onClick: () => {
    open.disabled = true;
    background(h.openFile(taskId).then((ok) => {
      if (ok) {
        background(h.event("opened"), "proactive/task-card");
        h.close();
        return;
      }
      open.disabled = false;
      say("Couldn't open the file.");
    }), "proactive/task-card");
  } });
  open.dataset["proactive"] = "file";
  open.title = name;
  return open;
}
