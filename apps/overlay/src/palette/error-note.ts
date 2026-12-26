import { button } from "../ui/index.js";
import { OPEN_SETTINGS } from "../widgets/status.js";

export function errorNote(text: string, openSettings?: () => void): HTMLElement {
  const note = document.createElement("div");
  note.className = "pl-error";
  note.textContent = text;
  if (openSettings !== undefined) note.appendChild(button(OPEN_SETTINGS, { onClick: openSettings }));
  return note;
}
