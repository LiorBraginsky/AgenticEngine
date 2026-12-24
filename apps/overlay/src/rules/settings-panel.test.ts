import { expect, test } from "bun:test";
import { mountRulesPanel } from "./settings-panel.js";

function setup(first: string[], unused = 0) {
  let rules = first;
  let down = false;
  const posted: { path: string; body: unknown }[] = [];
  const root = document.createElement("section");
  root.hidden = true;
  document.body.append(root);
  const fetchFn = (url: string, init?: RequestInit): Promise<Response> => {
    if (down) return Promise.reject(new Error("offline"));
    if (init?.method === "POST") {
      const body = JSON.parse(init.body as string) as { rule: string; text: string | null };
      posted.push({ path: new URL(url).pathname, body });
      if (!rules.includes(body.rule)) return Promise.resolve(Response.json({ error: "gone" }, { status: 409 }));
      if (body.text !== null && rules.includes(body.text)) return Promise.resolve(Response.json({ error: "duplicate" }, { status: 409 }));
      rules = rules.flatMap((r) => (r === body.rule ? (body.text === null ? [] : [body.text]) : [r]));
    }
    return Promise.resolve(Response.json({ rules, unused, notices: [] }));
  };
  const panel = mountRulesPanel(root, { fetchFn, baseUrl: "http://127.0.0.1:4321", token: "t" });
  const press = (name: string): void => [...root.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!.click();
  const shown = (): string[] => [...root.querySelectorAll(".rules-text")].map((e) => e.textContent);
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
  const field = (): HTMLInputElement | null => root.querySelector("input");
  return { root, panel, press, shown, settle, field, posted, setDown: (v: boolean) => { down = v; }, setRules: (r: string[]) => { rules = r; }, note: () => root.querySelector(".hint")!.textContent };
}

test("the list shows every rule as plain text, or says how to make one", async () => {
  const t = setup(["Be brief.", "<img src=x>"]);
  await t.panel.refresh();
  expect(t.root.hidden).toBe(false);
  expect(t.shown()).toStrictEqual(["Be brief.", "<img src=x>"]);
  expect(t.root.querySelector("img")).toBeNull();
  const empty = setup([]);
  await empty.panel.refresh();
  expect(empty.note()).toContain("No rules yet.");
  const more = setup(["A"], 2);
  await more.panel.refresh();
  expect(more.note()).toStartWith("2 more lines in rules.md are not used");
});

test("Remove and Edit change that rule", async () => {
  const t = setup(["One", "Two"]);
  await t.panel.refresh();
  t.press("Remove: One");
  await t.settle();
  expect(t.shown()).toStrictEqual(["Two"]);
  t.press("Edit: Two");
  t.field()!.value = "Second";
  t.press("Save");
  await t.settle();
  expect(t.shown()).toStrictEqual(["Second"]);
  expect(t.posted.map((p) => p.body)).toStrictEqual([{ rule: "One", text: null }, { rule: "Two", text: "Second" }]);
});

test("coming back to the window does not wipe what is being typed, and a refusal keeps it", async () => {
  const t = setup(["One", "Two"]);
  await t.panel.refresh();
  t.press("Edit: One");
  t.field()!.value = "Two";
  await t.panel.refresh();
  expect(t.field()!.value).toBe("Two");
  t.press("Save");
  await t.settle();
  expect(t.note()).toBe("This rule is already saved.");
  expect(t.field()!.value).toBe("Two");
  expect(t.field()!.disabled).toBe(false);
  t.press("Cancel");
  expect(t.shown()).toStrictEqual(["One", "Two"]);
});

test("a rule changed elsewhere meanwhile: the list is read again and says so", async () => {
  const t = setup(["One", "Two"]);
  await t.panel.refresh();
  t.setRules(["Two"]);
  t.press("Remove: One");
  await t.settle();
  expect(t.shown()).toStrictEqual(["Two"]);
  expect(t.note()).toBe("This rule is no longer there.");
});

test("when the Engine does not answer, the card says so and offers another try", async () => {
  const t = setup(["One"]);
  t.setDown(true);
  await t.panel.refresh();
  expect(t.note()).toContain("I couldn't read your rules.");
  t.setDown(false);
  t.press("Try again");
  await t.settle();
  expect(t.shown()).toStrictEqual(["One"]);
});
