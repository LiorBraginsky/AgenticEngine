/**
 * The Engine palette: a Raycast-style command window (inspired by, not a copy).
 *   root view: search field + live-filtered command list (the conversation row always first)
 *   chat view: the one ongoing conversation, answers inline, follow-ups from the same field
 *   memory:    Memory's home and sections (memory-view.ts) in the body, a title row for the field
 *   footer:    status on the left, primary action ↵ and Actions ⌘K on the right
 *   ⌘K:        an action panel for the current view
 * Keyboard: ↑↓ select · ↵ run · ⇥ ask · ⌘K actions · Esc back / clear / hide ·
 *           ⌘, settings · ⌘⇧C copy answer.
 * DOM-only (no Tauri): main.ts wires it to the Engine. textContent only, never innerHTML.
 */
import { visibleCommands, type Command, type CommandId } from "./commands.js";
import { createConversationFeed, type ConversationFeed } from "../conversation/feed.js";
import { attachFeedView } from "../conversation/feed-view.js";
import type { ActionLineDeps } from "../conversation/action-line.js";
import type { FeedMarkers } from "../conversation/feed-markers.js";
import { icon, keycaps, type IconName } from "../ui/ds.js";
import type { MemoryTarget, PaletteMemory } from "./memory-view.js";

export type PaletteView = "root" | "chat" | "rituals" | "memory";
export type PaletteCommand = Exclude<CommandId, "ask">;

