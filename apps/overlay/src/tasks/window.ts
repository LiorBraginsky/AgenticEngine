import type { TaskAnswer, TaskCard, TaskRow, TasksReply } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, el, icon } from "../ui/ds.js";
import type { TasksApi } from "./api.js";
import { renderTaskCard, type TaskCardView } from "./card.js";
import { renderTaskList, type FoldedGroups } from "./list.js";

export const OPEN_POLL_MS = 2_000;
export const HIDDEN_POLL_MS = 5_000;
export const OFF_POLL_MS = 60_000;

export interface TasksShell {
  show(): Promise<void>;
  hide(): Promise<void>;
}

export interface TasksWindowDeps {
  root: HTMLElement;
  api: TasksApi;
  shell: TasksShell;
  folded: FoldedGroups;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export interface TasksWindow {
  start(): void;
  stop(): void;
  refresh(): Promise<void>;
  key(name: string): boolean;
}

type Asking = TaskRow & { card: TaskCard };
type Screen = { kind: "list" } | { kind: "stop" } | { kind: "card"; taskId: string; key: string; view: TaskCardView };

const CHANGED = "This request changed. Please check it again.";
const NOT_SENT = "Couldn’t send your answer. Try again.";
const NOT_REACHED = "Engine isn’t answering. Trying again…";

const keyOf = (task: Asking): string => `${task.id} ${task.card.n} ${task.card.hash}`;
const asks = (task: TaskRow): task is Asking => task.card !== null;
const isActive = (task: TaskRow): boolean => task.status === "working" || task.status === "waiting";
const tasksCount = (n: number): string => `${n} ${n === 1 ? "task" : "tasks"}`;

export function createTasksWindow({ root, api, shell, folded, ...deps }: TasksWindowDeps): TasksWindow {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t: unknown): void => clearTimeout(t as ReturnType<typeof setTimeout>));

  let reply: TasksReply | undefined;
  let reached = true;
  let off = false;
  let screen: Screen = { kind: "list" };
  let open = false;
  let openedItself = false;
  let running = false;
  let timer: unknown;
  let latest = 0;
  let painted = "";
  let listNote: string | undefined;
  const offered = new Set<string>();

  const waiting = (): Asking[] => (reply?.tasks ?? []).filter(asks);

  function paint(body: HTMLElement, foot?: HTMLElement): void {
    const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.dataset : undefined;
    const at = focused?.["task"] ?? focused?.["group"] ?? focused?.["do"];
    const scrolled = root.querySelector(".tk-body")?.scrollTop ?? 0;
    const hideButton = el("button", "tk-close", [icon("x", 12)]);
    hideButton.type = "button";
    hideButton.setAttribute("aria-label", "Hide Tasks");
    hideButton.dataset["do"] = "hide";
    hideButton.addEventListener("click", hide);
    const back = screen.kind === "card" ? el("button", "tk-back", [icon("back", 12), "Tasks"]) : undefined;
    if (back) {
      back.type = "button";
      back.dataset["do"] = "back";
      back.addEventListener("click", toList);
    }
    const top = el("header", "tk-top", [
      back ?? el("h1", "tk-heading", ["Tasks"]),
      reply?.mode === "bypass" ? el("span", "tk-tag", ["Bypass"]) : null,
      hideButton,
    ]);
    const scroller = el("div", "tk-body", [body]);
    root.replaceChildren(el("div", "tk-card", [top, scroller, foot ?? null]));
    scroller.scrollTop = screen.kind === "card" ? 0 : scrolled;
    if (at !== undefined) [...root.querySelectorAll<HTMLElement>("[data-task], [data-group], [data-do]")].find((e) => Object.values(e.dataset).includes(at))?.focus();
  }

  function paintList(): void {
    const tasks = reply?.tasks ?? [];
    const list = renderTaskList({ tasks, now: now(), folded, onCard: (t) => { if (asks(t)) showCard(t); } });
    const note = reached ? listNote : NOT_REACHED;
    const body = el("div", undefined, [note === undefined ? null : el("p", "tk-said", [note]), list]);
    const next = `${reply?.mode ?? ""} ${body.innerHTML}`;
    if (next === painted) return;
    painted = next;
    const stopAll = button("Stop all…", { onClick: askToStop });
    stopAll.dataset["do"] = "stop-all";
    paint(body, tasks.some(isActive) ? el("footer", "tk-foot", [stopAll]) : undefined);
  }

  function askToStop(): void {
    const active = (reply?.tasks ?? []).filter(isActive);
    if (active.length === 0) return;
    screen = { kind: "stop" };
    painted = "";
    const keep = button("Keep going", { onClick: toList });
    keep.dataset["do"] = "keep";
    const stop = button("Stop all", { kind: "primary", onClick: () => {
      keep.disabled = stop.disabled = true;
      background(stopTasks(active), "tasks/window");
    } });
    paint(el("section", "tk-ask", [
      el("h2", "tk-title", [`Stop ${tasksCount(active.length)}?`]),
      el("p", "tk-note", ["You can continue them later from the same place."]),
    ]), el("div", "tk-answer", [el("div", "tk-buttons", [keep, stop])]));
    keep.focus();
  }

  async function stopTasks(active: readonly TaskRow[]): Promise<void> {
    const stopped = await Promise.all(active.map((t) => api.stop(t.id)));
    const left = stopped.filter((ok) => !ok).length;
    listNote = left === 0 ? undefined : `Couldn’t stop ${tasksCount(left)}. Try again.`;
    screen = { kind: "list" };
    await refresh();
    paintList();
  }

  function toList(): void {
    screen = { kind: "list" };
    openedItself = false;
    painted = "";
    paintList();
  }

  function hide(): void {
    open = false;
    openedItself = false;
    screen = { kind: "list" };
    painted = "";
    background(shell.hide().then(() => { if (!open && screen.kind === "list") paintList(); }), "tasks/window");
  }

  function showCard(task: Asking, note?: string): void {
    const key = keyOf(task);
    offered.add(key);
    listNote = undefined;
    const view = renderTaskCard({
      task,
      card: task.card,
      mode: reply?.mode ?? "auto",
      ...(note === undefined ? {} : { note }),
      now,
      onAnswer: (answer) => background(send(task, view, answer), "tasks/window"),
    });
    screen = { kind: "card", taskId: task.id, key, view };
    painted = "";
    paint(view.el, view.foot);
    if (open) return;
    open = openedItself = true;
    background(shell.show().then(view.settle, () => {
      if (screen.kind !== "card" || screen.view !== view) return;
      open = openedItself = false;
      screen = { kind: "list" };
      offered.delete(key);
    }), "tasks/window");
  }

  async function send(task: Asking, view: TaskCardView, answer: TaskAnswer): Promise<void> {
    const result = await api.answer(task.id, { n: task.card.n, hash: task.card.hash, answer });
    latest += 1;
    if (result.kind === "ok" && reply !== undefined) {
      reply = { ...reply, tasks: reply.tasks.map((t) => (t.id === task.id ? result.task : t)) };
      settleScreen();
    }
    if (result.kind === "failed") {
      view.say(NOT_SENT);
      view.release();
      return;
    }
    await refresh();
    if (screen.kind === "card" && screen.view === view) {
      if (result.kind === "changed") view.say(CHANGED);
      view.release();
    }
  }

  function settleScreen(): void {
    if (screen.kind === "stop") return;
    if (screen.kind === "card") {
      const { taskId, key } = screen;
      const same = waiting().find((t) => t.id === taskId);
      if (same !== undefined && keyOf(same) === key) return;
      const sameStep = same !== undefined && key.startsWith(`${same.id} ${same.card.n} `);
      if (same !== undefined) return showCard(same, sameStep ? CHANGED : undefined);
      screen = { kind: "list" };
    }
    const next = waiting().find((t) => !offered.has(keyOf(t)));
    if (next !== undefined) return showCard(next);
    if (openedItself) return hide();
    paintList();
  }

  async function refresh(): Promise<void> {
    const mine = ++latest;
    const loaded = await api.load();
    if (mine !== latest) return;
    off = loaded.kind === "off";
    reached = loaded.kind !== "unreachable";
    if (loaded.kind === "ok") reply = loaded.reply;
    if (loaded.kind === "off") reply = undefined;
    if (loaded.kind !== "unreachable") {
      const live = new Set(waiting().map(keyOf));
      for (const key of offered) if (!live.has(key)) offered.delete(key);
      settleScreen();
    } else if (screen.kind === "list") paintList();
  }

  async function tick(): Promise<void> {
    await refresh();
    if (running) timer = setTimer(() => background(tick(), "tasks/window"), off ? OFF_POLL_MS : open ? OPEN_POLL_MS : HIDDEN_POLL_MS);
  }

  return {
    start() {
      if (running) return;
      running = true;
      background(tick(), "tasks/window");
    },
    stop() {
      running = false;
      clearTimer(timer);
    },
    refresh,
    key(name) {
      if (name !== "Escape") return false;
      if (screen.kind === "list") hide();
      else toList();
      return true;
    },
  };
}
