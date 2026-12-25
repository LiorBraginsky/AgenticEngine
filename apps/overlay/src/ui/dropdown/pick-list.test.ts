import { afterEach, describe, expect, test } from "bun:test";
import { pickList, type PickContent, type PickList, type PickListOptions, type PickRow } from "../index.js";
import { pressKey } from "./dropdown.test-util.js";

const mounted: PickList[] = [];
afterEach(() => {
  for (const one of mounted.splice(0)) {
    one.close();
    one.el.remove();
  }
});

function button(text: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.textContent = text;
  b.tabIndex = -1;
  b.addEventListener("click", onClick);
  return b;
}

function fire(target: EventTarget, type: string, init: Record<string, unknown> = {}): void {
  target.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { button: 0, clientX: 0, clientY: 0, ...init }) as unknown as Event);
}

function mount(opts: Partial<PickListOptions> = {}) {
  const done: string[] = [];
  const side = (id: string): HTMLButtonElement => button("Listen", () => done.push(`listen ${id}`));
  const row = (id: string, more: Partial<PickRow> = {}): PickRow => ({ id, label: id, isChosen: false, pick: () => done.push(id), ...more });
  const voices = (): PickContent => ({
    groups: [{ name: "Sent to Northwind", rows: [row("Ada", { side: side("Ada") }), row("Bruno", { isChosen: true, side: side("Bruno") }), row("Clio")] }],
    pinned: [row("This Mac")],
  });
  const all: PickListOptions = { name: "voice", label: "Voices", trigger: { text: "Bruno" }, content: voices, ...opts };
  const list = pickList(all);
  mounted.push(list);
  document.body.append(list.el);
  const get = <E extends HTMLElement = HTMLElement>(selector: string): E => {
    const node = list.el.querySelector<E>(selector);
    if (node === null) throw new Error(`no ${selector}`);
    return node;
  };
  const trigger = get<HTMLButtonElement>(".dd-trigger");
  const input = get<HTMLInputElement>(".dd-input");
  const at = (): string | null | undefined => document.getElementById(document.activeElement?.getAttribute("aria-activedescendant") ?? "")?.textContent;
  return {
    list, all, done, row, side, voices, get, trigger, input, at,
    isOpen: () => get(".dd-panel").hasAttribute("data-open"),
    ids: () => [...list.el.querySelectorAll<HTMLElement>("[data-pick]")].map((n) => n.dataset["pick"]),
    open: () => { trigger.focus(); pressKey("Enter"); },
    write(value: string) {
      input.value = value;
      fire(input, "input");
    },
  };
}

