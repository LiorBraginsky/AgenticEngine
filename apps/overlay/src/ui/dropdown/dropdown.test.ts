import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dropdown, type Dropdown, type DropdownGroup, type DropdownOption, type DropdownOptions, type SavingDropdownOptions } from "../index.js";

const CSS = readFileSync(join(import.meta.dir, "dropdown.css"), "utf8");
const DS_CSS = readFileSync(join(import.meta.dir, "../ds.css"), "utf8");

const PERMISSIONS: DropdownGroup[] = [{ options: [{ value: "default", label: "Default" }, { value: "auto", label: "Always allow" }, { value: "ask", label: "Ask first" }, { value: "off", label: "Off" }] }];
const LANGUAGES: DropdownOption[] = [["cs", "Czech", "Čeština"], ["da", "Danish", "Dansk"], ["nl", "Dutch", "Nederlands"], ["en", "English"], ["fr", "French", "Français"], ["de", "German", "Deutsch"], ["it", "Italian", "Italiano"], ["pl", "Polish", "Polski"], ["pt", "Portuguese", "Português"], ["es", "Spanish", "Español"], ["sv", "Swedish", "Svenska"], ["uk", "Ukrainian", "Українська"]]
  .map(([value = "", label = "", aside]) => ({ value, label, ...(aside === undefined ? {} : { aside, lang: value }) }));

const mounted: Dropdown[] = [];
afterEach(() => {
  for (const d of mounted.splice(0)) {
    d.close();
    d.el.remove();
  }
  setSystemTime();
});

function mount(opts: Partial<DropdownOptions & SavingDropdownOptions> = {}) {
  const changes: string[] = [];
  const d = dropdown({ label: "Permission", value: "ask", groups: PERMISSIONS, onChange: (v) => changes.push(v), ...opts });
  mounted.push(d);
  document.body.append(d.el);
  const get = <E extends HTMLElement = HTMLElement>(selector: string): E => {
    const node = d.el.querySelector<E>(selector);
    if (node === null) throw new Error(`no ${selector}`);
    return node;
  };
  const trigger = get<HTMLButtonElement>(".dd-trigger");
  const input = get<HTMLInputElement>(".dd-input");
  const rows = (): HTMLElement[] => [...d.el.querySelectorAll<HTMLElement>(".dd-option")].filter((r) => !r.hidden);
  const text = (r: Element | null | undefined): string | undefined => r?.querySelector(".dd-label")?.textContent;
  return {
    d, changes, trigger, input, get, rows,
    isOpen: () => get(".dd-panel").hasAttribute("data-open"),
    active: () => text(d.el.querySelector("[data-active]")),
    chosen: () => [...d.el.querySelectorAll('[aria-selected="true"]')].map(text),
    shown: () => get(".dd-value").textContent,
    row: (label: string): HTMLElement => {
      const found = rows().find((r) => text(r) === label);
      if (found === undefined) throw new Error(`no row ${label}`);
      return found;
    },
    write: (value: string) => {
      input.value = value;
      fire(input, "input");
    },
  };
}

function fire(target: EventTarget, type: string, init: Record<string, unknown> = {}): Event {
  const event = Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), init) as unknown as Event;
  target.dispatchEvent(event);
  return event;
}
function press(key: string, init: Record<string, unknown> = {}): Event {
  return fire(document.activeElement ?? document.body, "keydown", { key, ...init });
}
const pointer = (target: EventTarget, type: string, x = 0, y = 0, init: Record<string, unknown> = {}): Event => fire(target, type, { button: 0, clientX: x, clientY: y, ...init });

