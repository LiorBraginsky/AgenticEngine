import { expect, test } from "bun:test";
import type { RuleEditRequest } from "@agentic/contracts";
import { mountRulesPanel } from "./settings-panel.js";

function setup(first: string, unused = 0) {
  let file = first;
  let down = false;
  let held: (() => void) | undefined;
  const posted: RuleEditRequest[] = [];
  const root = document.createElement("section");
  root.hidden = true;
  document.body.append(root);
  const fetchFn = async (_url: string, init?: RequestInit): Promise<Response> => {
    if (down) throw new Error("offline");
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string) as RuleEditRequest;
      posted.push(body);
      if (held !== undefined) await new Promise<void>((go) => { held = go; });
      if (body.before !== file) return Response.json({ error: "changed" }, { status: 409 });
      file = body.text;
    }
    return Response.json({ text: file, unused, notices: [] });
  };
  const panel = mountRulesPanel(root, { fetchFn, baseUrl: "http://127.0.0.1:4321", token: "t" });
  const field = root.querySelector("textarea")!;
  const buttons = (): (string | null)[] => [...root.querySelectorAll("button")].map((b) => b.textContent);
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
  return {
    root, panel, field, posted, buttons, settle,
    file: () => file,
    setFile: (text: string) => { file = text; },
    setDown: (v: boolean) => { down = v; },
    hold: () => { held = () => undefined; },
    release: () => { held?.(); held = undefined; },
    note: () => root.querySelector('[role="status"]')!.textContent,
    type(text: string) {
      field.value = text;
      field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    },
    key: (init: KeyboardEventInit) => field.dispatchEvent(new window.KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }) as unknown as Event),
    async press(name: string) {
      [...root.querySelectorAll("button")].find((b) => b.textContent === name)!.click();
      await settle();
    },
  };
}

test("the file is one text in one field, and an empty one says what goes there", async () => {
  const t = setup("# How I like it\n\n- Be brief.\n<img src=x>\n");
  await t.panel.refresh();
  expect([t.root.hidden, t.field.value, t.root.querySelector("img"), t.note(), t.buttons()]).toEqual([false, "# How I like it\n\n- Be brief.\n<img src=x>\n", null, "", []]);
  const empty = setup("");
  await empty.panel.refresh();
  expect([empty.field.value, empty.field.placeholder]).toEqual(["", "No rules yet. For example: Always include prices when you compare apps."]);
});

test("Save sends the whole text with the one it started from; the same text is not sent", async () => {
  const t = setup("One\n");
  await t.panel.refresh();
  t.type("One\nTwo");
  expect([t.note(), t.buttons()]).toEqual(["Not saved yet.", ["Cancel", "Save"]]);
  await t.press("Save");
  expect([t.posted, t.file(), t.note(), t.buttons()]).toEqual([[{ before: "One\n", text: "One\nTwo" }], "One\nTwo", "Saved.", []]);
  t.key({ key: "Enter", metaKey: true });
  await t.settle();
  expect(t.posted).toHaveLength(1);
  t.type("");
  t.key({ key: "Enter", metaKey: true });
  await t.settle();
  expect([t.file(), t.note()]).toEqual(["", "Saved."]);
});

test("Cancel brings the saved text back, Escape and Enter keep what is typed", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("One and more");
  expect([t.key({ key: "Escape" }), t.key({ key: "Enter" }), t.field.value, t.posted]).toEqual([true, true, "One and more", []]);
  await t.press("Cancel");
  expect([t.field.value, t.note(), t.buttons()]).toEqual(["One", "", []]);
});

