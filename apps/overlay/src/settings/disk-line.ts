import { h } from "./dom.js";

export interface DiskUse {
  bytes: number | undefined;
  others: boolean;
  listed: boolean;
}

const sizeOf = (bytes: number): string => (bytes < 1e9 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

function textOf(bytes: number, others: boolean): string {
  if (bytes > 0) return `Models take ${sizeOf(bytes)} on this Mac.`;
  return others ? "Engine has no models of its own on this Mac yet." : "No models on this Mac yet.";
}

export function mountDiskLine(el: HTMLElement, onAll: () => void): (use: DiskUse) => void {
  const text = h("p", {});
  const all = h("button", { className: "plain", text: "All models", attrs: { type: "button", "data-action": "all-models" } });
  all.addEventListener("click", onAll);
  el.append(text, all);
  el.hidden = true;
  return ({ bytes, others, listed }) => {
    el.hidden = bytes === undefined;
    if (bytes !== undefined) text.textContent = textOf(bytes, others);
    all.hidden = !listed;
  };
}
