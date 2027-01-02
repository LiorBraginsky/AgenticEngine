import { background } from "../lifecycle/background.js";
import { h } from "./dom.js";
import { openRow } from "./open-button.js";

export const LOGS_FAILED = "Could not open it. Try again.";

export function logsRow(openLogs: () => Promise<boolean>): HTMLElement {
  const failed = h("p", { className: "hint error", text: LOGS_FAILED, attrs: { role: "alert", "data-note": "failed" } });
  const open = async (): Promise<void> => {
    failed.remove();
    if (!(await openLogs())) line.after(failed);
  };
  const line = openRow("logs", { says: "Show in Finder", onClick: () => background(open(), "settings/logs-row"), hint: "Names, times and errors, no conversations.", tips: [
    { title: "What is inside", text: "Names of models and connectors, times and errors. Engine does not write down what you say." },
    { title: "Before you send them", text: "A connector's error can repeat words from your request, so look through the files first." },
  ] });
  return line;
}
