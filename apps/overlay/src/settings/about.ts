/**
 * About (audit A-22): which version is installed. Updates, logs and "reset settings" come with
 * WP3; the shell only gives them a home.
 */
import { group, row } from "../ui/ds.js";

export interface AboutDeps {
  /** The app's version (Tauri getVersion); rejected or absent → "unknown". */
  version: () => Promise<string>;
}

export function mountAbout(host: HTMLElement, deps: AboutDeps): Promise<void> {
  const value = document.createElement("span");
  value.className = "st-about-version";
  value.dataset["version"] = "";
  value.textContent = "…";
  host.replaceChildren(group({ title: "Engine" }, [row({ label: "Version", control: value })]));
  return deps.version().then(
    (v) => { value.textContent = v.trim() || "unknown"; },
    () => { value.textContent = "unknown"; },
  );
}
