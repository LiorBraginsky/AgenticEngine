export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function band(orb: HTMLElement, title: string, sub: string): HTMLElement {
  const words = el("div", "ob-band-text");
  words.append(el("h1", "ob-title", title), el("p", "ob-text", sub));
  const node = el("div", "ob-band");
  node.append(orb, words);
  return node;
}

export function row(name: string, sub?: string): HTMLElement {
  const text = el("div", "ob-row-text");
  text.append(el("span", "ob-row-name", name), ...(sub === undefined ? [] : [el("span", "ob-row-sub", sub)]));
  const line = el("div", "ob-row");
  line.append(text);
  return line;
}