test("a rule told meanwhile shows in an untouched field, and never takes the place of typed text", async () => {
  const t = setup("One\n");
  await t.panel.refresh();
  t.setFile("One\n- Told\n");
  await t.panel.refresh();
  expect(t.field.value).toBe("One\n- Told\n");
  t.type("Mine");
  await t.panel.refresh();
  expect([t.field.value, t.note()]).toEqual(["Mine", "Not saved yet."]);
  t.setFile("One\n- Told\n- Again\n");
  await t.panel.refresh();
  expect([t.field.value, t.note(), t.buttons()]).toEqual(["Mine", "Rules changed meanwhile. Your text is not saved yet.", ["Use the newer text", "Save mine"]]);
  t.key({ key: "Enter", metaKey: true });
  await t.settle();
  expect([t.file(), t.field.value]).toEqual(["One\n- Told\n- Again\n", "Mine"]);
  await t.press("Use the newer text");
  expect([t.field.value, t.note()]).toEqual(["One\n- Told\n- Again\n", ""]);
});

test("a save over a text that changed is refused first, and Save mine then saves it", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("Mine");
  t.setFile("One\n- Told\n");
  await t.press("Save");
  expect([t.file(), t.field.value, t.note()]).toEqual(["One\n- Told\n", "Mine", "Rules changed meanwhile. Your text is not saved yet."]);
  await t.press("Save mine");
  expect([t.file(), t.note(), t.posted.at(-1)]).toEqual(["Mine", "Saved.", { before: "One\n- Told\n", text: "Mine" }]);
});

test("a text over the limit cannot be saved, and one from the file says what is not used", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("x".repeat(10_001));
  expect([t.note(), t.root.querySelector<HTMLButtonElement>("button:last-child")!.disabled]).toEqual(["Not saved yet. The text is too long.", true]);
  expect(t.root.textContent).toContain("10,001 of 10,000 characters, 1 too many");
  t.key({ key: "Enter", metaKey: true });
  await t.settle();
  expect([t.posted, t.field.value.length]).toEqual([[], 10_001]);
  const long = setup(`${"x".repeat(9_999)}\n${"y".repeat(50)}`, 51);
  await long.panel.refresh();
  expect([long.field.value.length, long.note()]).toEqual([10_050, "Engine does not use the last 51 characters. Make the text shorter."]);
});

test("leaving keeps the unsaved text, and coming back says that it is not saved", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("One and more");
  t.panel.leave();
  expect(t.root.hidden).toBe(true);
  await t.panel.refresh();
  expect([t.root.hidden, t.field.value, t.note()]).toEqual([false, "One and more", "Not saved yet."]);
  t.panel.leave();
  t.setFile("One\n- Told\n");
  await t.panel.refresh();
  expect([t.field.value, t.note()]).toEqual(["One and more", "Rules changed meanwhile. Your text is not saved yet."]);
});

test("what is typed while a save is on its way stays, and is not called saved", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.hold();
  t.type("Two");
  await t.press("Save");
  expect([t.note(), t.buttons()]).toEqual(["Saving…", []]);
  t.type("Two and more");
  t.key({ key: "Enter", metaKey: true });
  await t.panel.refresh();
  t.release();
  await t.settle();
  expect([t.posted.length, t.file(), t.field.value, t.note()]).toEqual([1, "Two", "Two and more", "Not saved yet."]);
  await t.press("Save");
  expect([t.file(), t.note()]).toEqual(["Two and more", "Saved."]);
});

test("when Engine does not answer, the page offers another try and typed text stays", async () => {
  const t = setup("One");
  t.setDown(true);
  await t.panel.refresh();
  expect([t.note(), t.buttons(), t.field.closest<HTMLElement>("[hidden]") !== null]).toEqual(["I couldn't read your rules.", ["Try again"], true]);
  t.setDown(false);
  await t.press("Try again");
  expect([t.field.value, t.field.closest("[hidden]"), t.buttons()]).toEqual(["One", null, []]);
  t.type("Two");
  t.setDown(true);
  await t.press("Save");
  expect([t.field.value, t.note(), t.buttons()]).toEqual(["Two", "That didn't work. Your text is not saved yet.", ["Cancel", "Save"]]);
  await t.panel.refresh();
  expect([t.field.value, t.note(), t.field.closest("[hidden]")]).toEqual(["Two", "I couldn't read your rules. Your text is not saved yet.", null]);
  t.setDown(false);
  await t.press("Try again");
  await t.press("Save");
  expect([t.file(), t.note()]).toEqual(["Two", "Saved."]);
});