describe("the closed control", () => {
  test("shows the value and names itself with it", () => {
    const m = mount();
    expect([m.shown(), m.trigger.getAttribute("aria-label"), m.trigger.getAttribute("aria-expanded"), m.isOpen()]).toEqual(["Ask first", "Permission: Ask first", "false", false]);
    expect(mount({ value: "gone" }).shown()).toBe("Choose…");
  });

  test("carries its name and value, so that a page can find it again after a redraw", () => {
    const m = mount({ name: "permission" });
    expect([m.trigger.name, m.trigger.value]).toEqual(["permission", "ask"]);
    m.d.update(PERMISSIONS, "off");
    expect(m.trigger.value).toBe("off");
  });

  test("can be disabled later: an open list closes and does not open until it is enabled", () => {
    const m = mount();
    m.d.open();
    m.d.disabled = true;
    m.d.open();
    expect([m.isOpen(), m.trigger.disabled, m.d.disabled]).toEqual([false, true, true]);
    m.d.disabled = false;
    m.d.open();
    expect(m.isOpen()).toBe(true);
  });

  test.each(["ArrowDown", "ArrowUp", "Enter", " "])("%p opens on the current value", (key) => {
    const m = mount();
    m.trigger.focus();
    expect(press(key).defaultPrevented).toBe(true);
    expect([m.isOpen(), m.active(), m.changes]).toEqual([true, "Ask first", []]);
  });

  test("Home and End open on the first and the last", () => {
    const m = mount();
    m.trigger.focus();
    press("Home");
    expect(m.active()).toBe("Default");
    press("Escape");
    press("End");
    expect(m.active()).toBe("Off");
  });

  test("a letter opens and finds; Escape, Tab, paging and shortcuts pass through", () => {
    const m = mount();
    m.trigger.focus();
    for (const [key, init] of [["Escape"], ["Tab"], ["PageDown"], ["PageUp"], ["k", { metaKey: true }], ["a", { isComposing: true }]] as const) expect(press(key, init).defaultPrevented).toBe(false);
    expect(m.isOpen()).toBe(false);
    press("o");
    expect([m.isOpen(), m.active()]).toEqual([true, "Off"]);
  });

  test("disabled, it opens from neither the keyboard, the pointer nor the script", () => {
    const m = mount({ disabled: true });
    expect(m.trigger.disabled).toBe(true);
    pointer(m.trigger, "pointerdown");
    fire(m.trigger, "keydown", { key: "Enter" });
    m.d.open();
    expect(m.isOpen()).toBe(false);
  });
});

