import { el, freeText } from "../dom/dom.js";
import { textArea } from "../field/field.js";

const COUNT_FROM = 0.9;
const inWords = (n: number): string => n.toLocaleString("en-US");

export interface LongTextOptions {
  label: string;
  limit: number;
  placeholder?: string;
  onInput?: () => void;
  onSubmit?: () => void;
}

export interface LongText {
  el: HTMLElement;
  value(): string;
  over(): number;
  show(text: string): void;
  saved(text: string): void;
  focus(): void;
}

let uid = 0;

export function longText({ label, limit, placeholder = "", onInput, onSubmit }: LongTextOptions): LongText {
  const field = freeText(textArea({ value: "", label }));
  field.classList.add("ds-long-field");
  field.placeholder = placeholder;
  field.spellcheck = false;
  const count = el("p", "ds-long-count");
  count.id = `ds-long-${++uid}`;
  field.setAttribute("aria-describedby", count.id);
  const over = (): number => Math.max(0, field.value.length - limit);

  function tell(): void {
    const length = field.value.length;
    count.hidden = length < limit * COUNT_FROM;
    count.classList.toggle("ds-long-over", over() > 0);
    count.textContent = count.hidden ? "" : `${inWords(length)} of ${inWords(limit)} characters${over() > 0 ? `, ${inWords(over())} too many` : ""}`;
    field.setAttribute("aria-invalid", String(over() > 0));
  }

  field.addEventListener("input", () => {
    tell();
    onInput?.();
  });
  field.addEventListener("keydown", (e) => {
    if (e.isComposing || e.key !== "Enter" || !(e.metaKey || e.ctrlKey)) return;
    e.preventDefault();
    onSubmit?.();
  });
  tell();

  return {
    el: el("div", "ds-long", [field, count]),
    value: () => field.value,
    over,
    show(text) {
      if (field.value === text) return;
      const { selectionStart, selectionEnd, scrollTop } = field;
      field.value = text;
      if (document.activeElement === field) field.setSelectionRange(selectionStart, selectionEnd);
      field.scrollTop = scrollTop;
      tell();
    },
    saved: (text) => { field.defaultValue = text; },
    focus: () => field.focus({ preventScroll: true }),
  };
}
