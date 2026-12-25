import { visibleCommands, type Command, type CommandId } from "./commands.js";
import { createConversationFeed, type ConversationFeed } from "../conversation/feed.js";
import { attachFeedView } from "../conversation/feed-view.js";
import type { ActionLineDeps } from "../conversation/action-line.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { freeText, icon, type IconName } from "../ui/ds.js";
import type { MemoryTarget, PaletteMemory } from "./memory-view.js";
import type { TasksPanel } from "../tasks/panel.js";
import { rowId } from "../tasks/panel-list.js";
import { tasksActions } from "../tasks/palette-actions.js";
import { background } from "../lifecycle/background.js";
import { shortcutEl } from "./shortcut-keys.js";

export type PaletteView = "root" | "chat" | "rituals" | "memory" | "tasks";
export type PaletteCommand = Exclude<CommandId, "ask">;

export interface PaletteDeps {
  onAsk(text: string): void;
  onCommand(id: PaletteCommand): void;
  onCopy(text: string): void;
  talkingToClaudeCode?(): boolean;
  busy(): boolean;
  rituals?: { readonly element: HTMLElement; refresh(): Promise<void> | void };
  feed?: ConversationFeed;
  markers?: FeedMarkers;
  memoryActions?: ActionLineDeps;
  tasks?: { readonly panel: TasksPanel; showSmallWindow(): void; openWindow?(taskId: string): void; read?(markers: readonly string[]): void };
  memory?: (exit: () => void) => PaletteMemory;
}

export interface KeyLike {
  readonly key: string;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly shiftKey?: boolean;
}

interface Action {
  readonly id: ActionId;
  readonly title: string;
  readonly shortcut?: string;
  run(): void;
}

type ActionId = "send" | "copy" | "back" | "run" | "ask" | "settings" | "window" | "own-window";

const ICONS: Record<CommandId | ActionId, IconName> = {
  ask: "chat",
  claude: "mic",
  settings: "gear",
  memory: "book",
  tasks: "sliders",
  window: "laptop",
  "own-window": "laptop",
  rituals: "check",
  hide: "down",
  model: "brain",
  send: "send",
  copy: "copy",
  back: "back",
  run: "send",
};

