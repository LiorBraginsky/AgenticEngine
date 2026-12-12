import { test, expect, afterEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ASK_NOTE, createPalette, NEW_CONVERSATION_BUSY_NOTE, NEW_CONVERSATION_NOTE, type PaletteCommand, type PaletteDeps } from "./palette.js";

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

test("Continue conversation appears once there is a chat and returns to it", () => {
  const { p, ids } = setup();
  p.requestStarted("q");
  p.answer("a");
  p.handleKey({ key: "Escape" });
  expect(ids()[1]).toBe("continue");
  p.handleKey({ key: "ArrowDown" });
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("chat");
});

test("⌘K opens actions; arrows + Enter run one; Esc closes the panel first", () => {
  const { p, commands } = setup();
  p.handleKey({ key: "k", metaKey: true });
  const panel = p.root.querySelector<HTMLElement>(".pl-actions")!;
  expect(panel.hidden).toBe(false);
  p.handleKey({ key: "Escape" });
  expect(panel.hidden).toBe(true);
  expect(commands).toEqual([]); // Esc closed the panel, did not hide
  p.handleKey({ key: "k", metaKey: true });
  const titles = [...panel.querySelectorAll(".pl-action-title")].map((t) => t.textContent);
  const i = titles.indexOf("Open Settings");
  for (let n = 0; n < i; n++) p.handleKey({ key: "ArrowDown" });
  p.handleKey({ key: "Enter" });
  expect(commands).toEqual(["settings"]);
  expect(panel.hidden).toBe(true);
});

