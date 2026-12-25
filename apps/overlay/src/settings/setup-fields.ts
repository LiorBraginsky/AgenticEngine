import { field, h, yesNo } from "./dom.js";

export interface SetupFields {
  line(label: string, input: HTMLInputElement): HTMLElement;
  key(input: HTMLInputElement): HTMLElement;
  yes(name: string, label: string, checked: boolean): { row: HTMLElement; box: HTMLInputElement };
}

const IN_SETTINGS: SetupFields = {
  line: (label, input) => field(label, input, undefined, true),
  key: (input) => field("API key", input, undefined, true),
  yes(name, label, checked) {
    const box = yesNo(name, checked);
    return { row: field(label, box), box };
  },
};

const IN_FIRST_RUN: SetupFields = {
  line: (label, input) => h("label", { className: "field" }, [h("span", { className: "field-label", text: label }), input]),
  key: (input) => input,
  yes(name, label, checked) {
    const box = h("input", { attrs: { type: "checkbox", name } });
    box.checked = checked;
    return { row: h("label", { className: "check" }, [box, h("span", { text: label })]), box };
  },
};

export const setupFields = (firstRun: boolean): SetupFields => (firstRun ? IN_FIRST_RUN : IN_SETTINGS);
