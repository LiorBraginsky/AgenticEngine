import { button, icon } from "../ui/index.js";

export function openButton(label: string, onClick: () => void): HTMLButtonElement {
  const open = button(label, { kind: "plain", tight: true, onClick, className: "st-open" });
  open.append(icon("next", 14));
  return open;
}
