import { test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ASK_NOTE, createPalette, type PaletteCommand, type PaletteDeps } from "./palette.js";
import { createConversationFeed } from "../conversation/feed.js";
import type { PanelEvents, TasksPanel } from "../tasks/panel.js";
import { fakeConversation, history } from "../conversation/fake-daemon.test-util.js";

let host: HTMLElement | undefined;
afterEach(() => { host?.remove(); host = undefined; });

function setup(over: Partial<PaletteDeps> = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const asked: string[] = [];
  const commands: PaletteCommand[] = [];
  const copied: string[] = [];
  let busy = false;
  const p = createPalette(host, {
    onAsk: (t) => asked.push(t),
    onCommand: (c) => commands.push(c),
    onCopy: (t) => copied.push(t),
    busy: () => busy,
    ...over,
  });
  const type = (text: string): void => {
    p.input.value = text;
    p.input.dispatchEvent(new window.Event("input") as unknown as Event);
  };
  const ids = (): string[] => [...p.root.querySelectorAll<HTMLElement>(".pl-item")].map((e) => e.dataset.id ?? "");
  const selectedId = (): string | undefined => p.root.querySelector<HTMLElement>('.pl-item[aria-selected="true"]')?.dataset.id;
  return { p, asked, commands, copied, type, ids, selectedId, setBusy: (b: boolean) => { busy = b; } };
}

test("root view lists commands with Ask first and selected", () => {
  const { p, ids, selectedId } = setup();
  expect(p.view()).toBe("root");
  expect(ids()[0]).toBe("ask");
  expect(selectedId()).toBe("ask");
  expect(p.input.id).toBe("query-input");
});

test("typing filters live; Enter asks; Tab asks even when a command is selected", () => {
  const { p, asked, type, ids, selectedId } = setup();
  type("memo");
  expect(ids()).toEqual(["ask", "memory"]);
  p.handleKey({ key: "ArrowDown" });
  expect(selectedId()).toBe("memory");
  p.handleKey({ key: "Tab" });
  expect(asked).toEqual(["memo"]);
  type("what's up");
  p.handleKey({ key: "Enter" });
  expect(asked).toEqual(["memo", "what's up"]);
});

test("Enter on a selected command runs it", () => {
  const { p, commands, type } = setup();
  type("sett");
  p.handleKey({ key: "ArrowDown" });
  p.handleKey({ key: "Enter" });
  expect(commands).toEqual(["settings"]);
});

test("arrow keys stay within the list", () => {
  const { p, ids, selectedId } = setup();
  for (let i = 0; i < 20; i++) p.handleKey({ key: "ArrowDown" });
  expect(selectedId()).toBe(ids()[ids().length - 1]);
  for (let i = 0; i < 20; i++) p.handleKey({ key: "ArrowUp" });
  expect(selectedId()).toBe("ask");
});

test("a request switches to chat; the answer shows inline; ⌘⇧C copies it", () => {
  const { p, copied } = setup();
  p.requestStarted("plan my day");
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-thinking")).not.toBeNull();
  expect([...p.root.querySelectorAll(".pl-chat .turn")].map((t) => t.textContent)).toEqual(["plan my day"]);
  p.answer("Here is a plan.");
  expect(p.root.querySelector(".pl-thinking")).toBeNull();
  expect([...p.root.querySelectorAll(".pl-chat .turn")].map((t) => t.textContent)).toEqual(["plan my day", "Here is a plan."]);
  expect(p.handleKey({ key: "c", metaKey: true, shiftKey: true })).toBe(true);
  expect(copied).toEqual(["Here is a plan."]);
});

test("Esc: chat → root → clear text → hide", () => {
  const { p, commands, type } = setup();
  p.requestStarted("q");
  p.answer("a");
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("root");
  type("abc");
  p.handleKey({ key: "Escape" });
  expect(p.input.value).toBe("");
  expect(commands).toEqual([]);
  p.handleKey({ key: "Escape" });
  expect(commands).toEqual(["hide"]);
});

