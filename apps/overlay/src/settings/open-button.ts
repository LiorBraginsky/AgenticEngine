import { button, icon } from "../ui/ds.js";

export function openButton(label: string, onClick: () => void): HTMLButtonElement {
  const open = button(label, { kind: "plain", onClick });
  open.classList.add("st-open");
  open.append(icon("next", 14));
  return open;
}
