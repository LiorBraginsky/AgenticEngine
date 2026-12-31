import { expect, test } from "bun:test";
import type { RuleEditRequest } from "@agentic/contracts";
import { mountRulesPanel } from "./settings-panel.js";

function setup(first: string, unused = 0) {
  let file = first;
  let down = false;
  let status: number | undefined;
  let late = false;
  let reads: (() => void)[] | undefined;
  let held: (() => void) | undefined;
  const posted: RuleEditRequest[] = [];
  const root = document.createElement("section");
  root.hidden = true;
  document.body.append(root);
  const fetchFn = async (_url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method !== "POST" && reads !== undefined) await new Promise<void>((go) => { reads!.push(go); });
    if (down) throw new Error("offline");
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string) as RuleEditRequest;
      posted.push(body);
      if (held !== undefined) await new Promise<void>((go) => { held = go; });
      if (body.before !== file) return Response.json({ error: "changed" }, { status: 409 });
      if (status !== undefined) return Response.json({ error: "too_large" }, { status });
      file = body.text;
      if (late) throw new Error("timed out");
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
    setStatus: (v: number | undefined) => { status = v; },
    setLate: (v: boolean) => { late = v; },
    holdReads: () => { reads = []; },
    releaseReads: () => { for (const go of reads ?? []) go(); reads = undefined; },
    news: () => { const n = root.querySelector<HTMLElement>('[aria-label="New in the rules"]')!; return n.closest("[hidden]") === null ? n.textContent : null; },
    button: (name: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === name)!,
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
  expect([t.field.value, t.note(), t.buttons()]).toEqual(["Mine", "Rules changed meanwhile. Your text is not saved yet.", ["Use the newer text", "Save both"]]);
  t.key({ key: "Enter", metaKey: true });
  await t.settle();
  expect([t.file(), t.field.value]).toEqual(["One\n- Told\n- Again\n", "Mine"]);
  await t.press("Use the newer text");
  expect([t.field.value, t.note()]).toEqual(["One\n- Told\n- Again\n", ""]);
});

test("a save over a text that changed is refused first, shows what is new, and Save both then saves the typed text and the new lines", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("Mine");
  t.setFile("One\n- Told\n");
  await t.press("Save");
  expect([t.file(), t.field.value, t.note()]).toEqual(["One\n- Told\n", "Mine", "Rules changed meanwhile. Your text is not saved yet."]);
  expect(t.news()).toBe("- Told");
  await t.press("Save both");
  expect([t.file(), t.field.value, t.note(), t.news()]).toEqual(["Mine\n- Told\n", "Mine\n- Told\n", "Saved.", null]);
  expect(t.posted.at(-1)).toEqual({ before: "One\n- Told\n", text: "Mine\n- Told\n" });
});

test("only the new lines are shown and added, once each, also when the rules change again before the save", async () => {
  const t = setup("# Mine\n\nOne\nTwo\n");
  await t.panel.refresh();
  t.type("# Mine\n\nTwo\nThree\n");
  t.setFile("# Mine\n\nOne, by hand\nTwo\n\nThree\n- Told\n");
  await t.panel.refresh();
  expect(t.news()).toBe("One, by hand\n- Told");
  t.setFile("# Mine\n\nOne, by hand\nTwo\n\nThree\n- Told\n- Again\n");
  await t.press("Save both");
  expect([t.field.value, t.news()]).toEqual(["# Mine\n\nTwo\nThree\nOne, by hand\n- Told\n", "- Again"]);
  await t.press("Save both");
  expect([t.file(), t.note()]).toEqual(["# Mine\n\nTwo\nThree\nOne, by hand\n- Told\n- Again\n", "Saved."]);
});

test("when both texts do not fit, the page says how much is over, and nothing is sent until they do", async () => {
  const t = setup("One\n");
  await t.panel.refresh();
  t.type("x".repeat(9_995));
  t.setFile("One\n- Told\n");
  await t.panel.refresh();
  expect([t.note(), t.button("Save both").disabled]).toEqual(["Rules changed meanwhile. Both texts together are 3 characters too long. Your text is not saved yet.", true]);
  t.type("x".repeat(9_992));
  expect([t.note(), t.button("Save both").disabled]).toEqual(["Rules changed meanwhile. Your text is not saved yet.", false]);
  await t.press("Save both");
  expect(t.file()).toBe(`${"x".repeat(9_992)}\n- Told\n`);
});

