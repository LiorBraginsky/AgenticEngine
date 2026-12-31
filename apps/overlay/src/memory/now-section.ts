import { background } from "../lifecycle/background.js";
import { disarmForgets, forgetRefused, isArmed } from "./actions.js";
import { fetchNow } from "./memory-api.js";
import { removeNowLine } from "./memory-write.js";
import { renderNow } from "./now-view.js";
import { renderState } from "./render.js";
import { downText, type Section, type SectionDeps } from "./section.js";

const NOT_DELETED = "Engine did not delete this. It is still in the list.";

export function createNowSection(deps: SectionDeps & { locale?: string | readonly string[] }): Section {
  const { api, root, refocus } = deps;
  let onScreen = false;
  let gen = 0;

  const lines = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>("[data-line-id]")];
  const labelOf = (l?: HTMLElement | null): string | null | undefined => l?.querySelector(".ds-row-label")?.textContent;

  async function load(opts: { quiet?: boolean; index?: number } = {}): Promise<void> {
    const mine = ++gen;
    if (opts.quiet !== true) renderState(root, "Loading…");
    const r = await fetchNow(api);
    if (mine !== gen || (opts.index === undefined && opts.quiet === true && isArmed(root))) return;
    if (r.kind !== "ok") { renderState(root, downText(r.kind)); refocus(); return; }
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>("[data-line-id]") : null;
    const index = opts.index ?? (focused === null ? -1 : lines().indexOf(focused));
    const asked = root.querySelector(".act-forget.armed:not([disabled])")?.closest<HTMLElement>("[data-line-id]");
    renderNow(root, r.data, (lineId, text) => background(remove(lineId, text), "memory/now-section"), deps.locale);
    const askedAgain = lines().find((l) => l.dataset.lineId === asked?.dataset.lineId && labelOf(l) === labelOf(asked));
    askedAgain?.querySelector("button")?.click();
    const same = lines().find((l) => l.dataset.lineId === focused?.dataset.lineId);
    if (index >= 0) refocus((same ?? lines()[index] ?? lines().at(-1))?.querySelector("button"));
  }

  async function remove(lineId: string, text: string): Promise<void> {
    const index = lines().findIndex((l) => l.dataset.lineId === lineId);
    const r = await removeNowLine(api, lineId, text);
    if (!onScreen) return;
    if (r.kind === "ok" || r.kind === "stale") await load({ quiet: true, index });
    else if (r.kind === "bad_request") notDeleted(lineId);
    else deps.down(r.kind);
  }

  function notDeleted(lineId: string): void {
    const line = lines().find((l) => l.dataset.lineId === lineId);
    const words = line?.querySelector(".ds-row-text");
    const forget = line?.querySelector<HTMLButtonElement>(".act-forget");
    if (!words || !forget) return;
    forgetRefused(forget, words, NOT_DELETED);
    refocus(forget);
  }

  return {
    open(): void {
      onScreen = true;
      background(load(), "memory/now-section");
    },
    refresh(quiet): void {
      if (!quiet || !isArmed(root)) background(load({ quiet }), "memory/now-section");
    },
    cover(text): void {
      gen++;
      renderState(root, text);
      refocus();
    },
    leave(): void {
      onScreen = false;
      gen++;
    },
    asking: () => isArmed(root),
    dropQuestions: () => disarmForgets(root),
  };
}
