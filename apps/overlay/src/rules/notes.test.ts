import { expect, test } from "bun:test";
import type { RuleAnswerRequest, RuleNote, RuleNotice, SettingChange } from "@agentic/contracts";
import type { RulesResult } from "./api.js";
import { NOTIFICATION_MS } from "../ui/index.js";
import { createRuleNotes, DONE_NOTE_MS, SAVED_NOTE_MS } from "./notes.js";

const ok: RulesResult = { kind: "ok", view: { rules: [], unused: 0, notices: [] } };
const notice = (kind: RuleNote["kind"] = "saved"): RuleNotice => ({ id: crypto.randomUUID(), kind, text: "Always include <b>prices</b>." });

function setup(reply: () => Promise<RulesResult> = () => Promise.resolve(ok)) {
  const sent: RuleAnswerRequest[] = [];
  const timers = new Map<number, { run: () => void; ms: number }>();
  let n = 0;
  let emptied = 0;
  const notes = createRuleNotes({
    answer: (body) => { sent.push(body); return reply(); },
    onEmpty: () => { emptied++; },
    timers: { set: (run, ms) => { timers.set(++n, { run, ms }); return n; }, clear: (t) => { timers.delete(t as number); } },
  });
  document.body.append(notes.element);
  const press = (label: string): void => [...notes.element.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label)!.click();
  const waits = (): number[] => [...timers.values()].map((t) => t.ms);
  const elapse = (): void => { for (const [id, t] of [...timers]) { timers.delete(id); t.run(); } };
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  const hover = (type: "mouseenter" | "mouseleave" | "focusin" | "focusout"): void => { notes.element.querySelector(".rule-note")!.dispatchEvent(new window.Event(type) as unknown as Event); };
  return { notes, sent, press, waits, elapse, settle, hover, emptied: () => emptied, text: () => notes.element.textContent };
}

test("a saved rule shows its words as plain text and leaves by itself after ten seconds", () => {
  const t = setup();
  expect(t.notes.element.hidden).toBe(true);
  t.notes.add([notice()]);
  expect(t.notes.element.hidden).toBe(false);
  expect(t.text()).toContain("Saved as a ruleAlways include <b>prices</b>.");
  expect(t.waits()).toStrictEqual([SAVED_NOTE_MS]);
  t.elapse();
  expect(t.notes.element.hidden).toBe(true);
  expect(t.emptied()).toBe(1);
  expect(t.sent).toHaveLength(0);
});

test("the card stays while the pointer or the keyboard is on it", () => {
  const t = setup();
  t.notes.add([notice()]);
  t.hover("mouseenter");
  expect(t.waits()).toHaveLength(0);
  t.hover("focusin");
  t.hover("mouseleave");
  expect(t.waits()).toHaveLength(0);
  t.hover("focusout");
  expect(t.waits()).toStrictEqual([SAVED_NOTE_MS]);
});

test.each(["Undo", "Only this time"])("%s takes the rule back once and says so", async (label) => {
  const t = setup();
  const n = notice();
  t.notes.add([n]);
  t.press(label);
  t.press(label);
  expect(t.waits()).toHaveLength(0);
  await t.settle();
  expect(t.sent).toStrictEqual([{ id: n.id, answer: "remove" }]);
  expect(t.text()).toBe("Rule removed.Always include <b>prices</b>.");
  expect(t.waits()).toStrictEqual([DONE_NOTE_MS]);
  t.elapse();
  expect(t.notes.empty).toBe(true);
});

test("an undo that did not work says so and can be pressed again", async () => {
  let reply: RulesResult = { kind: "refused", reason: "failed" };
  const t = setup(() => Promise.resolve(reply));
  t.notes.add([notice()]);
  t.press("Undo");
  await t.settle();
  expect(t.text()).toContain("That didn't work. Try again.");
  reply = { kind: "refused", reason: "gone" };
  t.press("Undo");
  await t.settle();
  expect(t.sent).toHaveLength(2);
  expect(t.text()).toContain("This rule is no longer there.");
});

test("a question waits for its button for as long as it takes", async () => {
  const t = setup();
  const n = notice("ask");
  t.notes.add([n]);
  expect(t.text()).toContain("Save this rule?");
  expect(t.waits()).toHaveLength(0);
  t.press("Save");
  await t.settle();
  expect(t.sent).toStrictEqual([{ id: n.id, answer: "save" }]);
  expect(t.text()).toContain("Rule saved.");
});