describe("the open list", () => {
  test("a held Enter or Space neither chooses nor opens again", () => {
    const m = mount();
    m.trigger.focus();
    for (const key of ["Enter", " "]) {
      press(key);
      expect([press(key, { repeat: true }).defaultPrevented, m.isOpen()]).toEqual([true, true]);
      press(key);
      expect([press(key, { repeat: true }).defaultPrevented, m.isOpen()]).toEqual([true, false]);
    }
  });

  test("arrows, Home, End and paging move and stop at the ends", () => {
    const m = mount();
    m.trigger.focus();
    press("Enter");
    const after = (key: string): string | undefined => { press(key); return m.active(); };
    expect(["ArrowDown", "ArrowDown", "ArrowUp", "Home", "ArrowUp", "PageDown", "PageUp", "End"].map(after)).toEqual(["Off", "Off", "Ask first", "Default", "Default", "Always allow", "Default", "Off"]);
    expect([m.changes, m.shown()]).toEqual([[], "Ask first"]);
  });

  test.each([["Enter", {}], [" ", {}], ["ArrowUp", { altKey: true }]])("%p %p chooses, reports once and closes", (key, init) => {
    const m = mount();
    m.trigger.focus();
    press("Enter");
    press("Home");
    press(key, init);
    expect([m.changes, m.shown(), m.d.value, m.isOpen(), document.activeElement === m.trigger]).toEqual([["default"], "Default", "default", false, true]);
  });

  test("choosing the current value reports nothing", () => {
    const m = mount();
    m.trigger.focus();
    press("Enter");
    press("Enter");
    expect([m.isOpen(), m.changes]).toEqual([false, []]);
  });

  test("Escape closes, keeps the value and goes no further", () => {
    const m = mount();
    const heard: string[] = [];
    const listen = (e: KeyboardEvent): void => { heard.push(e.key); };
    window.addEventListener("keydown", listen);
    m.trigger.focus();
    press("Enter");
    press("Home");
    press("Escape");
    expect([m.isOpen(), m.shown(), m.changes, heard, document.activeElement === m.trigger]).toEqual([false, "Ask first", [], [], true]);
    press("Escape");
    window.removeEventListener("keydown", listen);
    expect(heard).toEqual(["Escape"]);
  });

  test("Tab closes, keeps the value and lets the focus go on from the control", () => {
    const m = mount();
    m.trigger.focus();
    press("Enter");
    press("Home");
    expect(press("Tab").defaultPrevented).toBe(false);
    expect([m.isOpen(), m.changes, document.activeElement === m.trigger]).toEqual([false, [], true]);
  });

  test("typing finds by the letters within 600 ms, the same letter goes to the next match", () => {
    const m = mount();
    m.trigger.focus();
    setSystemTime(1_000_000);
    press("a");
    expect(m.active()).toBe("Always allow");
    press("a");
    expect(m.active()).toBe("Ask first");
    setSystemTime(1_000_700);
    for (const key of "ask f") press(key);
    expect([m.active(), m.isOpen()]).toEqual(["Ask first", true]);
    setSystemTime(1_001_400);
    press("d");
    expect(m.active()).toBe("Default");
  });

  test("closing forgets the letters typed", () => {
    const m = mount();
    m.trigger.focus();
    setSystemTime(1_000_000);
    press("a");
    press("Escape");
    press("o");
    expect(m.active()).toBe("Off");
  });

  test.each([["Enter", {}], ["Enter", { search: true }], ["Escape", {}], ["Escape", { search: true }]] as const)("%p that ends a word in an input method does nothing here, %p", (key, opts) => {
    const m = mount(opts);
    m.trigger.focus();
    press("Enter");
    press("Home");
    const heard: string[] = [];
    const listen = (e: KeyboardEvent): void => { heard.push(e.key); };
    window.addEventListener("keydown", listen);
    expect(press(key, { keyCode: 229 }).defaultPrevented).toBe(false);
    window.removeEventListener("keydown", listen);
    expect([m.isOpen(), m.changes, heard]).toEqual([true, [], []]);
  });

  test("a disabled option can be reached but not chosen", () => {
    const m = mount({ groups: [{ options: [{ value: "ask", label: "Ask first" }, { value: "x", label: "Mars", note: "No key yet", disabled: true }] }] });
    m.trigger.focus();
    press("End");
    expect(m.active()).toBe("Mars");
    press("Enter");
    pointer(m.row("Mars"), "pointerdown");
    pointer(m.row("Mars"), "pointerup");
    expect([m.isOpen(), m.changes, m.row("Mars").getAttribute("aria-disabled")]).toEqual([true, [], "true"]);
  });

  test("the action row runs and changes no value", () => {
    let runs = 0;
    const m = mount({ action: { label: "Manage…", onSelect: () => { runs += 1; } } });
    m.trigger.focus();
    press("End");
    expect([m.active(), m.row("Manage…").hasAttribute("aria-selected")]).toEqual(["Manage…", false]);
    press("Enter");
    expect([runs, m.changes, m.isOpen()]).toEqual([1, [], false]);
  });

  test("opening a second one closes the first", () => {
    const [a, b] = [mount(), mount()];
    a.d.open();
    b.d.open();
    expect([a.isOpen(), b.isOpen()]).toEqual([false, true]);
  });
});

