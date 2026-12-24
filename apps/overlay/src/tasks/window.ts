import type { TaskAnswer, TaskMode, TaskRow, TasksReply } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, el, icon } from "../ui/ds.js";
import type { TasksApi } from "./api.js";
import { renderTaskCard, SETTLE_MS, type TaskCardView } from "./card.js";
import { asks, renderTaskList, type AskingTask, type FoldedGroups } from "./list.js";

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

type Screen = { kind: "list" } | { kind: "stop" } | { kind: "card"; taskId: string; key: string; mode: TaskMode; view: TaskCardView };

const CHANGED = "This request changed. Please check it again.";
const NOT_SENT = "Couldn’t send your answer. Try again.";
const NOT_REACHED = "Engine isn’t answering. Trying again…";

const SCROLL_FOR_MORE = "Scroll to see all of it.";

const keyOf = (task: AskingTask): string => `${task.id} ${task.card.n} ${task.card.hash}`;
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
  let notStopped: readonly string[] = [];
  const offered = new Set<string>();
  const shownHash = new Map<string, string>();
  const changed = new Set<string>();
  const announced = el("p", "tk-announced");
  announced.setAttribute("role", "status");
  const stage = el("div");
  root.replaceChildren(announced, stage);

  const waiting = (): AskingTask[] => (reply?.tasks ?? []).filter(asks);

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
    scroller.dataset["do"] = "scroll";
    const more = el("p", "tk-more", [SCROLL_FOR_MORE]);
    const cue = (): void => {
      more.hidden = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
      if (scroller.scrollHeight > scroller.clientHeight) scroller.tabIndex = 0;
      else scroller.removeAttribute("tabindex");
    };
    scroller.addEventListener("scroll", cue);
    scroller.addEventListener("toggle", cue, true);
    stage.replaceChildren(el("div", "tk-card", [top, scroller, screen.kind === "card" ? more : null, foot ?? null]));
    scroller.scrollTop = screen.kind === "card" ? 0 : scrolled;
    cue();
    if (at !== undefined) [...root.querySelectorAll<HTMLElement>("[data-task], [data-group], [data-do]")].find((e) => Object.values(e.dataset).includes(at))?.focus();
  }

  function paintList(): void {
    const tasks = reply?.tasks ?? [];
    const list = renderTaskList({ tasks, now: now(), folded, onOpen: openCard });
    const left = tasks.filter((t) => isActive(t) && notStopped.includes(t.id)).length;
    const note = !reached ? NOT_REACHED : left > 0 ? `Couldn’t stop ${tasksCount(left)}. Try again.` : undefined;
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
    notStopped = [];
    const askedAt = now();
    const keep = button("Keep going", { onClick: toList });
    keep.dataset["do"] = "keep";
    const stop = button("Stop all", { kind: "primary", onClick: () => {
      if (now() - askedAt < SETTLE_MS) return;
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
    notStopped = active.filter((_, i) => stopped[i] !== true).map((t) => t.id);
    if (screen.kind === "stop") screen = { kind: "list" };
    await refresh();
    if (screen.kind === "list") paintList();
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
    notStopped = [];
    announced.textContent = "";
    screen = { kind: "list" };
    painted = "";
    background(shell.hide().then(() => { if (!open && screen.kind === "list") paintList(); }), "tasks/window");
  }

  function openCard(task: AskingTask): void {
    showCard(task).title.focus();
  }

  function showCard(task: AskingTask): TaskCardView {
    const key = keyOf(task);
    const step = `${task.id} ${task.card.n}`;
    const before = shownHash.get(step);
    if (before !== undefined && before !== task.card.hash) changed.add(key);
    const note = changed.has(key) ? CHANGED : undefined;
    const hadFocus = stage.contains(document.activeElement);
    shownHash.set(step, task.card.hash);
    const mode = reply?.mode ?? "auto";
    offered.add(key);
    const view = renderTaskCard({
      task,
      card: task.card,
      mode,
      ...(note === undefined ? {} : { note }),
      now,
      onAnswer: (answer) => background(send(task, view, answer), "tasks/window"),
    });
    screen = { kind: "card", taskId: task.id, key, mode, view };
    painted = "";
    paint(view.el, view.foot);
    if (hadFocus) view.title.focus();
    const announce = (): void => { announced.textContent = [note, view.title.textContent].filter((s) => s !== undefined).join(" "); };
    if (open) {
      announce();
      return view;
    }
    open = openedItself = true;
    background(shell.show().then(() => {
      view.settle();
      announce();
    }, () => {
      if (screen.kind !== "card" || screen.view !== view) return;
      open = openedItself = false;
      screen = { kind: "list" };
      offered.delete(key);
    }), "tasks/window");
    return view;
  }

  async function send(task: AskingTask, view: TaskCardView, answer: TaskAnswer): Promise<void> {
    const result = await api.answer(task.id, { n: task.card.n, hash: task.card.hash, answer });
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
      const { taskId, key, mode } = screen;
      const same = waiting().find((t) => t.id === taskId);
      if (same !== undefined && keyOf(same) === key && reply?.mode === mode) return;
      if (same !== undefined) return void showCard(same);
      screen = { kind: "list" };
    }
    const next = waiting().find((t) => !offered.has(keyOf(t)));
    if (next !== undefined) return void showCard(next);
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
