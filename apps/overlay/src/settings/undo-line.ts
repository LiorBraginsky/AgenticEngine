import { button } from "../ui/index.js";
import type { SettingsApiDeps } from "./api.js";
import { h } from "./dom.js";
import { change, losesKey, restsInUse, type Edit, type ListChange } from "./my-models.js";
import { isAsApplied, putBack, touchedBy, type Touched } from "./one-key.js";
import type { EngineSettings, SettingsView } from "./types.js";

const CHANGED_ELSEWHERE = "These settings changed meanwhile. Look at the list again.";

export const UNDO = "models-back";
export const UNDONE: Done = { said: "Undone.", touched: [] };

export interface Done {
  said: string;
  touched: readonly Touched[];
  at?: string;
}

export async function press(api: SettingsApiDeps, edit: Edit, said: string, onDone: (done: Done | undefined) => void): Promise<ListChange> {
  let before: EngineSettings | undefined;
  const r = await change(api, (next, latest) => {
    before = latest.settings;
    return edit(next, latest);
  });
  if (r.kind === "ok" && before !== undefined) onDone({ said, touched: touchedBy(before, r.view.settings) });
  return r;
}

function wayBack(view: SettingsView, { touched }: Done): EngineSettings | undefined {
  if (!isAsApplied(view.settings, touched)) return undefined;
  const back = structuredClone(view.settings);
  putBack(back, touched);
  return restsInUse(view, back) ? undefined : back;
}

function canUndo(view: SettingsView, done: Done): boolean {
  const back = wayBack(view, done);
  return back !== undefined && !losesKey(view, back);
}

export const undoing = (done: Done): Edit => (next, latest) => {
  if (!canUndo(latest, done)) return CHANGED_ELSEWHERE;
  putBack(next, done.touched);
  return undefined;
};

export interface UndoLine {
  readonly el: HTMLElement;
  show(view: SettingsView, done: Done | undefined, isBusy: boolean): void;
}

export function undoLine(onUndo: (done: Done) => void): UndoLine {
  const said = h("p", { className: "hint", attrs: { "data-note": "said", role: "status" } });
  const el = h("div", { className: "un-line" }, [said]);
  let last: Done | undefined;
  const back = button("Undo", { kind: "plain", tight: true, onClick: () => { if (last !== undefined) onUndo(last); }, attrs: { name: UNDO, "data-focus": UNDO } });
  return {
    el,
    show(view, done, isBusy) {
      last = isBusy || done === undefined || !canUndo(view, done) ? undefined : done;
      const isTrue = done !== undefined && (done.touched.length === 0 || wayBack(view, done) !== undefined);
      const text = isBusy || !isTrue ? "" : done?.said ?? "";
      if (said.textContent !== text) said.textContent = text;
      if (last === undefined) back.remove();
      else if (back.parentElement !== el) el.append(back);
    },
  };
}
