import { el, icon } from "../ds.js";
import { groupNode, listControl, listId, plain, setAttrs, type ListRow } from "./list-control.js";
import { gridRowNode, type Lead } from "./rows.js";

export interface PickRow {
  id: string;
  label: string;
  note?: string | Element;
  aside?: string | Element;
  lead?: Lead;
  side?: Element;
  isChosen?: boolean;
  isDisabled?: boolean;
  staysOpen?: boolean;
  pick(): void;
}

export interface PickGroup {
  name?: string;
  rows: readonly PickRow[];
  status?: string;
  isProblem?: boolean;
}

export interface PickContent {
  groups: readonly PickGroup[];
  pinned?: readonly PickRow[];
  isWaiting?: boolean;
}

export interface PickTrigger {
  text: string;
  about?: string;
  lead?: Lead;
  state?: readonly (Node | null)[];
}

export interface PickListOptions {
  name: string;
  label: string;
  look?: "field" | "tile" | "plain";
  size?: "regular" | "small";
  trigger: PickTrigger;
  foot?: string;
  find?: { label: string; onInput?(query: string): void } | undefined;
  onOpen?(): void;
  content(query: string): PickContent;
}

export interface PickList {
  el: HTMLElement;
  close(): void;
  refresh(): void;
  update(next: PickListOptions): void;
}

interface Row extends ListRow {
  row: PickRow;
}

export function pickList(first: PickListOptions): PickList {
  const id = listId();
  const mark = el("span", "dd-lead");
  const shown = el("span", "dd-value");
  const trigger = el("button", "dd-trigger", [mark, shown, first.look === "plain" ? null : icon("down", 14)]);
  const root = el("div", "dd", [trigger]);
  const pinned = el("div", "dd-list dd-pinned");
  const state = el("div", "dd-card-state");
  const card = first.look === "tile" ? el("div", "dd-card", [root, state]) : null;

  root.dataset["look"] = first.look ?? "field";
  root.dataset["size"] = first.size ?? "regular";
  trigger.type = "button";
  trigger.name = first.name;
  setAttrs(pinned, { role: "presentation" });

  let opts = first;
  let rows: Row[] = [];
  let isWaiting = false;

  const ctl = listControl<Row>({
    id,
    label: first.label,
    role: "grid",
    root,
    trigger,
    pinned,
    below: [],
    ...(card === null ? {} : { anchor: card }),
    rows: () => rows,
    beforeOpen: () => {
      opts.onOpen?.();
      draw();
    },
    start,
    search: () => {
      opts.find?.onInput?.(ctl.input.value);
      draw();
      ctl.redrawn(start(), false);
      report();
    },
    pick: ({ row }) => {
      if (row.staysOpen !== true) ctl.close();
      row.pick();
    },
    onClose: () => {
      rows = [];
      ctl.list.replaceChildren(ctl.tile);
      pinned.replaceChildren();
    },
  });
  const { list, tile } = ctl;

  function start(): Row | null {
    if (isWaiting) return null;
    const chosen = ctl.input.value === "" ? rows.find((r) => r.row.isChosen) : undefined;
    return chosen ?? rows.find((r) => list.contains(r.node)) ?? null;
  }

  function addRow(row: PickRow): HTMLElement {
    const { node, cell, side } = gridRowNode({ ...row, tick: row.isChosen !== undefined }, row.side);
    const at = `${id}-${rows.length}`;
    cell.id = at;
    if (side !== undefined) side.id = `${at}-side`;
    node.dataset["pick"] = row.id;
    const selected = row.isChosen === undefined ? null : String(row.isChosen);
    for (const n of [node, cell]) setAttrs(n, { "aria-selected": selected, "aria-disabled": row.isDisabled === true ? "true" : null });
    rows.push({ node, cell, label: plain(row.label), row, isAction: row.isChosen === undefined, ...(side === undefined ? {} : { side }) });
    return node;
  }

  function statusNode(text: string, isProblem: boolean): HTMLElement {
    const cell = el("div", "dd-none", [text]);
    cell.setAttribute("role", "gridcell");
    cell.toggleAttribute("data-problem", isProblem);
    const node = el("div", "dd-status", [cell]);
    node.setAttribute("role", "row");
    return node;
  }

  function draw(): void {
    const now = opts.content(ctl.input.value);
    isWaiting = now.isWaiting === true;
    rows = [];
    const groups = now.groups.map(({ name, rows: own, status, isProblem }, i) => groupNode(`${id}-name-${i}`, "rowgroup", name, [
      ...own.map(addRow),
      ...(status === undefined ? [] : [statusNode(status, isProblem === true)]),
    ]));
    list.replaceChildren(tile, ...groups);
    const last = now.pinned ?? [];
    pinned.hidden = last.length === 0;
    pinned.replaceChildren(...(last.length === 0 ? [] : [groupNode("", "rowgroup", undefined, last.map(addRow))]));
  }

  function report(): void {
    if (opts.find === undefined) return;
    const said = [...list.querySelectorAll(".dd-status")].map((n) => n.textContent);
    const count = rows.filter((r) => r.row.staysOpen !== true && list.contains(r.node)).length;
    ctl.say(isWaiting || count === 0 ? said.join(" ") : `${count} ${count === 1 ? "result" : "results"}`);
  }

  function refresh(): void {
    if (!ctl.isOpen()) return;
    const was = ctl.active;
    const at = rows.findIndex((r) => r === was);
    ctl.forgetPress();
    draw();
    const same = was === null || was.row.staysOpen === true ? undefined : rows.find((r) => r.row.id === was.row.id);
    const next = same ?? (was === null ? start() : rows[Math.min(at, rows.length - 1)]);
    ctl.redrawn(next ?? null, same !== undefined);
    report();
  }

  function show(): void {
    const { text, about, lead, state: below = [] } = opts.trigger;
    shown.textContent = text;
    mark.replaceChildren(...(lead === undefined ? [] : [typeof lead === "string" ? icon(lead) : lead]));
    setAttrs(trigger, { "aria-label": about ?? null });
    state.replaceChildren(...below.filter((n) => n !== null));
    ctl.setSearch(opts.find?.label ?? null, opts.find?.label);
    ctl.setFoot(opts.foot);
  }

  show();
  return {
    el: card ?? root,
    close: ctl.close,
    refresh,
    update(next) {
      opts = next;
      show();
      refresh();
    },
  };
}
