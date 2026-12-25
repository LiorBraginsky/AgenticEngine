import { button } from "../ui/ds.js";
import { block, row } from "./dom.js";

export interface AboutDeps {
  version: () => Promise<string>;
  openAdvanced: () => void;
}

export function mountAbout(host: HTMLElement, deps: AboutDeps): Promise<void> {
  const value = document.createElement("span");
  value.className = "st-about-version";
  value.dataset["version"] = "";
  value.textContent = "…";
  host.replaceChildren(block("Engine", [
    row("version", value),
    row("advanced", button("Open", { onClick: deps.openAdvanced }), "For developers: a model for each job, your own servers, the activity log."),
  ]));
  return deps.version().then(
    (v) => { value.textContent = v.trim() || "unknown"; },
    () => { value.textContent = "unknown"; },
  );
}
