import { button, textField, type FieldOptions } from "../ui/index.js";
import { field, h, yesNo } from "./dom.js";

export interface SetupButton {
  kind: "primary" | "connect" | "normal" | "link";
  onClick?: () => void;
  attrs?: Readonly<Record<string, string>>;
}

export interface SetupFields {
  line(label: string, input: HTMLInputElement): HTMLElement;
  key(input: HTMLInputElement, action: HTMLButtonElement | null): HTMLElement;
  yes(name: string, label: string, checked: boolean): { row: HTMLElement; box: HTMLInputElement };
  button(text: string, opts: SetupButton): HTMLButtonElement;
  input(opts: FieldOptions): HTMLInputElement;
}

const HOOKS = { primary: "", connect: "", normal: "secondary", link: "link" } as const;

const IN_SETTINGS: SetupFields = {
  line: (label, input) => field(label, input, undefined, true),
  key: (input, action) => field("API key", h("div", { className: "key-entry" }, [input, action]), undefined, true),
  yes(name, label, checked) {
    const box = yesNo(name, checked);
    return { row: field(label, box), box };
  },
  button: (text, opts) => button(text, { ...opts, className: HOOKS[opts.kind] }),
  input: textField,
};

const IN_FIRST_RUN: SetupFields = {
  line: (label, input) => h("label", { className: "field" }, [h("span", { className: "field-label", text: label }), input]),
  key: (input) => input,
  yes(name, label, checked) {
    const box = h("input", { attrs: { type: "checkbox", name } });
    box.checked = checked;
    return { row: h("label", { className: "check" }, [box, h("span", { text: label })]), box };
  },
  button(text, { kind, onClick, attrs = {} }) {
    const b = button(text, { ...(onClick ? { onClick } : {}), attrs });
    b.className = HOOKS[kind];
    return b;
  },
  input(opts) {
    const i = textField(opts);
    i.removeAttribute("class");
    return i;
  },
};

export const setupFields = (firstRun: boolean): SetupFields => (firstRun ? IN_FIRST_RUN : IN_SETTINGS);