describe("the pointer", () => {
  test("a press opens, a second press closes", () => {
    const m = mount();
    pointer(m.trigger, "pointerdown");
    expect([m.isOpen(), document.activeElement === m.trigger]).toEqual([true, true]);
    pointer(m.trigger, "pointerdown");
    expect(m.isOpen()).toBe(false);
  });

  test("a click without a pointer, as assistive technology sends, opens and closes", () => {
    const m = mount();
    fire(m.trigger, "click", { detail: 1 });
    expect(m.isOpen()).toBe(false);
    fire(m.trigger, "click", { detail: 0 });
    expect(m.isOpen()).toBe(true);
    fire(m.trigger, "click", { detail: 0 });
    expect(m.isOpen()).toBe(false);
  });

  test("a click on a row chooses it; so does press, drag and release, but not a click that slipped", () => {
    const m = mount();
    m.d.open();
    pointer(m.row("Off"), "pointerdown", 50, 90);
    pointer(m.row("Off"), "pointerup", 50, 90);
    expect(m.changes).toEqual(["off"]);
    pointer(m.trigger, "pointerdown", 50, 20);
    pointer(m.row("Default"), "pointerup", 50, 27);
    expect([m.isOpen(), m.changes]).toEqual([true, ["off"]]);
    m.d.close();
    pointer(m.trigger, "pointerdown", 50, 20);
    pointer(m.row("Default"), "pointerup", 50, 60);
    expect([m.isOpen(), m.changes]).toEqual([false, ["off", "default"]]);
  });

  test("a list that changes during a click chooses nothing", () => {
    const m = mount();
    m.d.open();
    pointer(m.row("Off"), "pointerdown");
    m.d.update([{ options: [{ value: "new", label: "New" }, ...PERMISSIONS[0]!.options] }], "ask");
    pointer(m.row("Ask first"), "pointerup");
    expect([m.isOpen(), m.changes]).toEqual([true, []]);
  });

  test("a drag that starts in the search field chooses nothing", () => {
    const m = mount({ groups: [{ options: LANGUAGES }], value: "en" });
    pointer(m.trigger, "pointerdown");
    pointer(m.trigger, "pointerup");
    pointer(m.input, "pointerdown", 0, 40);
    pointer(m.row("Dutch"), "pointerup", 0, 90);
    expect([m.isOpen(), m.changes]).toEqual([true, []]);
  });

  test("a click on a row without a pointer, as assistive technology sends, chooses it", () => {
    const m = mount();
    m.d.open();
    fire(m.row("Off"), "click", { detail: 0 });
    expect([m.isOpen(), m.changes]).toEqual([false, ["off"]]);
  });

  test("closing forgets a press that was not released", () => {
    const m = mount();
    pointer(m.trigger, "pointerdown", 50, 20);
    press("Escape");
    m.d.open();
    pointer(m.row("Default"), "pointerup", 50, 60);
    expect([m.isOpen(), m.changes]).toEqual([true, []]);
  });

  test("only real movement moves the active row", () => {
    const m = mount();
    m.d.open();
    pointer(m.row("Off"), "pointermove", 0, 0, { movementX: 0, movementY: 0 });
    expect(m.active()).toBe("Ask first");
    pointer(m.row("Off"), "pointermove", 0, 0, { movementX: 1, movementY: 0 });
    expect(m.active()).toBe("Off");
  });

  test("a press outside and a window that loses focus close it, a press inside does not", () => {
    const m = mount();
    m.d.open();
    pointer(m.get(".dd-list"), "pointerdown");
    expect(m.isOpen()).toBe(true);
    pointer(document.body, "pointerdown");
    expect(m.isOpen()).toBe(false);
    m.d.open();
    fire(window as unknown as EventTarget, "blur");
    expect([m.isOpen(), m.changes]).toEqual([false, []]);
  });
});

