import { LogicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { makeWindowDraggable } from "../lifecycle/drag-window.js";
import { orbAbovePalette, type CornerOrb, type PaletteRect, type Point } from "./corner-orb.js";
import type { Palette } from "./palette.js";

export async function paletteRect(): Promise<PaletteRect | null> {
  const win = getCurrentWindow();
  const [pos, size, scale] = await Promise.all([win.outerPosition(), win.outerSize(), win.scaleFactor()]);
  return scale > 0 ? { x: pos.x / scale, y: pos.y / scale, width: size.width / scale } : null;
}

export interface PaletteDragDeps {
  open(): boolean;
  orb: Pick<CornerOrb, "follow">;
  dropped(at: Point): void;
}

export function makePaletteDraggable(palette: Pick<Palette, "root" | "input">, deps: PaletteDragDeps): void {
  palette.input.dataset["dragEmpty"] = "";
  let width = 0;
  for (const handle of palette.root.querySelectorAll<HTMLElement>(".pl-search, .pl-footer")) {
    makeWindowDraggable(handle, {
      async position() {
        const r = await paletteRect();
        width = r?.width ?? 0;
        return r;
      },
      moveTo(x, y) {
        if (!deps.open()) return;
        void getCurrentWindow().setPosition(new LogicalPosition(x, y)).catch(() => {});
        deps.orb.follow(orbAbovePalette({ x, y, width }));
      },
      moved(x, y) {
        if (deps.open()) deps.dropped({ x, y });
      },
    });
    let pressed = false;
    window.addEventListener("pointerdown", (e) => {
      const at = e.target as Element | null;
      pressed = e.button === 0 && at !== null && handle.contains(at) && at.closest("button, [data-no-drag]") === null;
    }, true);
    handle.addEventListener("pointerup", () => {
      if (pressed) palette.input.focus();
      pressed = false;
    });
  }
}
