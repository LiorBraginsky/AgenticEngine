import type { SettingsApiDeps } from "./api.js";
import { change, losesKey, restsInUse, type Edit, type ListChange } from "./my-models.js";
import { isAsApplied, putBack, touchedBy, type Touched } from "./one-key.js";
import type { EngineSettings, SettingsView } from "./types.js";

const CHANGED_ELSEWHERE = "These settings changed meanwhile. Look at the list again.";

export const UNDO = "undo";
export const undone = (): Done => ({ said: "Undone", touched: [] });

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

export function isFocusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || isInNotice(active);
}

export const isInNotice = (el: Element | null): boolean => el !== null && el.closest("[data-toast]") !== null;

export interface Shown {
  of: object;
  text: string;
  undo?: (() => void) | undefined;
}

export type Tell = (notice: Omit<Shown, "of"> | null) => void;

export function undoNotice(tell: Tell): (now: Shown | undefined) => void {
  let last: Shown | undefined;
  return (now) => {
    const isSame = now?.of === last?.of;
    if (isSame && (now?.undo === undefined) === (last?.undo === undefined)) return;
    last = now;
    tell(now === undefined || isSame ? null : { text: now.text, undo: now.undo });
  };
}

export function shownOf(view: SettingsView, done: Done | undefined, onUndo: (done: Done) => void): Shown | undefined {
  if (done === undefined || (done.touched.length > 0 && wayBack(view, done) === undefined)) return undefined;
  return { of: done, text: done.said, ...(canUndo(view, done) ? { undo: () => onUndo(done) } : {}) };
}
