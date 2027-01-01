import { icon, textField } from "../ui/ds.js";
import { h } from "./dom.js";
import { findSettings, type Found } from "./search.js";

export interface FinderDeps {
  main: HTMLElement;
  onPick(found: Found): void;
  others?(): readonly Found[];
  keyTarget?: Pick<Window, "addEventListener">;
}

export interface Finder {
  readonly field: HTMLElement;
  close(): void;
}

const LIST = "st-found-list";
const idOf = (at: number): string => `st-found-${at}`;

export function mountFinder(deps: FinderDeps): Finder {
  const { main } = deps;
  let found: Found[] = [];
  let at = 0;
  let from: { focus: HTMLElement | null; top: number } = { focus: null, top: 0 };

  const input = textField({ value: "", type: "search", placeholder: "Find a setting", label: "Find a setting", onInput: () => { at = 0; draw(); } });
  for (const [name, value] of Object.entries({ role: "combobox", autocomplete: "off", spellcheck: "false", "aria-autocomplete": "list", "aria-controls": LIST, "aria-expanded": "false" })) input.setAttribute(name, value);
  const said = h("p", { className: "st-find-said", attrs: { role: "status" } });
  const field = h("div", { className: "st-find" }, [icon("search", 16), input, said]);

  const none = h("p", { className: "st-found-none" });
  const list = h("div", { attrs: { id: LIST, role: "listbox", "aria-label": "Results" } });
  const results = h("section", { className: "st-found" }, [h("h1", { className: "ds-title", text: "Results" }), none, list]);
  results.hidden = true;
  main.append(results);

  const searching = (): boolean => input.value.trim() !== "";

  function option(s: Found, i: number): HTMLElement {
    const el = h("div", { className: "st-found-row", attrs: { id: idOf(i), role: "option", "aria-selected": String(i === at), "data-find": s.id } }, [
      h("span", { className: "st-found-name", text: s.name }),
      h("span", { className: "st-found-page", text: s.where }),
    ]);
    el.append(icon("next", 14));
    el.addEventListener("pointerdown", (e) => e.preventDefault());
    el.addEventListener("click", () => pick(s));
    return el;
  }

  function draw(): void {
    const on = searching();
    if (on && results.hidden) from.top = main.scrollTop;
    found = on ? findSettings(input.value, deps.others?.()) : [];
    results.hidden = !on;
    main.toggleAttribute("data-finding", on);
    list.replaceChildren(...found.map(option));
    list.hidden = found.length === 0;
    input.setAttribute("aria-expanded", String(found.length > 0));
    none.textContent = on && found.length === 0 ? `No setting called “${input.value.trim()}”.` : "";
    none.hidden = none.textContent === "";
    said.textContent = !on ? "" : found.length === 0 ? none.textContent : `${found.length} ${found.length === 1 ? "result" : "results"}`;
    select();
  }

  function select(): void {
    [...list.children].forEach((o, i) => o.setAttribute("aria-selected", String(i === at)));
    const now = found[at];
    if (now === undefined) return input.removeAttribute("aria-activedescendant");
    input.setAttribute("aria-activedescendant", idOf(at));
    list.children[at]?.scrollIntoView({ block: "nearest" });
  }

  function close(): void {
    if (input.value === "") return;
    input.value = "";
    draw();
  }

  function pick(s: Found): void {
    close();
    deps.onPick(s);
  }

  function goBack(): void {
    const wasOn = searching();
    close();
    if (wasOn) main.scrollTop = from.top;
    if (from.focus?.isConnected) from.focus.focus({ preventScroll: true });
    else input.blur();
  }

  input.addEventListener("focus", (e) => {
    if (!searching()) from = { focus: e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null, top: main.scrollTop };
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    const now = found[at];
    if (e.key === "ArrowDown" && found.length > 0) at = (at + 1) % found.length;
    else if (e.key === "ArrowUp" && found.length > 0) at = (at - 1 + found.length) % found.length;
    else if (e.key === "Enter" && now !== undefined) pick(now);
    else if (e.key === "Escape") goBack();
    else return;
    e.preventDefault();
    e.stopPropagation();
    if (searching()) select();
  });
  (deps.keyTarget ?? window).addEventListener("keydown", (ev: Event) => {
    const e = ev as KeyboardEvent;
    if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
    if (/^[a-z]$/i.test(e.key) ? e.key.toLowerCase() !== "f" : e.code !== "KeyF") return;
    e.preventDefault();
    input.focus();
    input.select();
  });

  return { field, close };
}
