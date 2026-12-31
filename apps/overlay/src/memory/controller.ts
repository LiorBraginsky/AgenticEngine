import { createLiveSections, type LiveSections, type LiveSectionsDeps } from "./live-sections.js";
import { renderHome } from "./section-list.js";
import { SECTIONS, titleOf, type SectionId } from "./sections.js";

export interface MemoryControllerEls extends Record<SectionId, HTMLElement> {
  title: HTMLElement;
  back: HTMLElement;
  home: HTMLElement;
}
export interface MemoryControllerDeps extends Omit<LiveSectionsDeps, "els" | "fallback" | "go"> {
  els: MemoryControllerEls;
  keys?: KeyTarget;
  onExit?: () => void;
  onView?: (view: MemoryView) => void;
}
export type MemoryView = "home" | SectionId;
export interface KeyTarget {
  addEventListener(type: "keydown", listener: (e: KeyboardEvent) => void): void;
}
export interface MemoryController extends Omit<LiveSections, "current" | "leave"> {
  start(): void;
  home(): void;
  view(): MemoryView;
}

export function createMemoryController(deps: MemoryControllerDeps): MemoryController {
  const { els } = deps;
  const sections = createLiveSections({ ...deps, fallback: els.back, go: open });
  const current = (): MemoryView => sections.current() ?? "home";

  function show(view: MemoryView): void {
    els.home.hidden = view !== "home";
    for (const { id } of SECTIONS) els[id].hidden = view !== id;
    els.back.hidden = view === "home" && deps.onExit === undefined;
    els.title.textContent = view === "home" ? "Memory" : titleOf(view);
    deps.onView?.(view);
  }

  function open(section: SectionId): void {
    show(section);
    els.back.focus();
    sections.open(section);
  }

  function home(): void {
    const left = current();
    sections.leave();
    show("home");
    if (left !== "home") els.home.querySelector<HTMLElement>(`[data-section="${left}"]`)?.focus();
  }

  function start(): void {
    renderHome(els.home, open);
    els.back.addEventListener("click", () => { if (current() !== "home") home(); else deps.onExit?.(); });
    const keys: KeyTarget = deps.keys ?? document;
    keys.addEventListener("keydown", (k: KeyboardEvent) => {
      if (k.key !== "Escape") return;
      if (k.target instanceof HTMLElement && k.target.closest("textarea, input:not([type=search])") !== null) return;
      if (current() === "home") {
        if (deps.onExit === undefined) return;
        k.preventDefault();
        deps.onExit();
        return;
      }
      k.preventDefault();
      home();
    });
    show("home");
  }

  return { ...sections, start, open, home, view: current };
}
