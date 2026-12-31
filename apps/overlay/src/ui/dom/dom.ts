export type Children = (Node | string | null | undefined)[];

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, children: Children = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const c of children) {
    if (c === null || c === undefined) continue;
    node.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return node;
}

export function freeText<E extends HTMLElement>(node: E): E {
  node.dir = "auto";
  return node;
}
