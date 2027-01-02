import type { ThinkingLevel } from "@agentic/contracts";
import { segments } from "../ui/index.js";
import { h, row } from "./dom.js";
import { nameOf } from "./index-of-settings.js";
import type { EngineSettings } from "./types.js";
import type { Callbacks } from "./ui-types.js";

const LEVELS: Readonly<Record<ThinkingLevel, { label: string; about: string }>> = {
  quick: { label: "Quick", about: "For background tasks. As it works today" },
  balanced: { label: "Balanced", about: "For background tasks. Slower, costs more" },
  careful: { label: "Careful", about: "For background tasks. Slowest, costs most" },
};
const OPTIONS = (["quick", "balanced", "careful"] as const).map((value) => ({ value, label: LEVELS[value].label }));

export function taskThinking({ tasks }: EngineSettings, cb: Pick<Callbacks, "edit">): HTMLElement {
  const now = tasks?.thinking ?? "quick";
  const pick = (thinking: ThinkingLevel): void => cb.edit((d) => { d.tasks = { mode: "manual", ...d.tasks, thinking }; });
  const picks = segments(nameOf("task-thinking"), OPTIONS, pick, "task-thinking");
  picks.show(now);
  return h("section", { className: "card", attrs: { "data-section": "task-thinking", "aria-label": nameOf("task-thinking") } }, [row("task-thinking", picks.el, LEVELS[now].about)]);
}