test("when lines were only taken out, there is nothing new to show and the typed text can be saved", async () => {
  const t = setup("One\n- Told\n");
  await t.panel.refresh();
  t.type("One\n- Told\nMine\n");
  t.setFile("One\n");
  await t.panel.refresh();
  expect([t.note(), t.news(), t.buttons()]).toEqual(["Rules changed meanwhile. No new line is missing in your text. Your text is not saved yet.", null, ["Use the newer text", "Save my text"]]);
  await t.press("Save my text");
  expect([t.file(), t.note()]).toEqual(["One\n- Told\nMine\n", "Saved."]);
});

test("Use the newer text can be taken back until the next edit, and what is new is shown again", async () => {
  const t = setup("One\n");
  await t.panel.refresh();
  t.type("Mine");
  t.setFile("One\n- Told\n");
  await t.panel.refresh();
  await t.press("Use the newer text");
  await t.panel.refresh();
  expect([t.field.value, t.buttons()]).toEqual(["One\n- Told\n", ["Put my text back"]]);
  await t.press("Put my text back");
  expect([t.field.value, t.news(), t.buttons()]).toEqual(["Mine", "- Told", ["Use the newer text", "Save both"]]);
  await t.press("Use the newer text");
  t.type("One\n- Told\nMore");
  expect(t.buttons()).toEqual(["Cancel", "Save"]);
  await t.press("Cancel");
  expect([t.field.value, t.buttons()]).toEqual(["One\n- Told\n", []]);
});

test("Cancel after a save that failed but arrived late reads the file again", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("Two");
  t.setLate(true);
  await t.press("Save");
  expect([t.file(), t.note()]).toEqual(["Two", "That didn't work. Your text is not saved yet."]);
  t.type("Two and more");
  await t.press("Cancel");
  expect([t.field.value, t.note(), t.buttons()]).toEqual(["Two", "", []]);
});

test("a request that is too large says that the text is too long", async () => {
  const t = setup("x".repeat(1024 * 1024), 1024 * 1024);
  await t.panel.refresh();
  t.type("Short");
  t.setStatus(413);
  await t.press("Save");
  expect([t.field.value, t.note()]).toEqual(["Short", "Not saved yet. The saved text is too long to change here. Make it shorter in the file rules.md first."]);
});

test("a read that fails while a save is on its way does not take the place of Saving, and no second save goes out", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("Two");
  t.holdReads();
  const read = t.panel.refresh();
  t.hold();
  await t.press("Save");
  t.setDown(true);
  t.releaseReads();
  await read;
  await t.panel.refresh();
  expect([t.note(), t.buttons()]).toEqual(["Saving…", []]);
  t.key({ key: "Enter", metaKey: true });
  await t.settle();
  t.setDown(false);
  t.release();
  await t.settle();
  expect([t.posted.length, t.file(), t.note()]).toEqual([1, "Two", "Saved."]);
});

test("a save that is refused after the page was left does not open it again", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.type("Mine");
  t.setFile("One\n- Told");
  t.hold();
  await t.press("Save");
  t.panel.leave();
  t.release();
  await t.settle();
  expect(t.root.hidden).toBe(true);
  await t.panel.refresh();
  expect([t.field.value, t.news()]).toEqual(["Mine", "- Told"]);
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
  t.button("Try again").focus();
  await t.press("Try again");
  expect([t.field.value, t.field.closest("[hidden]") === null, t.buttons(), document.activeElement === t.field]).toEqual(["One", true, [], true]);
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

test("a read that fails after the rules were shown keeps the field and the caret in it", async () => {
  const t = setup("One");
  await t.panel.refresh();
  t.field.focus();
  t.setDown(true);
  await t.panel.refresh();
  expect([t.field.closest("[hidden]") === null, document.activeElement === t.field, t.note(), t.buttons()]).toEqual([true, true, "I couldn't read your rules. This is the text from before.", ["Try again"]]);
  t.type("One and more");
  expect([t.field.value, t.buttons()]).toEqual(["One and more", ["Cancel", "Save"]]);
});
