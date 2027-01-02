import { block, row } from "./dom.js";
import { logsRow } from "./logs-row.js";
import { openRow } from "./open-button.js";

export interface AboutDeps {
  version: () => Promise<string>;
  openLogs: () => Promise<boolean>;
  open: (page: "activity-log" | "licences") => void;
  more?: HTMLElement;
}

export function mountAbout(host: HTMLElement, deps: AboutDeps): Promise<void> {
  const value = document.createElement("span");
  value.className = "st-about-version";
  value.dataset["version"] = "";
  value.textContent = "…";
  host.replaceChildren(block("This app", [
    row("version", value),
    logsRow(deps.openLogs),
    openRow("activity-log", { onClick: () => deps.open("activity-log"), hint: "Which model answered, and when" }),
    openRow("licences", { onClick: () => deps.open("licences"), hint: "Voices, models and code in Engine" }),
    deps.more ?? null,
  ]));
  return deps.version().then(
    (v) => { value.textContent = v.trim() || "unknown"; },
    () => { value.textContent = "unknown"; },
  );
}
