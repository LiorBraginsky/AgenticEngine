/**
 * The one quiet line under an Engine reply that says what Engine did with memory in that turn
 * ("Recalled 2 facts · Remembered 1 fact"), built from the actions the daemon recorded for the
 * reply (ConversationMessage.actions), never from the reply's words.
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

export type FeedAction = ConversationAction;

export interface ActionLineDeps {
  /** Undo a remember: forget the fact. Resolves true when it is gone (also when it already was). */
  undo?: (factId: string) => Promise<boolean>;
  /** Open the fact in Memory → Facts. Without it the fact texts are plain text. */
  openFact?: (factId: string) => void;
}

/** The groups of a line, in the order shown: a verb and the actions it covers. */
interface Group {
  verb: string;
  actions: FeedAction[];
}

function groups(actions: readonly FeedAction[]): Group[] {
  const of = (kind: FeedAction["kind"], failed: boolean): FeedAction[] =>
    actions.filter((a) => (failed ? a.failed === true && (kind === "forgot" ? a.kind === "forgot" : a.kind !== "forgot") : a.failed !== true && a.kind === kind));
  return [
    { verb: "Recalled", actions: of("recalled", false) },
    { verb: "Remembered", actions: of("remembered", false) },
    { verb: "Forgot", actions: of("forgot", false) },
    { verb: "Could not remember", actions: of("remembered", true) },
    { verb: "Could not forget", actions: of("forgot", true) },
  ].filter((g) => g.actions.length > 0);
}

const facts = (n: number): string => `${n} ${n === 1 ? "fact" : "facts"}`;

/** "Recalled 2 facts · Remembered 1 fact · Forgot 1 fact": verb and count, same kinds collapsed. */
export function actionSummary(actions: readonly FeedAction[]): string {
  return groups(actions).map((g) => `${g.verb} ${facts(g.actions.length)}`).join(" · ");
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
    const named = g.actions.filter((a) => a.text !== undefined);
    const unnamed = g.actions.length - named.length;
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
    // Nothing to open when no fact is named: the line is its words alone, not a control.
    if (actions.every((a) => a.text === undefined)) {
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
      list.setAttribute("aria-label", "What Engine did with memory");
      toggle.setAttribute("aria-controls", list.id);
      for (const g of groups(actions)) list.appendChild(group(key, g));
      box.appendChild(list);
    }
    return box;
  }

  return { build };
}
