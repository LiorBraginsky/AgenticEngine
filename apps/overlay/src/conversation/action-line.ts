import type { ConversationAction } from "@agentic/contracts";
import { isHttpUrl } from "../connectors/connectors-api.js";
import { background } from "../lifecycle/background.js";

export type FeedAction = ConversationAction;

export interface ActionLineDeps {
  undo?: (factId: string) => Promise<boolean>;
  openFact?: (factId: string) => void;
  openLink?: (url: string) => void;
}

interface Group {
  verb: string;
  actions: FeedAction[];
  label: string;
  service?: true;
}

const UNNAMED = new Set<string | undefined>([undefined, "Used a tool", "Used a read-only tool"]);
const isNamed = (a: FeedAction): boolean => a.kind === "tool" || !UNNAMED.has(a.summary);
const isService = (a: FeedAction): boolean => a.kind === "connector" || a.kind === "tool";
const countOf = (a: FeedAction): number => a.count ?? 1;
const total = (list: readonly FeedAction[]): number => list.reduce((n, a) => n + countOf(a), 0);
const times = (n: number): string => (n > 1 ? ` ×${n}` : "");
const goneText = (n: number): string => (n === 1 ? "This fact was changed or deleted later" : `${n} facts were changed or deleted later`);
const facts = (n: number): string => `${n} ${n === 1 ? "fact" : "facts"}`;

function serviceGroups(actions: readonly FeedAction[], state: "done" | "waiting" | "failed"): Group[] {
  const byPlace = new Map<string, FeedAction[]>();
  for (const a of actions) {
    const st = a.failed === true ? "failed" : a.waiting === true ? "waiting" : "done";
    if (!isService(a) || st !== state) continue;
    const key = `${a.kind}\u0000${a.place ?? ""}\u0000${isNamed(a) && state === "done" ? a.summary ?? "" : ""}`;
    byPlace.set(key, [...(byPlace.get(key) ?? []), a]);
  }
  return [...byPlace.values()].map((list) => {
    const place = list[0]!.place ?? "a tool";
    const n = total(list);
    const one = new Set(list.map((a) => a.summary)).size === 1 ? list[0]!.summary : undefined;
    const label =
      state === "failed" ? `Could not use ${place}${times(n)}`
      : state === "waiting" ? `Waiting for approval: ${place}${times(n)}`
      : isNamed(list[0]!) && one !== undefined ? `${one}${times(n)}`
      : `Used ${place}${times(n)}`;
    return { verb: label, actions: list, label, service: true as const };
  });
}

function groups(actions: readonly FeedAction[]): Group[] {
  const of = (kind: FeedAction["kind"], failed: boolean): FeedAction[] =>
    actions.filter((a) => !isService(a) && (failed ? a.failed === true && (kind === "forgot" ? a.kind === "forgot" : a.kind !== "forgot") : a.failed !== true && a.kind === kind));
  const memory = (verb: string, list: FeedAction[]): Group => ({ verb, actions: list, label: `${verb} ${facts(total(list))}` });
  return [
    memory("Recalled", of("recalled", false)),
    memory("Remembered", of("remembered", false)),
    memory("Forgot", of("forgot", false)),
    ...serviceGroups(actions, "done"),
    ...serviceGroups(actions, "waiting"),
    memory("Could not remember", of("remembered", true)),
    memory("Could not forget", of("forgot", true)),
    ...serviceGroups(actions, "failed"),
  ].filter((g) => g.actions.length > 0);
}

export function actionSummary(actions: readonly FeedAction[]): string {
  return groups(actions).map((g) => g.label).join(" · ");
}

const saysItAll = ([a, ...more]: readonly FeedAction[]): boolean =>
  a !== undefined && more.length === 0 && isNamed(a) && a.link === undefined && a.failed !== true && a.waiting !== true;

type UndoState = "busy" | "undone" | "error";

export interface ActionLines {
  build(key: string, actions: readonly FeedAction[] | undefined): HTMLElement | undefined;
}

