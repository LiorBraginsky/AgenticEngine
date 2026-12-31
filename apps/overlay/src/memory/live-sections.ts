import type { ShellState } from "../memory-liveness.js";
import { createFactsSection } from "./facts-section.js";
import { createHistorySection, type HistoryOptions } from "./history-section.js";
import type { MemoryApiDeps } from "./memory-api.js";
import { createNowSection } from "./now-section.js";
import { createRulesSection } from "./rules-section.js";
import { downText, type Section } from "./section.js";
import type { SectionId } from "./sections.js";

export interface LiveSectionsDeps extends HistoryOptions {
  api: MemoryApiDeps;
  els: Readonly<Record<SectionId, HTMLElement>>;
  fallback: HTMLElement;
  go: (section: SectionId) => void;
}

export interface LiveSections {
  current(): SectionId | undefined;
  open(section: SectionId): void;
  openFact(factId: string): void;
  leave(): void;
  onLivenessState(state: ShellState): void;
  onShown(): void;
  asking(): boolean;
  dropQuestions(): void;
}

export function createLiveSections(deps: LiveSectionsDeps): LiveSections {
  const { els } = deps;
  let current: SectionId | undefined;
  let last: ShellState | undefined;

  const common = {
    api: deps.api,
    refocus(next?: HTMLElement | null): void {
      const a = document.activeElement;
      if (a !== null && a !== document.body && a.isConnected) return;
      (next ?? deps.fallback).focus({ preventScroll: true });
    },
    down,
  };
  const facts = createFactsSection({ ...common, root: els.facts });
  const sections: Readonly<Record<SectionId, Section>> = {
    now: createNowSection({ ...common, root: els.now, ...(deps.locale === undefined ? {} : { locale: deps.locale }) }),
    history: createHistorySection({ ...deps, ...common, root: els.history, openFact }),
    facts,
    rules: createRulesSection({ ...common, root: els.rules }),
  };
  const here = (): Section | undefined => (current === undefined ? undefined : sections[current]);

  function down(state: ShellState): void {
    last = state;
    here()?.cover(downText(state));
  }

  function openFact(factId: string): void {
    facts.pointTo(factId);
    deps.go("facts");
  }

  function leave(): void {
    here()?.leave();
    current = undefined;
  }

  return {
    current: () => current,
    open(section): void {
      leave();
      current = section;
      sections[section].open();
    },
    openFact,
    leave,
    onLivenessState(state): void {
      const before = last;
      last = state;
      if (before === state) return;
      if (state !== "connected") down(state);
      else if (before !== undefined) here()?.refresh(false);
    },
    onShown(): void {
      if (last === undefined || last === "connected") here()?.refresh(true);
    },
    asking: () => here()?.asking() === true,
    dropQuestions(): void {
      for (const s of Object.values(sections)) s.dropQuestions();
    },
  };
}