test("one conversation row, with or without a chat: no Continue, no New conversation, ⌘N does nothing", () => {
  const { p, ids, commands } = setup();
  const titles = (): (string | null)[] => [...p.root.querySelectorAll(".pl-item-title")].map((t) => t.textContent);
  expect(ids()).toEqual(["ask", "rituals", "settings", "memory", "hide"]);
  expect(titles()[0]).toBe("To conversation");
  p.requestStarted("q");
  p.answer("a");
  p.handleKey({ key: "Escape" });
  expect(ids()).toEqual(["ask", "rituals", "settings", "memory", "hide"]);
  expect(titles()).not.toContain("New conversation");
  expect(p.root.querySelector(".pl-primary")?.textContent).toContain("Open Conversation");
  expect(p.handleKey({ key: "n", metaKey: true })).toBe(false);
  expect(commands).toEqual([]);
  expect(p.hasConversation()).toBe(true);
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("chat");
  expect([...p.root.querySelectorAll(".turn")].map((t) => t.textContent)).toEqual(["q", "a"]);
  p.handleKey({ key: "k", metaKey: true });
  expect([...p.root.querySelectorAll("#pl-actions .dd-label")].map((t) => t.textContent)).not.toContain("New conversation");
});

test("a turn that ran while the palette was away (voice pill, answer card) is in the conversation", () => {
  const { p } = setup();
  const turns = (): (string | null)[] => [...p.root.querySelectorAll(".pl-chat .turn")].map((t) => t.textContent);
  p.record("what time is it", "Ten past four.");
  expect(p.view()).toBe("root");
  expect(p.hasConversation()).toBe(true);
  p.record(undefined, "Anything else?");
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("chat");
  expect(turns()).toEqual(["what time is it", "Ten past four.", "Anything else?"]);
  p.failed("Can't reach the Engine.");
  p.record("thanks", "You're welcome.");
  expect(turns().slice(-2)).toEqual(["thanks", "You're welcome."]);
  expect(p.root.querySelector(".pl-error")).toBeNull();
});

test("⌘K opens actions; arrows + Enter run one; Esc closes the panel first", () => {
  const { p, commands } = setup();
  p.handleKey({ key: "k", metaKey: true });
  const panel = p.root.querySelector<HTMLElement>(".dd-actions")!;
  const shown = (): boolean => panel.hasAttribute("data-open");
  expect(shown()).toBe(true);
  p.handleKey({ key: "Escape" });
  expect(shown()).toBe(false);
  expect(commands).toEqual([]);
  p.handleKey({ key: "k", metaKey: true });
  const titles = [...panel.querySelectorAll(".dd-label")].map((t) => t.textContent);
  const i = titles.indexOf("Open Settings");
  for (let n = 0; n < i; n++) p.handleKey({ key: "ArrowDown" });
  p.handleKey({ key: "Enter" });
  expect(commands).toEqual(["settings"]);
  expect(shown()).toBe(false);
});

test("shortcuts: ⌘, settings; ⌘. does nothing; an error opens the chat", () => {
  const { p, commands } = setup();
  expect(p.handleKey({ key: ".", metaKey: true })).toBe(false);
  p.handleKey({ key: ",", metaKey: true });
  expect(commands).toEqual(["settings"]);
});

test("no ask while busy; a failure keeps the prompt and shows the error", () => {
  const { p, asked, type, setBusy } = setup();
  setBusy(true);
  type("hello");
  p.handleKey({ key: "Enter" });
  expect(asked).toEqual([]);
  setBusy(false);
  p.requestStarted("hello");
  p.failed("Can't reach the Engine.");
  expect(p.root.querySelector(".pl-error")!.textContent).toBe("Can't reach the Engine.");
  expect([...p.root.querySelectorAll(".pl-chat .turn")].map((t) => t.textContent)).toEqual(["hello"]);
});

