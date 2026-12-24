import { LogicalPosition } from "@tauri-apps/api/dpi";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { currentMonitor } from "@tauri-apps/api/window";
import { activeMonitor } from "../lifecycle/active-monitor.js";
import type { QuickVoice } from "../voice/quick-voice-mount.js";
import { logicalWorkArea } from "../voice/quick-voice.js";
import { emitTo } from "@tauri-apps/api/event";
import { EV_CLEAR, WIDGET_LABEL } from "./events.js";

const WIDGET_WIDTH_LOGICAL = 360;
const WIDGET_Y_LOGICAL = 24;
const WIDGET_MARGIN_RIGHT = 12;
const WIDGET_X_FALLBACK = 24;

export interface WidgetWindow {
  readonly visible: boolean;
  show(): Promise<void>;
  hide(): Promise<void>;
}

export function createWidgetWindow({ quick, onHide, held }: {
  quick(): Pick<QuickVoice, "isPill" | "widgetTop"> | undefined;
  onHide(): void;
  held(): boolean;
}): WidgetWindow {
  async function place(): Promise<{ x: number; y: number }> {
    const underPill = await quick()?.widgetTop().catch(() => undefined);
    const monitor = await (underPill !== undefined || quick()?.isPill === true ? currentMonitor() : activeMonitor()).catch(() => null);
    if (monitor === null) return { x: WIDGET_X_FALLBACK, y: underPill ?? WIDGET_Y_LOGICAL };
    const a = logicalWorkArea(monitor);
    return {
      x: Math.round(a.left + a.width - WIDGET_WIDTH_LOGICAL - WIDGET_MARGIN_RIGHT),
      y: Math.round(underPill ?? a.top + WIDGET_Y_LOGICAL),
    };
  }

  let placed = false;
  let generation = 0;
  let visible = false;

  async function show(): Promise<void> {
    const mine = generation;
    const w = await WebviewWindow.getByLabel(WIDGET_LABEL);
    if (w === null || mine !== generation) return;
    if (!placed || quick()?.isPill === true) {
      placed = true;
      try {
        const at = await place();
        if (mine !== generation) return;
        await w.setPosition(new LogicalPosition(at.x, at.y));
      } catch (err) {
        if (mine === generation) placed = false;
        throw err;
      }
    }
    await w.setAlwaysOnTop(true);
    if (mine === generation) await w.show();
    if (mine === generation) visible = true;
  }

  async function hide(): Promise<void> {
    if (visible && held()) {
      onHide();
      return emitTo(WIDGET_LABEL, EV_CLEAR);
    }
    placed = false;
    generation += 1;
    visible = false;
    onHide();
    const w = await WebviewWindow.getByLabel(WIDGET_LABEL);
    if (w === null) return;
    await w.hide();
  }

  return { show, hide, get visible() { return visible; } };
}
