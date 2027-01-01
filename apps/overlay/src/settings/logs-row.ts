import { background } from "../lifecycle/background.js";
import { h, row } from "./dom.js";
import { openButton } from "./open-button.js";

export const LOGS_FAILED = "Could not open it. Try again.";

export function logsRow(openLogs: () => Promise<boolean>): HTMLElement {
  const failed = h("span", { className: "hint error", text: LOGS_FAILED, attrs: { role: "alert", "data-note": "failed" } });
  const open = async (): Promise<void> => {
    failed.remove();
    if (!(await openLogs())) line.querySelector(".field-text")?.append(failed);
  };
  const line = row("logs", openButton("Show in Finder", () => background(open(), "settings/logs-row")), "Names, times and errors, no conversations.", undefined, [
    { title: "What is inside", text: "Names of models and connectors, times and errors. Engine does not write down what you say." },
    { title: "Before you send them", text: "A connector's error can repeat words from your request, so look through the files first." },
  ]);
  return line;
}
