import type { SettingId } from "./index-of-settings.js";
import type { PageId } from "./page-list.js";

export type Place = SettingId | PageId | { item: string };

const MARK_MS = 1800;
const WAIT_MS = 5000;

export const onScreen = (el: Element): boolean => el.getClientRects().length > 0;

function controlOf(row: HTMLElement): HTMLElement | undefined {
  const all = [...row.querySelectorAll<HTMLElement>("input, select, textarea, button, [tabindex='0']")]
    .filter((c) => c.tabIndex >= 0 && !c.matches(":disabled") && onScreen(c));
  const own = all.filter((c) => c.closest("[data-setting]") === row);
  const [first] = own.length > 0 ? own : all;
  return first?.matches("[type=radio]") ? (all.find((c) => c.matches(":checked")) ?? first) : first;
}

function show(row: HTMLElement): void {
  const fits = row.offsetHeight < (row.closest("main")?.clientHeight ?? 0);
  row.scrollIntoView({ block: fits ? "center" : "start" });
  const target = row.matches("button, input, select") ? row : (controlOf(row) ?? row);
  if (target === row && row.tabIndex < 0) row.tabIndex = -1;
  target.focus({ preventScroll: true });
  for (const old of row.ownerDocument.querySelectorAll<HTMLElement>("[data-found]")) delete old.dataset["found"];
  row.dataset["found"] = "";
  setTimeout(() => { delete row.dataset["found"]; }, MARK_MS);
}

export function createRevealer(main: HTMLElement, title: HTMLElement): (place: Place) => void {
  let stop = (): void => {};

  return (place) => {
    stop();
    const rows = typeof place === "string" ? `[data-setting="${place}"]` : `[data-item=${JSON.stringify(place.item)}]`;
    const find = (): boolean => {
      const row = [...main.querySelectorAll<HTMLElement>(rows)].find(onScreen);
      if (row !== undefined) show(row);
      return row !== undefined;
    };
    if (find()) return;
    title.tabIndex = -1;
    title.focus();
    const waiting = new AbortController();
    const seen = new MutationObserver(() => { if (find()) stop(); });
    const timer = setTimeout(() => stop(), WAIT_MS);
    stop = () => {
      waiting.abort();
      seen.disconnect();
      clearTimeout(timer);
    };
    seen.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    for (const act of ["keydown", "pointerdown"]) window.addEventListener(act, () => stop(), { signal: waiting.signal });
  };
}