describe("search", () => {
  const long = (opts: Partial<DropdownOptions> = {}) => mount({ label: "Reply language", value: "en", groups: [{ options: LANGUAGES }], ...opts });

  test("starts at 12 options, or by request", () => {
    const has = (m: ReturnType<typeof mount>): boolean => !m.get(".dd-search").hidden;
    expect([has(long()), has(long({ search: false })), has(mount()), has(mount({ search: true }))]).toEqual([true, false, false, true]);
  });

  test("ignores accents, also finds the native name, and chooses with Enter", () => {
    const m = long();
    m.d.open();
    expect([document.activeElement === m.input, m.active()]).toEqual([true, "English"]);
    m.write("francais");
    expect([m.rows().length, m.active(), m.get(".dd-said").textContent]).toEqual([1, "French", "1 result"]);
    press("Enter");
    expect([m.changes, document.activeElement === m.trigger]).toEqual([["fr"], true]);
    m.d.open();
    expect([m.input.value, m.rows().length]).toEqual(["", 12]);
  });

  test("a letter on the closed control starts the search", () => {
    const m = long();
    m.trigger.focus();
    press("p");
    expect([m.input.value, m.active()]).toEqual(["p", "Polish"]);
  });

  test("says when nothing matches, and Enter then does nothing", () => {
    const m = long({ action: { label: "Add…", onSelect: () => expect.unreachable() } });
    m.d.open();
    m.write("zzz");
    expect([m.rows().length, m.get(".dd-none").textContent, m.get(".dd-said").textContent]).toEqual([0, "No match for “zzz”", "No match for “zzz”"]);
    press("Enter");
    expect(m.isOpen()).toBe(true);
  });

  test("Space, letters and, with text, Home and End belong to the field", () => {
    const m = long();
    m.d.open();
    expect(press("Home").defaultPrevented).toBe(true);
    m.write("s");
    for (const key of [" ", "a", "Home", "End"]) expect(press(key).defaultPrevented).toBe(false);
    expect(m.isOpen()).toBe(true);
  });
});

describe("ARIA", () => {
  test("without search the control is a combobox that points into its listbox", () => {
    const m = mount({ groups: [{ name: "Rules", options: PERMISSIONS[0]?.options ?? [] }] });
    m.d.open();
    const at = (name: string): HTMLElement | null => document.getElementById(m.trigger.getAttribute(name) ?? "");
    expect([m.trigger.getAttribute("role"), m.trigger.getAttribute("aria-haspopup"), m.trigger.getAttribute("aria-expanded"), at("aria-controls")?.getAttribute("role"), at("aria-activedescendant")?.textContent]).toEqual(["combobox", "listbox", "true", "listbox", "Ask first"]);
    expect(m.chosen()).toEqual(["Ask first"]);
    expect(document.getElementById(m.get('[role="group"]').getAttribute("aria-labelledby") ?? "")?.textContent).toBe("Rules");
    m.d.close();
    expect([m.trigger.getAttribute("aria-expanded"), m.trigger.hasAttribute("aria-activedescendant")]).toEqual(["false", false]);
  });

  test("with search the button opens a named dialog with a combobox and a listbox", () => {
    const m = mount({ search: true });
    m.d.open();
    const panel = document.getElementById(m.trigger.getAttribute("aria-controls") ?? "");
    expect([m.trigger.hasAttribute("role"), m.trigger.getAttribute("aria-haspopup"), panel?.getAttribute("role"), panel?.getAttribute("aria-label")]).toEqual([false, "dialog", "dialog", "Permission"]);
    expect([m.input.getAttribute("role"), document.getElementById(m.input.getAttribute("aria-controls") ?? "")?.getAttribute("role"), document.getElementById(m.input.getAttribute("aria-activedescendant") ?? "")?.textContent]).toEqual(["combobox", "listbox", "Ask first"]);
  });
});

