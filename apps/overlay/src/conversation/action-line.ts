/**
 * The one quiet line under an Engine reply that says what Engine did in that turn
 * ("Recalled 2 facts · Remembered 1 fact · Used Tracker ×3"), built from the actions the daemon
 * recorded for the reply (ConversationMessage.actions), never from the reply's words.
 *
 * A connector or tool action shows its place and the app's summary: collapsed "Used <place> ×N"
 * (a tool of one summary: that summary), "Could not use <place>" when it failed, "Waiting for
 * approval: <place>" when it waits. Expanded, each record is its summary (×N); one with a link is
 * a control that opens it through `openLink` only when the link is an http(s) URL; any other
 * link is never a control.
 *
 * Collapsed: a button (aria-expanded) with the counts per kind. Expanded: a list below it, the
 * facts grouped under their verb, each by its text alone; a recalled or remembered fact can be a
 * control that opens it in Memory → Facts (`openFact`); a remembered fact has Undo (`undo`, the
 * fact-forget route), and after Undo its item reads as undone until the next read of the feed,
 * which then shows what the daemon says. A line never offers Undo for a fact it did not carry
 * when one of its Undos ran. Facts without text are counted ("Forgot 1 fact", "Remembered 1
 * fact": the daemon names a remembered fact only while it can prove which one); a line that
 * names no fact is plain words, with nothing to open. The controls in the list are not tab stops:
 * the row's arrow keys reach them (feed-view.ts).
 * `actionSummary` is the same line as plain text, for a surface that only shows it (the card).
 *
 * textContent and createElement only: fact texts are the user's data, never parsed as markup.
 */
import type { ConversationAction } from "@agentic/contracts";
import { isHttpUrl } from "../connectors/connectors-api.js";

export type FeedAction = ConversationAction;

export interface ActionLineDeps {
  /** Undo a remember: forget the fact. Resolves true when it is gone (also when it already was). */
  undo?: (factId: string) => Promise<boolean>;
  /** Open the fact in Memory → Facts. Without it the fact texts are plain text. */
  openFact?: (factId: string) => void;
  /** Open an http(s) link in the browser (the daemon's open-link route). Without it links are plain text. */
  openLink?: (url: string) => void;
}

/** The groups of a line, in the order shown: a verb, the actions it covers, and its collapsed words. */
interface Group {
  verb: string;
  actions: FeedAction[];
  /** The group's words in the collapsed line. */
  label: string;
  /** A connector or tool group: its items are place summaries, not facts. */
  service?: true;
}

const isService = (a: FeedAction): boolean => a.kind === "connector" || a.kind === "tool";
const countOf = (a: FeedAction): number => a.count ?? 1;
const total = (list: readonly FeedAction[]): number => list.reduce((n, a) => n + countOf(a), 0);
const times = (n: number): string => (n > 1 ? ` ×${n}` : "");
const facts = (n: number): string => `${n} ${n === 1 ? "fact" : "facts"}`;

