/** Small DOM builders. createElement + textContent only: no innerHTML anywhere. */

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; title?: string; attrs?: Record<string, string> } = {},
  children: (Node | null)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.title) node.title = props.title;
  for (const [k, v] of Object.entries(props.attrs ?? {})) node.setAttribute(k, v);
  for (const c of children) if (c) node.appendChild(c);
  return node;
}

export interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}

export function select(
  name: string,
  options: Option[],
  value: string,
  onChange: (v: string) => void,
  disabled = false,
): HTMLSelectElement {
  const s = h("select", { attrs: { name } });
  for (const o of options) {
    const opt = h("option", { text: o.label });
    opt.value = o.value;
    if (o.disabled) opt.disabled = true;
    s.appendChild(opt);
  }
  s.value = value;
  s.disabled = disabled;
  s.addEventListener("change", () => onChange(s.value));
  return s;
}

/** A text input that reports on every keystroke (no re-render, so focus is kept). */
export function textInput(name: string, value: string, onInput: (v: string) => void, type = "text"): HTMLInputElement {
  const i = h("input", { attrs: { name, type } });
  i.value = value;
  i.addEventListener("input", () => onInput(i.value));
  return i;
}

export function field(label: string, control: Node, hint?: string): HTMLElement {
  return h("label", { className: "field" }, [
    h("span", { className: "field-label", text: label }),
    control,
    hint ? h("span", { className: "hint", text: hint }) : null,
  ]);
}

/**
 * One settings group (redesign v1: one container level). The title sits above the group's
 * body like a System Settings group, never inside another card.
 */
export function section(id: string, title: string, children: (Node | null)[]): HTMLElement {
  return h("section", { className: "card", attrs: { "data-section": id } }, [
    h("h2", { className: "card-title", text: title }),
    h("div", { className: "card-body" }, children),
  ]);
}
