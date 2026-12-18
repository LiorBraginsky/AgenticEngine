/**
 * The companion's context menu as a native menu at the pointer, so it is not cut by the small
 * companion window (or by the screen edge when the orb is tucked). What it lists is decided in
 * companion.ts; this only shows it.
 */
import { Menu } from "@tauri-apps/api/menu";
import type { CompanionMenuEntry, CompanionMenuId } from "./companion.js";

let open: Menu | undefined;

export function popupCompanionMenu(entries: CompanionMenuEntry[], pick: (id: CompanionMenuId) => void): void {
  void (async () => {
    // The menu before this one is done with: free it in the shell.
    const old = open;
    open = undefined;
    await old?.close().catch(() => {/* already gone */});
    const menu = await Menu.new({
      items: entries.map((e) => {
        if (e.kind === "separator") return { item: "Separator" as const };
        const base = { id: e.id, text: e.label, enabled: e.enabled, action: () => pick(e.id) };
        return e.checked === undefined ? base : { ...base, checked: e.checked };
      }),
    });
    open = menu;
    await menu.popup();
  })().catch(() => {/* a shell without menus: the gestures still work */});
}