test("while Engine may control the Mac the footer offers Stop, once for each request", () => {
  let stops = 0;
  const { p, asked } = setup({ stop: () => { stops += 1; return Promise.resolve(true); } });
  const primary = p.root.querySelector<HTMLButtonElement>(".pl-primary")!;
  p.mayStop(true);
  p.requestStarted("write to Ann");
  expect(primary.textContent).toContain("Working…");
  p.mayStop(true);
  expect(primary.textContent).toContain("Stop");
  p.mayStop(false);
  expect(primary.textContent).toContain("Working…");
  p.mayStop(true);
  primary.click();
  primary.click();
  p.mayStop(false);
  expect(primary.textContent).toBe("Stopping…");
  expect(stops).toBe(1);
  p.answer("Stopped.");
  expect(primary.textContent).toContain("Send");
  p.requestStarted("go on");
  expect(primary.textContent).toContain("Working…");
  expect(asked).toEqual([]);
});

test("a stop that did not get through can be pressed again", async () => {
  const answers = [false, true];
  const { p } = setup({ stop: () => Promise.resolve(answers.shift() ?? false) });
  const primary = p.root.querySelector<HTMLButtonElement>(".pl-primary")!;
  p.requestStarted("write to Ann");
  p.mayStop(true);
  primary.click();
  await Promise.resolve();
  await Promise.resolve();
  expect(primary.textContent).toBe("Stopesc");
  primary.click();
  await Promise.resolve();
  await Promise.resolve();
  expect(primary.textContent).toBe("Stopping…");
});

test("a failure Settings can help with has a button that opens them; the next failure without one has none", () => {
  const { p } = setup();
  let opened = 0;
  p.failed("Your AI key was refused.", () => { opened += 1; });
  const button = p.root.querySelector<HTMLButtonElement>(".pl-error button")!;
  expect(button.textContent).toBe("Open Settings");
  button.click();
  expect(opened).toBe(1);
  p.failed("The AI is busy.");
  expect(p.root.querySelector(".pl-error")!.textContent).toBe("The AI is busy.");
});

test("handed off to a widget card: thinking ends with a note", () => {
  const { p } = setup();
  p.requestStarted("pick a colour");
  p.handedOff();
  expect(p.root.querySelector(".pl-thinking")).toBeNull();
  expect(p.root.querySelector(".pl-note")).not.toBeNull();
});

test("text is never parsed as HTML", () => {
  const { p } = setup();
  p.requestStarted("<img src=x>");
  p.answer("<b>bold</b>");
  expect(p.root.querySelector("img, b")).toBeNull();
});

test("popToRoot returns to the command list", () => {
  const { p } = setup();
  p.requestStarted("q");
  p.answer("a");
  p.popToRoot();
  expect(p.view()).toBe("root");
});

test("a question half written in the chat is still there when the person comes back", () => {
  const { p } = setup();
  p.requestStarted("q");
  p.answer("a");
  p.input.value = "a long question, not sent";
  p.popToRoot();
  expect(p.view()).toBe("chat");
  expect(p.input.value).toBe("a long question, not sent");
});

test("a failure from the root view (no request started) is still shown", () => {
  const { p } = setup();
  expect(p.view()).toBe("root");
  p.failed("Can't reach the Engine.");
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-error")!.textContent).toBe("Can't reach the Engine.");
});

test("the conversation row with nothing typed opens the chat, ready to type, and keeps the conversation", () => {
  const { p, asked, commands } = setup();
  p.root.querySelector<HTMLElement>('.pl-item[data-id="ask"]')!.click();
  expect(asked).toEqual([]);
  expect(commands).toEqual([]);
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-note")?.textContent).toBe(ASK_NOTE);
  expect(document.activeElement).toBe(p.input);
  p.input.value = "hi";
  p.handleKey({ key: "Enter" });
  expect(asked).toEqual(["hi"]);
  p.requestStarted("hi");
  p.answer("hello");
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("root");
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("chat");
  expect(p.hasConversation()).toBe(true);
  expect(p.root.querySelector(".pl-note")).toBeNull();
  expect([...p.root.querySelectorAll(".turn")].map((t) => t.textContent)).toEqual(["hi", "hello"]);
});

