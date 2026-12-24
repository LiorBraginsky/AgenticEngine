import { block, field } from "./dom.js";

export interface AboutDeps {
  version: () => Promise<string>;
}

export function mountAbout(host: HTMLElement, deps: AboutDeps): Promise<void> {
  const value = document.createElement("span");
  value.className = "st-about-version";
  value.dataset["version"] = "";
  value.textContent = "…";
  host.replaceChildren(block("Engine", [field("Version", value)]));
  return deps.version().then(
    (v) => { value.textContent = v.trim() || "unknown"; },
    () => { value.textContent = "unknown"; },
  );
}