describe("what assistive technology gets", () => {
  test("a grid of rows: the choice and its button are two cells, and only a choice says if it is selected", () => {
    const m = mount();
    expect([m.trigger.getAttribute("role"), m.trigger.getAttribute("aria-haspopup")]).toEqual(["combobox", "grid"]);
    m.open();
    const grid = m.get("[role=grid]");
    expect([grid.getAttribute("aria-label"), grid.id]).toEqual(["Voices", m.trigger.getAttribute("aria-controls")]);
    const rows = [...grid.querySelectorAll("[role=row]")];
    expect(rows.map((r) => [...r.querySelectorAll("[role=gridcell]")].map((c) => c.textContent))).toEqual([["Ada", "Listen"], ["Bruno", "Listen"], ["Clio"], ["This Mac"]]);
    expect(rows.map((r) => r.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false"]);
    expect(grid.querySelector("[role=option]")).toBeNull();
    const group = grid.querySelector("[role=rowgroup]");
    expect(document.getElementById(group?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Sent to Northwind");
  });

  test("with a search it is a named dialog, and results and states are said", () => {
    let content: PickContent = { groups: [{ rows: [], status: "Loading voices…" }], isWaiting: true };
    const m = mount({ find: { label: "Find a voice" }, content: () => content });
    m.open();
    expect([m.trigger.getAttribute("aria-haspopup"), m.get(".dd-panel").getAttribute("role"), m.input.getAttribute("aria-label"), document.activeElement === m.input]).toEqual(["dialog", "dialog", "Find a voice", true]);
    m.write("a");
    expect(m.get("[role=status]").textContent).toBe("Loading voices…");
    content = { groups: [{ rows: [m.row("Ada"), m.row("More", { staysOpen: true })] }], pinned: [m.row("This Mac")] };
    m.list.refresh();
    expect(m.get("[role=status]").textContent).toBe("1 result");
    content = { groups: [{ rows: [], status: "It did not work.", isProblem: true }] };
    m.list.refresh();
    expect([m.get("[role=status]").textContent, m.get(".dd-status [data-problem]").textContent]).toEqual(["It did not work.", "It did not work."]);
  });
});

describe("the button in a row", () => {
  test("is reached with Right, pressed with Enter or Space, and left with Left; the row is not chosen and the list stays", () => {
    const m = mount();
    m.open();
    expect(m.at()).toBe("Bruno");
    pressKey("ArrowRight");
    expect([m.at(), document.activeElement === m.trigger]).toEqual(["Listen", true]);
    pressKey("Enter");
    pressKey(" ");
    expect([m.done, m.isOpen()]).toEqual([["listen Bruno", "listen Bruno"], true]);
    pressKey("ArrowUp");
    pressKey("Enter");
    expect(m.done.at(-1)).toBe("listen Ada");
    pressKey("ArrowLeft");
    expect(m.at()).toBe("Ada");
    pressKey("Enter");
    expect([m.done.at(-1), m.isOpen(), document.activeElement === m.trigger]).toEqual(["Ada", false, true]);
  });

  test("a row without one is entered at its choice", () => {
    const m = mount();
    m.open();
    pressKey("ArrowRight");
    pressKey("ArrowDown");
    expect(m.at()).toBe("Clio");
    pressKey("ArrowRight");
    expect(m.at()).toBe("Clio");
  });

  test("in a search Right first goes through the text, and typing goes back to the rows", () => {
    const m = mount({ find: { label: "Find" } });
    m.open();
    m.write("ab");
    m.input.setSelectionRange(0, 0);
    pressKey("ArrowRight");
    expect(m.at()).toBe("Ada");
    m.input.setSelectionRange(2, 2);
    pressKey("ArrowRight");
    expect(m.at()).toBe("Listen");
    m.write("abc");
    expect(m.at()).toBe("Ada");
  });

  test("a press on it with the mouse does not choose the row", () => {
    const m = mount();
    m.open();
    const listen = m.get(".dd-side button");
    fire(listen, "pointerdown");
    fire(listen, "pointerup");
    listen.click();
    expect([m.done, m.isOpen()]).toEqual([["listen Ada"], true]);
    fire(m.get('[data-pick="Clio"]'), "pointerdown");
    fire(m.get('[data-pick="Clio"]'), "pointerup");
    expect([m.done.at(-1), m.isOpen()]).toEqual(["Clio", false]);
  });

  test("a press that began on it and ends on the row chooses nothing", () => {
    const m = mount();
    m.open();
    fire(m.get(".dd-side button"), "pointerdown");
    fire(m.get('[data-pick="Ada"]'), "pointerup", { clientX: 40 });
    expect([m.done, m.isOpen()]).toEqual([[], true]);
  });

  test("the pointer marks what it would press", () => {
    const m = mount();
    m.open();
    fire(m.get(".dd-side button"), "pointermove", { movementX: 1 });
    expect(m.at()).toBe("Listen");
    fire(m.get('[data-pick="Ada"] .dd-label'), "pointermove", { movementX: 1 });
    expect(m.at()).toBe("Ada");
  });
});

describe("while it is open", () => {
  test("rows are made only then, and always from the newest answer", () => {
    const m = mount();
    expect(m.ids()).toEqual([]);
    m.list.update({ ...m.all, trigger: { text: "Clio" }, content: () => ({ groups: [{ rows: [m.row("Dario")] }] }) });
    expect([m.ids(), m.trigger.textContent]).toEqual([[], "Clio"]);
    m.open();
    expect(m.ids()).toEqual(["Dario"]);
    pressKey("Escape");
    expect([m.ids(), m.isOpen()]).toEqual([[], false]);
  });

  test("news keeps the active row, its button, the place of the list and the keyboard", () => {
    const m = mount({ find: { label: "Find" } });
    m.open();
    pressKey("ArrowUp");
    pressKey("ArrowRight");
    m.get(".dd-list").scrollTop = 7;
    fire(m.get(".dd-list"), "scroll");
    m.list.update({ ...m.all, content: () => ({ ...m.voices(), groups: [{ rows: [m.row("Zoe")] }, ...m.voices().groups] }) });
    expect([m.at(), m.get("[data-active]").dataset["pick"], m.get(".dd-list").scrollTop, document.activeElement === m.input, m.isOpen()]).toEqual(["Listen", "Ada", 7, true, true]);
  });

  test("while an answer is awaited Enter chooses nothing; then the chosen row is active, or the first after a search", () => {
    let isWaiting = true;
    const m = mount({ find: { label: "Find" }, content: () => ({ ...m.voices(), isWaiting }) });
    m.open();
    pressKey("Enter");
    expect([m.done, m.isOpen(), m.at()]).toStrictEqual([[], true, undefined]);
    isWaiting = false;
    m.list.refresh();
    expect(m.at()).toBe("Bruno");
    isWaiting = true;
    m.write("a");
    expect(m.at()).toBeUndefined();
    isWaiting = false;
    m.list.refresh();
    expect(m.at()).toBe("Ada");
  });

  test("a search without a match never leaves the choice below the list ready for Enter", () => {
    const m = mount({ find: { label: "Find" }, content: (q) => ({ groups: [{ rows: q === "" ? [m.row("Ada")] : [], status: "Nothing" }], pinned: [m.row("This Mac")] }) });
    m.open();
    m.write("x");
    pressKey("Enter");
    expect([m.done, m.isOpen()]).toEqual([[], true]);
    pressKey("ArrowDown");
    pressKey("Enter");
    expect(m.done).toEqual(["This Mac"]);
  });

  test("rows that the search did not find are never ready for Enter, and a problem is said although they stay", () => {
    const found: PickContent = { groups: [{ rows: [] }] };
    let now = found;
    const m = mount({ find: { label: "Find" }, content: (q) => (q === "" ? m.voices() : now) });
    m.open();
    for (const groups of [
      [{ rows: [m.row("Ada")], status: "It did not work.", isProblem: true }],
      [{ rows: [], status: "Nothing" }, { rows: [m.row("Own")], isUnfiltered: true }],
    ]) {
      now = { groups };
      m.write("zzz");
      pressKey("Enter");
      expect([m.done, m.isOpen(), m.get("[role=status]").textContent]).toEqual([[], true, groups[0]?.status ?? ""]);
    }
    now = { groups: [{ rows: [m.row("Own")], isUnfiltered: true }, { rows: [m.row("Zed")] }] };
    m.write("z");
    expect([m.at(), m.get("[role=status]").textContent]).toEqual(["Zed", "1 result"]);
  });

  test("an answer without the row the arrows were on leaves nothing ready for Enter, and the arrows start at the top", () => {
    let names = ["Ada", "Bruno", "Clio"];
    const m = mount({ find: { label: "Find" }, content: () => ({ groups: [{ rows: names.map((n) => m.row(n)) }] }) });
    m.open();
    m.write("x");
    pressKey("ArrowDown");
    expect(m.at()).toBe("Bruno");
    names = ["Xa", "Xb", "Xc"];
    m.list.refresh();
    m.list.refresh();
    pressKey("Enter");
    expect([m.done, m.isOpen()]).toEqual([[], true]);
    pressKey("ArrowDown");
    expect(m.at()).toBe("Xa");
  });

  test("more that brings nothing leaves no other row ready for Enter", () => {
    let more = true;
    const m = mount({ content: () => ({ groups: [{ rows: [m.row("Ada"), ...(more ? [m.row("more", { staysOpen: true, pick: () => undefined })] : [])] }, { rows: [m.row("Own")] }], pinned: [m.row("This Mac")] }) });
    m.open();
    pressKey("ArrowDown");
    expect(m.at()).toBe("more");
    pressKey("Enter");
    more = false;
    m.list.refresh();
    m.list.refresh();
    pressKey("Enter");
    expect([m.done, m.isOpen()]).toEqual([[], true]);
  });

  test("rows left from before a problem are not ready for Enter when the list opens", () => {
    const m = mount({ content: () => ({ groups: [{ rows: [m.row("Ada")], status: "It did not work.", isProblem: true }] }) });
    m.open();
    pressKey("Enter");
    expect([m.done, m.isOpen()]).toEqual([[], true]);
  });

  test("on the row for more of one group, news of a group above does not move the place", () => {
    let above = ["Ada"];
    const more = (id: string): PickRow => m.row(id, { staysOpen: true });
    const m = mount({ content: () => ({ groups: [{ rows: [...above.map((n) => m.row(n)), more("more north")] }, { rows: ["L1", "L2", "L3"].map((n) => m.row(n)).concat(more("more lark")) }] }) });
    m.open();
    pressKey("End");
    expect(m.at()).toBe("more lark");
    above = ["Ada", "Bruno", "Clio"];
    m.list.refresh();
    expect(m.at()).toBe("more lark");
  });

  test("beside a group that failed, a choice of another one is not where the list starts", () => {
    let failed = true;
    const m = mount({ content: () => ({ groups: [{ rows: [], status: "It did not work.", isProblem: failed }, { rows: [m.row("Own")], isUnfiltered: true }] }) });
    m.open();
    pressKey("Enter");
    expect([m.done, m.isOpen()]).toEqual([[], true]);
    m.list.close();
    failed = false;
    m.open();
    expect(m.at()).toBe("Own");
  });

  test("a row for more keeps the list open, waits, and hands its place to the first new row", () => {
    let rows = ["Ada"];
    let isLoading = false;
    const m = mount({
      content: () => ({ groups: [{ rows: [...rows.map((id) => m.row(id)), m.row("more", { label: isLoading ? "Loading…" : "More", isDisabled: isLoading, staysOpen: true, pick: () => { m.done.push("more"); isLoading = true; m.list.refresh(); } })] }] }),
    });
    m.open();
    pressKey("End");
    pressKey("Enter");
    expect([m.done, m.isOpen(), m.at()]).toEqual([["more"], true, "Loading…"]);
    pressKey("Enter");
    expect(m.done).toEqual(["more"]);
    rows = ["Ada", "Bruno", "Clio"];
    isLoading = false;
    m.list.refresh();
    expect(m.at()).toBe("Bruno");
  });

  test("the choice under the list is reached with the arrows and with End, and is marked like any row", () => {
    const m = mount();
    m.open();
    pressKey("End");
    expect([m.at(), m.get(".dd-pinned > .dd-tile").hidden]).toEqual(["This Mac", false]);
    pressKey("ArrowUp");
    expect([m.at(), m.get(".dd-list:not(.dd-pinned) > .dd-tile").hidden, m.list.el.querySelectorAll("[data-active]").length]).toEqual(["Clio", false, 1]);
    pressKey("c");
    expect(m.at()).toBe("Clio");
  });
});

describe("the control", () => {
  test("as a tile it holds what the caller puts under it, outside the button and the list", () => {
    const state = document.createElement("span");
    const m = mount({ look: "tile", trigger: { text: "Bruno", about: "Speaks with: Bruno. Change", lead: "wave", state: [state, null] } });
    expect([m.trigger.getAttribute("aria-label"), m.trigger.textContent, state.closest(".dd"), m.list.el.contains(state)]).toEqual(["Speaks with: Bruno. Change", "Bruno", null, true]);
    m.open();
    fire(state, "pointerdown");
    expect(m.isOpen()).toBe(false);
  });

  test("the note under the list follows the caller", () => {
    const m = mount({ foot: "Heard from the next conversation." });
    expect(m.get(".dd-foot").textContent).toBe("Heard from the next conversation.");
    m.list.update({ ...m.all, foot: "One voice for two languages." });
    expect(m.get(".dd-foot").textContent).toBe("One voice for two languages.");
    expect(mount().get(".dd-foot").hidden).toBe(true);
  });
});