describe("update", () => {
  test("closed, it shows the new value and turns search on when the list grows", () => {
    const m = mount();
    m.d.update([{ options: LANGUAGES }], "fr");
    expect([m.shown(), m.d.value, m.trigger.getAttribute("aria-haspopup"), m.changes]).toEqual(["French", "fr", "dialog", []]);
  });

  test("open, it keeps the list, the text searched for, the active row and the focus", () => {
    const m = mount({ value: "en", groups: [{ options: LANGUAGES }] });
    m.d.open();
    m.write("sh");
    press("ArrowDown");
    expect([m.rows().length, m.active()]).toEqual([5, "English"]);
    m.d.update([{ options: [{ value: "auto", label: "Same as I speak" }] }, { options: LANGUAGES.filter((l) => l.value !== "da").map((l) => ({ ...l, note: "Ready" })) }], "pl");
    expect([m.isOpen(), m.input.value, document.activeElement === m.input, m.active(), m.rows().length, m.chosen()]).toEqual([true, "sh", true, "English", 4, ["Polish"]]);
    press("Enter");
    expect(m.changes).toEqual(["en"]);
  });

  test("open, it counts the results again, and says nothing when nothing was searched for", () => {
    const m = mount({ value: "en", groups: [{ options: LANGUAGES }] });
    const said = (): string | null => m.get(".dd-said").textContent;
    m.d.open();
    m.d.update([{ options: LANGUAGES }], "en");
    expect(said()).toBe("");
    m.write("sh");
    expect(said()).toBe("5 results");
    m.d.update([{ options: LANGUAGES.filter((l) => l.value !== "da") }], "en");
    expect(said()).toBe("4 results");
    m.d.update([{ options: LANGUAGES.filter((l) => l.value === "fr") }], "en");
    expect(said()).toBe("No match for “sh”");
  });

  test("open, the active row is there at once, without a slide", () => {
    const m = mount();
    m.trigger.focus();
    press("Enter");
    press("ArrowUp");
    expect(m.get(".dd-tile").hasAttribute("data-jump")).toBe(false);
    m.d.update(PERMISSIONS, "ask");
    expect(m.get(".dd-tile").hasAttribute("data-jump")).toBe(true);
  });

  test("open, a row that went away hands over to the one in its place", () => {
    const m = mount();
    m.d.open();
    m.d.update([{ options: (PERMISSIONS[0]?.options ?? []).filter((o) => o.value !== "ask") }], "default");
    expect([m.isOpen(), m.active(), m.chosen()]).toEqual([true, "Off", ["Default"]]);
  });

  test("open, it takes the focus back after its place on the page was redrawn", () => {
    const m = mount();
    m.d.open();
    m.d.el.remove();
    document.body.append(m.d.el);
    m.d.update(PERMISSIONS, "ask");
    expect([m.isOpen(), document.activeElement === m.trigger, m.active()]).toEqual([true, true, "Ask first"]);
  });
});

test("text is set as text, never parsed as HTML", () => {
  const m = mount({ groups: [{ name: "<img>", options: [{ value: "ask", label: "<img>", note: "<img>", aside: "<img>" }] }] });
  expect([m.d.el.querySelector("img"), m.shown()]).toEqual([null, "<img>"]);
});