test("combobox a11y: the input points at the highlighted row of the open popup", () => {
  const { p } = setup();
  expect(p.input.getAttribute("role")).toBe("combobox");
  expect(p.input.getAttribute("aria-expanded")).toBe("true");
  expect(p.input.getAttribute("aria-controls")).toBe("pl-list");
  expect(p.input.getAttribute("aria-activedescendant")).toBe("pl-opt-ask");
  p.handleKey({ key: "ArrowDown" });
  const second = p.root.querySelectorAll<HTMLElement>(".pl-item")[1]!;
  expect(p.input.getAttribute("aria-activedescendant")).toBe(second.id);
  expect(document.getElementById(second.id)).toBe(second);
  p.handleKey({ key: "k", metaKey: true });
  expect(p.input.getAttribute("aria-controls")).toBe("pl-actions");
  const act = p.root.querySelector<HTMLElement>('#pl-actions .dd-option[aria-selected="true"]')!;
  expect(p.input.getAttribute("aria-activedescendant")).toBe(act.id);
  p.handleKey({ key: "Escape" });
  p.requestStarted("hi");
  expect(p.input.getAttribute("aria-expanded")).toBe("false");
  expect(p.input.hasAttribute("aria-activedescendant")).toBe(false);
});

test("answers and errors are announced once through the live region", () => {
  const { p } = setup();
  const live = p.root.querySelector('[aria-live="polite"]')!;
  expect(p.root.querySelector(".pl-chat")!.hasAttribute("aria-live")).toBe(false);
  p.requestStarted("hi");
  p.answer("hello there");
  expect(live.textContent).toBe("hello there");
  p.requestStarted("again");
  p.failed("Can't reach the Engine.");
  expect(live.textContent?.replace("\u200b", "")).toBe("Can't reach the Engine.");
  const before = live.textContent;
  p.failed("Can't reach the Engine.");
  expect(live.textContent).not.toBe(before);
});

const keysIn = (e: Element | null): string[] => [...(e?.querySelectorAll("kbd.ds-key") ?? [])].map((k) => k.textContent ?? "");

test("R-PAL: every command row has a monochrome line icon and keycaps per key", () => {
  const { p } = setup();
  const rows = [...p.root.querySelectorAll<HTMLElement>(".pl-item")];
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    const ic = r.querySelector(".pl-icon");
    expect(ic?.querySelector("svg.ds-icon")).not.toBeNull();
    expect(ic?.textContent).toBe("");
  }
  const row = (id: string): HTMLElement | null => p.root.querySelector(`.pl-item[data-id="${id}"]`);
  expect(keysIn(row("settings"))).toEqual(["⌘", ","]);
  expect(keysIn(row("hide"))).toEqual(["esc"]);
  expect(keysIn(row("ask"))).toEqual(["↵"]);
  expect(p.input.placeholder).toBe("Ask Engine anything…");
});

test("R-PAL: footer and ⌘K actions show keycaps; actions carry icons", () => {
  const { p } = setup();
  expect(keysIn(p.root.querySelector(".pl-actions-btn"))).toEqual(["⌘", "K"]);
  expect(keysIn(p.root.querySelector(".pl-primary"))).toEqual(["↵"]);
  p.requestStarted("Plan my afternoon");
  p.answer("Here is a plan.");
  p.handleKey({ key: "k", metaKey: true });
  const acts = [...p.root.querySelectorAll<HTMLElement>("#pl-actions .dd-option")];
  expect(acts.length).toBeGreaterThan(0);
  for (const a of acts) expect(a.querySelector("svg.ds-icon")).not.toBeNull();
  expect(keysIn(p.root.querySelector("#pl-actions-copy"))).toEqual(["⌘", "⇧", "C"]);
});

