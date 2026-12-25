import type { ModelState } from "../settings/types.js";
import { formatSize } from "./language.js";

export interface ExtraPart {
  mb: number;
  state: ModelState["state"] | "unknown";
}

export interface ExtrasRow {
  row: HTMLElement;
  paint(parts: readonly ExtraPart[]): void;
}

function span(cls: string, text = ""): HTMLElement {
  const e = document.createElement("span");
  e.className = cls;
  e.textContent = text;
  return e;
}

function stateText(parts: readonly ExtraPart[]): string {
  const some = (state: ExtraPart["state"]): boolean => parts.some((p) => p.state === state);
  if (some("downloading")) return "Installing…";
  if (some("queued")) return "Waiting its turn";
  if (some("failed")) return "Failed";
  if (some("missing")) return "Not on this Mac";
  return some("unknown") ? "" : "✓ On this Mac";
}

export function createExtrasRow(): ExtrasRow {
  const row = document.createElement("div");
  row.className = "ob-vextra";
  const head = document.createElement("div");
  head.className = "ob-vhead";
  const kind = span("ob-vkind");
  head.append(span("ob-mode-name", "Also needed"), kind);
  const cell = document.createElement("div");
  cell.className = "ob-vstate ob-vnote";
  cell.setAttribute("role", "status");
  row.append(head, cell);
  return {
    row,
    paint(parts) {
      row.hidden = parts.length === 0;
      kind.textContent = `runs the voice · ${formatSize(parts.reduce((sum, p) => sum + p.mb, 0))}`;
      const text = stateText(parts);
      if (cell.textContent !== text) cell.textContent = text;
      cell.classList.toggle("ob-vready", parts.every((p) => p.state === "installed"));
      cell.classList.toggle("ob-problem", parts.some((p) => p.state === "failed"));
    },
  };
}