export interface PaletteDeps {
  onAsk(text: string): void;
  onCommand(id: PaletteCommand): void;
  onCopy(text: string): void;
  /** Spoken turns go to Claude Code right now (the command's title flips). */
  talkingToClaudeCode?(): boolean;
  /** A request is running: Enter in chat is refused until it ends. */
  busy(): boolean;
  /** The "Rituals & commitments" view (rituals/panel.ts); without it the command does nothing. */
  rituals?: { readonly element: HTMLElement; refresh(): Promise<void> | void };
  /** The one conversation (daemon feed). Without it the chat holds only this run's turns. */
  feed?: ConversationFeed;
  /** Label rows in the chat (where rituals started). */
  markers?: FeedMarkers;
  /** What the memory-action line under a reply can do (Undo a remember). */
  memoryActions?: ActionLineDeps;
  /** Memory inside the palette, built with the palette's way back (memory-view.ts). Without it the Memory command goes to onCommand. */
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

type ActionId = "send" | "copy" | "back" | "run" | "ask" | "settings";

/** Monochrome line icons (board R-PAL): colour comes from the row, accent only when selected. */
const ICONS: Record<CommandId | ActionId, IconName> = {
  ask: "chat",
  claude: "mic",
  settings: "gear",
  memory: "book",
  rituals: "check",
  hide: "down",
  send: "send",
  copy: "copy",
  back: "back",
  run: "send",
};

/** "⌘⇧C" → ["⌘", "⇧", "C"]; "esc" → ["esc"]: one keycap per modifier, the rest as one key. */
export function shortcutKeys(shortcut: string): string[] {
  const mods = /^[⌘⇧⌥⌃]*/.exec(shortcut)?.[0] ?? "";
  const rest = shortcut.slice(mods.length);
  return rest === "" ? [...mods] : [...mods, rest];
}

function lead(id: CommandId | ActionId): HTMLElement {
  const box = el("span", "pl-icon");
  box.appendChild(icon(ICONS[id]));
  return box;
}

function shortcutEl(shortcut: string, cls = "pl-item-key"): HTMLElement {
  const k = keycaps(shortcutKeys(shortcut), true);
  k.classList.add(cls);
  return k;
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
  /** Right end of the search bar, for voice controls (the voice code mounts its mic here). */
  readonly micSlot: HTMLElement;
  /** Footer status: presence mini + label. */
  readonly statusSlot: HTMLElement;
  view(): PaletteView;
  /** Key handling for the search field; returns true when the key was used. */
  handleKey(e: KeyLike): boolean;
  /** On summon: focus and select the field. */
  focus(): void;
  setStatus(label: string): void;
  requestStarted(prompt: string): void;
  answer(text: string): void;
  failed(message: string): void;
  /** The answer went to a widget card (picker, MCP App): end thinking with a short note. */
  handedOff(): void;
  /**
   * A turn that ran while the palette was not on screen (the voice pill, an answer card): its
   * text joins the conversation, so the palette shows all that was said. `prompt` only with the
   * turn's first answer. The view is left as it is.
   */
  record(prompt: string | undefined, answer: string): void;
  /** Back to the command list (Raycast "pop to root" after time away). */
  popToRoot(): void;
  /** Open the "Rituals & commitments" view (a commitments card's Open). */
  openRituals(): void;
  /** Show Memory in the palette: its home, a section, or Facts at one fact. */
  openMemory(target?: MemoryTarget): void;
  /** The palette left the screen: Memory, if shown, pauses (no poll, no keys, no open question). */
  hidden(): void;
  /** A destructive question is open in Memory: the palette must not hide by itself. */
  asking(): boolean;
  hasConversation(): boolean;
  /** Re-render (e.g. the look name changed). */
  refresh(): void;
}

/** Shown in the empty chat when the conversation row is run with nothing typed and nothing said yet. */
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
  const search = el("div", "pl-search");
  const backChip = el("button", "pl-back");
  backChip.append(icon("back", 13), document.createTextNode("Chat"));
  backChip.title = "Back to commands (Esc)";
  backChip.tabIndex = -1;
  const input = el("input", "pl-input");
  input.id = "query-input";
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", "Ask Engine or search commands");
  // Combobox pattern: focus stays in the input; the highlighted row is aria-activedescendant.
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
  // The chat is redrawn whole, so it is not itself live; this hidden region announces only
  // what changed (the answer, an error), once.
  const announcer = el("div", "pl-sr");
  announcer.setAttribute("aria-live", "polite");
  announcer.setAttribute("role", "status");
  // A repeated message (the same error twice) must still change the text, or it is not read:
  // alternate a zero-width space at the end.
  let announceFlip = false;
  const announce = (text: string): void => {
    announceFlip = !announceFlip;
    announcer.textContent = announceFlip ? text : `${text}\u200b`;
  };
  body.append(list, chat, announcer);
  // Back or Esc at Memory's home: the commands again (leaveMemory moves the focus), and the chat
  // re-read (a message forgotten in History is gone here too).
  const memory = deps.memory?.(() => { setView("root"); void feedView.refresh({ reread: true }); });
  let memoryOnScreen = false;
  /**
   * The one way off Memory, whatever left it (Back, Esc, a turn starting, another view, pop to
   * root): render() calls it once the field is shown again. Memory stops its poll and keys and
   * closes any question; the focus goes to the field.
   */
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
    // A fact in a reply's memory line opens in Memory → Facts, here in the palette.
    ...(deps.memoryActions || memory ? { memoryActions: { ...deps.memoryActions, ...(memory ? { openFact: (id: string) => openMemory({ section: "facts", factId: id }) } : {}) } } : {}),
  });
  /** Fill the chat from the daemon: the latest page; drawn only when something changed. */
  const syncFeed = (): void => { void feedView.refresh(); };
  if (deps.rituals) body.appendChild(deps.rituals.element);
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
    });

  function runCommand(c: Command): void {
    if (c.id === "ask") askOrOpenChat();
    else if (c.id === "rituals") openRituals();
    else if (c.id === "memory" && memory) openMemory();
    else deps.onCommand(c.id);
  }

  function openMemory(target?: MemoryTarget): void {
    if (!memory) { deps.onCommand("memory"); return; }
    // The heading names a section ("Memory, Facts") when it changes; Memory's home is announced here.
    if (!memoryOnScreen && target?.section === undefined) announce("Memory");
    setView("memory");
    memoryOnScreen = true;
    memory.open(target);
  }

  /** The rituals view: shown in the body, refreshed each time it opens. */
  function openRituals(): void {
    if (!deps.rituals) return;
    setView("rituals");
    void deps.rituals.refresh();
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

  /**
   * The conversation row. Text typed: ask it. Nothing typed: open the conversation, ready to
   * type, so what was said can be read again.
   */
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

  function setView(v: PaletteView): void {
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
    const sel = commands()[selected];
    const acts: Action[] = [];
    if (sel !== undefined) acts.push({ id: "run", title: sel.id === "ask" ? askLabel() : `Open “${sel.title}”`, shortcut: "↵", run: () => runCommand(sel) });
    if (input.value.trim() !== "" && sel?.id !== "ask") acts.push({ id: "ask", title: "Ask Engine", shortcut: "⇥", run: ask });
    return [...acts, ...common];
  }

  /** What ↵ on the conversation row does right now. */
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
      item.setAttribute("aria-selected", String(i === selected));
      const text = el("span", "pl-item-text");
      text.appendChild(el("span", "pl-item-title", c.title));
      if (c.subtitle !== undefined) text.appendChild(el("span", "pl-item-sub", c.subtitle));
      item.append(lead(c.id), text);
      if (c.shortcut !== undefined) item.appendChild(shortcutEl(c.shortcut));
      item.addEventListener("mousemove", () => {
        if (selected !== i) { selected = i; renderList(); renderFooter(); }
      });
      item.addEventListener("click", () => { selected = i; runCommand(c); });
      list.appendChild(item);
    });
    list.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
    syncAria();
  }

  /** What follows the messages: the thinking row, a note, an error. */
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

  /** `scroll`: "bottom" when a turn or the chat itself just appeared, else the reader's place stays. */
  function render(scroll: "bottom" | "keep" = "keep"): void {
    root.dataset.view = view;
    input.placeholder = view === "chat" ? "Ask a follow-up…" : "Ask Engine anything…";
    backChip.hidden = view === "root" || view === "memory";
    if (deps.rituals) deps.rituals.element.hidden = view !== "rituals";
    // Memory replaces the field with its title row; typing cannot start a turn there.
    input.hidden = view === "memory";
    actionsBtn.hidden = view === "memory";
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

  /** Tell assistive tech which popup the input drives and which row is highlighted. */
  function syncAria(): void {
    const popup = actionsOpen ? actions : view === "root" ? list : undefined;
    input.setAttribute("aria-expanded", String(popup !== undefined));
    if (popup === undefined) {
      input.removeAttribute("aria-controls");
      input.removeAttribute("aria-activedescendant");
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
    renderFooter();
    if (actionsOpen) renderActions();
  });
  backChip.addEventListener("click", () => { setView("root"); input.focus(); });
  primary.addEventListener("click", () => {
    if (view === "memory") { memory?.back(); return; }
    handleKey({ key: "Enter" });
    input.focus();
  });
  actionsBtn.addEventListener("click", () => { if (actionsOpen) { closeActions(); render(); } else openActions(); input.focus(); });

  function handleKey(e: KeyLike): boolean {
    // Memory owns the keys while shown (memory-view.ts listens at the document), Esc included.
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
    if (mod && e.shiftKey === true && e.key.toLowerCase() === "c") {
      const last = lastAnswer();
      if (last !== undefined) deps.onCopy(last);
      return last !== undefined;
    }
    if (e.key === "Escape") {
      if (view !== "root") setView("root");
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
    if (e.key === "Enter") { ask(); return true; }
    return false;
  }

  render();
  if (deps.feed !== undefined) syncFeed(); // after a restart the chat opens on what was said

  return {
    root,
    input,
    micSlot,
    statusSlot,
    view: () => view,
    handleKey,
    openRituals,
    openMemory,
    focus(): void {
      // Memory re-reads what it shows; the chat re-reads when Memory is left.
      if (view === "memory") { memory?.shown(); return; }
      input.focus();
      input.select();
      void feedView.refresh({ reread: true }); // summoned: what was said (or forgotten) elsewhere shows too
    },
    hidden(): void {
      if (memoryOnScreen) memory?.pause();
    },
    asking: () => memoryOnScreen && memory?.asking() === true,
    setStatus(label: string): void {
      statusLabel.textContent = label === "" ? "Engine" : label;
      const t = chat.querySelector(".pl-thinking-label");
      if (t !== null) t.textContent = statusLabel.textContent;
    },
    requestStarted(prompt: string): void {
      feed.appendLive("user", prompt);
      thinking = true;
      errorText = undefined;
      noteText = undefined;
      // The prompt shows right away (live); the stored copy replaces it once the daemon has it.
      view = "chat";
      input.value = "";
      closeActions();
      render("bottom");
      syncFeed(); // a ritual's label shows while its opening turn is in flight
    },
    answer(text: string): void {
      feed.appendLive("engine", text);
      announce(text);
      thinking = false;
      noteText = undefined; // e.g. "still answering" is stale once the answer is in
      render("bottom");
      syncFeed(); // the daemon stored the turn before it answered
    },
    failed(message: string): void {
      thinking = false;
      errorText = message;
      announce(message);
      // The error must be seen even if the request never started (the chat holds it).
      view = "chat";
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
    record(prompt: string | undefined, answer: string): void {
      if (prompt !== undefined) feed.appendLive("user", prompt);
      feed.appendLive("engine", answer);
      // An error or note of an earlier turn would read as this turn's.
      errorText = undefined;
      noteText = undefined;
      if (view === "chat") render("bottom");
      syncFeed();
    },
    popToRoot(): void {
      if (view !== "root") setView("root");
    },
    hasConversation: () => feed.messages().length > 0,
    refresh: () => render(),
  };
}
