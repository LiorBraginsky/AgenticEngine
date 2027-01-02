import { TASK_MESSAGE_MAX_CHARS, type TaskRow, type TasksReply, type TaskViewReply } from "@agentic/contracts";
import { background } from "../lifecycle/background.js";
import { button, dropdown, el, type Dropdown } from "../ui/index.js";
import { restsText, type TaskAis } from "./ais.js";
import type { TasksApi } from "./api.js";
import type { TaskCardView } from "./card.js";
import { cardKey, createCardDesk, type DeskCard } from "./card-desk.js";
import { asks, GROUPS, isActive, type FoldedGroups } from "./list.js";
import type { AiChoice } from "./other-ais.js";
import { createPanelList, keepEqual } from "./panel-list.js";
import { renderThread } from "./thread.js";
import { thinkingChip, type ThinkingChip } from "./thinking-chip.js";
import { lineText, stateText } from "./words.js";

export const PANEL_POLL_MS = 2_000;

export interface TasksPanelDeps {
  api: TasksApi;
  folded: FoldedGroups;
  ais: TaskAis;
  otherAis(): Promise<AiChoice[] | undefined>;
  openLink(url: string): void;
  openSettings: (() => void) | undefined;
  footButtons?(): HTMLElement[];
  copy(text: string): void;
  onAnswered(): void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export interface PanelEvents {
  moved(): void;
  gone(): void;
  focusLost(): void;
  say(text: string): void;
  escape(): void;
  painted?(task: TaskRow): void;
  chose(): void;
}

export interface TasksPanel {
  readonly element: HTMLElement;
  readonly footer: HTMLElement;
  chosen(): string | undefined;
  on(): boolean;
  check(): Promise<boolean>;
  open(taskId: string | undefined, on: PanelEvents): void;
  pause(): void;
  resume(): void;
  refresh(): Promise<void>;
  inThread(): boolean;
  back(): boolean;
  filter(text: string): void;
  move(step: 1 | -1): void;
  enter(text: string): Promise<boolean>;
  tell(text: string): void;
}

const NOT_REACHED = "Engine isn’t answering. Trying again…";
const NOT_SENT = "Couldn’t send that. Try again.";
const NOT_DONE = "That didn’t work. Try again.";
const GETS_ALL = "The new model gets everything this task has read so far.";
const NO_OTHER_AI = "No other AI with a key is set up. You can add one in Settings.";

const TOO_LONG = "That is too long for one message. Make it shorter.";
const MORE_BELOW = "Scroll to see all of it.";

export function createTasksPanel(deps: TasksPanelDeps): TasksPanel {
  const { api, folded } = deps;
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number): unknown => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((t: unknown): void => clearTimeout(t as ReturnType<typeof setTimeout>));
  const scroller = el("div", "tk-panel");
  const footer = el("div", "tk-panel-foot");

