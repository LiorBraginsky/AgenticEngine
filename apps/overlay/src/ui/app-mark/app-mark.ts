import type { ConnectorLogo } from "@agentic/contracts";
import { el } from "../dom/dom.js";
import { icon, type IconName } from "../icon/icon.js";
import { letterOf } from "../letter-mark/letter-mark.js";

export interface AppMarkOptions {
  name: string;
  logo?: ConnectorLogo | undefined;
  icon?: IconName;
  size?: "tile" | "page";
}

const SVG_NS = "http://www.w3.org/2000/svg";

function drawing({ path, color, line }: ConnectorLogo): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  if (line === true) svg.classList.add("ds-app-line");
  if (color !== undefined) svg.style.setProperty("--app-ink", color);
  const shape = document.createElementNS(SVG_NS, "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

export function appMark({ name, logo, icon: sign, size = "tile" }: AppMarkOptions): HTMLElement {
  const inside = logo !== undefined ? drawing(logo) : sign !== undefined ? icon(sign, 24) : el("b", undefined, [letterOf(name)]);
  const mark = el("span", size === "page" ? "ds-app-mark ds-app-mark-page" : "ds-app-mark", [inside]);
  mark.setAttribute("aria-hidden", "true");
  return mark;
}