test("closing a question is a no, closing a saved rule keeps it", async () => {
  const t = setup();
  const n = notice("ask");
  t.notes.add([n]);
  t.press("Close");
  await t.settle();
  expect(t.sent).toStrictEqual([{ id: n.id, answer: "remove" }]);
  t.notes.add([notice()]);
  t.press("Close");
  await t.settle();
  expect(t.sent).toHaveLength(1);
  expect(t.notes.empty).toBe(true);
  expect(t.emptied()).toBe(2);
});

test("a rule that could not be saved offers to try again", async () => {
  const t = setup();
  const n = notice("failed");
  t.notes.add([n]);
  expect(t.text()).toContain("I couldn't save that rule.");
  t.press("Try again");
  await t.settle();
  expect(t.sent).toStrictEqual([{ id: n.id, answer: "save" }]);
});

test("a card built elsewhere sits among the notes until it leaves; nothing is added when there is nothing to show", async () => {
  const t = setup();
  expect(await t.notes.addCard("a", () => Promise.resolve(null))).toBe(false);
  expect(t.notes.element.hidden).toBe(true);
  let leave = (): void => {};
  const card = document.createElement("div");
  expect(await t.notes.addCard("a", (l) => { leave = l; return Promise.resolve(card); })).toBe(true);
  expect(t.notes.element.hidden).toBe(false);
  expect(await t.notes.addCard("a", () => Promise.resolve(document.createElement("div")))).toBe(true);
  expect(t.notes.element.childElementCount).toBe(1);
  const before = t.emptied();
  leave();
  leave();
  expect(t.notes.element.hidden).toBe(true);
  expect(t.emptied()).toBe(before + 1);
});

const change = (): SettingChange => ({ id: crypto.randomUUID(), kind: "change", text: "Add <b>Polish</b> to your languages", detail: "Its voice will download, 497 MB.", accept: "Add", refuse: "Don't add", done: "Polish added" });

test("a change of settings waits for its button; then one short line stays for a moment and leaves", async () => {
  const t = setup();
  const n = change();
  t.notes.add([n]);
  expect(t.text()).toBe("Change this setting?Add <b>Polish</b> to your languagesIts voice will download, 497 MB.Don't addAdd");
  expect(t.waits()).toHaveLength(0);
  t.press("Add");
  await t.settle();
  expect(t.sent).toStrictEqual([{ id: n.id, answer: "save" }]);
  expect(t.text()).toBe("Polish added");
  expect(t.notes.element.querySelector("button")).toBeNull();
  expect(t.waits()).toStrictEqual([NOTIFICATION_MS]);
  t.elapse();
  expect(t.notes.empty).toBe(true);
  expect(t.emptied()).toBe(1);
});

test("a change that is already on the screen is not drawn twice", () => {
  const t = setup();
  const n = change();
  t.notes.add([n]);
  t.notes.add([n]);
  expect(t.notes.element.childElementCount).toBe(1);
});

test.each(["Don't add", "Close"])("%s refuses the change and the card leaves at once", async (label) => {
  const t = setup();
  const n = change();
  t.notes.add([n]);
  t.press(label);
  await t.settle();
  expect(t.sent).toStrictEqual([{ id: n.id, answer: "remove" }]);
  expect(t.notes.empty).toBe(true);
});

test("a change that could not be saved keeps its buttons; one that no longer waits says so", async () => {
  let reply: RulesResult = { kind: "refused", reason: "failed" };
  const t = setup(() => Promise.resolve(reply));
  t.notes.add([change()]);
  t.press("Add");
  await t.settle();
  expect(t.text()).toContain("That didn't work. Try again.");
  reply = { kind: "refused", reason: "gone" };
  t.press("Add");
  await t.settle();
  expect(t.text()).toContain("This no longer waits for an answer.");
});

test("a change answered elsewhere leaves; a rule note, an answer on its way and a done line stay", async () => {
  let arrive = (): void => {};
  const t = setup(() => new Promise((r) => { arrive = () => r(ok); }));
  t.notes.add([change(), notice("ask")]);
  t.notes.add([]);
  expect(t.text()).toContain("Save this rule?");
  expect(t.text()).not.toContain("Change this setting?");
  t.notes.add([change()]);
  t.press("Add");
  t.notes.add([]);
  arrive();
  await t.settle();
  t.notes.add([]);
  expect(t.text()).toContain("Polish added");
});

test("a new change takes the place of an old one without the window counting as empty in between", () => {
  const t = setup();
  t.notes.add([change()]);
  t.notes.add([change()]);
  expect(t.notes.element.childElementCount).toBe(1);
  expect(t.emptied()).toBe(0);
});