  let reply: TasksReply | undefined;
  let thread: TaskViewReply | undefined;
  let taskId: string | undefined;
  let query = "";
  let selected: string | undefined;
  let note: string | undefined;
  let choices: AiChoice[] | undefined;
  let busy = false;
  let shown = false;
  let on = false;
  let timer: unknown;
  let latest = 0;
  let painted = "";
  let cardShown: DeskCard | undefined;
  const sending = new Set<string>();
  let revealed: string | undefined;
  let aiMenu: { list: Dropdown; thinking: ThinkingChip; service: HTMLElement; box: HTMLElement; painted: string } | undefined;
  let added = "";
  let events: PanelEvents = { moved: () => {}, gone: () => {}, focusLost: () => {}, say: () => {}, escape: () => {}, chose: () => {} };
  const list = createPanelList({
    folded,
    now,
    markOf: deps.ais.mark,
    onOpen: (t) => openThread(t.id),
    onSelect(id) {
      selected = revealed = id;
      paint();
    },
    onFold: () => paint(),
  });
  let article = el("article", "tk-thread");
  const extra = el("div");
  const more = el("p", "tk-more tk-panel-more", [MORE_BELOW]);
  more.hidden = true;
  const element = el("section", "tk-pane", [scroller, more]);
  element.setAttribute("aria-label", "Tasks");
  const boxes = new WeakMap<TaskCardView, HTMLElement>();
  const cue = (): void => {
    const box = cardShown === undefined ? undefined : boxes.get(cardShown);
    more.hidden = box === undefined || box.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().bottom + 1;
  };
  for (const part of [element, footer]) {
    part.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      events.escape();
    });
    part.addEventListener("click", (e) => {
      const pressed = (e.target as Element | null)?.closest("button");
      if (pressed && (pressed.disabled || document.activeElement === document.body)) events.focusLost();
    });
  }
  scroller.addEventListener("scroll", cue);
  scroller.addEventListener("toggle", cue, true);

  const desk = createCardDesk({
    api,
    ais: deps.ais,
    now,
    onAnswered: () => {
      latest += 1;
      deps.onAnswered();
    },
    onLater: () => back(),
    refresh: () => refresh(),
  });

  const searching = (): boolean => query.trim() !== "";

  function found(): TaskRow[] {
    const wanted = query.trim().toLowerCase();
    return (reply?.tasks ?? []).filter((t) => lineText(t.title).toLowerCase().includes(wanted));
  }

  const rows = (): TaskRow[] => list.open(found(), searching());

  function paintList(): void {
    const tasks = found();
    const reachable = rows();
    if (!reachable.some((t) => t.id === selected)) {
      selected = reachable[0]?.id;
      if (revealed !== undefined) revealed = selected;
    }
    const empty = reply === undefined ? null
      : reply.tasks.length === 0 ? el("p", "tk-note", ["No tasks yet. Try saying “Compare three note apps.”"])
      : tasks.length === 0 ? el("p", "tk-note", ["No task with these words."]) : null;
    list.paint(tasks, searching(), selected);
    keepEqual(extra, [note === undefined ? null : el("p", "tk-said", [note]), empty]);
    if (list.element.parentNode !== scroller) scroller.replaceChildren(extra, list.element);
    more.hidden = true;
    if (selected !== revealed) list.element.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
    revealed = selected;
    events.chose();
    keepEqual(footer, [el("span", "tk-note", ["Tasks"]), bypassTag()]);
  }

  const bypassTag = (): HTMLElement | null => (mode() === "bypass" ? el("span", "tk-tag", ["Bypass"]) : null);

  function act(label: string, run: () => Promise<boolean>, primary = false, whyNot?: () => Promise<string | undefined>): HTMLElement {
    const b = button(label, {
      disabled: busy,
      ...(primary ? { kind: "primary" as const } : {}),
      onClick: () => background(perform(run, whyNot), "tasks/panel"),
    });
    return named(b);
  }

  function named(b: HTMLElement): HTMLElement {
    b.dataset["do"] = b.textContent ?? "";
    return b;
  }

  async function perform(run: () => Promise<boolean>, whyNot?: () => Promise<string | undefined>): Promise<void> {
    if (busy) return;
    const id = taskId;
    busy = true;
    note = undefined;
    paint();
    const worked = await run();
    const why = worked ? undefined : await whyNot?.();
    if (taskId !== id) return;
    busy = false;
    if (!worked) note = why ?? NOT_DONE;
    choices = undefined;
    await refresh();
    paint();
  }

  async function offerOthers(id: string): Promise<void> {
    const found = await deps.otherAis();
    if (taskId !== id) return;
    choices = found;
    note = found === undefined ? NOT_DONE : found.length === 0 ? NO_OTHER_AI : undefined;
    paint();
  }

  async function whyRests(view: TaskViewReply | undefined, said: string): Promise<string | undefined> {
    const first = view?.steps.find((s) => s.n === 1);
    const isUnderWay = view?.task.status !== "done" && (first === undefined || first.status === "done");
    return view === undefined || isUnderWay ? undefined : restsText(deps.ais, view.task, said);
  }

  function threadButtons(view: TaskViewReply): (HTMLElement | null)[] {
    const { task, result } = view;
    if (isActive(task)) return [act("Stop", () => api.stop(task.id))];
    if (task.status === "done") return [result === null ? null : named(button("Copy text", { onClick: () => deps.copy(thread?.result ?? "") }))];
    const other = named(button("Try another AI", { disabled: busy, onClick: () => background(offerOthers(task.id), "tasks/panel") }));
    return [other, act("Continue", () => api.resume(task.id), true, () => whyRests(view, "Not started."))];
  }

  const closed = (inside: HTMLElement): void => { if (inside.contains(document.activeElement)) events.focusLost(); };

  async function saved(id: string, saving: Promise<boolean>): Promise<string | undefined> {
    const worked = await saving;
    if (taskId === id) await refresh();
    return worked ? undefined : NOT_DONE;
  }

  function aiBox({ id, model, thinking }: TaskRow): HTMLElement | undefined {
    if (model === undefined) return undefined;
    if (aiMenu === undefined) {
      const list = dropdown<string>({ label: "Model", name: "task-model", value: "", groups: [], look: "chip", foot: GETS_ALL, save: (ref) => saved(id, api.resume(id, ref)), onClose: () => closed(list.el) });
      const chip = thinkingChip((level) => saved(id, api.think(id, level)), closed);
      const service = el("span", "tk-note");
      aiMenu = { list, thinking: chip, service, box: el("div", "tk-ai", [list.el, service, chip.el]), painted: "" };
    }
    const options = deps.ais.options(model, reply?.tasks ?? []);
    const next = JSON.stringify([model, options.map(({ lead, ...shown }) => [shown, lead.outerHTML])]);
    if (next !== aiMenu.painted) {
      aiMenu.list.update([{ options }], model.ref);
      aiMenu.service.textContent = model.local ? "On this Mac" : lineText(model.service ?? "");
      aiMenu.painted = next;
    }
    aiMenu.thinking.show(thinking);
    return aiMenu.box;
  }

  function repaint(): void {
    painted = "";
    paint();
  }

  function learnAis(): void {
    background(deps.ais.learn([...(reply?.tasks ?? []), ...(thread === undefined ? [] : [thread.task])]).then((learnt) => { if (learnt) repaint(); }), "tasks/panel");
  }

  const refreshAis = (): void => { if (taskId !== undefined) background(deps.ais.refresh().then(repaint), "tasks/panel"); };

  function choiceBox(id: string, list: readonly AiChoice[]): HTMLElement {
    const settings = deps.openSettings === undefined ? [] : [button("Open Settings", { kind: "plain", onClick: deps.openSettings })];
    return el("div", "tk-choices", list.length === 0 ? settings : list.map((ai) => act(ai.label, () => api.resume(id, ai.ref))));
  }

  function paintThread(reply: TaskViewReply): void {
    const { task } = reply;
    const opening = article.parentNode !== scroller;
    const follows = opening ? isActive(task) : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
    const card = asks(task) ? desk.view(task, mode()) : undefined;
    const box = card === undefined ? undefined : boxes.get(card) ?? el("div", "tk-box", [card.el, card.foot]);
    if (asks(task) && card !== undefined && box !== undefined) {
      box.dataset["card"] = `${cardKey(task)} ${mode()}`;
      boxes.set(card, box);
    }
    keepEqual(article, renderThread({ reply, ai: aiBox(task), box, folded, openLink: deps.openLink }));
    keepEqual(extra, [note === undefined ? null : el("p", "tk-said", [note]), choices === undefined ? null : choiceBox(task.id, choices)]);
    if (opening) scroller.replaceChildren(article, extra);
    keepEqual(footer, [el("span", "tk-note", [stateText(task, now())]), bypassTag(), el("div", "tk-buttons", [...(deps.footButtons?.().map(named) ?? []), ...threadButtons(reply)])]);
    const newCard = card !== undefined && card !== cardShown;
    if (newCard) card.settle();
    cardShown = card;
    const nowAdded = extra.textContent ?? "";
    if (box !== undefined && newCard) box.scrollIntoView?.({ block: box.offsetHeight > scroller.clientHeight ? "start" : "nearest" });
    else if (nowAdded !== added && nowAdded !== "" && note !== NOT_REACHED) extra.scrollIntoView?.({ block: "nearest" });
    else if (follows && box === undefined) scroller.scrollTop = scroller.scrollHeight;
    added = nowAdded;
    cue();
    if (newCard) events.say([card.note, card.title.textContent].filter((s) => s !== undefined).join(" "));
    events.painted?.(task);
  }

  const mode = (): TasksReply["mode"] => reply?.mode ?? "auto";

  const workingAis = (): string[] => (reply?.tasks ?? []).flatMap((t) => (t.status === "working" && t.model !== undefined ? [t.model.ref] : []));

  function paint(): void {
    if (!shown) return;
    const minute = Math.floor(now() / 60_000);
    const next = JSON.stringify([taskId, taskId === undefined ? [reply, query, selected, GROUPS.filter((id) => folded.has(id))] : [thread, mode(), choices, busy, workingAis()], note, minute]);
    if (next === painted) return;
    painted = next;
    const focused = document.activeElement;
    const held = focused !== null && (element.contains(focused) || footer.contains(focused)) ? focused as HTMLElement : undefined;
    paintInside();
    if (held === undefined || document.activeElement === held) return;
    if (held.isConnected) held.focus({ preventScroll: true });
    else {
      const action = held.dataset["do"];
      const same = [element, footer].flatMap((part) => [...part.querySelectorAll<HTMLElement>("[data-do]")])
        .find((e) => action !== undefined && e.dataset["do"] === action);
      same?.focus({ preventScroll: true });
    }
    if (!element.contains(document.activeElement) && !footer.contains(document.activeElement)) events.focusLost();
  }

  function paintInside(): void {
    if (taskId === undefined) paintList();
    else if (thread !== undefined) paintThread(thread);
    else {
      keepEqual(extra, [note === undefined ? null : el("p", "tk-said", [note])]);
      scroller.replaceChildren(extra);
      more.hidden = true;
      footer.replaceChildren(el("span", "tk-note", ["Tasks"]));
    }
  }

  function openThread(id: string | undefined): void {
    taskId = id;
    thread = undefined;
    choices = undefined;
    note = undefined;
    query = "";
    painted = "";
    busy = false;
    revealed = undefined;
    cardShown = undefined;
    added = "";
    article = el("article", "tk-thread");
    aiMenu?.list.close();
    aiMenu?.thinking.close();
    aiMenu = undefined;
    latest += 1;
    desk.clear();
    paint();
    events.moved();
    background(refresh(), "tasks/panel");
    refreshAis();
  }

  function back(): boolean {
    if (taskId === undefined) return false;
    selected = taskId;
    openThread(undefined);
    return true;
  }

  async function refresh(): Promise<void> {
    const mine = ++latest;
    const id = taskId;
    const [list, one] = await Promise.all([api.load(), id === undefined ? undefined : api.view(id)]);
    if (mine !== latest) return;
    on = list.kind === "ok" || (on && list.kind === "unreachable");
    if (list.kind === "off") return events.gone();
    if (list.kind === "ok") reply = list.reply;
    if (one?.kind === "ok") thread = one.reply;
    if (one?.kind === "gone") return openThread(undefined);
    if (thread?.task.status !== "failed" && thread?.task.status !== "stopped") choices = undefined;
    const lost = list.kind === "unreachable" || one?.kind === "unreachable";
    if (lost) note = NOT_REACHED;
    else if (note === NOT_REACHED) note = undefined;
    paint();
    learnAis();
  }

  function schedule(): void {
    clearTimer(timer);
    timer = setTimer(() => background(refresh().finally(() => { if (shown) schedule(); }), "tasks/panel"), PANEL_POLL_MS);
  }

  return {
    element,
    footer,
    chosen: () => taskId ?? selected,
    on: () => on,
    async check() {
      const loaded = await api.load();
      if (loaded.kind !== "unreachable") on = loaded.kind === "ok";
      return on;
    },
    open(id, on) {
      events = on;
      shown = true;
      window.addEventListener("focus", refreshAis);
      selected = undefined;
      openThread(id);
      schedule();
    },
    pause() {
      shown = false;
      window.removeEventListener("focus", refreshAis);
      latest += 1;
      clearTimer(timer);
    },
    resume() {
      cardShown?.settle();
      if (shown) return;
      shown = true;
      window.addEventListener("focus", refreshAis);
      refreshAis();
      painted = "";
      background(refresh(), "tasks/panel");
      schedule();
    },
    refresh,
    inThread: () => taskId !== undefined,
    back,
    filter(text) {
      query = text;
      revealed = undefined;
      if (taskId === undefined) paint();
    },
    move(step) {
      const ids = rows().map((t) => t.id);
      selected = ids[Math.max(0, Math.min(ids.length - 1, ids.indexOf(selected ?? "") + step))];
      paint();
    },
    tell(text) {
      note = text;
      paint();
    },
    async enter(text) {
      if (taskId === undefined) {
        if (selected !== undefined) openThread(selected);
        return false;
      }
      const said = text.trim();
      if (said === "" || sending.has(taskId)) return false;
      if (said.length > TASK_MESSAGE_MAX_CHARS) {
        note = TOO_LONG;
        paint();
        return false;
      }
      const id = taskId;
      sending.add(id);
      const sent = await api.message(id, said);
      sending.delete(id);
      const why = sent || thread?.task.id !== id ? undefined : await whyRests(thread, "Not sent.");
      if (taskId === id) {
        note = sent ? undefined : why ?? NOT_SENT;
        paint();
        await refresh();
      }
      return sent;
    },
  };
}
