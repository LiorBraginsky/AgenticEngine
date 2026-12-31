import { background } from "../lifecycle/background.js";
import { mountRulesPanel } from "../rules/settings-panel.js";
import { el } from "../ui/index.js";
import type { Section, SectionDeps } from "./section.js";

export function createRulesSection({ api, root }: SectionDeps): Section {
  const loading = el("p", "empty", ["Loading…"]);
  const box = el("div");
  box.hidden = true;
  root.append(loading, box);
  const panel = mountRulesPanel(box, api);
  const load = (): void => background(panel.refresh().then(() => { loading.hidden = !box.hidden; }), "memory/rules-section");
  const leave = (): void => {
    panel.leave();
    loading.hidden = false;
  };
  return { open: load, refresh: load, cover: load, leave, asking: () => false, dropQuestions: () => {} };
}
