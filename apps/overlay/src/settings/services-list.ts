import { h, section, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { serviceMark, serviceRows, type ServiceRow } from "./model-service.js";
import type { KeyStatus, SettingsView } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";

const TERMINAL = "Keys are stored in the macOS Keychain, never in files. Run the command in Terminal to add one, then restart the engine.";
const SAFE = "It goes straight to the macOS Keychain, never to a file, and is used at once.";

function button(text: string, attrs: Record<string, string>, className = "secondary"): HTMLButtonElement {
  return h("button", { className, text, attrs: { type: "button", ...attrs } });
}

export function servicesSection(view: SettingsView, ui: UiState, cb: Callbacks): HTMLElement {
  const redraw = (focus: string): void => {
    const next = servicesSection(view, ui, cb);
    box.replaceWith(next);
    [...next.querySelectorAll<HTMLElement>("[name]")].find((n) => n.getAttribute("name") === focus)?.focus();
  };

  const close = (key: KeyStatus): void => {
    ui.keyEntry = undefined;
    redraw(`change-${key.name}`);
  };

  function save(key: KeyStatus, input: HTMLInputElement): void {
    const value = input.value.trim();
    input.value = "";
    if (value === "") {
      ui.keyNotes[key.name] = "Paste a key first.";
      return redraw(input.name);
    }
    close(key);
    cb.storeKey(key.name, key.provider, value);
  }

  function open(key: KeyStatus, name: string): void {
    const input = h("input", { attrs: { type: "password", name: `key-${key.name}`, "aria-label": `${name} key`, autocomplete: "off", spellcheck: "false", placeholder: "Paste your API key" } });
    delete ui.keyNotes[key.name];
    ui.keyEntry = { name: key.name, input };
    redraw(input.name);
  }

  function keyButton(key: KeyStatus, name: string): HTMLElement {
    const opened = ui.keyEntry?.name === key.name;
    const text = opened ? "Cancel" : key.state === "missing" ? "Connect" : "Change key";
    const b = button(text, { name: `change-${key.name}`, "aria-label": `${text}: ${name}`, "aria-expanded": String(opened), "data-action": "change-key" });
    b.addEventListener("click", () => (opened ? close(key) : open(key, name)));
    return b;
  }

  function entry(key: KeyStatus, name: string, input: HTMLInputElement): HTMLElement[] {
    const store = button("Save key", { "data-action": "store-key", "aria-label": `Save key: ${name}` }, "");
    store.addEventListener("click", () => save(key, input));
    input.onkeydown = (e) => {
      if (e.key === "Escape") close(key);
      if (e.key !== "Enter") return;
      e.preventDefault();
      save(key, input);
    };
    return [h("div", { className: "key-entry" }, [input, store]), h("p", { className: "hint sv-wide", text: SAFE })];
  }

  function command(key: KeyStatus): HTMLElement {
    const copy = button("Copy", { "aria-label": `Copy the command for ${key.label}` });
    copy.addEventListener("click", () => cb.copy(key.setCommand));
    return h("div", { className: "key-fix" }, [h("code", { text: key.setCommand }), copy]);
  }

  function below(key: KeyStatus, name: string): HTMLElement[] {
    if (view.keyEntry !== true) return key.state === "present" ? [] : [command(key)];
    const note = ui.keyNotes[key.name];
    return [
      ...(ui.keyEntry?.name === key.name ? entry(key, name, ui.keyEntry.input) : []),
      ...(note !== undefined ? [h("p", { className: "hint sv-wide", attrs: { role: "status", "data-note": "key" }, text: note })] : []),
    ];
  }

  function rowOf(s: ServiceRow): HTMLElement {
    const control = s.key === undefined ? button("Manage", { "aria-label": `Manage ${s.name}`, "data-manage": s.managed ?? "servers", ...(s.choice !== undefined ? { "data-open": s.choice } : {}) }) : view.keyEntry === true ? keyButton(s.key, s.name) : null;
    return h("div", { className: "field sv-row", attrs: s.key === undefined ? { "data-service": s.name } : { "data-service": s.name, "data-key": s.key.name } }, [
      h("span", { className: "ml-logo" }, [serviceMark(s, 20)]),
      h("span", { className: "field-text" }, [
        h("span", { className: "field-label", text: s.name }),
        h("span", { className: `hint key-state ${s.key?.state ?? "present"}`, text: s.note }),
      ]),
      control,
      ...(s.key !== undefined ? below(s.key, s.name) : []),
    ]);
  }

  const connect = button("Connect a service", { "data-action": "connect" }, "link");
  const box = setting("services", section("services", nameOf("services"), [
    view.keyEntry === true ? null : h("p", { className: "hint", text: TERMINAL }),
    ...serviceRows(view).map(rowOf),
  ], connect));
  return box;
}
