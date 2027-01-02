const SVG_NS = "http://www.w3.org/2000/svg";

function part(tag: string, attrs: Readonly<Record<string, string>>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

export const letterOf = (name: string): string => (name.match(/[\p{L}\p{N}]/u)?.[0] ?? "").toUpperCase();

export function letterMark(name: string, size = 20): SVGElement {
  const mark = part("svg", { class: "ds-letter", viewBox: "0 0 24 24", width: String(size), height: String(size), "aria-hidden": "true" });
  const letter = part("text", { x: "12", y: "17" });
  letter.textContent = letterOf(name);
  mark.append(part("rect", { x: "1", y: "1", width: "22", height: "22", rx: "6" }), letter);
  return mark;
}
