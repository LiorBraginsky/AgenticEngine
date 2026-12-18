/**
 * "Rituals & commitments" view inside the palette (spec rituals-and-commitments §7):
 * due rituals (Start / Skip), drafts ready (Copy / Done), open commitments (Done / Drop),
 * the rituals themselves (on/off, delete). textContent only, never innerHTML.
 */
import { button, group, row, status, toggle } from "../ui/ds.js";
import { describeDue, describeSchedule, type CommitmentView, type RitualsApi, type RitualsView } from "./api.js";

export interface RitualsPanelDeps {
  api: RitualsApi;
  /** Start a due run (main.ts: POST start, then the opening as a turn of the one conversation). */
  startRitual(runId: string): void;
  copy(text: string): void;
  now?: () => number;
}

export interface RitualsPanel {
  readonly element: HTMLElement;
  /** Fetch and redraw; never throws (a failure shows a status line). */
  refresh(): Promise<void>;
}

export const EMPTY_HINT =
  'No rituals yet. Ask Engine, for example: "every weekday at 21:30 let\'s close the day". Anything you promise in a conversation shows up here too.';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls !== undefined) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function actions(...buttons: HTMLElement[]): HTMLElement {
  const box = el("span", "rt-actions");
  box.append(...buttons);
  return box;
}

export function createRitualsPanel(deps: RitualsPanelDeps): RitualsPanel {
  const element = el("div", "rt-panel");
  element.setAttribute("aria-label", "Rituals and commitments");
  const now = deps.now ?? Date.now;
  let generation = 0;

  const act = (fn: () => Promise<boolean>): (() => void) => () => {
    void fn().then(() => refresh());
  };

  function commitmentRow(c: CommitmentView, t: number): HTMLElement {
    const sub = [c.dueAt !== null ? describeDue(c.dueAt, t) : undefined, c.prepStatus === "queued" || c.prepStatus === "running" ? "preparing a draft…" : undefined, c.prepStatus === "failed" ? "draft failed" : undefined]
      .filter((x): x is string => x !== undefined)
      .join(" · ");
    return row({
      label: c.text,
      ...(sub !== "" ? { sub } : {}),
      control: actions(
        button("Done", { kind: "plain", onClick: act(() => deps.api.setCommitment(c.id, { status: "done" })) }),
        button("Drop", { kind: "plain", onClick: act(() => deps.api.setCommitment(c.id, { status: "dropped" })) }),
        deleteButton(c),
      ),
    });
  }

  /** Delete for good (the commitment and its draft leave rituals.sqlite). */
  function deleteButton(c: CommitmentView): HTMLButtonElement {
    const b = button("Delete", { kind: "plain", onClick: act(() => deps.api.deleteCommitment(c.id)) });
    b.setAttribute("aria-label", `Delete “${c.text}”`);
    return b;
  }

  function draftRow(c: CommitmentView): HTMLElement {
    const box = el("div", "rt-draft-row");
    const head = row({
      label: c.text,
      sub: c.prepSeen ? "Draft" : "New draft",
      control: actions(
        button("Copy", { kind: "primary", onClick: () => { deps.copy(c.prepResult ?? ""); void deps.api.setCommitment(c.id, { seen: true }); } }),
        button("Done", { kind: "plain", onClick: act(() => deps.api.setCommitment(c.id, { status: "done", seen: true })) }),
        deleteButton(c),
      ),
    });
    const draft = el("pre", "rt-draft", c.prepResult ?? "");
    box.append(head, draft);
    return box;
  }

  function draw(v: RitualsView): void {
    const t = now();
    const sections: HTMLElement[] = [];
    if (v.active) sections.push(group({ title: "In progress" }, [row({ label: v.active.ritualName, sub: "Started — keep talking in the chat" })]));
    if (v.due.length > 0) {
      sections.push(
        group(
          { title: "Due now" },
          v.due.map((r) =>
            row({
              label: r.ritualName,
              sub: describeDue(r.scheduledFor, t),
              lead: "chat",
              control: actions(
                button("Start", { kind: "primary", onClick: () => deps.startRitual(r.id) }),
                button("Skip", { kind: "plain", onClick: act(() => deps.api.skip(r.id)) }),
              ),
            }),
          ),
        ),
      );
    }
    const open = v.commitments.filter((c) => c.status === "open");
    const drafts = open.filter((c) => c.prepStatus === "ready" && c.prepResult !== null);
    if (drafts.length > 0) sections.push(group({ title: "Drafts ready" }, drafts.map(draftRow)));
    const rest = open.filter((c) => !drafts.includes(c));
    if (rest.length > 0) sections.push(group({ title: "Open" }, rest.map((c) => commitmentRow(c, t))));
    const closed = v.commitments.filter((c) => c.status !== "open");
    if (closed.length > 0) {
      sections.push(
        group(
          { title: "Closed today" },
          closed.map((c) =>
            row({
              label: c.text,
              sub: c.status === "done" ? "Done" : "Dropped",
              control: actions(
                button("Reopen", { kind: "plain", onClick: act(() => deps.api.setCommitment(c.id, { status: "open" })) }),
                deleteButton(c),
              ),
            }),
          ),
        ),
      );
    }
    if (v.rituals.length > 0) {
      sections.push(
        group(
          { title: "Rituals" },
          v.rituals.map((r) =>
            row({
              label: r.name,
              sub: describeSchedule(r),
              control: actions(
                toggle({ checked: r.enabled, label: `${r.name} on`, onChange: (on) => void deps.api.setRitualEnabled(r.id, on).then(() => refresh()) }),
                button("Delete", { kind: "plain", onClick: act(() => deps.api.deleteRitual(r.id)) }),
              ),
            }),
          ),
        ),
      );
    }
    if (sections.length === 0) sections.push(el("p", "rt-empty", EMPTY_HINT));
    element.replaceChildren(...sections);
  }

  async function refresh(): Promise<void> {
    const mine = ++generation;
    try {
      const v = await deps.api.view();
      if (mine === generation) draw(v);
    } catch {
      if (mine === generation) element.replaceChildren(status("Engine isn't reachable right now.", "bad"));
    }
  }

  return { element, refresh };
}