function lead(id: CommandId | ActionId): HTMLElement {
  const box = el("span", "pl-icon");
  box.appendChild(icon(ICONS[id]));
  return box;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export interface Palette {
  readonly root: HTMLElement;
  readonly input: HTMLInputElement;
  readonly micSlot: HTMLElement;
  readonly statusSlot: HTMLElement;
  view(): PaletteView;
  handleKey(e: KeyLike): boolean;
  focus(): void;
  setStatus(label: string): void;
  requestStarted(prompt: string | undefined, keepDraft?: boolean): void;
  turnStartedElsewhere(): void;
  answer(text: string): void;
  failed(message: string): void;
  handedOff(): void;
  record(prompt: string | undefined, answer: string, open?: boolean): boolean;
  popToRoot(): void;
  openRituals(): void;
  openMemory(target?: MemoryTarget): void;
  openTasks(taskId?: string): void;
  hidden(): void;
  asking(): boolean;
  hasConversation(): boolean;
  refresh(): void;
  tasksChanged(told?: boolean): void;
}

export const ASK_NOTE = "Type a question and press ↵.";

export function createPalette(host: HTMLElement, deps: PaletteDeps): Palette {
  const feed = deps.feed ?? createConversationFeed({ loadPage: () => Promise.resolve({ kind: "ok", data: { messages: [], next_before: null } }) });
  let view: PaletteView = "root";
  let selected = 0;
  let actionsOpen = false;
  let actionSel = 0;
  let thinking = false;
  let errorText: string | undefined;
  let noteText: string | undefined;

  const root = el("div", "palette ds");
  root.dataset.window = "palette";
  const search = el("div", "pl-search");
  const backChip = el("button", "pl-back");
  const backLabel = document.createTextNode("Chat");
  backChip.append(icon("back", 13), backLabel);
  backChip.title = "Back to commands (Esc)";
  backChip.tabIndex = -1;
  const input = freeText(el("input", "pl-input"));
  input.id = "query-input";
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Ask Engine or search commands");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  const micSlot = el("div", "pl-mic");
  micSlot.id = "voice-slot";
  search.append(backChip, input, micSlot);

  const body = el("div", "pl-body");
  const list = el("div", "pl-list");
  list.id = "pl-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Commands");
  const chat = el("div", "pl-chat");
  const announcer = el("div", "pl-sr");
  announcer.setAttribute("aria-live", "polite");
  announcer.setAttribute("role", "status");
  let announceFlip = false;
  const announce = (text: string): void => {
    announceFlip = !announceFlip;
    announcer.textContent = announceFlip ? text : `${text}\u200b`;
  };
  body.append(list, chat, announcer);
  const memory = deps.memory?.(() => { setView("root"); background(feedView.refresh({ reread: true }), "palette/palette"); });
  let memoryOnScreen = false;
  function leaveMemory(): void {
    if (!memoryOnScreen) return;
    memoryOnScreen = false;
    memory?.close();
    input.focus();
  }
  const feedView = attachFeedView({
    scroller: chat,
    feed,
    tail: chatTail,
    ...(deps.markers ? { markers: deps.markers } : {}),
    ...(deps.memoryActions || memory ? { memoryActions: { ...deps.memoryActions, ...(memory ? { openFact: (id: string) => openMemory({ section: "facts", factId: id }) } : {}) } } : {}),
  });
  let storedBefore: (() => ReadonlySet<string>) | undefined;
  const noteStored = (): void => {
    const known = feed.loaded() ? feed.storedIds() : undefined;
    const startedAt = Date.now();
    storedBefore = () => known ?? feed.storedIds(startedAt);
  };
  const syncFeed = (): void => { background(feedView.refresh(), "palette/palette"); };
  if (deps.rituals) body.appendChild(deps.rituals.element);
  const tasks = deps.tasks?.panel;
  if (tasks) body.appendChild(tasks.element);
  if (memory) { body.appendChild(memory.element); search.insertBefore(memory.header, input); }

  const footer = el("div", "pl-footer");
  const statusSlot = el("div", "pl-status");
  const statusLabel = el("span", "pl-status-label", "Engine");
  statusSlot.appendChild(statusLabel);
  const footRight = el("div", "pl-foot-right");
  const primary = el("button", "pl-foot-btn pl-primary");
  const actionsBtn = el("button", "pl-foot-btn pl-actions-btn");
  actionsBtn.append(document.createTextNode("Actions"), shortcutEl("⌘K", "pl-foot-keys"));
  footRight.append(primary, actionsBtn);
  footer.append(statusSlot, footRight);
  if (tasks) footer.insertBefore(tasks.footer, footRight);

  const actions = el("div", "pl-actions");
  actions.id = "pl-actions";
  actions.setAttribute("role", "listbox");
  actions.setAttribute("aria-label", "Actions");

  root.append(search, body, footer, actions);
  host.appendChild(root);

  const commands = (): Command[] =>
    visibleCommands({
      query: input.value,
      talkingToClaudeCode: deps.talkingToClaudeCode?.() ?? false,
      tasks: tasks?.on() ?? false,
    });

  function runCommand(c: Command): void {
    if (c.id === "ask") askOrOpenChat();
    else if (c.id === "rituals") openRituals();
    else if (c.id === "tasks") openTasks();
    else if (c.id === "memory" && memory) openMemory();
    else deps.onCommand(c.id);
  }

  function openMemory(target?: MemoryTarget): void {
    if (!memory) { deps.onCommand("memory"); return; }
    if (!memoryOnScreen && target?.section === undefined) announce("Memory");
    setView("memory");
    memoryOnScreen = true;
    memory.open(target);
  }

  function openTasks(taskId?: string): void {
    if (!tasks) return;
    setView("tasks");
    tasks.open(taskId, {
      moved: () => { input.value = ""; closeActions(); render(); input.focus(); },
      focusLost: () => input.focus(),
      say: announce,
      chose: syncAria,
      escape: () => { handleKey({ key: "Escape" }); input.focus(); },
      gone: () => { if (view === "tasks") setView("root"); },
    });
    announce("Tasks");
  }

  const writingToTask = (): boolean => view === "tasks" && input.value.trim() !== "";

  function backInTasks(): void {
    if (tasks?.back() !== true) setView("root");
  }

  function sendToTask(): void {
    const text = input.value;
    background(tasks?.enter(text).then((sent) => {
      if (sent && view === "tasks" && input.value === text) input.value = "";
    }) ?? Promise.resolve(), "palette/palette");
  }

  function openRituals(): void {
    if (!deps.rituals) return;
    setView("rituals", false);
    background(Promise.resolve(deps.rituals.refresh()), "palette/palette");
  }

  function showNote(text: string, opts: { keepInput?: boolean } = {}): void {
    noteText = text;
    errorText = undefined;
    view = "chat";
    if (opts.keepInput !== true) input.value = "";
    closeActions();
    render("bottom");
    announce(text);
    input.focus();
  }

  function askOrOpenChat(): void {
    if (input.value.trim() !== "") ask();
    else if (feed.messages().length > 0) { setView("chat"); input.focus(); }
    else showNote(ASK_NOTE);
  }

  function ask(): void {
    const text = input.value.trim();
    if (text === "" || deps.busy()) return;
    deps.onAsk(text);
  }

  const noteRead = (): void => { if (view === "chat") deps.tasks?.read?.(feedView.markersInView()); };

  function setView(v: PaletteView, wasOnScreen = true): void {
    if (wasOnScreen) noteRead();
    const opening = v === "chat" && view !== "chat";
    view = v;
    input.value = "";
    selected = 0;
    closeActions();
    render(opening ? "bottom" : "keep");
    if (opening) syncFeed();
  }

  function currentActions(): Action[] {
    const common: Action[] = [
      { id: "settings", title: "Open Settings", shortcut: "⌘,", run: () => deps.onCommand("settings") },
    ];
    if (view === "chat") {
      const last = lastAnswer();
      const acts: Action[] = [];
      if (input.value.trim() !== "") acts.push({ id: "send", title: "Send", shortcut: "↵", run: ask });
      if (last !== undefined) acts.push({ id: "copy", title: "Copy answer", shortcut: "⌘⇧C", run: () => deps.onCopy(last) });
      acts.push({ id: "back", title: "Back to commands", shortcut: "esc", run: () => setView("root") });
      return [...acts, ...common];
    }
    if (view === "tasks" && deps.tasks) return [...tasksActions(deps.tasks, backInTasks), ...common];
    const sel = commands()[selected];
    const acts: Action[] = [];
    if (sel !== undefined) acts.push({ id: "run", title: sel.id === "ask" ? askLabel() : `Open “${sel.title}”`, shortcut: "↵", run: () => runCommand(sel) });
    if (input.value.trim() !== "" && sel?.id !== "ask") acts.push({ id: "ask", title: "Ask Engine", shortcut: "⇥", run: ask });
    return [...acts, ...common];
  }

  function askLabel(): string {
    return input.value.trim() === "" ? "Open Conversation" : "Ask Engine";
  }

  function lastAnswer(): string | undefined {
    const msgs = feed.messages();
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m !== undefined && m.role === "engine" && !m.forgotten) return m.text;
    }
    return undefined;
  }

  function openActions(): void {
    actionsOpen = true;
    actionSel = 0;
    render();
  }
  function closeActions(): void {
    actionsOpen = false;
  }

  function renderList(): void {
    const cmds = commands();
    if (selected >= cmds.length) selected = Math.max(0, cmds.length - 1);
    list.replaceChildren();
    cmds.forEach((c, i) => {
      const item = el("div", "pl-item");
      item.dataset.id = c.id;
      item.id = `pl-opt-${c.id}`;
      item.setAttribute("role", "option");
      const text = el("span", "pl-item-text");
      text.appendChild(freeText(el("span", "pl-item-title", c.title)));
      if (c.subtitle !== undefined) text.appendChild(el("span", "pl-item-sub", c.subtitle));
      item.append(lead(c.id), text);
      if (c.shortcut !== undefined) item.appendChild(shortcutEl(c.shortcut));
      item.addEventListener("mousemove", () => { if (selected !== i) { selected = i; markSelected(); renderFooter(); } });
      item.addEventListener("click", () => { selected = i; runCommand(c); });
      list.appendChild(item);
    });
    markSelected();
    list.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }

  function markSelected(): void {
    list.style.setProperty("--pl-at", String(selected));
    [...list.children].forEach((item, i) => item.setAttribute("aria-selected", String(i === selected)));
    syncAria();
  }

  function chatTail(): Node[] {
    const out: Node[] = [];
    if (thinking) {
      const row = el("div", "pl-thinking");
      row.append(el("span", "pl-think-orb"), el("span", "pl-thinking-label", statusLabel.textContent ?? ""));
      out.push(row);
    }
    if (noteText !== undefined) out.push(el("div", "pl-note", noteText));
    if (errorText !== undefined) out.push(el("div", "pl-error", errorText));
    return out;
  }

  function renderFooter(): void {
    primary.replaceChildren();
    let label: string;
    if (view === "chat") label = thinking ? "Working…" : "Send";
    else if (view === "memory") { primary.append(document.createTextNode("Back"), shortcutEl("esc", "pl-foot-keys")); return; }
    else {
      const sel = commands()[selected];
      label = sel === undefined || sel.id === "ask" ? askLabel() : "Open Command";
    }
    primary.append(document.createTextNode(label), shortcutEl("↵", "pl-foot-keys"));
  }

  function renderActions(): void {
    actions.hidden = !actionsOpen;
    actions.replaceChildren();
    if (!actionsOpen) { syncAria(); return; }
    const acts = currentActions();
    if (actionSel >= acts.length) actionSel = acts.length - 1;
    acts.forEach((a, i) => {
      const row = el("div", "pl-action");
      row.dataset.id = a.id;
      row.id = `pl-act-${a.id}`;
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === actionSel));
      row.append(lead(a.id), el("span", "pl-action-title", a.title));
      if (a.shortcut !== undefined) row.appendChild(shortcutEl(a.shortcut));
      row.addEventListener("click", () => { closeActions(); a.run(); render(); });
      actions.appendChild(row);
    });
    syncAria();
  }

  function render(scroll: "bottom" | "keep" = "keep"): void {
    root.dataset.view = view;
    const inTask = tasks?.inThread() === true;
    input.placeholder = view === "chat" ? "Ask a follow-up…" : view !== "tasks" ? "Ask Engine anything…" : inTask ? "Add something to this task…" : "Search tasks…";
    backLabel.data = view === "tasks" ? (inTask ? "Tasks" : "Back") : "Chat";
    backChip.hidden = view === "root" || view === "memory";
    if (deps.rituals) deps.rituals.element.hidden = view !== "rituals";
    input.hidden = view === "memory";
    actionsBtn.hidden = view === "memory";
    primary.hidden = view === "tasks";
    statusSlot.hidden = view === "tasks";
    if (tasks) {
      tasks.element.hidden = view !== "tasks";
      tasks.footer.hidden = view !== "tasks";
      if (view !== "tasks") tasks.pause();
    }
    if (memory) {
      memory.element.hidden = view !== "memory";
      memory.header.hidden = view !== "memory";
      if (view !== "memory") leaveMemory();
    }
    list.hidden = view !== "root";
    chat.hidden = view !== "chat";
    if (view === "root") renderList();
    else if (view === "chat") feedView.render(scroll);
    renderFooter();
    renderActions();
    syncAria();
  }

  function syncAria(): void {
    const popup = actionsOpen ? actions : view === "root" ? list : undefined;
    const taskRow = !actionsOpen && view === "tasks" && tasks?.inThread() === false ? tasks.chosen() : undefined;
    input.setAttribute("aria-expanded", String(popup !== undefined));
    if (popup === undefined) {
      input.removeAttribute("aria-controls");
      if (taskRow === undefined) input.removeAttribute("aria-activedescendant");
      else input.setAttribute("aria-activedescendant", rowId(taskRow));
      return;
    }
    input.setAttribute("aria-controls", popup.id);
    const active = popup.querySelector<HTMLElement>('[aria-selected="true"]');
    if (active === null) input.removeAttribute("aria-activedescendant");
    else input.setAttribute("aria-activedescendant", active.id);
  }

  input.addEventListener("input", () => {
    selected = 0;
    if (view === "root") renderList();
    if (view === "tasks") tasks?.filter(input.value);
    renderFooter();
    if (actionsOpen) renderActions();
  });
  backChip.addEventListener("click", () => { if (view === "tasks") backInTasks(); else setView("root"); input.focus(); });
  primary.addEventListener("click", () => {
    if (view === "memory") { memory?.back(); return; }
    handleKey({ key: "Enter" });
    input.focus();
  });
  actionsBtn.addEventListener("click", () => { if (actionsOpen) { closeActions(); render(); } else openActions(); input.focus(); });

  function handleKey(e: KeyLike): boolean {
    if (view === "memory") return false;
    const mod = e.metaKey === true || e.ctrlKey === true;
    if (mod && e.key.toLowerCase() === "k") {
      if (actionsOpen) { closeActions(); render(); } else openActions();
      return true;
    }
    if (actionsOpen) {
      const acts = currentActions();
      if (e.key === "ArrowDown") { actionSel = Math.min(acts.length - 1, actionSel + 1); renderActions(); return true; }
      if (e.key === "ArrowUp") { actionSel = Math.max(0, actionSel - 1); renderActions(); return true; }
      if (e.key === "Enter") { const a = acts[actionSel]; closeActions(); a?.run(); render(); return true; }
      if (e.key === "Escape") { closeActions(); render(); return true; }
    }
    if (mod && e.key === ",") { deps.onCommand("settings"); return true; }
    if (view !== "tasks" && mod && e.shiftKey === true && e.key.toLowerCase() === "c") {
      const last = lastAnswer();
      if (last !== undefined) deps.onCopy(last);
      return last !== undefined;
    }
    if (e.key === "Escape") {
      if (view === "tasks") backInTasks();
      else if (view !== "root") setView("root");
      else if (input.value !== "") { input.value = ""; selected = 0; render(); }
      else deps.onCommand("hide");
      return true;
    }
    if (view === "root") {
      const cmds = commands();
      if (e.key === "ArrowDown") { selected = Math.min(cmds.length - 1, selected + 1); renderList(); renderFooter(); return true; }
      if (e.key === "ArrowUp") { selected = Math.max(0, selected - 1); renderList(); renderFooter(); return true; }
      if (e.key === "Tab") { ask(); return true; }
      if (e.key === "Enter") { const c = cmds[selected]; if (c !== undefined) runCommand(c); return true; }
      return false;
    }
    if (view === "tasks") {
      if (e.key === "Enter") { sendToTask(); return true; }
      if (tasks?.inThread() === true || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return false;
      tasks?.move(e.key === "ArrowDown" ? 1 : -1);
      syncAria();
      return true;
    }
    if (e.key === "Enter") { ask(); return true; }
    return false;
  }

  render();
  if (deps.feed !== undefined) syncFeed();

  return {
    root,
    input,
    micSlot,
    statusSlot,
    view: () => view,
    handleKey,
    openRituals,
    openMemory,
    openTasks,
    focus(): void {
      if (view === "memory") { memory?.shown(); return; }
      input.focus();
      input.select();
      background(feedView.refresh({ reread: true }), "palette/palette");
      if (view === "tasks") tasks?.resume();
      else if (tasks) { const before = tasks.on(); background(tasks.check().then((on) => { if (on !== before && view === "root") renderList(); }), "palette/palette"); }
    },
    hidden(): void {
      noteRead();
      if (memoryOnScreen) memory?.pause();
      tasks?.pause();
    },
    asking: () => memoryOnScreen && memory?.asking() === true,
    setStatus(label: string): void {
      statusLabel.textContent = label === "" ? "Engine" : label;
      const t = chat.querySelector(".pl-thinking-label");
      if (t !== null) t.textContent = statusLabel.textContent;
    },
    requestStarted(prompt: string | undefined, keepDraft = false): void {
      noteRead();
      noteStored();
      if (prompt !== undefined) feed.appendLive("user", prompt);
      thinking = true;
      errorText = undefined;
      noteText = undefined;
      if (!keepDraft || !writingToTask()) view = "chat";
      if (!keepDraft) input.value = "";
      closeActions();
      render("bottom");
      syncFeed();
    },
    turnStartedElsewhere: noteStored,
    answer(text: string): void {
      feed.appendLive("engine", text, storedBefore?.());
      storedBefore = undefined;
      announce(text);
      thinking = false;
      noteText = undefined;
      render("bottom");
      syncFeed();
    },
    failed(message: string): void {
      thinking = false;
      errorText = message;
      announce(message);
      if (writingToTask()) tasks?.tell(message);
      else view = "chat";
      closeActions();
      render("bottom");
      syncFeed();
    },
    handedOff(): void {
      thinking = false;
      noteText = "Opened in a card at the top right →";
      announce(noteText);
      render("bottom");
    },
    record(prompt: string | undefined, answer: string, open = false): boolean {
      if (prompt !== undefined) feed.appendLive("user", prompt, storedBefore?.());
      feed.appendLive("engine", answer, storedBefore?.());
      errorText = undefined;
      noteText = undefined;
      if (open && view === "root" && input.value === "") view = "chat";
      if (view === "chat") render("bottom");
      syncFeed();
      return open && view === "chat";
    },
    popToRoot(): void {
      if (view !== "root" && input.value.trim() === "") setView("root", false);
    },
    hasConversation: () => feed.messages().length > 0,
    refresh: () => render(),
    tasksChanged: (told) => (told === true ? syncFeed() : feedView.refreshMarkers()),
  };
}
