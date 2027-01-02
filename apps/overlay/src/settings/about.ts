import { block, row } from "./dom.js";
import { logsRow } from "./logs-row.js";
import { openRow } from "./open-button.js";

export interface AboutDeps {
  version: () => Promise<string>;
  openLogs: () => Promise<boolean>;
  openAdvanced: () => void;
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
    openRow("advanced", { onClick: deps.openAdvanced, hint: "For developers: a model for each job, the test agent, the activity log." }),
    deps.more ?? null,
  ]));
  return deps.version().then(
    (v) => { value.textContent = v.trim() || "unknown"; },
    () => { value.textContent = "unknown"; },
  );
}
