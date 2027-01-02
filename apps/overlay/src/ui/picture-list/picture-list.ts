import { el } from "../dom/dom.js";

export interface PictureListItem<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly picture: HTMLElement;
}

export interface PictureListOptions<T extends string> {
  readonly label: string;
  readonly name: string;
  readonly items: readonly PictureListItem<T>[];
  readonly onChange: (value: T) => void;
}

export interface PictureList<T extends string> {
  readonly el: HTMLElement;
  show(value: T): void;
}

export function pictureList<T extends string>({ label, name, items, onChange }: PictureListOptions<T>): PictureList<T> {
  const inputs = items.map(({ value }) => {
    const input = el("input");
    input.type = "radio";
    input.name = name;
    input.value = value;
    input.addEventListener("change", () => onChange(value));
    return input;
  });
  const box = el("div", "ds-picture-list", items.map(({ label: text, picture }, i) => {
    const view = el("span", "ds-picture-list-view", [picture]);
    view.setAttribute("aria-hidden", "true");
    return el("label", undefined, [inputs[i], view, el("span", "ds-picture-list-name", [text])]);
  }));
  box.setAttribute("role", "radiogroup");
  box.setAttribute("aria-label", label);
  return {
    el: box,
    show(value) {
      for (const input of inputs) input.checked = input.value === value;
    },
  };
}