test("R-PAL: palette.css colours are redesign tokens (no legacy --ui-*/--state-*, no hex except the orb's #fff)", () => {
  const css = readFileSync(join(import.meta.dir, "palette.css"), "utf8");
  expect(css).not.toMatch(/var\(--ui-/);
  expect(css).not.toMatch(/var\(--state-/);
  expect(css.replaceAll("#fff ", "")).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  expect(css).not.toMatch(/205, 198, 255/);
  expect(css).toMatch(/var\(--ds-glass\)/);
});

test("openRituals (a commitments card's Open) shows the rituals view and refreshes it", () => {
  const element = document.createElement("div");
  let refreshed = 0;
  const { p } = setup({ rituals: { element, refresh: () => { refreshed++; } } });
  p.openRituals();
  expect(p.view()).toBe("rituals");
  expect(element.hidden).toBe(false);
  expect(refreshed).toBe(1);
});

const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const chatTurns = (p: { root: HTMLElement }): (string | null)[] => [...p.root.querySelectorAll(".pl-chat .turn")].map((t) => t.textContent);

test("after a restart the chat shows the last messages from the daemon, each with its time", async () => {
  const conv = fakeConversation(history(50));
  const { p } = setup({ feed: createConversationFeed({ loadPage: conv.loadPage }) });
  await settle();
  expect(conv.asked).toStrictEqual([undefined]);
  expect(p.hasConversation()).toBe(true);
  p.handleKey({ key: "Enter" });
  await settle();
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-note")).toBeNull();
  const turns = chatTurns(p);
  expect(turns).toHaveLength(30);
  expect(turns.at(-1)).toBe("message 49");
  expect(p.root.querySelectorAll(".pl-chat .feed-row .feed-time")).toHaveLength(30);
});

test("a finished turn shows once: the live prompt and answer give way to the stored ones", async () => {
  const conv = fakeConversation(history(2));
  const { p } = setup({ feed: createConversationFeed({ loadPage: conv.loadPage }) });
  await settle();
  p.requestStarted("plan my day");
  expect(chatTurns(p)).toEqual(["message 0", "message 1", "plan my day"]);
  const at = Date.now();
  conv.all.push({ id: "u", role: "user", content: "plan my day", created_at: at }, { id: "a", role: "assistant", content: "Here is a plan.", created_at: at });
  p.answer("Here is a plan.");
  expect(chatTurns(p)).toEqual(["message 0", "message 1", "plan my day", "Here is a plan."]);
  await settle();
  expect(conv.asked.length).toBeGreaterThanOrEqual(2);
  expect(chatTurns(p)).toEqual(["message 0", "message 1", "plan my day", "Here is a plan."]);
  expect([...p.root.querySelectorAll<HTMLElement>(".pl-chat .feed-row")].map((r) => r.dataset.key).slice(-2)).toEqual(["u", "a"]);
});

test("a turn that ran in the answer card joins the chat once, also after the palette re-reads the daemon", async () => {
  const conv = fakeConversation([]);
  const { p } = setup({ feed: createConversationFeed({ loadPage: conv.loadPage }) });
  await settle();
  const at = Date.now();
  conv.all.push({ id: "u", role: "user", content: "hi", created_at: at }, { id: "a", role: "assistant", content: "hello", created_at: at });
  p.record("hi", "hello");
  p.focus();
  await settle();
  p.handleKey({ key: "Enter" });
  await settle();
  expect(chatTurns(p)).toEqual(["hi", "hello"]);
});

test("an answer the daemon's page brought before it was shown is in the chat once", async () => {
  const conv = fakeConversation(history(2));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const { p } = setup({ feed });
  await feed.loadLatest();
  p.requestStarted("plan my day");
  conv.all.push(
    { id: "u", role: "user", content: "plan my day", created_at: Date.now() },
    { id: "a", role: "assistant", content: "Here is a plan.", created_at: Date.now() },
  );
  await feed.loadLatest();
  p.answer("Here is a plan.");
  expect([...p.root.querySelectorAll(".pl-chat .turn")].map((t) => t.textContent)).toEqual(["message 0", "message 1", "plan my day", "Here is a plan."]);
});

test("an answer equal to an old one still shows when history arrives during the first turn", async () => {
  const old = history(2);
  old[1] = { ...old[1]!, content: "Done." };
  const conv = fakeConversation(old);
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const { p } = setup({ feed });
  p.requestStarted("plan my day");
  await feed.loadLatest();
  p.answer("Done.");
  expect([...p.root.querySelectorAll(".pl-chat .turn")].map((t) => t.textContent)).toEqual(["message 0", "Done.", "plan my day", "Done."]);
});

test("a turn asked outside the palette, brought by the daemon's page before it was recorded, is in the chat once", async () => {
  const conv = fakeConversation(history(2));
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const { p } = setup({ feed });
  await feed.loadLatest();
  p.turnStartedElsewhere();
  conv.all.push(
    { id: "u", role: "user", content: "plan my day", created_at: Date.now() },
    { id: "a", role: "assistant", content: "Here is a plan.", created_at: Date.now() },
  );
  await feed.loadLatest();
  p.record("plan my day", "Here is a plan.");
  expect(feed.messages().map((m) => m.text)).toEqual(["message 0", "message 1", "plan my day", "Here is a plan."]);
  p.turnStartedElsewhere();
  p.record("plan my day", "Here is a plan.");
  expect(feed.messages().map((m) => m.text)).toEqual(["message 0", "message 1", "plan my day", "Here is a plan.", "plan my day", "Here is a plan."]);
});

test("after a failed first load, a turn asked outside the palette and brought by the daemon's page is in the chat once, and asked again it is there twice", async () => {
  const conv = fakeConversation([
    { id: "old-u", role: "user", content: "plan my day", created_at: 1 },
    { id: "old-a", role: "assistant", content: "Here is a plan.", created_at: 2 },
  ]);
  conv.down = true;
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const { p } = setup({ feed });
  await settle();
  expect(feed.loaded()).toBe(false);
  p.turnStartedElsewhere();
  conv.down = false;
  conv.all.push(
    { id: "u", role: "user", content: "plan my day", created_at: Date.now() },
    { id: "a", role: "assistant", content: "Here is a plan.", created_at: Date.now() },
  );
  await feed.loadLatest();
  p.record("plan my day", "Here is a plan.");
  const turn = ["plan my day", "Here is a plan."];
  expect(feed.messages().map((m) => m.text)).toEqual([...turn, ...turn]);
  p.turnStartedElsewhere();
  p.record("plan my day", "Here is a plan.");
  expect(feed.messages().map((m) => m.text)).toEqual([...turn, ...turn, ...turn]);
});

test("after a failed first load, a turn asked outside the palette still shows when only an older equal one is stored", async () => {
  const conv = fakeConversation([
    { id: "old-u", role: "user", content: "plan my day", created_at: 1 },
    { id: "old-a", role: "assistant", content: "Here is a plan.", created_at: 2 },
  ]);
  conv.down = true;
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const { p } = setup({ feed });
  await settle();
  p.turnStartedElsewhere();
  conv.down = false;
  await feed.loadLatest();
  p.record("plan my day", "Here is a plan.");
  expect(feed.messages().map((m) => m.text)).toEqual(["plan my day", "Here is a plan.", "plan my day", "Here is a plan."]);
});

test("after a failed first load, an answer to a typed question brought by the daemon's page before it was shown is in the chat once", async () => {
  const conv = fakeConversation([]);
  conv.down = true;
  const feed = createConversationFeed({ loadPage: conv.loadPage });
  const { p } = setup({ feed });
  await settle();
  p.requestStarted("plan my day");
  await settle();
  conv.down = false;
  conv.all.push(
    { id: "u", role: "user", content: "plan my day", created_at: Date.now() },
    { id: "a", role: "assistant", content: "Here is a plan.", created_at: Date.now() },
  );
  await feed.loadLatest();
  p.answer("Here is a plan.");
  expect(chatTurns(p)).toEqual(["plan my day", "Here is a plan."]);
});

function tasksPanel(on: boolean) {
  const calls: string[] = [];
  let inThread = false;
  let events: PanelEvents | undefined;
  const panel: TasksPanel = {
    element: document.createElement("section"),
    footer: document.createElement("div"),
    chosen: () => "1",
    tell: (text) => { calls.push(`tell ${text}`); },
    on: () => on,
    check: async () => on,
    open: (id, e) => { events = e; inThread = id !== undefined; calls.push(`open ${id ?? "list"}`); e.moved(); },
    pause: () => {},
    resume: () => { calls.push("resume"); },
    refresh: async () => {},
    inThread: () => inThread,
    back: () => { const was = inThread; inThread = false; if (was) events?.moved(); return was; },
    filter: (text) => { calls.push(`filter ${text}`); },
    move: (step) => { calls.push(`move ${step}`); },
    enter: async (text) => { calls.push(`enter ${text}`); return inThread; },
  };
  return { panel, calls, gone: () => events?.gone() };
}

test("Tasks is in the root only when tasks are on, and opens its section", () => {
  expect(setup({ tasks: { panel: tasksPanel(false).panel, showSmallWindow: () => {} } }).ids()).not.toContain("tasks");
  host?.remove();
  const t = tasksPanel(true);
  const { p, ids, type } = setup({ tasks: { panel: t.panel, showSmallWindow: () => {} } });
  expect(ids()).toContain("tasks");
  type("tasks");
  p.handleKey({ key: "ArrowDown" });
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("tasks");
  expect(p.input.placeholder).toBe("Search tasks…");
  type("trip");
  p.handleKey({ key: "ArrowDown" });
  expect(t.calls).toEqual(["open list", "filter trip", "move 1"]);
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("root");
});

test("in a task the field writes to that task, and Escape goes back one step at a time", async () => {
  const t = tasksPanel(true);
  const { p, asked, type } = setup({ tasks: { panel: t.panel, showSmallWindow: () => {} } });
  p.openTasks("a-task");
  expect(p.input.placeholder).toBe("Add something to this task…");
  type("also the price");
  p.handleKey({ key: "Enter" });
  await Promise.resolve();
  await Promise.resolve();
  expect(t.calls.at(-1)).toBe("enter also the price");
  expect(asked).toEqual([]);
  expect(p.input.value).toBe("");
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("tasks");
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("root");
});

test("the list of tasks can bring up the small window, and tasks switched off close the section", () => {
  const t = tasksPanel(true);
  let shown = 0;
  const { p } = setup({ tasks: { panel: t.panel, showSmallWindow: () => { shown += 1; } } });
  p.openTasks();
  p.handleKey({ key: "k", metaKey: true });
  p.root.querySelector<HTMLElement>("#pl-actions-window")?.click();
  expect(shown).toBe(1);
  t.gone();
  expect(p.view()).toBe("root");
});

test("words typed for a task never end up in the conversation when a question fails or voice asks one", () => {
  const t = tasksPanel(true);
  const { p, asked, type } = setup({ tasks: { panel: t.panel, showSmallWindow: () => {} } });
  p.openTasks("a-task");
  type("a note for the task");
  p.requestStarted("spoken question", true);
  p.failed("The model did not answer.");
  expect(t.calls.at(-1)).toBe("tell The model did not answer.");
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("tasks");
  expect(asked).toEqual([]);
});

test("bringing the palette up rebuilds its rows only when tasks were turned on or off", async () => {
  let known = false;
  let real = false;
  const panel: TasksPanel = { ...tasksPanel(false).panel, on: () => known, check: async () => (known = real) };
  const { p, ids } = setup({ tasks: { panel, showSmallWindow: () => {} } });
  const row = p.root.querySelector(".pl-item");
  const focus = async (): Promise<void> => { p.focus(); for (let i = 0; i < 5; i++) await Promise.resolve(); };
  await focus();
  expect(row?.isConnected).toBe(true);
  real = true;
  await focus();
  expect(ids()).toContain("tasks");
  expect(row?.isConnected).toBe(false);
});

test("the chosen row of the list is told to a screen reader", () => {
  const { p } = setup({ tasks: { panel: tasksPanel(true).panel, showSmallWindow: () => {} } });
  p.openTasks();
  p.handleKey({ key: "ArrowDown" });
  expect(p.input.getAttribute("aria-activedescendant")).toBe("tk-row-1");
});

test("⌘K on a task opens it in its own small window", () => {
  const own: string[] = [];
  const { p } = setup({ tasks: { panel: tasksPanel(true).panel, showSmallWindow: () => {}, openWindow: (id) => own.push(id) } });
  p.openTasks("a-task");
  p.handleKey({ key: "k", metaKey: true });
  p.root.querySelector<HTMLElement>("#pl-actions-own-window")?.click();
  expect(own).toEqual(["1"]);
});

test("a question asked by voice over an empty field of Tasks is shown in the conversation", () => {
  const { p } = setup({ tasks: { panel: tasksPanel(true).panel, showSmallWindow: () => {} } });
  p.openTasks();
  p.requestStarted("spoken question", true);
  expect(p.view()).toBe("chat");
});
