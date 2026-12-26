import type { ScreenNode, ScreenRect, ScreenSeen } from "@agentic/contracts";

export const MAX_LISTING_CHARS = 14_000;
const TEXT_LIMITS = [600, 200, 80] as const;
const WRAPPERS = new Set(["AXGroup", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem", "AXUnknown", "AXGenericElement", "AXCell", "AXRow"]);

interface Item {
  node: ScreenNode;
  children: Item[];
}

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

function kind(role: string): string {
  const words = role.replace(/^AX/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words === "static text" ? "text" : words;
}

function treeOf(nodes: readonly ScreenNode[]): Item[] {
  const items = new Map(nodes.map((node) => [node.n, { node, children: [] as Item[] }]));
  const top: Item[] = [];
  for (const item of items.values()) {
    const parent = item.node.parent === null ? undefined : items.get(item.node.parent);
    (parent ? parent.children : top).push(item);
  }
  return top;
}

function tidy(items: readonly Item[], saidAbove = ""): Item[] {
  return items.flatMap((item) => {
    const own = flat(`${item.node.label} ${item.node.value}`);
    const wrapper = WRAPPERS.has(item.node.role);
    const children = tidy(item.children, own || saidAbove);
    if (own === "" && children.length === 0 && (wrapper || item.node.role === "AXStaticText")) return [];
    if (own === "" && wrapper && children.length === 1) return children;
    if (children.length === 0 && item.node.role === "AXStaticText" && own === saidAbove) return [];
    return [{ node: item.node, children }];
  });
}

function place(rect: ScreenRect, window: ScreenRect): string {
  const share = (part: number, whole: number): number => Math.round((100 * part) / Math.max(whole, 1));
  return `[left ${share(rect.x - window.x, window.w)}% top ${share(rect.y - window.y, window.h)}%, ${share(rect.w, window.w)}×${share(rect.h, window.h)}%]`;
}

interface Line {
  node: ScreenNode;
  text: string;
}

function lines(items: readonly Item[], window: ScreenRect, max: number, depth = 0): Line[] {
  return items.flatMap(({ node, children }) => {
    const label = cut(flat(node.label), max);
    const value = cut(flat(node.value), max);
    const parts = [
      `s${node.n}`,
      kind(node.role),
      label && JSON.stringify(label),
      value && value !== label && `${label ? "= " : ""}${JSON.stringify(value)}`,
      node.marks.length > 0 && `(${node.marks.join(", ")})`,
      children.length > 0 && place(node.rect, window),
    ];
    return [{ node, text: "  ".repeat(depth) + parts.filter(Boolean).join(" ") }, ...lines(children, window, max, depth + 1)];
  });
}

const TAKES_TEXT = new Set(["AXTextField", "AXTextArea", "AXComboBox"]);
const ONLY_SAYS = new Set(["AXStaticText", "AXHeading", "AXImage", "AXGroup", "paragraph"]);
const FIRST: ReadonlyArray<{ fits: (node: ScreenNode) => boolean; limit: number }> = [
  { fits: (node) => TAKES_TEXT.has(node.role) || node.marks.includes("focused"), limit: MAX_LISTING_CHARS },
  { fits: (node) => !ONLY_SAYS.has(node.role), limit: MAX_LISTING_CHARS / 2 },
  { fits: () => true, limit: MAX_LISTING_CHARS },
];

const joined = (all: readonly Line[]): string => all.map((l) => l.text).join("\n");

function fitting(all: readonly Line[]): string {
  const kept = new Set<Line>();
  let used = 0;
  const field = all.findLastIndex((line) => FIRST[0]?.fits(line.node));
  const nearest = field < 0 ? all : all.map((line, i) => ({ line, far: Math.abs(i - field) })).sort((a, b) => a.far - b.far).map(({ line }) => line);
  for (const [turn, { fits, limit }] of FIRST.entries()) {
    for (const line of turn === 1 ? nearest : all) {
      if (kept.has(line) || !fits(line.node)) continue;
      if (used + line.text.length + 1 > limit) break;
      used += line.text.length + 1;
      kept.add(line);
    }
  }
  return joined(all.filter((line) => kept.has(line)));
}

export function describeWindow(seen: ScreenSeen): { text: string; whole: boolean } {
  const items = tidy(treeOf(seen.nodes));
  let all: Line[] = [];
  for (const max of TEXT_LIMITS) {
    all = lines(items, seen.window.rect, max);
    const text = joined(all);
    if (text.length <= MAX_LISTING_CHARS) return { text, whole: !seen.partial };
  }
  return { text: fitting(all), whole: false };
}
