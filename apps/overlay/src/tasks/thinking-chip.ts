import type { TaskRow, ThinkingLevel } from "@agentic/contracts";
import { dropdown, el, type DropdownOption } from "../ui/index.js";

const LEVELS: readonly (DropdownOption & { value: ThinkingLevel })[] = [
  { value: "quick", label: "Quick", note: "Soonest, costs least" },
  { value: "balanced", label: "Balanced", note: "Slower, costs more" },
  { value: "careful", label: "Careful", note: "Slowest, costs most" },
];
const ONLY_HERE = "Only for this task. Starts with its next step.";

export interface ThinkingChip {
  readonly el: HTMLElement;
  show(thinking: TaskRow["thinking"]): void;
  close(): void;
}

export function thinkingChip(save: (level: ThinkingLevel) => Promise<string | undefined>, onClose: (inside: HTMLElement) => void): ThinkingChip {
  const list = dropdown<ThinkingLevel>({ label: "How hard it thinks", name: "task-thinking", value: "quick", groups: [{ options: LEVELS }], look: "chip", foot: ONLY_HERE, save, onClose: () => onClose(list.el) });
  const same = el("span", "tk-note", ["Always thinks the same"]);
  const box = el("span", "tk-thinking");
  let shown: TaskRow["thinking"];
  return {
    el: box,
    show(thinking) {
      if (thinking === shown) return;
      shown = thinking;
      if (thinking !== undefined && thinking !== "always_same") list.update([{ options: LEVELS }], thinking);
      const [now, before] = thinking === "always_same" ? [same, list.el] : [list.el, same];
      before.remove();
      if (thinking !== undefined && now.parentNode !== box) box.append(now);
    },
    close: () => list.close(),
  };
}