/** Connector and tool actions of one state, grouped by kind and place in the order first seen. */
function serviceGroups(actions: readonly FeedAction[], state: "done" | "waiting" | "failed"): Group[] {
  const byPlace = new Map<string, FeedAction[]>();
  for (const a of actions) {
    const st = a.failed === true ? "failed" : a.waiting === true ? "waiting" : "done";
    if (!isService(a) || st !== state) continue;
    const key = `${a.kind}\u0000${a.place ?? ""}`;
    byPlace.set(key, [...(byPlace.get(key) ?? []), a]);
  }
  return [...byPlace.values()].map((list) => {
    const place = list[0]!.place ?? "a tool";
    const n = total(list);
    const one = new Set(list.map((a) => a.summary)).size === 1 ? list[0]!.summary : undefined;
    const label =
      state === "failed" ? `Could not use ${place}${times(n)}`
      : state === "waiting" ? `Waiting for approval: ${place}${times(n)}`
      : list[0]!.kind === "tool" && one !== undefined ? `${one}${times(n)}`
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

/** "Recalled 2 facts · Remembered 1 fact · Used Tracker ×3": verb and count, same kinds collapsed. */
export function actionSummary(actions: readonly FeedAction[]): string {
  return groups(actions).map((g) => g.label).join(" · ");
}

type UndoState = "busy" | "undone" | "error";

export interface ActionLines {
  /** The line for one message; undefined when it has no actions (or is a live or forgotten row). */
  build(key: string, actions: readonly FeedAction[] | undefined): HTMLElement | undefined;
}

/**
 * Line builder with its own state (which lines are open, which Undo ran), kept by message key
 * across redraws. `redraw(key, focus)`: draw the row again and focus the control of class `focus`
 * in it, but only when the focus was inside that row's line (or lost to the page) just before:
 * a focus the user moved elsewhere stays there (the owner's view redraws every row).
 */
export function createActionLines(deps: ActionLineDeps, redraw: (key: string, focus?: string) => void): ActionLines {
  const open = new Set<string>();
  // Undo is a line's own: its state is kept by line and fact, so it never flips another line.
  const undos = new Map<string, UndoState>();
  // Facts an Undo removed: no line offers to open or undo them any more.
  const gone = new Set<string>();
  // Facts an Undo is running for: no other line may start one for the same fact meanwhile.
  const inFlight = new Set<string>();
  // The remembered fact ids each line carries as last drawn; and, for a line whose Undo ran, the
  // ids it carried then: a fact id that turns up on that line later is never offered Undo.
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

  /** One fact of a group: its text, a control that opens it, and Undo for a remember. Not tab stops: the row's arrow keys reach them. */
  function item(key: string, a: FeedAction, text: string): HTMLLIElement {
    const li = document.createElement("li");
    li.className = `feed-act feed-act-${a.kind}${a.failed === true ? " feed-act-failed" : ""}`;
    const factId = a.fact_id;
    const state = factId === undefined ? undefined : undos.get(undoKey(key, factId));
    const live = factId !== undefined && !gone.has(factId) && a.failed !== true && a.kind !== "forgot";
    // Undo is a remember's own: a recall of the same fact just stops opening it.
    const shown = state === "undone" && a.kind === "remembered" ? `${text} (undone)` : text;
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
    if (a.kind === "remembered" && live && firstSeen && deps.undo !== undefined) {
      const u = document.createElement("button");
      u.type = "button";
      u.className = "feed-act-undo";
      u.tabIndex = -1;
      u.textContent = state === "busy" ? "Undoing…" : "Undo";
      u.disabled = state === "busy" || inFlight.has(factId);
      u.setAttribute("aria-label", `Undo: forget ${a.text ?? "this fact"}`);
      u.addEventListener("click", () => void runUndo(key, factId));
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

  /** One connector or tool record: its summary (×N); a control that opens its link only when that is http(s). */
  function serviceItem(a: FeedAction): HTMLLIElement {
    const li = document.createElement("li");
    li.className = `feed-act feed-act-service feed-act-${a.kind}${a.failed === true ? " feed-act-failed" : ""}${a.waiting === true ? " feed-act-waiting" : ""}`;
    const text = `${a.summary ?? "Used a tool"}${times(countOf(a))}`;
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

  /**
   * One group under its verb: the fact texts listed bare under a small heading; the facts with
   * no text (gone, or never shown) counted in one more item. A group with no text at all is
   * its heading alone ("Forgot 1 fact").
   */
  function group(key: string, g: Group): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "feed-acts-group";
    const head = document.createElement("span");
    head.className = "feed-acts-head";
    li.appendChild(head);
    if (g.service === true) {
      // The service line is the heading; its records are indented under it as plain items.
      head.textContent = g.label;
      const list = document.createElement("ul");
      list.className = "feed-acts-items feed-acts-services";
      for (const a of g.actions) list.appendChild(serviceItem(a));
      li.appendChild(list);
      return li;
    }
    const named = g.actions.filter((a) => a.text !== undefined);
    const unnamed = total(g.actions) - total(named);
    if (named.length === 0) {
      head.textContent = `${g.verb} ${facts(unnamed)}`;
      return li;
    }
    head.textContent = g.verb;
    const list = document.createElement("ul");
    list.className = "feed-acts-items";
    for (const a of named) list.appendChild(item(key, a, a.text!));
    if (unnamed > 0) list.appendChild(item(key, { kind: g.actions[0]!.kind }, `${unnamed} more ${unnamed === 1 ? "fact" : "facts"}`));
    li.appendChild(list);
    return li;
  }

  function build(key: string, actions: readonly FeedAction[] | undefined): HTMLElement | undefined {
    if (actions === undefined || actions.length === 0) return undefined;
    drawnIds.set(key, new Set(actions.flatMap((a) => (a.kind === "remembered" && a.fact_id !== undefined ? [a.fact_id] : []))));
    const box = document.createElement("div");
    box.className = "feed-acts";
    // Nothing to open when no fact is named and no service is listed: the line is its words alone, not a control.
    if (actions.every((a) => a.text === undefined && !isService(a))) {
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
