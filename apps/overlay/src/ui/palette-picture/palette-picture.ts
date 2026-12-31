import { el } from "../dom/dom.js";

export function palettePicture(): HTMLElement {
  const picture = el("div", "ds-palpic", [
    el("div", "ds-palpic-ask", ["Ask Engine…"]),
    el("div", "ds-palpic-picked"),
    el("div", "ds-palpic-line"),
    el("div", "ds-palpic-line"),
  ]);
  picture.setAttribute("aria-hidden", "true");
  return picture;
}
