import { el } from "../ds.js";
import { moveTile, rowNode, tileNode, type Lead } from "./rows.js";

export interface ActionRow {
  id: string;
  label: string;
  lead: Lead;
  keys?: Element;
  run(): void;
}

export interface ActionListOptions {
  id: string;
  label: string;
  anchor: HTMLElement;
  returnTo: HTMLElement;
  rows: () => readonly ActionRow[];
  onMove: () => void;
  onRan: () => void;
}

export interface ActionList {
  el: HTMLElement;
  list: HTMLElement;
  isOpen(): boolean;
  open(): void;
  close(): void;
  refresh(): void;
  key(key: string): boolean;
}

export function actionList(opts: ActionListOptions): ActionList {
  const tile = tileNode();
  const list = el("div", "dd-list", [tile]);
  const panel = el("div", "dd-panel dd-actions", [list]);
  const root = el("div", "dd", [opts.anchor, panel]);
  list.id = opts.id;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", opts.label);
  panel.dataset["side"] = "up";
  panel.dataset["noDrag"] = "";

  let rows: readonly ActionRow[] = [];
  let nodes: HTMLElement[] = [];
  let at = 0;

  const isOpen = (): boolean => panel.hasAttribute("data-open");
  const close = (): void => panel.removeAttribute("data-open");
  const under = (e: Event): number => nodes.findIndex((n) => e.target instanceof Node && n.contains(e.target));

  function mark(to: number, jump: boolean): void {
    at = Math.max(0, Math.min(rows.length - 1, to));
    nodes.forEach((n, i) => n.setAttribute("aria-selected", String(i === at)));
    moveTile(tile, nodes[at] ?? null, jump);
    opts.onMove();
  }

  function refresh(): void {
    if (!isOpen()) return;
    rows = opts.rows();
    for (const n of nodes) n.remove();
    nodes = rows.map(({ id, label, lead, keys }) => {
      const node = rowNode({ label, lead, ...(keys === undefined ? {} : { aside: keys }) });
      node.id = `${opts.id}-${id}`;
      return node;
    });
    list.append(...nodes);
    mark(at, true);
  }

  function open(): void {
    at = 0;
    panel.setAttribute("data-open", "");
    refresh();
  }

  function run(row: ActionRow | undefined): void {
    close();
    row?.run();
    opts.onRan();
  }

  function key(name: string): boolean {
    if (!isOpen() || !["ArrowDown", "ArrowUp", "Enter"].includes(name)) return false;
    refresh();
    if (name === "Enter") run(rows[at]);
    else {
      mark(at + (name === "ArrowDown" ? 1 : -1), false);
      nodes[at]?.scrollIntoView({ block: "nearest" });
    }
    return true;
  }

  panel.addEventListener("mousedown", (e) => e.preventDefault());
  list.addEventListener("pointermove", (e) => {
    const to = under(e);
    if (to >= 0 && to !== at && (e.movementX !== 0 || e.movementY !== 0)) mark(to, false);
  });
  list.addEventListener("click", (e) => {
    const to = under(e);
    if (to < 0) return;
    opts.returnTo.focus();
    run(rows[to]);
  });

  return { el: root, list, isOpen, open, close, refresh, key };
}
