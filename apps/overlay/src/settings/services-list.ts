import { button, textField } from "../ui/index.js";
import { accountOf, dataConditionOf, dataNotice, type DataNotice } from "./data-notice.js";
import { h, section, setting } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import { modelRows, serviceMark, serviceRows, type ServiceRow } from "./model-service.js";
import type { KeyStatus, SettingsView } from "./types.js";
import type { Callbacks, UiState } from "./ui-types.js";

const TERMINAL = "Keys are stored in the macOS Keychain, never in files. Run the command in Terminal to add one, then restart the engine.";
const SAFE = "It goes straight to the macOS Keychain, never to a file, and is used at once.";

export function servicesSection(view: SettingsView, ui: UiState, cb: Callbacks): HTMLElement {
  const notices: (() => void)[] = [];
  cb.retention?.onAnswer(() => notices.forEach((show) => show()));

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
    const input = textField({ value: "", type: "password", name: `key-${key.name}`, label: `${name} key`, placeholder: "Paste your API key", attrs: { autocomplete: "off", spellcheck: "false" } });
    delete ui.keyNotes[key.name];
    ui.keyEntry = { name: key.name, input };
    redraw(input.name);
  }

  function keyButton(key: KeyStatus, name: string): HTMLElement {
    const opened = ui.keyEntry?.name === key.name;
    const text = opened ? "Cancel" : key.state === "missing" ? "Connect" : "Change key";
    return button(text, {
      onClick: () => (opened ? close(key) : open(key, name)),
      attrs: { name: `change-${key.name}`, "aria-label": `${text}: ${name}`, "aria-expanded": String(opened), "data-action": "change-key" },
    });
  }

  function entry(key: KeyStatus, name: string, input: HTMLInputElement): HTMLElement[] {
    const store = button("Save key", { kind: "primary", onClick: () => save(key, input), attrs: { "data-action": "store-key", "aria-label": `Save key: ${name}` } });
    input.onkeydown = (e) => {
      if (e.key === "Escape") close(key);
      if (e.key !== "Enter") return;
      e.preventDefault();
      save(key, input);
    };
    return [h("div", { className: "key-entry" }, [input, store]), h("p", { className: "hint sv-wide", text: SAFE })];
  }

  function command(key: KeyStatus): HTMLElement {
    const copy = button("Copy", { onClick: () => cb.copy(key.setCommand), attrs: { "aria-label": `Copy the command for ${key.label}` } });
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

  function noticeOf(key: KeyStatus): DataNotice | undefined {
    const watch = cb.retention;
    const about = { condition: dataConditionOf(view, key.provider), account: accountOf(view, key.provider) };
    const typing = view.keyEntry === true ? ui.keyEntry?.name === key.name : key.state !== "present";
    if (watch === undefined || (about.condition === undefined && about.account === undefined) || (key.state === "missing" && !typing)) return undefined;
    const notice = dataNotice(about, watch.api);
    const show = (): void => notice.show(watch.stateOf(key.provider), typing);
    show();
    notices.push(show);
    return notice;
  }

  function rowOf(s: ServiceRow): HTMLElement {
    const notice = s.key === undefined ? undefined : noticeOf(s.key);
    notice?.line.classList.add("sv-wide");
    const control = s.key === undefined ? button("Manage", { attrs: { "aria-label": `Manage ${s.name}`, "data-manage": s.managed ?? "servers", ...(s.choice !== undefined ? { "data-open": s.choice } : {}) } }) : view.keyEntry === true ? keyButton(s.key, s.name) : null;
    return h("div", { className: "field sv-row", attrs: s.key === undefined ? { "data-service": s.name } : { "data-service": s.name, "data-key": s.key.name } }, [
      h("span", { className: "ml-logo" }, [serviceMark(s, 20)]),
      h("span", { className: "field-text" }, [
        h("span", { className: "field-label", text: notice === undefined ? s.name : `${s.name} ` }, [notice?.badge ?? null]),
        h("span", { className: `hint key-state ${s.key?.state ?? "present"}`, text: s.note }),
      ]),
      control,
      ...(s.key !== undefined ? below(s.key, s.name) : []),
      notice?.line ?? null,
      s.key === undefined ? null : (cb.oneKey?.draw(view, s.key.provider, cb.voice?.browse) ?? null),
    ]);
  }

  const connect = button("Connect a service", { kind: "link", className: "link", attrs: { "data-action": "connect" } });
  const box = setting("services", section("services", nameOf("services"), [
    view.keyEntry === true ? null : h("p", { className: "hint", text: TERMINAL }),
    ...serviceRows(view).map(rowOf),
    cb.mac?.draw(modelRows(view).some((m) => m.service.local === true)) ?? null,
  ], connect));
  return box;
}