describe("a control that stands beside a field and saves", () => {
  const lead = (): Element => Object.assign(document.createElement("i"), { className: "mark" });
  const groups = (): DropdownGroup[] => [{ options: [{ value: "a", label: "Venus", lead: lead() }, { value: "b", label: "Mars", lead: lead() }, { value: "c", label: "Pluto" }] }];
  const settle = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
  function waiting() {
    const calls: string[] = [];
    let last = Promise.withResolvers<string | undefined>();
    const m = mount({ value: "a", groups: groups(), save: (v) => {
      calls.push(v);
      last = Promise.withResolvers();
      return last.promise;
    } });
    const alert = m.get('[role="alert"]');
    return {
      m, calls,
      busy: () => m.get(".dd-list").getAttribute("aria-busy") === "true",
      alert: () => (alert.hidden ? null : alert.textContent),
      choose: (label: string) => { m.d.open(); fire(m.row(label), "click", { detail: 0 }); },
      saved: (problem?: string) => { last.resolve(problem); return settle(); },
      threw: () => { last.reject(new Error("no")); return settle(); },
    };
  }

  test("an element can lead a row; a chip shows the one of the chosen row, a field does not", () => {
    const m = mount({ value: "a", groups: groups(), look: "chip" });
    const has = (e: HTMLElement): boolean => e.querySelector(".mark") !== null;
    expect([has(m.row("Venus")), has(m.row("Mars")), has(m.trigger)]).toEqual([true, true, true]);
    m.d.update(groups(), "c");
    expect(has(m.trigger)).toBe(false);
    expect(has(mount({ value: "a", groups: groups() }).trigger)).toBe(false);
  });

  test("shows a placeholder without a value, and a foot note outside the listbox", () => {
    const m = mount({ value: "gone", placeholder: "Pick one", foot: "Works at once." });
    expect([m.shown(), m.trigger.getAttribute("aria-label")]).toEqual(["Pick one", "Permission: Pick one"]);
    expect([m.get(".dd-foot:not(.dd-alert)").textContent, m.get(".dd-list").querySelector(".dd-foot")]).toEqual(["Works at once.", null]);
    expect(mount().get(".dd-foot:not(.dd-alert)").hidden).toBe(true);
  });

  test("with a place to return to, it is no tab stop and every way out leads there", () => {
    const field = document.createElement("input");
    document.body.append(field);
    const m = mount({ returnTo: field });
    expect(m.trigger.tabIndex).toBe(-1);
    for (const out of ["Escape", "Tab", "Enter"]) {
      m.d.open();
      expect([document.activeElement === m.trigger, press(out).defaultPrevented, m.isOpen(), document.activeElement === field]).toEqual([true, true, false, true]);
    }
    m.d.open();
    m.trigger.blur();
    m.d.close();
    expect(document.activeElement === field).toBe(true);
    field.remove();
  });

  test("saving, it stays open and busy, takes no second choice, and closes with the new value once saved", async () => {
    const { m, calls, busy, choose, saved } = waiting();
    choose("Mars");
    choose("Pluto");
    expect([calls, m.isOpen(), busy(), m.shown()]).toEqual([["b"], true, true, "Venus"]);
    await saved();
    expect([m.isOpen(), busy(), m.shown(), m.d.value]).toEqual([false, false, "Mars", "b"]);
  });

  test("a save that failed keeps the list open and the value, and says why until it is closed", async () => {
    const { m, busy, alert, choose, saved } = waiting();
    choose("Mars");
    expect(alert()).toBe(null);
    await saved("No connection.");
    expect([m.isOpen(), busy(), m.shown(), alert()]).toEqual([true, false, "Venus", "No connection."]);
    choose("Mars");
    expect(alert()).toBe(null);
    await saved("Still none.");
    press("Escape");
    m.d.open();
    expect(alert()).toBe(null);
  });

  test("a save that threw leaves the list usable", async () => {
    const { m, calls, busy, choose, threw } = waiting();
    choose("Mars");
    await threw();
    expect([m.isOpen(), busy(), m.shown()]).toEqual([true, false, "Venus"]);
    choose("Pluto");
    expect(calls).toEqual(["b", "c"]);
  });

  test("closed while saving, it stays closed and keeps no old problem", async () => {
    const { m, alert, choose, saved } = waiting();
    choose("Mars");
    press("Escape");
    await saved("No connection.");
    expect(m.isOpen()).toBe(false);
    m.d.open();
    expect([alert(), m.shown()]).toEqual([null, "Venus"]);
  });

  test("a standing alert comes with an update, survives closing and goes with the next update", () => {
    const { m, alert } = waiting();
    m.d.update(groups(), "a", "Restart first.");
    m.d.open();
    press("Escape");
    m.d.open();
    expect(alert()).toBe("Restart first.");
    m.d.update(groups(), "a");
    expect(alert()).toBe(null);
  });
});

describe("dropdown.css", () => {
  test("is loaded with ds.css, before the rules of the older components", () => {
    expect(DS_CSS.indexOf('@import "./dropdown/dropdown.css";')).toBeGreaterThan(0);
  });

  test("takes every colour, font size and radius from tokens", () => {
    expect(CSS).not.toMatch(/#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch)\(/i);
    for (const [, value = ""] of CSS.matchAll(/(?:border-radius|font-size|--dd-text|--dd-panel-radius):\s*([^;]+);/g)) expect(value).toMatch(/^(0|var\(--|calc\(var\(--)/);
    for (const [, value = ""] of CSS.matchAll(/\bfont:\s*([^;]+);/g)) expect(value).toMatch(/^(inherit|\d+ var\(--)/);
  });
});
