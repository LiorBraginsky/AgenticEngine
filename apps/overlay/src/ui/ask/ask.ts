import { button } from "../button/button.js";
import { el } from "../dom/dom.js";

export interface AskOptions {
  title: string;
  text: string | readonly string[];
  yes: string;
  onYes(): void;
}

let asked = 0;

export function ask({ title, text, yes, onYes }: AskOptions): HTMLDialogElement {
  const id = `ds-ask-${++asked}`;
  const from = document.activeElement;
  const [name, words] = [el("h2", "ds-ask-title", [title]), el("div", "ds-ask-text", [text].flat().map((line) => el("p", "", [line])))];
  name.id = id;
  words.id = `${id}-text`;
  const box = el("dialog", "ds ds-ask", [name, words]);
  box.setAttribute("role", "alertdialog");
  box.setAttribute("aria-labelledby", name.id);
  box.setAttribute("aria-describedby", words.id);
  box.dataset["question"] = "";
  let said = false;
  const cancel = button("Cancel", { onClick: () => box.close(), attrs: { name: "ask-cancel" } });
  const agree = button(yes, { kind: "danger", onClick: () => { said = true; box.close(); }, attrs: { name: "ask-yes" } });
  box.append(el("div", "ds-ask-end", [cancel, agree]));
  box.addEventListener("close", () => {
    box.remove();
    if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    if (said) onYes();
  });
  box.addEventListener("keydown", (e) => e.stopPropagation());
  document.body.append(box);
  box.showModal();
  cancel.focus();
  return box;
}