test("shortcuts: ⌘N new (clears the chat, shows the empty one), ⌘, settings; ⌘. does nothing", () => {
  const { p, commands } = setup();
  p.requestStarted("q");
  p.answer("a");
  p.handleKey({ key: "n", metaKey: true });
  expect(p.hasConversation()).toBe(false);
  expect(p.view()).toBe("chat");
  expect(p.root.querySelectorAll(".pl-chat .turn").length).toBe(0);
  expect(p.root.querySelector(".pl-note")?.textContent).toBe(NEW_CONVERSATION_NOTE);
  // Live test 2026-12-10: no look-switch hotkey; the look changes only in Settings.
  expect(p.handleKey({ key: ".", metaKey: true })).toBe(false);
  p.handleKey({ key: ",", metaKey: true });
  expect(commands).toEqual(["new", "settings"]);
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

test("a failure from the root view (no request started) is still shown", () => {
  const { p } = setup();
  expect(p.view()).toBe("root");
  p.failed("Can't reach the Engine.");
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-error")!.textContent).toBe("Can't reach the Engine.");
});

test("no new conversation while a request runs, and the palette says why", () => {
  const { p, commands, setBusy } = setup();
  p.requestStarted("hello");
  setBusy(true);
  p.handleKey({ key: "n", metaKey: true });
  expect(commands).toEqual([]);
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-note")?.textContent).toBe(NEW_CONVERSATION_BUSY_NOTE);
  // The busy note leaves a half-typed follow-up alone and goes once the answer is in.
  p.input.value = "and then?";
  p.handleKey({ key: "n", metaKey: true });
  expect(p.input.value).toBe("and then?");
  p.answer("hi");
  expect(p.root.querySelector(".pl-note")).toBeNull();
  setBusy(false);
  p.handleKey({ key: "n", metaKey: true });
  expect(commands).toEqual(["new"]);
  expect(p.view()).toBe("chat");
  expect(p.hasConversation()).toBe(false);
  expect(p.root.querySelector(".pl-note")?.textContent).toBe(NEW_CONVERSATION_NOTE);
});

test("New conversation from the command list (nothing asked yet) visibly opens a fresh chat", () => {
  // Lior, live test 2026-12-10: clicking it on the command list changed nothing on screen.
  const { p, commands, type, ids } = setup();
  expect(p.view()).toBe("root");
  type("new");
  expect(ids()).toContain("new");
  p.root.querySelector<HTMLElement>('.pl-item[data-id="new"]')!.click();
  expect(commands).toEqual(["new"]);
  expect(p.view()).toBe("chat");
  expect(p.input.value).toBe("");
  expect(p.root.querySelector(".pl-note")?.textContent).toBe(NEW_CONVERSATION_NOTE);
  // Asking from here starts the conversation and the note goes.
  p.requestStarted("hi");
  expect(p.root.querySelector(".pl-note")).toBeNull();
  // Esc goes back to the command list as usual.
  p.answer("hello");
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("root");
});

test("Ask Engine with nothing typed opens the chat, ready to type, and keeps the conversation", () => {
  // Lior, live test 2026-12-12: clicking it (or Enter on it) with an empty field did nothing.
  const { p, asked, commands } = setup();
  p.root.querySelector<HTMLElement>('.pl-item[data-id="ask"]')!.click();
  expect(asked).toEqual([]);
  expect(commands).toEqual([]); // not a new conversation
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-note")?.textContent).toBe(ASK_NOTE);
  expect(document.activeElement).toBe(p.input);
  // Typing there and Enter asks.
  p.input.value = "hi";
  p.handleKey({ key: "Enter" });
  expect(asked).toEqual(["hi"]);
  p.requestStarted("hi");
  p.answer("hello");
  // With a conversation: Enter on the empty command list shows it, with no note over it.
  p.handleKey({ key: "Escape" });
  expect(p.view()).toBe("root");
  p.handleKey({ key: "Enter" });
  expect(p.view()).toBe("chat");
  expect(p.hasConversation()).toBe(true);
  expect(p.root.querySelector(".pl-note")).toBeNull();
  expect([...p.root.querySelectorAll(".turn")].map((t) => t.textContent)).toEqual(["hi", "hello"]);
});

test("main.ts resetting the palette inside onCommand('new') does not hide the fresh chat", () => {
  const ref: { p?: ReturnType<typeof createPalette> } = {};
  const { p } = setup({ onCommand: (c) => { if (c === "new") ref.p?.reset(); } });
  ref.p = p;
  p.handleKey({ key: "n", metaKey: true });
  expect(p.view()).toBe("chat");
  expect(p.root.querySelector(".pl-note")?.textContent).toBe(NEW_CONVERSATION_NOTE);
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
  const act = p.root.querySelector<HTMLElement>('.pl-action[aria-selected="true"]')!;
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
  p.failed("Can't reach the Engine."); // the same error again is still a change, so it is read
  expect(live.textContent).not.toBe(before);
  p.reset();
  expect(live.textContent).toBe("");
});

// ── Redesign v1 (board R-PAL): monochrome line icons, keycaps, no legacy tokens ──
const keysIn = (e: Element | null): string[] => [...(e?.querySelectorAll("kbd.ds-key") ?? [])].map((k) => k.textContent ?? "");

test("R-PAL: every command row has a monochrome line icon and keycaps per key", () => {
  const { p } = setup();
  const rows = [...p.root.querySelectorAll<HTMLElement>(".pl-item")];
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    const ic = r.querySelector(".pl-icon");
    expect(ic?.querySelector("svg.ds-icon")).not.toBeNull();
    expect(ic?.textContent).toBe(""); // no emoji or glyph text
  }
  const row = (id: string): HTMLElement | null => p.root.querySelector(`.pl-item[data-id="${id}"]`);
  expect(keysIn(row("settings"))).toEqual(["⌘", ","]);
  expect(keysIn(row("new"))).toEqual(["⌘", "N"]);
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
  const acts = [...p.root.querySelectorAll<HTMLElement>(".pl-action")];
  expect(acts.length).toBeGreaterThan(0);
  for (const a of acts) expect(a.querySelector("svg.ds-icon")).not.toBeNull();
  expect(keysIn(p.root.querySelector('.pl-action[data-id="copy"]'))).toEqual(["⌘", "⇧", "C"]);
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
