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
  isUnfiltered?: boolean;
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
  group: number;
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
  let groups: readonly PickGroup[] = [];
  let isWaiting = false;
  let wantsStart = false;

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

  function isFound({ group }: Row): boolean {
    const from = groups[group];
    return from !== undefined && from.isProblem !== true && (from.isUnfiltered !== true || (ctl.input.value === "" && groups.every((g) => g.isProblem !== true)));
  }

  function start(): Row | null {
    wantsStart = isWaiting;
    if (isWaiting) return null;
    const chosen = ctl.input.value === "" ? rows.find((r) => r.row.isChosen) : undefined;
    return chosen ?? rows.find(isFound) ?? null;
  }

  function addRow(row: PickRow, group: number): HTMLElement {
    const { node, cell, side } = gridRowNode({ ...row, tick: row.isChosen !== undefined }, row.side);
    const at = `${id}-${rows.length}`;
    cell.id = at;
    if (side !== undefined) side.id = `${at}-side`;
    node.dataset["pick"] = row.id;
    const selected = row.isChosen === undefined ? null : String(row.isChosen);
    for (const n of [node, cell]) setAttrs(n, { "aria-selected": selected, "aria-disabled": row.isDisabled === true ? "true" : null });
    rows.push({ node, cell, label: plain(row.label), row, group, isAction: row.isChosen === undefined, ...(side === undefined ? {} : { side }) });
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
    groups = now.groups;
    const boxes = groups.map(({ name, rows: own, status, isProblem }, i) => groupNode(`${id}-name-${i}`, "rowgroup", name, [
      ...own.map((row) => addRow(row, i)),
      ...(status === undefined ? [] : [statusNode(status, isProblem === true)]),
    ]));
    list.replaceChildren(tile, ...boxes);
    const last = now.pinned ?? [];
    pinned.hidden = last.length === 0;
    pinned.replaceChildren(...(last.length === 0 ? [] : [groupNode("", "rowgroup", undefined, last.map((row) => addRow(row, groups.length)))]));
  }

  function report(): void {
    if (opts.find === undefined) return;
    const count = isWaiting ? 0 : rows.filter((r) => r.row.staysOpen !== true && (ctl.input.value === "" ? list.contains(r.node) : isFound(r))).length;
    const told = [...list.querySelectorAll(count === 0 ? ".dd-status" : ".dd-status [data-problem]")].map((n) => n.textContent);
    ctl.say([...(count === 0 ? [] : [`${count} ${count === 1 ? "result" : "results"}`]), ...told].join(". "));
  }

  function refresh(): void {
    if (!ctl.isOpen()) return;
    const was = ctl.active;
    const known = new Set(rows.map((r) => r.row.id));
    ctl.forgetPress();
    draw();
    const added = was?.row.staysOpen === true ? rows.find((r) => r.group === was.group && !known.has(r.row.id)) : undefined;
    const same = was === null || added !== undefined ? undefined : rows.find((r) => r.row.id === was.row.id);
    if (was !== null) wantsStart = false;
    const next = added ?? same ?? (wantsStart ? start() : null);
    ctl.redrawn(next, same !== undefined);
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
