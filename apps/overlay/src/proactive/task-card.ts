import type { TaskRow } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, el } from "../ui/ds.js";
import { closeButton } from "../widgets/card-chrome.js";
import { helpText, lineText } from "../tasks/words.js";
import type { OutboxItem, ProactiveAction } from "./api.js";
import { cardParts, type CardHandlers } from "./card.js";

export interface TaskCardHandlers extends CardHandlers {
  task(taskId: string): Promise<TaskRow | undefined>;
}

export type TaskItem = OutboxItem & { action: Extract<ProactiveAction, { kind: "open_task" }> };
export const isTaskItem = (item: OutboxItem): item is TaskItem => item.action?.kind === "open_task";

export function renderTaskNews(host: HTMLElement, item: TaskItem, h: TaskCardHandlers): void {
  const { note, links, why, actions } = cardParts(item, h, { why: "Why this card?", never: "Never speak first for tasks" });
  const dot = el("span", "proactive-dot");
  dot.setAttribute("aria-hidden", "true");
  const state = el("span", "proactive-kind", ["Task"]);
  const title = el("p", "proactive-title", [item.text]);
  const line = el("p", "proactive-text");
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

  background(h.task(item.action.taskId).then((task) => {
    if (task === undefined || (task.status !== "done" && task.status !== "failed")) return;
    card.dataset["status"] = task.status;
    state.textContent = task.status === "done" ? "Ready" : "Didn’t finish";
    title.textContent = lineText(task.title);
    line.textContent = task.status === "failed" ? helpText(task) ?? "" : lineText(task.resultLine ?? "");
    line.hidden = line.textContent === "";
    h.onLayoutChange?.();
  }), "proactive/task-card");
}