export function createActionLines(deps: ActionLineDeps, redraw: (key: string, focus?: string) => void): ActionLines {
  const open = new Set<string>();
  const undos = new Map<string, UndoState>();
  const gone = new Set<string>();
  const inFlight = new Set<string>();
  const drawnIds = new Map<string, Set<string>>();
  const idsAtUndo = new Map<string, Set<string>>();
  let seq = 0;
  const undoKey = (key: string, factId: string): string => `${key}\u0000${factId}`;

  async function runUndo(key: string, factId: string): Promise<void> {
    const k = undoKey(key, factId);
    if (deps.undo === undefined || inFlight.has(factId) || gone.has(factId)) return;
    undos.set(k, "busy");
    inFlight.add(factId);
    redraw(key, "feed-acts-toggle");
    let ok = false;
    try {
      ok = await deps.undo(factId);
    } catch {
      ok = false;
    }
    inFlight.delete(factId);
    undos.set(k, ok ? "undone" : "error");
    if (ok) {
      gone.add(factId);
      if (!idsAtUndo.has(key)) idsAtUndo.set(key, new Set(drawnIds.get(key)));
    }
    redraw(key, ok ? "feed-acts-toggle" : "feed-act-undo");
  }

  function item(key: string, a: FeedAction, text: string): HTMLLIElement {
    const li = document.createElement("li");
    li.className = `feed-act feed-act-${a.kind}${a.failed === true ? " feed-act-failed" : ""}`;
    const factId = a.fact_id;
    const state = factId === undefined ? undefined : undos.get(undoKey(key, factId));
    const live = factId !== undefined && !gone.has(factId) && a.failed !== true && a.kind !== "forgot";
    const shown = state === "undone" && a.kind === "remembered" ? `${text} (undone)` : a.changed === "later" ? `${text} (changed later)` : text;
    if (deps.openFact !== undefined && live) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "feed-act-fact";
      b.tabIndex = -1;
      b.textContent = shown;
      b.title = "Open in Memory → Facts";
      const openFact = deps.openFact;
      b.addEventListener("click", () => openFact(factId));
      li.appendChild(b);
    } else {
      const s = document.createElement("span");
      s.className = "feed-act-text";
      s.textContent = shown;
      li.appendChild(s);
    }
    const firstSeen = factId === undefined || (idsAtUndo.get(key)?.has(factId) ?? true);
    if (a.kind === "remembered" && a.changed === undefined && live && firstSeen && deps.undo !== undefined) {
      const u = document.createElement("button");
      u.type = "button";
      u.className = "feed-act-undo";
      u.tabIndex = -1;
      u.textContent = state === "busy" ? "Undoing…" : "Undo";
      u.disabled = state === "busy" || inFlight.has(factId);
      u.setAttribute("aria-label", `Undo: forget ${a.text ?? "this fact"}`);
      u.addEventListener("click", () => background(runUndo(key, factId), "conversation/action-line"));
      li.appendChild(u);
      if (state === "error") {
        const e = document.createElement("span");
        e.className = "feed-act-error";
        e.setAttribute("role", "status");
        e.textContent = "Could not undo. Try again.";
        li.appendChild(e);
      }
    }
    return li;
  }

  function serviceItem(a: FeedAction): HTMLLIElement {
    const li = document.createElement("li");
    li.className = `feed-act feed-act-service feed-act-${a.kind}${a.failed === true ? " feed-act-failed" : ""}${a.waiting === true ? " feed-act-waiting" : ""}`;
    const state = UNNAMED.has(a.summary) ? "" : a.failed === true ? " (failed)" : a.waiting === true ? " (waiting)" : "";
    const text = `${a.summary ?? "Used a tool"}${times(countOf(a))}${state}`;
    const link = a.link !== undefined && isHttpUrl(a.link) ? a.link : undefined;
    if (link !== undefined && deps.openLink !== undefined) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "feed-act-link";
      b.tabIndex = -1;
      b.textContent = text;
      b.title = "Open in the browser";
      const openLink = deps.openLink;
      b.addEventListener("click", () => openLink(link));
      li.appendChild(b);
    } else {
      const span = document.createElement("span");
      span.className = "feed-act-text";
      span.textContent = text;
      li.appendChild(span);
    }
    return li;
  }

  function group(key: string, g: Group): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "feed-acts-group";
    const head = document.createElement("span");
    head.className = "feed-acts-head";
    li.appendChild(head);
    if (g.service === true) {
      const only = g.actions.length === 1 ? serviceItem(g.actions[0]!) : undefined;
      if (only?.textContent === g.label) {
        only.classList.add("feed-acts-group");
        return only;
      }
      head.textContent = g.label;
      const list = document.createElement("ul");
      list.className = "feed-acts-items feed-acts-services";
      for (const a of g.actions) list.appendChild(serviceItem(a));
      li.appendChild(list);
      return li;
    }
    const named = g.actions.filter((a) => a.text !== undefined);
    const lost = total(g.actions.filter((a) => a.gone === true));
    const unnamed = total(g.actions) - total(named) - lost;
    if (named.length === 0 && lost === 0) {
      head.textContent = `${g.verb} ${facts(unnamed)}`;
      return li;
    }
    head.textContent = g.verb;
    const list = document.createElement("ul");
    list.className = "feed-acts-items";
    for (const a of named) list.appendChild(item(key, a, a.text!));
    if (unnamed > 0) list.appendChild(item(key, { kind: g.actions[0]!.kind }, `${unnamed} more ${unnamed === 1 ? "fact" : "facts"}`));
    if (lost > 0) list.appendChild(item(key, { kind: g.actions[0]!.kind }, goneText(lost)));
    li.appendChild(list);
    return li;
  }

  function build(key: string, actions: readonly FeedAction[] | undefined): HTMLElement | undefined {
    if (actions === undefined || actions.length === 0) return undefined;
    drawnIds.set(key, new Set(actions.flatMap((a) => (a.kind === "remembered" && a.fact_id !== undefined ? [a.fact_id] : []))));
    const box = document.createElement("div");
    box.className = "feed-acts";
    if (actions.every((a) => a.text === undefined && a.gone !== true && !isService(a)) || saysItAll(actions)) {
      const plain = document.createElement("span");
      plain.className = "feed-acts-plain";
      plain.textContent = actionSummary(actions);
      box.appendChild(plain);
      return box;
    }
    const expanded = open.has(key);
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "feed-acts-toggle";
    toggle.textContent = actionSummary(actions);
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.addEventListener("click", () => {
      if (open.has(key)) open.delete(key);
      else open.add(key);
      redraw(key, "feed-acts-toggle");
    });
    box.appendChild(toggle);
    if (expanded) {
      const list = document.createElement("ul");
      list.className = "feed-acts-list";
      list.id = `feed-acts-${++seq}`;
      list.setAttribute("aria-label", "What Engine did");
      toggle.setAttribute("aria-controls", list.id);
      for (const g of groups(actions)) list.appendChild(group(key, g));
      box.appendChild(list);
    }
    return box;
  }

  return { build };
}
