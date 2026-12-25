import { afterEach, expect, test } from "bun:test";
import { actionList, keycaps, type ActionList, type ActionRow } from "../index.js";

let made: ActionList | undefined;
afterEach(() => made?.el.remove());

function mount(ids: string[] = ["one", "two", "three"]) {
  const heard: string[] = [];
  const row = (id: string): ActionRow => ({ id, label: `Do ${id}`, lead: "gear", run: () => heard.push(`${id} ${a.isOpen() ? "open" : "closed"}`), ...(id === "one" ? { keys: keycaps(["⌘", "1"]) } : {}) });
  const a = actionList({ id: "acts", label: "Actions", anchor: document.createElement("button"), returnTo: document.createElement("input"), rows: () => ids.map(row), onMove: () => undefined, onRan: () => heard.push("ran") });
  made = a;
  document.body.append(a.el);
  const chosen = (): string[] => [...a.list.querySelectorAll('[data-active][aria-selected="true"]')].map((r) => r.id);
  const fire = (id: string, type: string, init: Record<string, unknown> = {}): Event => {
    const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), init) as unknown as Event;
    document.getElementById(`acts-${id}`)?.dispatchEvent(event);
    return event;
  };
  return { a, ids, heard, chosen, fire };
}

test("closed, it takes no key; open, arrows move and stop at the ends, and it starts at the top each time", () => {
  const { a, chosen } = mount();
  expect([a.key("Enter"), a.isOpen()]).toEqual([false, false]);
  a.open();
  const after = (key: string): string[] => { expect(a.key(key)).toBe(true); return chosen(); };
  expect([chosen(), ...["ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown"].map(after)]).toEqual([["acts-one"], ["acts-one"], ["acts-two"], ["acts-three"], ["acts-three"]]);
  expect(["Escape", "Home", "a"].map((key) => a.key(key))).toEqual([false, false, false]);
  a.close();
  a.open();
  expect(chosen()).toEqual(["acts-one"]);
});

test("Enter and a click close it first, run the row and report once", () => {
  const { a, heard, fire } = mount();
  a.open();
  a.key("ArrowDown");
  a.key("Enter");
  a.open();
  fire("three", "click");
  expect(heard).toEqual(["two closed", "ran", "three closed", "ran"]);
});

test("a press inside leaves the focus where it is; only real movement moves the active row", () => {
  const { a, chosen, fire } = mount();
  a.open();
  expect(fire("two", "mousedown").defaultPrevented).toBe(true);
  fire("two", "pointermove", { movementX: 0, movementY: 0 });
  expect(chosen()).toEqual(["acts-one"]);
  fire("two", "pointermove", { movementX: 1, movementY: 0 });
  expect(chosen()).toEqual(["acts-two"]);
});

test("rows that went away are gone at the next key, and the active one stays inside the list", () => {
  const { a, ids, chosen, heard } = mount();
  a.open();
  a.key("ArrowDown");
  a.key("ArrowDown");
  ids.splice(1);
  a.refresh();
  expect([chosen(), a.list.querySelectorAll(".dd-option").length]).toEqual([["acts-one"], 1]);
  ids[0] = "new";
  a.key("Enter");
  expect(heard).toEqual(["new closed", "ran"]);
});

test("a row has its icon, its words and its keys; the list is named and one tile marks the active row", () => {
  const { a } = mount();
  a.open();
  const [row] = a.list.querySelectorAll(".dd-option");
  expect([row?.querySelector(".dd-lead > .ds-icon") !== null, row?.querySelector(".dd-label")?.textContent, row?.querySelector(".dd-aside .ds-keys")?.textContent, row?.querySelector(".dd-tick")]).toEqual([true, "Do one", "⌘1", null]);
  expect([a.list.id, a.list.getAttribute("role"), a.list.getAttribute("aria-label"), a.list.querySelectorAll(".dd-tile").length]).toEqual(["acts", "listbox", "Actions", 1]);
});
